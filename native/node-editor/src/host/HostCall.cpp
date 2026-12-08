#include "HostCall.h"

#include "EditorHost.h"
#include "RowJson.h"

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
    auto call = daemon->call(method.toStdString(), std::move(wireParams), nodetool::Bytes(std::move(wirePayload)))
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

} // namespace nodetool::node_editor
