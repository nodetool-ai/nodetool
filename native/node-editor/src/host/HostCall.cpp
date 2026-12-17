#include "HostCall.h"

#include "EditorHost.h"
#include "RowJson.h"
#include <nodetool/app_host/assets.h>
#include <nodetool/app_host/services.h>

#include <QJsonDocument> // json-boundary: daemon RPC JSON codec
#include <QJsonParseError>

#include <cstddef>
#include <cstring>
#include <functional>
#include <optional>
#include <stop_token>
#include <vector>

#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/app_host/app_host.h>
#include <nodetool/daemon/client.h>
#include <nodetool/daemon/generic_ops.h>
#include <nlohmann/json.hpp>
#endif

namespace nodetool::node_editor {

TrpcCall trpcCall(const std::shared_ptr<EditorHost> &host) {
    if (!host) { return {}; }
    std::weak_ptr<EditorHost> weak = host;
    return [weak](const QString &procedure, const QJsonValue &input, bool mutation) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
        auto live = weak.lock();
        if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
        return mutation ? live->rpc().mutate(procedure, input) : live->rpc().query(procedure, input);
    };
}

RestCall restCall(const std::shared_ptr<EditorHost> &host) {
    if (!host) { return {}; }
    std::weak_ptr<EditorHost> weak = host;
    return [weak](const QByteArray &method, const QString &path, const QByteArray &body) -> nodetool::Op<QByteArray> {
        auto live = weak.lock();
        if (!live) { return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
        return live->rpc().rest(method, path, body);
    };
}

bool hasDaemon(const std::shared_ptr<EditorHost> &host) {
#if defined(NODETOOL_APP_HOST_DAEMON)
    return host && host->isLocal() && host->app().daemonClient() != nullptr;
#else
    (void)host;
    return false;
#endif
}

bool hasSidecarProcedure(const std::shared_ptr<EditorHost> &host, const QString &procedure) {
    if (!host || !host->isLocal()) { return false; }
    const auto services = host->app().services();
    const auto providers = services ? services->providers() : nullptr;
    return providers && providers->supports(procedure.toStdString());
}

nodetool::Op<QJsonValue> sidecarCallJson(const std::shared_ptr<EditorHost> &host, const QString &procedure,
                                         const QJsonValue &input, bool mutation) { // json-boundary: sidecar tRPC wire values
    const auto services = host ? host->app().services() : nullptr;
    const auto providers = services ? services->providers() : nullptr;
    if (!providers) {
        return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "provider sidecar unavailable", {}});
    }
    const std::string proc = procedure.toStdString();
    if (!providers->supports(proc)) {
        return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "not served by provider sidecar", proc});
    }
    std::string inputJson = "{}";
    if (input.isObject()) {
        inputJson = QJsonDocument(input.toObject()).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: sidecar tRPC JSON codec
    } else if (input.isArray()) {
        inputJson = QJsonDocument(input.toArray()).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: sidecar tRPC JSON codec
    }
    nodetool::Completion<QJsonValue> completion;
    auto op = completion.operation();
    auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
    auto inner = providers->call(proc, std::move(inputJson), mutation)
                     .forward([completion, stopCall](nodetool::Result<std::string> reply) mutable {
                         if (!reply) {
                             completion.complete(reply.error());
                             return;
                         }
                         if (reply.value().empty()) {
                             completion.complete(QJsonValue(QJsonObject{})); // json-boundary: sidecar tRPC wire values
                             return;
                         }
                         QJsonParseError err{};
                         const auto doc = QJsonDocument::fromJson(QByteArray::fromStdString(reply.value()), &err); // json-boundary: sidecar tRPC JSON codec
                         if (err.error != QJsonParseError::NoError) {
                             completion.complete(nodetool::Error{nodetool::Errc::Corrupt, err.errorString().toStdString(), {}});
                             return;
                         }
                         if (doc.isArray()) { completion.complete(QJsonValue(doc.array())); return; }
                         if (doc.isObject()) { completion.complete(QJsonValue(doc.object())); return; }
                         completion.complete(QJsonValue(QJsonValue::Null));
                     });
    stopCall->emplace(completion.stopToken(), std::function<void()>([inner] {
        if (auto state = inner.lock()) { state->cancel(false); }
    }));
    return op;
}

nodetool::Op<QByteArray> daemonCallBytes(const std::shared_ptr<EditorHost> &host, const QString &method,
                                         const QJsonObject &params, const QByteArray &payload) { // json-boundary: daemon RPC params
#if defined(NODETOOL_APP_HOST_DAEMON)
    auto daemon = host ? host->app().daemonClient() : nullptr;
    if (!daemon) {
        return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Unsupported, "daemon client unavailable", {}});
    }
    const QByteArray paramBytes = QJsonDocument(params).toJson(QJsonDocument::Compact); // json-boundary: daemon RPC JSON codec
    nlohmann::json wireParams = nlohmann::json::parse(paramBytes.constData(), paramBytes.constData() + paramBytes.size(), nullptr, false);
    if (!wireParams.is_object()) { wireParams = nlohmann::json::object(); }
    std::vector<std::byte> wirePayload;
    if (!payload.isEmpty()) {
        wirePayload.resize(static_cast<std::size_t>(payload.size()));
        std::memcpy(wirePayload.data(), payload.constData(), wirePayload.size());
    }
    nodetool::Completion<QByteArray> completion;
    auto op = completion.operation();
    auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
    auto call = nodetool::daemon::callGenericOrLegacy(daemon, daemon->workLane(), method.toStdString(),
                                                      std::move(wireParams), nodetool::Bytes(std::move(wirePayload)))
                    .forward([completion, stopCall](nodetool::Result<nodetool::daemon::Reply> reply) mutable {
                        if (!reply) {
                            completion.complete(reply.error());
                            return;
                        }
                        const auto view = reply.value().payload.view();
                        if (!view.empty()) {
                            completion.complete(QByteArray(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size())));
                            return;
                        }
                        const std::string dumped = reply.value().result.dump();
                        completion.complete(QByteArray(dumped.data(), static_cast<qsizetype>(dumped.size())));
                    });
    stopCall->emplace(completion.stopToken(), std::function<void()>([call] {
        if (auto state = call.lock()) { state->cancel(false); }
    }));
    return op;
#else
    (void)host;
    (void)method;
    (void)params;
    (void)payload;
    return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Unsupported, "daemon unavailable", {}});
#endif
}

nodetool::Op<QJsonValue> daemonCallJson(const std::shared_ptr<EditorHost> &host, const QString &method,
                                        const QJsonObject &params, const QByteArray &payload) { // json-boundary: daemon RPC wire values
    nodetool::Completion<QJsonValue> completion;
    auto op = completion.operation();
    auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
    auto call = daemonCallBytes(host, method, params, payload)
                    .forward([completion, stopCall](nodetool::Result<QByteArray> bytes) mutable {
                        if (!bytes) {
                            completion.complete(bytes.error());
                            return;
                        }
                        if (bytes.value().trimmed().isEmpty()) {
                            completion.complete(QJsonValue(QJsonObject{})); // json-boundary: daemon RPC wire values
                            return;
                        }
                        QJsonParseError err{};
                        const auto doc = QJsonDocument::fromJson(bytes.value(), &err); // json-boundary: daemon RPC JSON codec
                        if (err.error != QJsonParseError::NoError) {
                            completion.complete(nodetool::Error{nodetool::Errc::Corrupt, err.errorString().toStdString(), {}});
                            return;
                        }
                        if (doc.isArray()) { completion.complete(QJsonValue(doc.array())); return; }
                        completion.complete(QJsonValue(doc.object()));
                    });
    stopCall->emplace(completion.stopToken(), std::function<void()>([call] {
        if (auto state = call.lock()) { state->cancel(false); }
    }));
    return op;
}

nodetool::Op<QByteArray> uploadAsset(const std::shared_ptr<EditorHost> &host, const QString &path,
                                     const QString &filePath, const QJsonObject &fields) { // json-boundary: asset upload metadata
    if (!host) {
        return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
    }
    if (host->isLocal()) {
        const auto assets = host->app().assets();
        if (!assets || !assets->supports(nodetool::app::AssetWrite::Import)) {
            return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Unsupported, "local asset import unavailable", {}});
        }
        nodetool::app::AssetImport req;
        req.file = filePath.toStdString();
        req.name = fields.value(QLatin1String("name")).toString().toStdString();
        req.contentType = fields.value(QLatin1String("content_type")).toString().toStdString();
        req.projectId = fields.value(QLatin1String("project_id")).toString().toStdString();
        req.parentId = fields.value(QLatin1String("parent_id")).toString().toStdString();
        req.workflowId = fields.value(QLatin1String("workflow_id")).toString().toStdString();
        if (fields.contains(QLatin1String("metadata")) && fields.value(QLatin1String("metadata")).isObject()) {
            req.metadata = QJsonDocument(fields.value(QLatin1String("metadata")).toObject()).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: asset metadata JSON
        }
        nodetool::Completion<QByteArray> completion;
        auto op = completion.operation();
        auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
        auto call = assets->importFile(std::move(req))
                        .forward([completion, stopCall](nodetool::Result<nodetool::app::ImportedAsset> imported) mutable {
                            if (!imported) {
                                completion.complete(imported.error());
                                return;
                            }
                            const std::string &json = imported.value().asset;
                            completion.complete(QByteArray(json.data(), static_cast<qsizetype>(json.size())));
                        });
        stopCall->emplace(completion.stopToken(), std::function<void()>([call] {
            if (auto state = call.lock()) { state->cancel(false); }
        }));
        return op;
    }
    return host->rpc().upload(path, filePath, fields);
}

} // namespace nodetool::node_editor
