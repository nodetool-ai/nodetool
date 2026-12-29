#include "server/GenerationTarget.h"

#include "qt-json/DocumentJson.h"
#include "assets/AssetDuration.h"
#include "assets/AssetImport.h"
#include "server/ServerSource.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/documents/documents.h>
#include <nodetool/rows/rows.h>

#include <QDir>
#include <QJsonDocument>
#include <QUuid>

#include <cstddef>
#include <cstring>
#include <span>
#include <utility>
#include <vector>

namespace nt::server {
namespace {

QJsonObject parseObject(const nodetool::Bytes& bytes) {
    const auto view = bytes.view();
    return QJsonDocument::fromJson(
               QByteArray(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size())))
        .object();
}

RpcResult unsupported() {
    return detail::rpcFailure(QStringLiteral("UNSUPPORTED"), QStringLiteral("This needs a NodeTool server."));
}

std::optional<nodetool::documents::DocumentKind> documentKindOf(const QString& procedure) {
    if (procedure.startsWith(u"scripts.")) return nodetool::documents::DocumentKind::Script;
    if (procedure.startsWith(u"storyboards.")) return nodetool::documents::DocumentKind::Storyboard;
    return std::nullopt;
}

}  // namespace

std::optional<SaveTarget> generationTarget(const QString& documentId) {
    const auto host = activeTimelineHost();
    if (!host || !host->isLocal()) {
        auto target = serverSaveTarget();
        if (host && target && matchesTarget(*host, *target)) { target->host = host; }
        return target;
    }
    SaveTarget target;
    target.timelineId = documentId;
    target.backupDir = QDir(timelineCacheDirectory()).filePath(localAutosaveSubdir(*host) + QStringLiteral("/timelines"));
    target.host = host;
    return target;
}

std::optional<SaveTarget> remoteGenerationTarget() {
    auto target = generationTarget();
    return target && !isLocalTarget(*target) ? target : std::nullopt;
}

bool isLocalTarget(const SaveTarget& target) { return target.host && target.host->isLocal(); }

QString localGenerationRefusal(const SaveTarget& target) {
    if (!isLocalTarget(target) || target.host->appHost()->usesDaemon()) return {};
    return QStringLiteral("This feature needs the NodeTool daemon in a local project. Unset NODETOOL_DAEMON=0 "
                          "and open the project again.");
}

TargetClient::TargetClient(const SaveTarget& target, int timeoutMs) {
    if (isLocalTarget(target)) {
        m_host = target.host;
    } else {
        m_server = std::make_unique<SessionRpcClient>(target.server, target.token, target.expectedInstance,
                                                      target.host ? target.host->session() : nullptr, timeoutMs);
    }
}

TargetClient::~TargetClient() = default;

std::shared_ptr<nodetool::MediaStore> TargetClient::media() const { return m_host ? m_host->media() : nullptr; }

void TargetClient::setExpectedInstance(const QString& instance) {
    if (m_server) m_server->setExpectedInstance(instance);
}

RpcResult TargetClient::getAsset(const QString& id) {
    return query(QStringLiteral("assets.get"), {{QStringLiteral("id"), id}});
}

std::vector<RpcResult> TargetClient::queryAll(const std::vector<std::pair<QString, QJsonObject>>& calls) {
    if (m_server) { return m_server->queryAll(calls); }
    std::vector<RpcResult> results;
    results.reserve(calls.size());
    for (const auto& [procedure, input] : calls) { results.push_back(query(procedure, input)); }
    return results;
}

RpcResult TargetClient::upload(const QJsonObject& fields, const QString& path, const QString& contentType) {
    if (m_server) { return m_server->upload(fields, path, contentType); }
    const auto assets = m_host->assets();
    if (!assets) { return unsupported(); }
    auto metadata = fields;
    metadata.insert("content_type", contentType);
    const auto result = nt::assets::importFile(*assets, path, metadata);
    if (!result.ok()) { return detail::rpcFailure(QStringLiteral("IMPORT_FAILED"), result.error); }
    return RpcResult{result.asset, {}};
}

RpcResult TargetClient::query(const QString& procedure, const QJsonObject& input, std::stop_token stop) {
    if (m_server) { return m_server->query(procedure, input, stop); }
    using nodetool::rows::Kind;
    const auto rows = m_host->rows();
    if (rows && (procedure == u"jobs.get" || procedure == u"timeline.get" || procedure == u"assets.get")) {
        const auto kind = procedure == u"jobs.get" ? Kind::Job : procedure == u"timeline.get" ? Kind::Timeline : Kind::Asset;
        auto result = rows->get(kind, input.value("id").toString().toStdString(), nodetool::Priority::Interactive).wait(stop);
        if (!result) { return detail::rpcFromError(result.error()); }
        return RpcResult{parseObject(result.value()), {}};
    }
    if (procedure == u"assets.search") {
        const auto assets = m_host->assets();
        if (!assets) { return unsupported(); }
        auto params = input;
        const auto term = params.take("query").toString();
        if (params.value("kind") == "entity") {
            params.remove("kind");
            params.insert("content_type", "image");
        }
        nodetool::rows::ListOptions options;
        options.rawQueryJson = QJsonDocument(params).toJson(QJsonDocument::Compact).toStdString();
        auto page = assets->search(term.toStdString(), std::move(options), nodetool::Priority::Interactive).wait(stop);
        if (!page) { return detail::rpcFromError(page.error()); }
        auto result = parseObject(page.value().body);
        if (!result.value("assets").isArray()) {
            return detail::rpcFailure(QStringLiteral("INVALID_JSON"), QStringLiteral("Invalid asset search page."));
        }
        // assets.search uses next_cursor while the underlying asset list uses next.
        result.insert("next_cursor", QString::fromStdString(page.value().nextCursor));
        return RpcResult{result, {}};
    }
    if (rows && (procedure == u"assets.list" || procedure == u"jobs.list" ||
                 procedure == u"threads.list" || procedure == u"messages.list")) {
        const auto kind = procedure == u"jobs.list" ? Kind::Job : procedure == u"threads.list" ? Kind::Thread :
                          procedure == u"messages.list" ? Kind::Message : Kind::Asset;
        auto result = rows->list(kind, QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(),
                                 nodetool::Priority::Interactive).wait(stop);
        if (!result) { return detail::rpcFromError(result.error()); }
        return RpcResult{parseObject(result.value()), {}};
    }
    if (procedure == u"scripts.get" || procedure == u"storyboards.get") return loadDocument(procedure, input);
    if (procedure == u"scripts.list" || procedure == u"storyboards.list") {
        if (!rows) { return unsupported(); }
        const auto kind = procedure == u"scripts.list" ? Kind::Script : Kind::Storyboard;
        const auto query = QJsonDocument(input).toJson(QJsonDocument::Compact);
        auto result = rows->list(kind, query.toStdString(), nodetool::Priority::Interactive).wait(stop);
        if (!result) { return detail::rpcFromError(result.error()); }
        const auto bytes = result.value().view();
        const auto decoded = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char*>(bytes.data()),
                                                               static_cast<qsizetype>(bytes.size())));
        return RpcResult{decoded.array(), {}};
    }
    return unsupported();
}

RpcResult TargetClient::mutate(const QString& procedure, const QJsonObject& input, std::uint64_t draftGeneration,
                               const QByteArray& documentJson) {
    if (procedure == u"scripts.update" || procedure == u"storyboards.update") {
        return saveDocument(procedure, input, draftGeneration, documentJson);
    }
    if (procedure == u"scripts.create") {
        const auto body = nt::qtjson::exactJson(input);
        if (body.isEmpty()) { return detail::rpcFailure("INVALID_JSON", "Could not encode the script."); }
        if (m_server) { return m_server->mutateJson(procedure, body); }
        const auto documents = m_host->documents();
        if (!documents) { return unsupported(); }
        const auto owner = std::make_shared<const QByteArray>(body);
        const auto view = std::as_bytes(std::span(owner->constData(), static_cast<std::size_t>(owner->size())));
        auto created = documents->create(nodetool::documents::DocumentKind::Script,
                                         nodetool::Bytes::adopt(owner, view)).wait();
        if (!created) { return detail::rpcFromError(created.error()); }
        const auto& envelope = created.value();
        const auto raw = envelope.body.view();
        const QByteArrayView bytes(reinterpret_cast<const char*>(raw.data()), static_cast<qsizetype>(raw.size()));
        auto script = parseObject(envelope.body);
        if (!script.value("document").isObject()) { return detail::rpcFailure("INVALID_JSON", "Missing script data."); }
        script.insert("id", QString::fromStdString(envelope.id));
        script.insert("updatedAt", QString::fromStdString(envelope.revision.updatedAt));
        return detail::documentResult(script, bytes, {"document"});
    }
    if (m_server) return m_server->mutate(procedure, input);
    if (procedure == u"assets.update") {
        const auto id = input.value("id").toString();
        const auto expected = input.value("expected_metadata");
        const auto metadata = input.value("metadata");
        if (input.size() != 3 || id.isEmpty() || (!expected.isObject() && !expected.isNull()) || !metadata.isObject()) {
            return detail::rpcFailure("BAD_REQUEST", "Updating an asset requires its ID, original metadata and new metadata.");
        }
        const auto assets = m_host->assets();
        if (!assets || !assets->supports(nodetool::app::AssetWrite::Metadata)) { return unsupported(); }
        auto updated = assets->updateMetadata(id.toStdString(), nt::qtjson::exactJson(expected).toStdString(),
                                              nt::qtjson::exactJson(metadata).toStdString()).wait();
        if (!updated) { return detail::rpcFromError(updated.error()); }
        const auto asset = QJsonDocument::fromJson(QByteArray::fromStdString(updated.value())).object();
        if (asset.value("id").toString() != id) {
            return detail::rpcFailure("INVALID_JSON", "The updated asset does not match the request.");
        }
        return RpcResult{asset, {}};
    }
    if (procedure == u"assets.delete") {
        const auto assets = m_host->assets();
        if (!assets) { return unsupported(); }
        auto result = assets->remove(input.value("id").toString().toStdString()).wait();
        if (!result) { return detail::rpcFromError(result.error()); }
        return RpcResult{QJsonObject{}, {}};
    }
    return unsupported();
}

RpcResult TargetClient::loadDocument(const QString& procedure, const QJsonObject& input) {
    const auto kind = documentKindOf(procedure);
    const auto documents = m_host->documents();
    if (!kind || !documents) return unsupported();
    const QString id = input.value(QStringLiteral("id")).toString();
    auto loaded = documents->load(*kind, id.toStdString(), nodetool::Priority::Interactive).wait();
    if (!loaded) return detail::rpcFromError(loaded.error());
    QJsonObject body = parseObject(loaded.value().body);
    // The server's answer carries both. The local body may leave them to the envelope.
    if (!body.contains(QStringLiteral("id"))) body.insert(QStringLiteral("id"), id);
    if (!body.contains(QStringLiteral("updatedAt"))) {
        body.insert(QStringLiteral("updatedAt"), QString::fromStdString(loaded.value().revision.updatedAt));
    }
    const auto view = loaded.value().body.view();
    const QByteArrayView bytes(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size()));
    if (!body.value(u"document").isObject()) { return detail::rpcFailure("INVALID_JSON", "Missing document data."); }
    return detail::documentResult(body, bytes, {"document"});
}

// `input` is the server's update input: {id, baseUpdatedAt, document}. The
// save goes against the revision just loaded, and only when that revision is
// the one the caller read, so a newer save is never overwritten.
RpcResult TargetClient::saveDocument(const QString& procedure, const QJsonObject& input, std::uint64_t draftGeneration,
                                     const QByteArray& documentJson) {
    if (m_server) {
        // Background shot updates have a revision and a projection, but no
        // workspace. Recover the writer's order from that same revision.
        QByteArray document = documentJson;
        if (document.isEmpty() && input.contains("document")) {
            const auto loaded = m_server->query(procedure.section(u'.', 0, 0) + ".get", {{"id", input.value("id")}});
            if (!loaded.ok()) { return loaded; }
            if (loaded.data.toObject().value("updatedAt") != input.value("baseUpdatedAt")) {
                return detail::rpcFailure("CONFLICT", "The document changed. Reload it and try again.");
            }
            document = nt::qtjson::exactJson(input.value("document"), loaded.documentJson);
            if (document.isEmpty()) { return detail::rpcFailure("INVALID_JSON", "Could not encode the document."); }
        }
        const auto body = document.isEmpty() ? nt::qtjson::exactJson(input) : nt::qtjson::withDocument(input, document);
        return m_server->mutateJson(procedure, body);
    }
    const auto kind = documentKindOf(procedure);
    const auto documents = m_host->documents();
    if (!kind || !documents) return unsupported();
    const QString id = input.value(QStringLiteral("id")).toString();
    auto current = documents->load(*kind, id.toStdString(), nodetool::Priority::Interactive).wait();
    if (!current) return detail::rpcFromError(current.error());
    const QString base = input.value(QStringLiteral("baseUpdatedAt")).toString();
    const QJsonObject currentBody = parseObject(current.value().body);
    const QString revision = QString::fromStdString(current.value().revision.updatedAt);
    if (base != revision && base != currentBody.value(QStringLiteral("updatedAt")).toString()) {
        return detail::rpcFailure(QStringLiteral("CONFLICT"), QStringLiteral("The document changed. Reload it and try again."));
    }
    nodetool::documents::SaveRequest request;
    request.kind = *kind;
    request.id = id.toStdString();
    request.mutationId = QUuid::createUuid().toString(QUuid::Id128).toStdString();
    request.base = current.value().revision;
    request.draftConnectionGeneration = draftGeneration;
    QJsonObject fields;
    for (const auto& field : {QStringLiteral("document"), QStringLiteral("name"), QStringLiteral("timelineId")}) {
        if (input.contains(field)) { fields.insert(field, input.value(field)); }
    }
    const auto view = current.value().body.view();
    const QByteArrayView original(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size()));
    const auto body = documentJson.isEmpty() ? nt::qtjson::exactJson(fields, original)
                                             : nt::qtjson::withDocument(fields, documentJson);
    if (body.isEmpty()) { return detail::rpcFailure("INVALID_JSON", "Could not encode the document."); }
    std::vector<std::byte> bytes(static_cast<std::size_t>(body.size()));
    std::memcpy(bytes.data(), body.constData(), bytes.size());
    request.body = nodetool::Bytes(std::move(bytes));
    auto saved = documents->save(std::move(request)).wait();
    if (!saved) return detail::rpcFromError(saved.error());
    return loadDocument(procedure.section(u'.', 0, 0) + QStringLiteral(".get"), {{QStringLiteral("id"), id}});
}

nt::Clip resolveTargetMedia(TargetClient& client, const QJsonObject& asset, const QJsonObject& clip,
                            nt::assets::MediaProtection& protection, quint64 generation) {
    if (auto* server = client.server()) return nt::assets::resolveDroppedMedia(*server, asset, clip, protection, generation);
    const auto media = client.media();
    if (!media) return {};
    auto resolved = nt::assets::resolveDroppedMedia(*media, asset, clip, protection.cachePath());
    // The leases hold the store, so retiring the host never cancels them.
    nt::assets::bindClipLeasesToStore(resolved, media);
    protection.pinLease(resolved.media.picture, generation);
    protection.pinLease(resolved.media.audio, generation);
    protection.pinLease(resolved.media.original, generation);
    return resolved;
}

QJsonObject withProbedTargetDuration(TargetClient& client, QJsonObject asset) {
    if (auto* server = client.server()) return nt::assets::withProbedVideoDuration(*server, std::move(asset));
    const auto media = client.media();
    return media ? nt::assets::withProbedVideoDuration(*media, std::move(asset)) : asset;
}

}  // namespace nt::server
