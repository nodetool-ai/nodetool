#include "server/GenerationTarget.h"

#include "assets/AssetDuration.h"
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
    if (!host || !host->isLocal()) return serverSaveTarget();
    SaveTarget target;
    target.timelineId = documentId;
    target.backupDir = QDir(timelineCacheDirectory()).filePath(localAutosaveSubdir(*host) + QStringLiteral("/timelines"));
    target.host = host;
    return target;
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
        m_server = std::make_unique<SessionRpcClient>(target.server, target.token, timeoutMs);
    }
}

TargetClient::~TargetClient() = default;

std::shared_ptr<nodetool::MediaStore> TargetClient::media() const { return m_host ? m_host->media() : nullptr; }

void TargetClient::setExpectedInstance(const QString& instance) {
    if (m_server) m_server->setExpectedInstance(instance);
}

RpcResult TargetClient::getAsset(const QString& id) {
    if (m_server) return m_server->getAsset(id);
    const auto rows = m_host->rows();
    if (!rows) return detail::rpcFailure(QStringLiteral("UNSUPPORTED"), QStringLiteral("The local project has no rows."));
    auto row = rows->get(nodetool::rows::Kind::Asset, id.toStdString(), nodetool::Priority::Interactive).wait();
    if (!row) return detail::rpcFromError(row.error());
    return RpcResult{parseObject(row.value()), {}};
}

RpcResult TargetClient::query(const QString& procedure, const QJsonObject& input) {
    if (m_server) return m_server->query(procedure, input);
    if (procedure == u"assets.get") return getAsset(input.value(QStringLiteral("id")).toString());
    if (procedure == u"scripts.get" || procedure == u"storyboards.get") return loadDocument(procedure, input);
    if (procedure == u"scripts.list" || procedure == u"storyboards.list") {
        const auto rows = m_host->rows();
        if (!rows) { return unsupported(); }
        const auto kind = procedure == u"scripts.list" ? nodetool::rows::Kind::Script : nodetool::rows::Kind::Storyboard;
        const auto query = QJsonDocument(input).toJson(QJsonDocument::Compact);
        auto result = rows->list(kind, query.toStdString(), nodetool::Priority::Interactive).wait();
        if (!result) { return detail::rpcFromError(result.error()); }
        const auto bytes = result.value().view();
        const auto decoded = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char*>(bytes.data()),
                                                               static_cast<qsizetype>(bytes.size())));
        return RpcResult{decoded.array(), {}};
    }
    return unsupported();
}

RpcResult TargetClient::mutate(const QString& procedure, const QJsonObject& input, std::uint64_t draftGeneration) {
    if (m_server) return m_server->mutate(procedure, input);
    if (procedure == u"scripts.update" || procedure == u"storyboards.update") return saveDocument(procedure, input, draftGeneration);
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
    return RpcResult{body, {}};
}

// `input` is the server's update input: {id, baseUpdatedAt, document}. The
// save goes against the revision just loaded, and only when that revision is
// the one the caller read, so a newer save is never overwritten.
RpcResult TargetClient::saveDocument(const QString& procedure, const QJsonObject& input, std::uint64_t draftGeneration) {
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
    const QByteArray body = QJsonDocument(fields).toJson(QJsonDocument::Compact);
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
