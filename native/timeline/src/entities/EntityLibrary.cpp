#include "entities/EntityLibrary.h"
#include "ai/catalog/ModelCatalog.h"
#include "server/GenerationTarget.h"
#include "server/SessionRpc.h"
#include "server/TimelineHostContext.h"
#include "server/TimelineMediaHost.h"
#include "assets/AssetImport.h"

#include <nodetool/app_host/app_host.h>
#include <nodetool/app_host/assets.h>

#include <nodetool/protocol/generated/assets_codecs.h>
#include <nodetool/rows/rows.h>
#include <nodetool/rows/typed.h>

#include <nlohmann/json.hpp>

#include <QFileInfo>
#include <QMimeDatabase>
#include <QQmlEngine>
#include <QRegularExpression>
#include <QJsonDocument>
#include <QJsonArray>
#include <QPointer>
#include <QThread>

#include <chrono>
#include <string>
#include <vector>

namespace {
constexpr auto markerKey = "nodetool_entity";
nt::server::SaveTarget targetFor(const QUrl& server, const QString& token) {
    auto resolved = nt::server::generationTarget({});
    auto target = (resolved && !nt::server::isLocalTarget(*resolved))
        ? std::move(*resolved)
        : nt::server::SaveTarget{};
    if (!server.isEmpty()) {
        // An explicit test server is independent of the open document's write proof.
        if (server != target.server || token != target.token) target = {};
        target.server = server;
        target.token = token;
    }
    return target;
}
QString serverError(const nt::server::RpcResult& result) {
    return result.error.message.isEmpty() ? QStringLiteral("The server did not answer.") : result.error.message;
}
QString hostError(const nodetool::Error& err) {
    return err.message.empty() ? QStringLiteral("The server did not answer.") : QString::fromStdString(err.message);
}
QByteArray bytesToQByteArray(const nodetool::Bytes& bytes) {
    const auto view = bytes.view();
    return QByteArray(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size()));
}
QJsonObject parseObject(const nodetool::Bytes& bytes) {
    const auto doc = QJsonDocument::fromJson(bytesToQByteArray(bytes));
    return doc.isObject() ? doc.object() : QJsonObject{};
}
QJsonObject assetToJsonObject(const nodetool::rows::Asset& asset) {
    const std::string dumped = nodetool::protocol::assets::toJson_AssetResponse(asset).dump();
    return QJsonDocument::fromJson(QByteArray::fromStdString(dumped)).object();
}
std::vector<nodetool::rows::Asset> decodeAssetArray(const nodetool::Bytes& bytes) {
    const auto view = bytes.view();
    if (view.empty()) { return {}; }
    const std::string_view text(reinterpret_cast<const char*>(view.data()), view.size());  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
    const nlohmann::json parsed = nlohmann::json::parse(text, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_array()) { return {}; }
    std::vector<nodetool::rows::Asset> out;
    out.reserve(parsed.size());
    for (const auto& entry : parsed) {
        if (entry.is_object()) {
            out.push_back(nodetool::protocol::assets::fromJson_AssetResponse(entry));
        }
    }
    return out;
}
QString projectFor(const std::shared_ptr<nodetool::rows::Rows>& rows, QString project, const QString& timeline,
                   std::stop_token stop, QString& error) {
    if (project.isEmpty() && !timeline.isEmpty() && rows) {
        const auto result = rows->loadDocument(nodetool::rows::DocumentKind::Timeline, timeline.toStdString(),
                                               nodetool::Priority::Interactive)
                                .wait(stop);
        if (!result) error = hostError(result.error());
        else project = parseObject(result.value()).value("projectId").toString();
    }
    return project.isEmpty() ? QStringLiteral("default") : project;
}
bool validMarker(const QJsonObject& asset) {
    return !nt::ai::catalogEntities(QJsonArray{asset}).isEmpty();
}
QString imageUrl(const std::shared_ptr<nodetool::MediaStore>& media, bool isLocal, const QUrl& server,
                 const nodetool::rows::Asset& asset, std::stop_token stop) {
    QString path = asset.thumb_url ? QString::fromStdString(*asset.thumb_url) : QString{};
    if (path.isEmpty() && asset.get_url) path = QString::fromStdString(*asset.get_url);
    if (!path.isEmpty()) {
        const QUrl parsed(path);
        if (parsed.isValid() && (parsed.scheme() == u"file" || parsed.scheme() == u"http" || parsed.scheme() == u"https")) {
            return parsed.toString();
        }
        return server.isEmpty() ? QString{} : server.resolved(parsed).toString();
    }
    if (isLocal && media && !stop.stop_requested() && !asset.id.empty()) {
        const nodetool::MediaRef ref{nodetool::MediaRef::Kind::Asset, asset.id};
        auto acquired =
            media->acquire(ref, {nodetool::MediaUse::Thumbnail, nodetool::Priority::Background}).wait(stop);
        if (acquired) {
            const auto compat = media->compatibilityPath(acquired.value());
            if (!compat.empty()) {
                return QUrl::fromLocalFile(QString::fromStdString(compat.string())).toString();
            }
        }
    }
    return {};
}
}
EntityLibrary::EntityLibrary(QObject* parent) : EntitySource(parent), m_workStop(std::make_shared<std::stop_source>()) {}
EntityLibrary::~EntityLibrary() {
    if (m_workStop) {
        m_workStop->request_stop();
    }
    if (m_cachedHost) {
        try {
            nt::server::retireTimelineHostAsync(std::move(m_cachedHost));
        } catch (...) {
            qWarning("EntityLibrary: failed to schedule async host retirement");
        }
        m_cachedHost.reset();
    }
}
void EntityLibrary::cancelWork() {
    if (m_workStop) {
        m_workStop->request_stop();
    }
    m_workStop = std::make_shared<std::stop_source>();
}
void EntityLibrary::setHostForTest(std::shared_ptr<nt::server::TimelineHost> host) {
    m_testHost = std::move(host);
    reset();
    reload();
}
std::shared_ptr<nt::server::TimelineHost> EntityLibrary::resolveHost() {
    if (m_testHost) { return m_testHost; }
    const auto target = targetFor(m_server, m_token);
    if (m_server.isEmpty()) {
        if (auto* engine = qmlEngine(this)) {
            if (auto host = nt::server::timelineHost(engine)) {
                if (host->isLocal() || target.server.isEmpty() || nt::server::matchesTarget(*host, target)) {
                    return host;
                }
            }
        }
        if (auto active = nt::server::activeTimelineHost()) {
            if (active->isLocal() || target.server.isEmpty() || nt::server::matchesTarget(*active, target)) {
                return active;
            }
        }
    }
    if (target.server.isEmpty()) { return {}; }
    const QString key = target.server.toString() + u'\n' + target.token + u'\n' + target.expectedInstance;
    if (m_cachedHost && m_cachedHostKey == key) { return m_cachedHost; }
    if (m_cachedHost) {
        nt::server::retireTimelineHostAsync(std::move(m_cachedHost));
        m_cachedHost.reset();
    }
    nt::server::RemoteHostOptions opts;
    opts.baseUrl = target.server;
    opts.token = target.token;
    opts.expectedInstance = target.expectedInstance;
    auto opened = nt::server::TimelineHost::openRemote(std::move(opts));
    if (!opened) { return {}; }
    m_cachedHost = std::move(opened).value();
    m_cachedHostKey = key;
    return m_cachedHost;
}
QString EntityLibrary::removedName() const {
    if (m_removed.isEmpty()) return {};
    const auto name = m_removed.last().marker.value("name").toString();
    return name.isEmpty() ? QStringLiteral("Untitled") : name;
}
void EntityLibrary::clearActionError() {
    if (m_actionError.isEmpty()) return;
    m_actionError.clear();
    emit changed();
}
void EntityLibrary::ensureLoaded() { if (!m_loaded) reload(); }
void EntityLibrary::resetForDocument(bool reloadNow) {
    reset();
    if (reloadNow) {
        reload();
    }
}
bool EntityLibrary::configured() const {
    if (m_testHost || !targetFor(m_server, m_token).server.isEmpty()) { return true; }
    if (auto* engine = qmlEngine(this)) {
        if (nt::server::timelineHost(engine)) { return true; }
    }
    return nt::server::activeTimelineHost() != nullptr;
}
void EntityLibrary::reset() {
    cancelWork();
    ++m_scopeEpoch;
    m_loaded = false;
    ++m_revision;
    ++m_imagesRevision;
    m_loading = m_imagesLoading = false;
    if (!m_entities.isEmpty()) { m_entities.clear(); emit entitiesChanged(); }
    if (!m_images.isEmpty()) { m_images.clear(); emit imagesChanged(); }
    if (!m_imageUrls.isEmpty()) { m_imageUrls.clear(); emit imageUrlsChanged(); }
    m_listedMarkers.clear();
    m_removed.clear();
    m_removing.clear();
    m_saving = false;
    m_uploading = false;
    m_uploadError.clear();
    m_uploadRefreshPending = false;
    m_uploadedIds.clear();
    m_error.clear();
    m_imagesError.clear();
    m_saveError.clear();
    m_actionError.clear();
    emit changed();
}
void EntityLibrary::configure(const QUrl& server, const QString& token) {
    m_server = server;
    m_token = token;
    reset();
    reload();
}
void EntityLibrary::setProjectId(const QString& id) {
    if (m_projectId == id) return;
    m_projectId = id;
    reset();
    reload();
}
void EntityLibrary::reload() { m_loaded = true; load(false); }
void EntityLibrary::loadImages() { load(true); }
void EntityLibrary::load(bool images) {
    const auto revision = images ? ++m_imagesRevision : ++m_revision;
    auto& error = images ? m_imagesError : m_error;
    auto& loading = images ? m_imagesLoading : m_loading;
    error.clear();
    const auto target = targetFor(m_server, m_token);
    auto host = resolveHost();
    loading = host != nullptr;
    if (!loading) error = QStringLiteral("Open a server timeline to use entities.");
    emit changed();
    if (!loading) { if (images) finishUpload(); return; }
    const auto project = m_projectId;
    const auto rowsSvc = host->rows();
    const auto mediaSvc = host->media();
    const auto sessionSvc = host->session();
    const bool isLocal = host->isLocal();
    const QUrl base = host->isRemote() ? host->baseUrl() : target.server;
    const std::stop_token workStop = m_workStop->get_token();
    const QPointer<EntityLibrary> guard(this);
    auto* worker = QThread::create([guard, rowsSvc, mediaSvc, sessionSvc, isLocal, base, target, project, revision,
                                    images, workStop] {
        if (workStop.stop_requested()) { return; }
        QString error;
        const auto scope = projectFor(rowsSvc, project, target.timelineId, workStop, error);
        QVariantList rows;
        QVariantMap urls;
        QHash<QString, QJsonObject> markers;
        if (error.isEmpty() && !workStop.stop_requested()) {
            std::vector<nodetool::rows::Asset> typedAssets;
            QSet<QString> seenAssetIds;
            QString cursor;
            QSet<QString> seenCursors;
            if (sessionSvc) {
                for (;;) {
                    if (workStop.stop_requested()) { break; }
                    QJsonObject query{{"query", ""}, {"page_size", 200}, {"project_id", scope}};
                    if (images) {
                        query.insert("content_type", "image");
                    } else {
                        query.insert("kind", "entity");
                    }
                    if (!cursor.isEmpty()) {
                        query.insert("cursor", cursor);
                    }
                    const auto encoded = QJsonDocument(query).toJson(QJsonDocument::Compact).toStdString();
                    const auto response =
                        sessionSvc->callTrpc("assets.search", encoded, false, nodetool::Priority::Interactive, workStop)
                            .wait(workStop);
                    if (!response) {
                        error = hostError(response.error());
                        break;
                    }
                    auto decoded = nodetool::rows::decodeAssetPage(response.value());
                    if (!decoded) {
                        error = hostError(decoded.error());
                        break;
                    }
                    for (auto& entry : decoded.value().assets) {
                        const auto entryId = QString::fromStdString(entry.id);
                        if (!entryId.isEmpty() && seenAssetIds.contains(entryId)) { continue; }
                        if (!entryId.isEmpty()) { seenAssetIds.insert(entryId); }
                        typedAssets.push_back(std::move(entry));
                    }
                    if (!decoded.value().next.has_value() || decoded.value().next->empty()) {
                        break;
                    }
                    cursor = QString::fromStdString(*decoded.value().next);
                    if (seenCursors.contains(cursor)) {
                        break;
                    }
                    seenCursors.insert(cursor);
                }
            } else if (rowsSvc) {
                for (;;) {
                    if (workStop.stop_requested()) { break; }
                    QJsonObject query{{"project_id", scope}, {"content_type", "image"}};
                    if (!cursor.isEmpty()) {
                        query.insert("cursor", cursor);
                    }
                    nodetool::rows::ListOptions listOpts;
                    listOpts.rawQueryJson = QJsonDocument(query).toJson(QJsonDocument::Compact).toStdString();
                    const auto response =
                        rowsSvc->listPage(nodetool::rows::Kind::Asset, std::move(listOpts),
                                          nodetool::Priority::Interactive)
                            .wait(workStop);
                    if (!response) {
                        error = hostError(response.error());
                        break;
                    }
                    auto decoded = nodetool::rows::decodeAssetPage(response.value());
                    if (!decoded) {
                        error = hostError(decoded.error());
                        break;
                    }
                    for (auto& entry : decoded.value().assets) {
                        const auto entryId = QString::fromStdString(entry.id);
                        if (!entryId.isEmpty() && seenAssetIds.contains(entryId)) { continue; }
                        if (!entryId.isEmpty()) { seenAssetIds.insert(entryId); }
                        typedAssets.push_back(std::move(entry));
                    }
                    if (!response.value().hasMore || response.value().nextCursor.empty()) {
                        break;
                    }
                    cursor = QString::fromStdString(response.value().nextCursor);
                    if (seenCursors.contains(cursor)) {
                        break;
                    }
                    seenCursors.insert(cursor);
                }
            } else {
                error = QStringLiteral("No asset host available.");
            }
            if (error.isEmpty() && !workStop.stop_requested()) {
                QJsonArray assets;
                QSet<QString> seen;
                for (const auto& entry : typedAssets) {
                    const auto id = QString::fromStdString(entry.id);
                    const auto asset = assetToJsonObject(entry);
                    seen.insert(id);
                    urls.insert(id, imageUrl(mediaSvc, isLocal, base, entry, workStop));
                    if (images) {
                        if (std::string_view(entry.content_type).starts_with("image/")) {
                            rows.append(QVariantMap{{"id", id}, {"name", QString::fromStdString(entry.name)},
                                {"url", urls.value(id)}, {"isEntity", validMarker(asset)}});
                        }
                    } else {
                        assets.append(asset);
                        if (validMarker(asset)) markers.insert(id, asset.value("metadata").toObject().value(markerKey).toObject());
                    }
                }
                if (!images) {
                    const auto entities = nt::ai::catalogEntities(assets);
                    std::vector<std::string> missingIds;
                    for (const auto& value : entities) {
                        const auto id = value.toMap().value("referenceAssetId").toString();
                        if (!id.isEmpty() && !seen.contains(id)) {
                            seen.insert(id);
                            urls.insert(id, QString{});
                            missingIds.push_back(id.toStdString());
                        }
                    }
                    if (!missingIds.empty() && rowsSvc && !workStop.stop_requested()) {
                        const auto fetched =
                            rowsSvc->getMany(nodetool::rows::Kind::Asset, missingIds, nodetool::Priority::Default)
                                .wait(workStop);
                        if (fetched) {
                            for (const auto& asset : decodeAssetArray(fetched.value())) {
                                if (!asset.id.empty()) {
                                    urls.insert(QString::fromStdString(asset.id),
                                                imageUrl(mediaSvc, isLocal, base, asset, workStop));
                                }
                            }
                        }
                    }
                    rows = entities;
                }
            }
        }
        if (workStop.stop_requested()) { return; }
        if (!error.isEmpty()) error = (images ? QStringLiteral("Could not load images. ") : QStringLiteral("Could not load entities. ")) + error;
        if (!guard) return;
        QMetaObject::invokeMethod(guard, [guard, revision, images, rows, urls, markers, error] {
            EntityLibrary* lib = guard.data();
            if (!lib || revision != (images ? lib->m_imagesRevision : lib->m_revision)) return;
            if (images) { lib->m_imagesError = error; lib->m_imagesLoading = false; }
            else { lib->m_error = error; lib->m_loading = false; }
            if (error.isEmpty()) {
                if (images) {
                    if (lib->m_images != rows) { lib->m_images = rows; emit lib->imagesChanged(); }
                } else {
                    lib->m_listedMarkers = markers;
                    if (lib->m_entities != rows) { lib->m_entities = rows; emit lib->entitiesChanged(); }
                }
                auto nextUrls = lib->m_imageUrls;
                for (auto it = urls.begin(); it != urls.end(); ++it) nextUrls.insert(it.key(), it.value());
                if (lib->m_imageUrls != nextUrls) { lib->m_imageUrls = nextUrls; emit lib->imageUrlsChanged(); }
            }
            emit lib->changed();
            if (images) lib->finishUpload();
        }, Qt::QueuedConnection);
    });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    worker->start();
}
void EntityLibrary::save(const QVariantMap& draft) {
    if (m_saving) return;
    m_saveError.clear();
    const auto kind = draft.value("kind").toString();
    if (draft.value("name").toString().trimmed().isEmpty() ||
        draft.value("descriptor").toString().trimmed().isEmpty() ||
        draft.value("referenceAssetId").toString().isEmpty() ||
        (kind != "character" && kind != "location" && kind != "style" && kind != "prop")) {
        m_saveError = QStringLiteral("Choose an image, kind, name and descriptor.");
        emit changed();
        return;
    }
    write(draft, Write::Save);
}
void EntityLibrary::remove(const QString& id) {
    if (id.isEmpty() || m_removing.contains(id)) return;
    write({{"id", id}}, Write::Remove);
}
void EntityLibrary::undoRemove() {
    if (m_removed.isEmpty() || m_removing.contains(m_removed.last().id)) return;
    write({{"id", m_removed.last().id}}, Write::Restore);
}
void EntityLibrary::dismissRemoved() {
    if (m_removed.isEmpty()) return;
    m_removed.clear();
    emit changed();
}
void EntityLibrary::write(const QVariantMap& draft, Write mode) {
    const bool removing = mode != Write::Save;
    const auto target = targetFor(m_server, m_token);
    auto& error = removing ? m_actionError : m_saveError;
    error.clear();
    auto host = resolveHost();
    // A local project writes through the host (daemon.md, step S5). No other local path exists.
    const std::shared_ptr<nodetool::app::AppHost> localApp =
        target.server.isEmpty() && host && host->isLocal() && host->appHost()->supports("assets.updateMetadata") &&
                host->appHost()->supports("projects.assignDocument")
            ? host->appHost() : nullptr;
    if (target.server.isEmpty() && !localApp) {
        error = host && host->isLocal() ? QStringLiteral("This project's data service cannot edit entities.")
                                        : QStringLiteral("Open a server timeline to edit entities.");
        emit changed();
        return;
    }
    const bool creating = draft.value("id").toString().isEmpty();
    const auto id = creating ? draft.value("referenceAssetId").toString() : draft.value("id").toString();
    if (removing) m_removing.insert(id);
    else m_saving = true;
    emit changed();
    const auto project = m_projectId;
    const auto restoring = mode == Write::Restore ? m_removed.last().marker : QJsonObject{};
    const auto epoch = m_scopeEpoch;
    const bool hasBaseline = mode == Write::Save && !creating && m_listedMarkers.contains(id);
    const auto baseline = m_listedMarkers.value(id);
    const auto rowsSvc = host ? host->rows() : nullptr;
    const auto sessionSvc = host ? host->session() : nullptr;
    const std::stop_token workStop = m_workStop->get_token();
    const QPointer<EntityLibrary> guard(this);
    auto* worker = QThread::create([guard, rowsSvc, sessionSvc, localApp, target, project, draft, id, creating, removing, mode,
                                    restoring, epoch, hasBaseline, baseline, workStop] {
        nt::server::SessionRpcClient client(target.server, target.token, target.expectedInstance, sessionSvc);
        QString error;
        QVariantMap entity;
        const auto scope = creating ? projectFor(rowsSvc, project, target.timelineId, workStop, error) : QString{};
        const auto prefix = mode == Write::Remove ? QStringLiteral("Could not remove this entity. ") :
            mode == Write::Restore ? QStringLiteral("Could not restore this entity. ") : QStringLiteral("Could not save this entity. ");
        if (!error.isEmpty()) error = prefix + error;
        bool stale = false;
        QJsonObject writtenMarker;
        QJsonValue firstMarker;
        QJsonObject removedMarker;
        // One step of the write, on the server or through the local host.
        struct Step { bool ok = false; bool conflict = false; QJsonObject data; QString error; };
        const auto readAsset = [&]() -> Step {
            if (!localApp) {
                const auto fresh = client.getAsset(id);
                return fresh.ok() ? Step{true, false, fresh.data.toObject(), {}} : Step{false, false, {}, serverError(fresh)};
            }
            const auto row = rowsSvc->get(nodetool::rows::Kind::Asset, id.toStdString(), nodetool::Priority::Interactive).wait(workStop);
            return row ? Step{true, false, parseObject(row.value()), {}} : Step{false, false, {}, hostError(row.error())};
        };
        const auto updateMetadata = [&](const QJsonValue& expected, const QJsonObject& next, bool clearMarker = false) -> Step {
            if (!localApp) {
                const auto updated = client.mutate("assets.update", {{"id", id}, {"expected_metadata", expected}, {"metadata", next}});
                if (updated.ok()) return {true, false, updated.data.toObject(), {}};
                return {false, updated.error.code == "CONFLICT" || updated.error.apiCode == "ALREADY_EXISTS", {}, serverError(updated)};
            }
            const auto assets = localApp->assets();
            if (!assets) return {false, false, {}, QStringLiteral("No asset host available.")};
            const std::string before = expected.isNull() ? "null" :
                QJsonDocument(expected.toObject()).toJson(QJsonDocument::Compact).toStdString();
            auto op = clearMarker ? assets->removeEntityMarker(id.toStdString(), before) :
                assets->updateMetadata(id.toStdString(), before,
                    QJsonDocument(next).toJson(QJsonDocument::Compact).toStdString());
            const auto updated = std::move(op).wait(workStop);
            if (updated) return {true, false, QJsonDocument::fromJson(QByteArray::fromStdString(updated.value())).object(), {}};
            if (updated.error().code == nodetool::Errc::Conflict) return {false, true, {}, hostError(updated.error())};
            if (updated.error().code == nodetool::Errc::Offline && updated.error().subject == "outcome_unknown") {
                // The connection was lost after the request left. The row tells
                // whether it was applied: metadata equal to what was sent.
                auto row = readAsset();
                if (row.ok && row.data.value("metadata").toObject() == next) return row;
                if (row.ok) return {false, false, {}, QStringLiteral("The connection was lost before the change was saved. Try again.")};
                return row;
            }
            return {false, false, {}, hostError(updated.error())};
        };
        const auto assignProject = [&](const QString& projectId) -> Step {
            if (!localApp) {
                const auto filed = client.mutate("projects.assignDocument", {{"projectId", projectId}, {"type", "entity"}, {"ref", id}});
                return filed.ok() ? Step{true, false, {}, {}} : Step{false, false, {}, serverError(filed)};
            }
            const QJsonObject params{{"projectId", projectId}, {"type", "entity"}, {"ref", id}};
            const auto filed =
                localApp->call("projects.assignDocument", QJsonDocument(params).toJson(QJsonDocument::Compact).toStdString()).wait(workStop);
            return filed ? Step{true, false, {}, {}} : Step{false, false, {}, hostError(filed.error())};
        };
        for (int attempt = 0; attempt < 3 && error.isEmpty(); ++attempt) {
            const auto fresh = readAsset();
            if (!fresh.ok) { error = prefix + fresh.error; break; }
            const auto asset = fresh.data;
            const auto previous = asset.value("metadata").isObject() ? asset.value("metadata") : QJsonValue(QJsonValue::Null);
            auto metadata = previous.toObject();
            const auto marker = metadata.value(markerKey);
            if (attempt == 0) firstMarker = hasBaseline ? QJsonValue(baseline) : marker;
            if (marker != firstMarker) { stale = true; error = QStringLiteral("This entity changed elsewhere. Reload it and try again."); break; }
            if (!removing && creating && validMarker(asset)) { error = QStringLiteral("That image is already used by another entity."); break; }
            if (!removing && !creating && !validMarker(asset)) { error = QStringLiteral("This entity was removed. Reload and try again."); break; }
            if (mode == Write::Restore && validMarker(asset)) { error = QStringLiteral("This image is already an entity again."); break; }
            if (mode == Write::Remove) { removedMarker = marker.toObject(); metadata.remove(markerKey); }
            else if (mode == Write::Restore) metadata.insert(markerKey, restoring);
            else {
                auto next = marker.toObject();
                for (const auto& key : {"kind", "name", "descriptor"}) next.insert(key, draft.value(key).toString().trimmed());
                QJsonArray tags;
                QSet<QString> seen;
                for (const auto& tag : draft.value("tags").toStringList()) {
                    const auto trimmed = tag.trimmed();
                    if (!trimmed.isEmpty() && !seen.contains(trimmed)) { seen.insert(trimmed); tags.append(trimmed); }
                }
                next.insert("tags", tags);
                const auto voice = draft.value("voiceId").toString().trimmed();
                next.insert("voice_id", draft.value("kind") == "character" && !voice.isEmpty() ? QJsonValue(voice) : QJsonValue(QJsonValue::Null));
                const auto reference = draft.value("referenceAssetId").toString();
                if (reference != id) next.insert("reference_asset_id", reference);
                else next.remove("reference_asset_id");
                metadata.insert(markerKey, next);
            }
            const auto updated = updateMetadata(previous, metadata, mode == Write::Remove);
            if (!updated.ok) {
                if (updated.conflict) {
                    if (attempt == 2) error = QStringLiteral("Asset metadata changed repeatedly. Reload and try again.");
                    continue;
                }
                error = prefix + updated.error;
                break;
            }
            auto updatedAsset = updated.data;
            auto currentProject = updatedAsset.value("project_id").toString();
            if (currentProject.isEmpty()) currentProject = QStringLiteral("default");
            if (creating && !removing && scope != currentProject) {
                const auto filed = assignProject(scope);
                if (!filed.ok) {
                    (void)updateMetadata(metadata, previous.toObject());
                    error = prefix + filed.error;
                    break;
                }
            }
            writtenMarker = metadata.value(markerKey).toObject();
            updatedAsset.insert("id", id);
            updatedAsset.insert("metadata", metadata);
            const auto rows = nt::ai::catalogEntities(QJsonArray{updatedAsset});
            if (!rows.isEmpty()) entity = rows.first().toMap();
            break;
        }
        if (!guard) return;
        QMetaObject::invokeMethod(guard, [guard, id, mode, removing, entity, removedMarker, writtenMarker, error, epoch, stale] {
            if (!guard || epoch != guard->m_scopeEpoch) return;
            if (removing) { guard->m_removing.remove(id); guard->m_actionError = error; }
            else { guard->m_saving = false; guard->m_saveError = error; }
            if (error.isEmpty() && mode == Write::Remove) guard->m_removed.append({id, removedMarker});
            if (error.isEmpty() && mode == Write::Restore) {
                for (auto i = guard->m_removed.size(); i-- > 0;) {
                    if (guard->m_removed[i].id == id) { guard->m_removed.removeAt(i); break; }
                }
            }
            if (error.isEmpty() && mode == Write::Save) guard->m_listedMarkers.insert(id, writtenMarker);
            emit guard->changed();
            if (stale) guard->reload();
            if (error.isEmpty()) {
                if (mode == Write::Remove) emit guard->removed(id);
                else if (mode == Write::Save) emit guard->saved(entity);
                guard->reload();
            }
        }, Qt::QueuedConnection);
    });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    worker->start();
}

void EntityLibrary::finishUpload() {
    if (!m_uploadRefreshPending) return;
    const auto ids = m_uploadedIds;
    m_uploadedIds.clear(); m_uploadRefreshPending = false; m_uploading = false;
    emit changed();
    emit imagesUploaded(ids);
}
void EntityLibrary::uploadImages(const QList<QUrl>& files) {
    if (m_uploading) return;
    m_uploadError.clear();
    const auto target = targetFor(m_server, m_token);
    auto host = resolveHost();
    const auto rowsSvc = host ? host->rows() : nullptr;
    const auto assetsSvc = host ? host->assets() : nullptr;
    if ((!assetsSvc || !assetsSvc->supports(nodetool::app::AssetWrite::Import)) && target.server.isEmpty()) {
        m_uploadError = "Open a project or connect to a server to upload images.";
        emit changed();
        return;
    }
    m_uploading = true;
    emit changed();
    const auto epoch = m_scopeEpoch;
    const auto project = m_projectId;
    const std::stop_token workStop = m_workStop->get_token();
    const QPointer<EntityLibrary> guard(this);
    auto* worker = QThread::create([guard, rowsSvc, assetsSvc, target, project, epoch, files, workStop] {
        auto sink = assetsSvc;
        if (!sink && !target.server.isEmpty()) {
            sink = nt::assets::serverAssets(target.server, target.token, target.expectedInstance);
        }
        QString scopeError;
        const auto scope = projectFor(rowsSvc, project, target.timelineId, workStop, scopeError);
        QStringList ids, errors;
        for (const auto& url : files) {
            const auto file = url.toLocalFile();
            const auto name = url.fileName();
            if (!url.isLocalFile() || !QMimeDatabase().mimeTypeForFile(file, QMimeDatabase::MatchContent).name().startsWith("image/")) {
                errors.append(QStringLiteral("“%1” is not an image.").arg(name));
                continue;
            }
            auto error = scopeError;
            if (error.isEmpty() && !sink) {
                error = QStringLiteral("No asset host available.");
            }
            if (error.isEmpty()) {
                const auto result = nt::assets::importFile(*sink, file, {{"project_id", scope}}, workStop);
                if (result.ok()) { ids.append(result.asset.value("id").toString()); continue; }
                error = result.error;
                // Strip any trailing diagnostic code suffix from server error messages.
                const auto http = QRegularExpression(QStringLiteral("^upload: HTTP [0-9]+: ([\\s\\S]*) \\([A-Z_]+\\)$")).match(error);
                if (http.hasMatch()) {
                    const auto body = QJsonDocument::fromJson(http.captured(1).toUtf8()).object();
                    error = body.value("detail").toString();
                    if (error.isEmpty()) error = body.value("message").toString();
                    if (error.isEmpty()) error = body.value("error").toObject().value("message").toString();
                    if (error.isEmpty()) error = QStringLiteral("The server could not upload this image.");
                }
                error.remove(QRegularExpression(QStringLiteral(" \\([A-Z][A-Z0-9_]*\\)$")));
            }
            errors.append(QStringLiteral("Could not upload “%1”. %2").arg(name, error));
        }
        if (!guard) return;
        QMetaObject::invokeMethod(guard, [guard, epoch, ids, errors] {
            if (!guard || guard->m_scopeEpoch != epoch) return;
            guard->m_uploadError = errors.join('\n');
            emit guard->changed();
            guard->m_uploadedIds = ids;
            guard->m_uploadRefreshPending = true;
            guard->loadImages();
        }, Qt::QueuedConnection);
    });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    worker->start();
}
void EntityLibrary::resolveImages(const QStringList& ids) {
    QStringList wanted;
    for (const auto& id : ids) {
        if (!id.isEmpty() && !m_imageUrls.contains(id) && !wanted.contains(id)) wanted.append(id);
    }
    const auto target = targetFor(m_server, m_token);
    auto host = resolveHost();
    const auto rowsSvc = host ? host->rows() : nullptr;
    if (wanted.isEmpty() || !host || !rowsSvc) return;
    const auto mediaSvc = host->media();
    const bool isLocal = host->isLocal();
    const QUrl base = host->isRemote() ? host->baseUrl() : target.server;
    const std::stop_token workStop = m_workStop->get_token();
    const auto epoch = m_scopeEpoch;
    const QPointer<EntityLibrary> guard(this);
    auto* worker = QThread::create([guard, rowsSvc, mediaSvc, isLocal, base, epoch, wanted, workStop] {
        if (workStop.stop_requested()) { return; }
        std::vector<std::string> wantedIds;
        wantedIds.reserve(static_cast<std::size_t>(wanted.size()));
        for (const auto& id : wanted) wantedIds.push_back(id.toStdString());
        QVariantMap urls;
        const auto fetched =
            rowsSvc->getMany(nodetool::rows::Kind::Asset, wantedIds, nodetool::Priority::Default).wait(workStop);
        if (fetched && !workStop.stop_requested()) {
            for (const auto& asset : decodeAssetArray(fetched.value())) {
                if (!asset.id.empty()) {
                    urls.insert(QString::fromStdString(asset.id),
                                imageUrl(mediaSvc, isLocal, base, asset, workStop));
                }
            }
        }
        if (workStop.stop_requested() || !guard) return;
        QMetaObject::invokeMethod(guard, [guard, epoch, urls] {
            if (!guard || guard->m_scopeEpoch != epoch) return;
            bool changed = false;
            for (auto it = urls.begin(); it != urls.end(); ++it) {
                if (guard->m_imageUrls.value(it.key()) == it.value() && guard->m_imageUrls.contains(it.key())) continue;
                guard->m_imageUrls.insert(it.key(), it.value());
                changed = true;
            }
            if (changed) emit guard->imageUrlsChanged();
        }, Qt::QueuedConnection);
    });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    worker->start();
}
