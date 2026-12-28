#include "aiassist/ProductionReview.h"
#include "aiassist/ShotPlacement.h"
#include "aiassist/AssistDocument.h"
#include "aiassist/StoryEdits.h"
#include "aiassist/ShotPlan.h"
#include "app/EditRegistry.h"
#include "server/GenerationTarget.h"
#include "server/ServerSource.h"
#include <QCryptographicHash>
#include <QDir>
#include <QFileInfo>
#include <QJsonDocument>
#include <cmath>
namespace {
const bool registered = nt::app::registerEdit("storyboard.placeShot", nt::aiassist::typed::placeShot);
QJsonObject reviewInput(const QJsonObject& board, const QString& shotId, const QString& kind, const QJsonObject& model,
                        const QJsonArray& entities, const QJsonObject& script) {
    return {{"board", board}, {"shotId", shotId}, {"kind", kind}, {"model", model}, {"entities", entities}, {"script", script}};
}
}
ProductionReview::ProductionReview(const nt::server::AssetCacheRoot& cache, QObject* parent) : ProductionReview(parent) {
    setCacheRoot(cache);
}

ProductionReview::ProductionReview(QObject* parent) : TimelineMediaConsumer(parent) {}
ProductionReview::~ProductionReview() { if (m_worker) { m_worker->requestInterruption(); m_worker->wait(); } }
void ProductionReview::setTimeline(TimelineModel* model) {
    if (model == m_timeline) { return; }
    if (m_timeline) { disconnect(m_timeline, nullptr, this, nullptr); }
    ++m_serial; m_timeline = model; m_summary = {}; m_token.clear(); m_inputToken.clear(); m_approvedToken.clear(); m_error.clear();
    if (model) {
        connect(model, &TimelineModel::documentReplaced, this, [this] { ++m_serial; m_summary = {}; m_token.clear(); m_inputToken.clear(); m_approvedToken.clear(); resetProtection(); emit changed(); });
        connect(model, &TimelineModel::changed, this, [this] { if (!m_approvedToken.isEmpty()) { m_approvedToken.clear(); emit changed(); } });
    }
    resetProtection(); emit changed();
}
void ProductionReview::resetProtection() {
    QSet<QString> paths;
    if (m_timeline) { for (const auto& clip : m_timeline->timeline().clips) { if (!clip.mediaPath.empty()) { paths.insert(QString::fromStdString(clip.mediaPath)); } if (!clip.audioPath.empty()) { paths.insert(QString::fromStdString(clip.audioPath)); } } }
    mediaProtection()->reset(paths);
}
QString ProductionReview::fingerprint(const QJsonObject& value) {
    return QString::fromLatin1(QCryptographicHash::hash(QJsonDocument(value).toJson(QJsonDocument::Compact), QCryptographicHash::Sha256).toHex());
}
QJsonObject ProductionReview::shotSummary(const QJsonObject& board, const QString& shotId, const QString& kind,
                                         const QJsonObject& model, const QJsonArray& entities, const QJsonObject& script, QString& error) {
    std::optional<double> linkedDuration;
    if (kind == "video" && !script.isEmpty()) {
        const auto shots = board.value("document").toObject().value("shots").toArray();
        QStringList ids; for (const auto& value : shots) { ids.append(value.toObject().value("id").toString()); }
        if (const auto resolved = nt::aiassist::resolveId(shotId, ids)) {
            for (const auto& value : shots) { const auto shot = value.toObject(); if (shot.value("id").toString() == *resolved) { linkedDuration = nt::aiassist::linkedShotRenderSeconds(shot, script); break; } }
        }
    }
    const auto plan = nt::aiassist::planShotRender(board, shotId, kind, model, entities, linkedDuration);
    if (!plan.error.isEmpty()) { error = plan.error; return {}; }
    const auto requests = plan.requests.isEmpty() ? QJsonArray{plan.request} : plan.requests;
    const auto request = requests.first().toObject();
    const auto source = request.value("source_asset_id").toString();
    const int referenceCount = request.value("reference_images").toArray().size() + (source.isEmpty() ? 0 : 1);
    QJsonArray requestSummaries;
    for (qsizetype i = 0; i < requests.size(); ++i) {
        const auto item = requests.at(i).toObject();
        requestSummaries.append(QJsonObject{{"take", static_cast<int>(i + 1)}, {"provider", item.value("provider")}, {"model", item.value("model")},
            {"durationSeconds", item.value("duration")}, {"resolution", item.value("resolution")}, {"aspectRatio", item.value("aspect_ratio")},
            {"referenceCount", item.value("reference_images").toArray().size() + (item.value("source_asset_id").toString().isEmpty() ? 0 : 1)}});
    }
    QJsonObject result{{"boardId", board.value("id")}, {"boardUpdatedAt", board.value("updatedAt")}, {"shotId", plan.shotId}, {"kind", kind},
        {"provider", request.value("provider")}, {"model", request.value("model")}, {"request", request}, {"requests", requests}, {"requestSummaries", requestSummaries}, {"requestCount", static_cast<int>(requests.size())},
        {"durationSeconds", request.value("duration")}, {"referenceCount", referenceCount}, {"resolution", request.value("resolution")},
        {"aspectRatio", request.value("aspect_ratio")}, {"priceState", "unavailable"}, {"priceLabel", "Price unavailable"},
        {"priceDetail", QString("The server does not publish a direct-generation price quote. This action submits %1 render %2 using the models and settings shown.").arg(requests.size()).arg(requests.size() == 1 ? "request" : "requests")},
        {"pricedCount", 0}, {"unpricedCount", static_cast<int>(requests.size())}};
    const auto storedCost = plan.shot.value("cost_estimate");
    if (storedCost.isDouble() && std::isfinite(storedCost.toDouble()) && storedCost.toDouble() >= 0) {
        result.insert("previousCostUsd", storedCost);
        result.insert("previousCostLabel", "Last render: $" + QString::number(storedCost.toDouble(), 'f', 2));
    }
    if (!script.isEmpty()) { result.insert("scriptUpdatedAt", script.value("updatedAt")); }
    if (!plan.unresolvedEntityIds.isEmpty()) {
        result.insert("unresolvedEntityIds", QJsonArray::fromStringList(plan.unresolvedEntityIds));
        error = nt::aiassist::unresolvedCastMessage(plan.unresolvedEntityIds);
    }
    return result;
}
bool ProductionReview::reviewShot(const QJsonObject& board, const QString& shotId, const QString& kind, const QJsonObject& model,
                                 const QJsonArray& entityLibrary, const QJsonObject& script) {
    if (busy() || !m_timeline) { return false; }
    ++m_serial; m_generation = m_timeline->documentGeneration(); m_approvedToken.clear(); m_summary = {}; m_token.clear(); m_error.clear();
    m_inputToken = fingerprint(reviewInput(board, shotId, kind, model, entityLibrary, script));
    const auto document = board.value("document").toObject();
    const auto scriptId = document.value("screenplay").toObject().value("script_id").toString();
    const auto castIds = nt::aiassist::storyboardEntityIds(board, shotId);
    QSet<QString> providedIds;
    for (const auto& value : entityLibrary) {
        const auto id = value.toObject().value("id").toString();
        if (!id.isEmpty()) { providedIds.insert(id); }
    }
    QStringList missingCastIds;
    for (const auto& id : castIds) {
        if (!providedIds.contains(id)) { missingCastIds.append(id); }
    }
    const bool needsEntities = !missingCastIds.isEmpty();
    const bool needsScript = kind == "video" && !scriptId.isEmpty() && script.isEmpty();
    if (!needsEntities && !needsScript) {
        m_summary = shotSummary(board, shotId, kind, model, entityLibrary, script, m_error); m_token = fingerprint(m_summary); emit changed(); return m_error.isEmpty();
    }
    const auto target = nt::server::serverSaveTarget();
    if (!target && !m_call) { m_error = "Open a server timeline to review the shot's linked context."; emit changed(); return false; }
    const auto call = m_call; const auto serial = m_serial; const auto generation = m_generation; const auto timeline = m_timeline; const QPointer<ProductionReview> guard(this);
    auto* worker = QThread::create([guard, timeline, serial, generation, target, call, board, shotId, kind, model, entityLibrary, missingCastIds, script, scriptId, needsEntities, needsScript] {
        std::unique_ptr<nt::server::SessionRpcClient> server;
        if (target) { server = std::make_unique<nt::server::SessionRpcClient>(target->server, target->token); }
        const auto query = [&](const QString& name, const QJsonObject& input) { return call ? call(name, input) : server->query(name, input); };
        auto entities = entityLibrary; auto linkedScript = script; QString error;
        if (needsEntities) {
            const auto isMissingAssetError = [](const nt::server::RpcResult& result) {
                return result.error.code == u"NOT_FOUND" || result.error.code == u"FORBIDDEN" ||
                       result.error.httpStatus == 404 || result.error.httpStatus == 403;
            };
            QJsonArray fetchedAssets;
            if (!call && server) {
                std::vector<std::pair<QString, QJsonObject>> batch;
                batch.reserve(static_cast<std::size_t>(missingCastIds.size()));
                for (const auto& entityId : missingCastIds) {
                    batch.emplace_back(QStringLiteral("assets.get"), QJsonObject{{"id", entityId}});
                }
                for (const auto& response : server->queryAll(batch)) {
                    if (response.ok()) {
                        if (response.data.isObject()) { fetchedAssets.append(response.data.toObject()); }
                    } else if (!isMissingAssetError(response)) {
                        error = response.describe();
                        break;
                    }
                }
            } else {
                for (const auto& entityId : missingCastIds) {
                    const auto response = query("assets.get", {{"id", entityId}});
                    if (response.ok()) {
                        if (response.data.isObject()) { fetchedAssets.append(response.data.toObject()); }
                    } else if (!isMissingAssetError(response)) {
                        error = response.describe();
                        break;
                    }
                }
            }
            if (error.isEmpty()) {
                for (const auto& entry : nt::aiassist::shotEntityLibrary(fetchedAssets)) {
                    entities.append(entry);
                }
            }
        }
        if (error.isEmpty() && needsScript) {
            const auto response = query("scripts.get", {{"id", scriptId}});
            if (!response.ok()) { error = response.describe(); } else { linkedScript = response.data.toObject(); }
        }
        QJsonObject summary;
        if (error.isEmpty()) { summary = shotSummary(board, shotId, kind, model, entities, linkedScript, error); }
        if (!guard) { return; }
        QMetaObject::invokeMethod(guard, [guard, timeline, serial, generation, summary, error] {
            if (!guard || serial != guard->m_serial || !timeline || guard->m_timeline != timeline || generation != timeline->documentGeneration()) { return; }
            guard->m_summary = summary; guard->m_error = error; guard->m_token = fingerprint(summary); emit guard->changed();
        }, Qt::QueuedConnection);
    });
    m_worker = worker; connect(worker, &QThread::finished, this, [this, worker] { if (m_worker == worker) { m_worker = nullptr; emit changed(); } });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater); worker->start(); emit changed(); return true;
}
bool ProductionReview::approve() {
    if (busy() || !m_timeline || m_timeline->documentGeneration() != m_generation || m_summary.isEmpty() || !m_error.isEmpty()) { return false; }
    m_approvedToken = m_token; emit changed(); return true;
}
bool ProductionReview::consume(const QJsonObject& board, const QString& shotId, const QString& kind, const QJsonObject& model,
                              const QJsonArray& entityLibrary, const QJsonObject& script) {
    const bool matches = approved() && m_timeline && m_timeline->documentGeneration() == m_generation &&
        fingerprint(reviewInput(board, shotId, kind, model, entityLibrary, script)) == m_inputToken;
    m_approvedToken.clear();
    if (!matches) { m_error = "The shot settings changed. Review the request again before rendering."; }
    emit changed(); return matches;
}
bool ProductionReview::canPlaceShot(const QJsonObject& board, const QString& shotId) const {
    const auto shots = board.value("document").toObject().value("shots").toArray();
    QStringList ids;
    for (const auto& value : shots) { ids.append(value.toObject().value("id").toString()); }
    const auto resolved = nt::aiassist::resolveId(shotId, ids);
    if (!resolved) { return false; }
    for (const auto& value : shots) {
        const auto shot = value.toObject();
        if (shot.value("id").toString() != *resolved) { continue; }
        const auto hasMedia = [](const QJsonObject& ref) {
            if (!ref.value("asset_id").toString().trimmed().isEmpty()) { return true; }
            return ref.value("uri").toString().startsWith(u"asset://");
        };
        return hasMedia(shot.value("clip").toObject()) || hasMedia(shot.value("keyframe").toObject());
    }
    return false;
}
bool ProductionReview::placeShot(const QJsonObject& board, const QString& shotId, double startMs, const QString& trackId, const QString& dropMode) {
    if (busy() || !m_timeline) { return false; }
    const auto before = m_timeline->documentObject();  // json-boundary: placeStoryboardShot and the edit payload take JSON
    // The placement applies only to this root: any edit makes a new root (D5, D21).
    const nt::schema::Root beforeRoot = m_timeline->root();
    const auto placement = nt::aiassist::placeStoryboardShot(before, board, shotId, startMs, trackId, dropMode);
    if (!placement.error.isEmpty()) { m_error = placement.error; emit changed(); return false; }
    const auto docId = m_timeline->timeline().document().idOr();
    auto target = nt::server::generationTarget(docId);
    if (!target) { target = nt::server::serverSaveTarget(); }
    if (!target && !m_call) { m_error = "Open a project or server timeline to place storyboard media."; emit changed(); return false; }
    ++m_serial; const auto serial = m_serial; const auto generation = m_timeline->documentGeneration(); const auto timeline = m_timeline;
    const auto call = m_call; const auto resolver = m_resolver; const auto protection = mediaProtection(); const auto mediaGeneration = protection->generation();
    const QPointer<ProductionReview> guard(this); m_error.clear(); m_approvedToken.clear();
    auto* worker = QThread::create([guard, timeline, before, beforeRoot, placement, serial, generation, target, call, resolver, protection, mediaGeneration] {
        std::optional<nt::server::TargetClient> targetClient;
        if (target) { targetClient.emplace(*target); }
        nt::server::SessionRpcClient fallbackServer(target ? target->server : QUrl("http://127.0.0.1:1"), target ? target->token : QString{});
        std::vector<nt::Clip> media; QString error;
        for (const auto& value : placement.addedClips) {
            const auto raw = value.toObject(); const auto assetId = raw.value("currentAssetId").toString();
            const auto response = call ? call("assets.get", {{"id", assetId}})
                : targetClient ? targetClient->getAsset(assetId) : fallbackServer.getAsset(assetId);
            if (!response.ok()) { error = response.describe(); break; }

            auto resolved = resolver ? resolver(targetClient && targetClient->server() ? *targetClient->server() : fallbackServer, protection->cachePath(), response.data.toObject(), raw, *protection, mediaGeneration)
                : targetClient ? nt::server::resolveTargetMedia(*targetClient, response.data.toObject(), raw, *protection, mediaGeneration)
                : nt::assets::resolveDroppedMedia(fallbackServer, response.data.toObject(), raw, *protection, mediaGeneration);
            const auto path = QString::fromStdString(raw.value("mediaType") == "audio" ? resolved.audioPath : resolved.mediaPath);
            if (path.isEmpty() || !QFileInfo::exists(path)) { error = "The shot's stored media could not be loaded."; break; }
            media.push_back(std::move(resolved));
        }
        if (!guard) { return; }
        QMetaObject::invokeMethod(guard, [guard, timeline, before, beforeRoot, placement, serial, generation, media, error] {
            if (!guard || serial != guard->m_serial || !timeline || guard->m_timeline != timeline || generation != timeline->documentGeneration()) { return; }
            if (!error.isEmpty()) { guard->m_error = error; }
            else if (timeline->root() != beforeRoot) { guard->m_error = "The timeline changed while loading the shot. Place it again."; }
            else if (!timeline->applyEdit("storyboard.placeShot", {{"before", before}, {"after", placement.document}})) { guard->m_error = "The shot placement could not be applied."; }
            else { for (const auto& resolved : media) { timeline->registerMedia(resolved); } emit guard->placed(placement.clipId); }
            emit guard->changed();
        }, Qt::QueuedConnection);
    });
    m_worker = worker; connect(worker, &QThread::finished, this, [this, worker] { if (m_worker == worker) { m_worker = nullptr; emit changed(); } });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater); worker->start(); emit changed(); return true;
}
