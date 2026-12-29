#include "StoryboardRenderController.h"

#include "StoryDocumentSource.h"
#include "qt-json/DocumentJson.h"
#include "qt-json/OrderedJson.h"
#include "StoryboardMediaBrowser.h"
#include "../host/EditorHost.h"
#include "../host/RowJson.h"

#include <nodetool/app_host/sidecar.h>
#include <nodetool/protocol/generated/assets_codecs.h>

#include <nlohmann/json.hpp>

#include <QCryptographicHash>
#include <QDateTime>
#include <QDir>
#include <QJsonArray>    // json-boundary: storyboard shot and entity arrays
#include <QJsonDocument> // json-boundary: WebSocket and document body codecs
#include <QRandomGenerator>
#include <QSet>
#include <QUuid>

#include <algorithm>
#include <string>
#include <utility>

namespace nodetool::node_editor {
namespace {

constexpr auto kClientHeader = "nodetool-node-editor/1";
constexpr int kModeTimeoutMs = 5000;
constexpr int kDefaultPollIntervalMs = 3000;

QString newRequestId() {
    return QUuid::createUuid().toString(QUuid::Id128);
}

std::string newMutationId() {
    const auto a = QRandomGenerator::system()->generate64();
    const auto b = QRandomGenerator::system()->generate64();
    return QStringLiteral("%1%2").arg(a, 16, 16, QLatin1Char('0')).arg(b, 16, 16, QLatin1Char('0')).toStdString();
}

QString sha256Hex(const QString &value) {
    return QString::fromLatin1(QCryptographicHash::hash(value.toUtf8(), QCryptographicHash::Sha256).toHex());
}

bool isModeAcknowledgment(const QByteArray &bytes) {
    static const auto fixmap = QByteArray::fromHex("81a76d657373616765b04d6f64652073657420746f2074657874");
    static const auto map16 = QByteArray::fromHex("de0001a76d657373616765b04d6f64652073657420746f2074657874");
    return bytes == fixmap || bytes == map16;
}

bool isExact12HexPrefix(const QString &id) {
    if (id.size() != 12) { return false; }
    return std::all_of(id.cbegin(), id.cend(), [](QChar ch) {
        return (ch >= u'0' && ch <= u'9') || (ch >= u'a' && ch <= u'f');
    });
}

// Resolves a full ID or unique exact 12-hex prefix against `authorized`.
// Returns empty on missing or ambiguous match, setting `ambiguous` when multiple match.
QString resolveResourceId(const QString &input, const QStringList &authorized, bool &ambiguous) {
    ambiguous = false;
    if (input.isEmpty()) { return {}; }
    if (authorized.contains(input)) { return input; }
    if (!isExact12HexPrefix(input)) { return {}; }
    QString match;
    for (const auto &candidate : authorized) {
        if (candidate.startsWith(input)) {
            if (!match.isEmpty()) {
                ambiguous = true;
                return {};
            }
            match = candidate;
        }
    }
    return match;
}

QStringList collectEntityIds(const QJsonObject &board, const QString &resolvedShotId) { // json-boundary: storyboard document
    QStringList ids;
    QSet<QString> seen;
    const auto append = [&ids, &seen](const QString &id) {
        if (!id.isEmpty() && !seen.contains(id)) {
            seen.insert(id);
            ids.append(id);
        }
    };
    const auto doc = board.value(QLatin1String("document")).toObject();
    for (const auto &entry : doc.value(QLatin1String("entityIds")).toArray()) {
        append(entry.toString());
    }
    for (const auto &entry : doc.value(QLatin1String("shots")).toArray()) {
        const auto shot = entry.toObject();
        if (shot.value(QLatin1String("id")).toString() != resolvedShotId) { continue; }
        for (const auto &entityId : shot.value(QLatin1String("entity_ids")).toArray()) {
            append(entityId.toString());
        }
        break;
    }
    return ids;
}

QJsonArray decodeAssetsToJson(const nodetool::Bytes &bytes) { // json-boundary: rows asset payload
    QJsonArray out;
    const auto view = bytes.view();
    if (view.empty()) { return out; }
    const std::string_view text(reinterpret_cast<const char *>(view.data()), view.size()); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
    const nlohmann::json parsed = nlohmann::json::parse(text, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_array()) { return out; }
    for (const auto &entry : parsed) {
        if (!entry.is_object()) { continue; }
        const auto typed = nodetool::protocol::assets::fromJson_AssetResponse(entry);
        const std::string dumped = nodetool::protocol::assets::toJson_AssetResponse(typed).dump();
        const auto obj = QJsonDocument::fromJson(QByteArray::fromStdString(dumped)).object();
        if (!obj.isEmpty()) { out.append(obj); }
    }
    return out;
}

QJsonArray extractEntities(const QJsonArray &assets) { // json-boundary: entity metadata decode
    static const QSet<QString> validKinds{QStringLiteral("character"), QStringLiteral("location"),
                                          QStringLiteral("style"), QStringLiteral("prop")};
    QJsonArray out;
    for (const auto &entry : assets) {
        const auto asset = entry.toObject();
        const auto id = asset.value(QLatin1String("id")).toString();
        const auto marker = asset.value(QLatin1String("metadata")).toObject()
                                 .value(QLatin1String("nodetool_entity")).toObject();
        const auto kind = marker.value(QLatin1String("kind")).toString();
        const auto name = marker.value(QLatin1String("name")).toString().trimmed();
        const auto descriptor = marker.value(QLatin1String("descriptor")).toString().trimmed();
        if (id.isEmpty() || !validKinds.contains(kind) || name.isEmpty() || descriptor.isEmpty()) { continue; }
        const auto refId = marker.value(QLatin1String("reference_asset_id")).toString(id);
        out.append(QJsonObject{
            {QStringLiteral("id"), id},
            {QStringLiteral("kind"), kind},
            {QStringLiteral("name"), name},
            {QStringLiteral("descriptor"), descriptor},
            {QStringLiteral("referenceAssetId"), refId.isEmpty() ? id : refId},
        });
    }
    return out;
}

QJsonArray selectEntitiesForShot(const QJsonObject &doc, const QJsonObject &shot, const QJsonArray &entities) { // json-boundary: storyboard cast selection
    QHash<QString, QJsonObject> byId;
    for (const auto &entry : entities) {
        const auto entity = entry.toObject();
        byId.insert(entity.value(QLatin1String("id")).toString(), entity);
    }
    QStringList textParts;
    for (const auto *key : {"action", "motion", "dialogue", "narration", "slug"}) {
        textParts.append(shot.value(QLatin1String(key)).toString());
    }
    const QString lower = textParts.join(QLatin1Char('\n')).toLower();
    const bool hasExplicit = shot.contains(QLatin1String("entity_ids")) && shot.value(QLatin1String("entity_ids")).isArray();
    const auto explicitIds = shot.value(QLatin1String("entity_ids")).toArray();

    QJsonArray selected;
    QSet<QString> seen;
    const auto consider = [&](const QString &entityId, bool forceInclude) {
        if (entityId.isEmpty() || seen.contains(entityId)) { return; }
        const auto entity = byId.value(entityId);
        if (entity.isEmpty()) { return; }
        const auto kind = entity.value(QLatin1String("kind")).toString();
        const auto name = entity.value(QLatin1String("name")).toString().trimmed().toLower();
        if (forceInclude || kind == QLatin1String("style") || kind == QLatin1String("location") ||
            (!name.isEmpty() && lower.contains(name))) {
            seen.insert(entityId);
            selected.append(entity);
        }
    };
    if (hasExplicit) {
        for (const auto &value : explicitIds) { consider(value.toString(), true); }
    } else {
        for (const auto &value : doc.value(QLatin1String("entityIds")).toArray()) { consider(value.toString(), false); }
    }
    return selected;
}

QJsonObject appendAndSelectCandidate(QJsonObject board, const QString &shotId, const QString &kind,
                                     const QJsonObject &candidate, const QJsonObject &selectedModel) { // json-boundary: storyboard update
    auto doc = board.value(QLatin1String("document")).toObject();
    auto shots = doc.value(QLatin1String("shots")).toArray();
    const QString key = kind == QLatin1String("image") ? QStringLiteral("keyframe") : QStringLiteral("clip");
    const QString versionsKey = key + QStringLiteral("_versions");
    const QString modelKey = kind == QLatin1String("image") ? QStringLiteral("still_model") : QStringLiteral("clip_model");
    const QString candidateAssetId = candidate.value(QLatin1String("asset_id")).toString();

    for (qsizetype i = 0; i < shots.size(); ++i) {
        auto shot = shots.at(i).toObject();
        if (shot.value(QLatin1String("id")).toString() != shotId) { continue; }
        auto versions = shot.value(versionsKey).toArray();
        if (!shot.contains(versionsKey) && shot.value(key).isObject()) {
            versions.append(shot.value(key));
        }
        bool exists = false;
        for (const auto &entry : versions) {
            if (entry.toObject().value(QLatin1String("asset_id")).toString() == candidateAssetId) {
                exists = true;
                break;
            }
        }
        if (!exists) { versions.append(candidate); }
        shot.insert(versionsKey, versions);
        shot.insert(key, candidate);
        if (!selectedModel.isEmpty()) { shot.insert(modelKey, selectedModel); }
        // Advance status without downgrading an already rendered shot when re-rendering its still.
        if (kind == QLatin1String("video") || shot.value(QLatin1String("status")).toString() != QLatin1String("rendered")) {
            shot.insert(QStringLiteral("status"),
                        kind == QLatin1String("image") ? QStringLiteral("keyframe_ready") : QStringLiteral("rendered"));
        }
        shots[i] = shot;
        break;
    }
    doc.insert(QStringLiteral("shots"), shots);
    board.insert(QStringLiteral("document"), doc);
    return board;
}

QJsonObject acceptVersionAt(QJsonObject board, const QString &shotId, const QString &kind, int index, bool &changed) { // json-boundary: storyboard update
    changed = false;
    if (index < 0) { return board; }
    auto doc = board.value(QLatin1String("document")).toObject();
    auto shots = doc.value(QLatin1String("shots")).toArray();
    const QString key = kind == QLatin1String("image") ? QStringLiteral("keyframe") : QStringLiteral("clip");
    const QString versionsKey = key + QStringLiteral("_versions");

    for (qsizetype i = 0; i < shots.size(); ++i) {
        auto shot = shots.at(i).toObject();
        if (shot.value(QLatin1String("id")).toString() != shotId) { continue; }
        auto versions = shot.value(versionsKey).toArray();
        if (!shot.contains(versionsKey) && shot.value(key).isObject()) {
            versions.append(shot.value(key));
        }
        if (index >= versions.size()) { return board; }
        const auto chosen = versions.at(index).toObject();
        if (chosen.value(QLatin1String("asset_id")).toString().isEmpty()) { return board; }
        if (shot.value(key).toObject().value(QLatin1String("asset_id")) == chosen.value(QLatin1String("asset_id"))) {
            return board;
        }
        shot.insert(key, chosen);
        if (kind == QLatin1String("video") || shot.value(QLatin1String("status")).toString() != QLatin1String("rendered")) {
            shot.insert(QStringLiteral("status"),
                        kind == QLatin1String("image") ? QStringLiteral("keyframe_ready") : QStringLiteral("rendered"));
        }
        shots[i] = shot;
        changed = true;
        break;
    }
    if (!changed) { return board; }
    doc.insert(QStringLiteral("shots"), shots);
    board.insert(QStringLiteral("document"), doc);
    return board;
}

} // namespace

StoryboardRenderController::StoryboardRenderController(QObject *parent)
    : QObject(parent), m_modeTimeout(this), m_pollTimer(this),
      m_receiver(nodetool::qt::Receiver::create(this)) {
    m_modeTimeout.setSingleShot(true);
    m_modeTimeout.setInterval(kModeTimeoutMs);
    connect(&m_modeTimeout, &QTimer::timeout, this, [this] {
        fail(tr("Generation server did not acknowledge text mode."));
    });
    m_pollTimer.setInterval(kDefaultPollIntervalMs);
    connect(&m_pollTimer, &QTimer::timeout, this, &StoryboardRenderController::pollGeneration);
}

StoryboardRenderController::~StoryboardRenderController() {
    m_modeTimeout.stop();
    m_pollTimer.stop();
    clearPendingTasks();
    closeSocket();
}

void StoryboardRenderController::setHost(const std::shared_ptr<EditorHost> &host) {
    if (m_host.lock() == host) { return; }
    if (busy()) { cancel(); }
    m_host = host;
    closeSocket();
}

void StoryboardRenderController::setStorySource(StoryDocumentSource *source) {
    m_storySource = source;
}

void StoryboardRenderController::setMediaBrowser(StoryboardMediaBrowser *mediaBrowser) {
    m_mediaBrowser = mediaBrowser;
}

void StoryboardRenderController::setEndpointForTest(const QUrl &httpOrWsBaseUrl, const QString &token,
                                                    const QString &userId) {
    m_testEndpoint = httpOrWsBaseUrl;
    m_testToken = token;
    m_testUserId = userId;
}

void StoryboardRenderController::setDocumentsForTest(std::shared_ptr<nodetool::documents::Documents> documents) {
    m_testDocuments = std::move(documents);
}

void StoryboardRenderController::setRowsForTest(std::shared_ptr<nodetool::rows::Rows> rows) {
    m_testRows = std::move(rows);
}

void StoryboardRenderController::setPollIntervalForTest(int intervalMs) {
    m_pollTimer.setInterval(std::max(10, intervalMs));
}

bool StoryboardRenderController::busy() const {
    return m_state == QLatin1String("planning") || m_state == QLatin1String("connecting") ||
           m_state == QLatin1String("rendering") || m_state == QLatin1String("recovering") ||
           m_state == QLatin1String("saving");
}

void StoryboardRenderController::setState(const QString &nextState) {
    if (m_state == nextState) { return; }
    m_state = nextState;
    emit stateChanged();
    emit changed();
}

void StoryboardRenderController::setError(const QString &nextError) {
    if (m_error == nextError) { return; }
    m_error = nextError;
    emit errorChanged();
    emit changed();
}

void StoryboardRenderController::setProgress(double nextProgress) {
    if (qFuzzyCompare(m_progress + 2.0, nextProgress + 2.0)) { return; }
    m_progress = nextProgress;
    emit progressChanged();
}

void StoryboardRenderController::clearPendingTasks() {
    m_tasks.clear();
}

void StoryboardRenderController::fail(const QString &message) {
    m_modeTimeout.stop();
    m_pollTimer.stop();
    clearPendingTasks();
    closeSocket();
    setProgress(-1.0);
    setError(message);
    setState(QStringLiteral("failed"));
}

QString StoryboardRenderController::composePrompt(const QJsonObject &document, const QJsonObject &shot,
                                                  const QString &kind) {
    QString mode = shot.value(QLatin1String("render_mode")).toString();
    if (mode != QLatin1String("direct") && mode != QLatin1String("keyframe")) {
        mode = QStringLiteral("reference");
    }
    const auto camera = shot.value(QLatin1String("camera")).toObject();
    QStringList parts;
    const auto add = [&parts](const QString &text, const QString &suffix = {}) {
        const QString trimmed = text.trimmed();
        if (!trimmed.isEmpty()) { parts.append(trimmed + suffix); }
    };
    if (kind == QLatin1String("video") && mode == QLatin1String("keyframe")) {
        add(shot.value(QLatin1String("motion")).toString());
        add(shot.value(QLatin1String("action")).toString());
    } else {
        add(shot.value(QLatin1String("action")).toString());
        add(camera.value(QLatin1String("framing")).toString(), QStringLiteral(" shot"));
        add(camera.value(QLatin1String("angle")).toString());
        add(camera.value(QLatin1String("lens")).toString(), QStringLiteral(" lens"));
        for (const auto &value : document.value(QLatin1String("screenplay")).toObject()
                                         .value(QLatin1String("scenes")).toArray()) {
            const auto scene = value.toObject();
            if (scene.value(QLatin1String("id")) == shot.value(QLatin1String("scene_id"))) {
                add(scene.value(QLatin1String("lighting")).toString());
                break;
            }
        }
        if (kind == QLatin1String("video")) {
            add(shot.value(QLatin1String("motion")).toString());
        }
    }
    if (kind == QLatin1String("video")) {
        add(camera.value(QLatin1String("movement")).toString());
        add(camera.value(QLatin1String("equipment")).toString());
    }
    if (kind == QLatin1String("image") || mode != QLatin1String("keyframe")) {
        add(document.value(QLatin1String("style")).toString());
    }
    QString text = parts.join(QStringLiteral(", "));
    if (kind == QLatin1String("video")) {
        const auto direction = shot.value(QLatin1String("production")).toObject()
                                   .value(QLatin1String("local_direction")).toString().trimmed();
        if (!direction.isEmpty()) {
            text = text.isEmpty() ? direction : (text + QStringLiteral("\n\n") + direction);
        }
    }
    return text;
}

QString StoryboardRenderController::prompt(const QJsonObject &document, const QJsonObject &shot,
                                           const QString &kind) const {
    return composePrompt(document, shot, kind);
}

StoryboardRenderController::Plan StoryboardRenderController::buildPlan(const QJsonObject &board, const QString &shotId,
                                                                       const QString &kind, const QJsonObject &model,
                                                                       const QJsonArray &entityAssets,
                                                                       const QJsonObject &options) {
    Plan plan;
    if (kind != QLatin1String("image") && kind != QLatin1String("video")) {
        plan.error = tr("Choose an existing storyboard shot and media kind.");
        return plan;
    }
    if (model.value(QLatin1String("id")).toString().isEmpty() ||
        model.value(QLatin1String("provider")).toString().isEmpty()) {
        plan.error = tr("Choose a shot model.");
        return plan;
    }
    const auto doc = board.value(QLatin1String("document")).toObject();
    const auto shots = doc.value(QLatin1String("shots")).toArray();
    QStringList authorizedIds;
    authorizedIds.reserve(shots.size());
    for (const auto &entry : shots) {
        authorizedIds.append(entry.toObject().value(QLatin1String("id")).toString());
    }
    bool ambiguous = false;
    const QString resolved = resolveResourceId(shotId, authorizedIds, ambiguous);
    if (resolved.isEmpty()) {
        plan.error = ambiguous ? tr("Shot ID prefix is ambiguous. Use the full shot ID.")
                               : tr("Choose an existing storyboard shot and media kind.");
        return plan;
    }
    for (const auto &entry : shots) {
        const auto candidate = entry.toObject();
        if (candidate.value(QLatin1String("id")).toString() == resolved) {
            plan.shot = candidate;
            break;
        }
    }
    plan.shotId = resolved;

    const auto requirement = plan.shot.value(QLatin1String("production")).toObject();
    if (!requirement.value(QLatin1String("protected_inputs")).toArray().isEmpty()) {
        plan.error = tr("This generation route cannot prove protected source fidelity.");
        return plan;
    }
    if (kind == QLatin1String("video") &&
        requirement.value(QLatin1String("media_strategy")).toString() == QLatin1String("still_motion_graphics")) {
        plan.error = tr("still_motion_graphics forbids video generation.");
        return plan;
    }

    QString mode = plan.shot.value(QLatin1String("render_mode")).toString();
    if (mode != QLatin1String("direct") && mode != QLatin1String("keyframe")) {
        mode = QStringLiteral("reference");
    }

    const auto entities = extractEntities(entityAssets);
    const auto applied = selectEntitiesForShot(doc, plan.shot, entities);
    QJsonArray entityRefIds;
    QStringList entityTokens;
    for (const auto &entry : applied) {
        const auto entity = entry.toObject();
        const auto entityId = entity.value(QLatin1String("id")).toString();
        const auto refId = entity.value(QLatin1String("referenceAssetId")).toString();
        if (!entityId.isEmpty()) { entityTokens.append(QStringLiteral("entity://") + entityId); }
        if (!refId.isEmpty()) { entityRefIds.append(refId); }
    }

    QString promptText = composePrompt(doc, plan.shot, kind);
    const auto supportedTasks = model.value(QLatin1String("supported_tasks")).toArray();
    const bool useImageEdit = kind == QLatin1String("image") && !entityRefIds.isEmpty() &&
                              supportedTasks.contains(QStringLiteral("image_to_image"));
    if (kind == QLatin1String("video") || useImageEdit) {
        if (!entityTokens.isEmpty()) {
            promptText += QLatin1Char('\n') + entityTokens.join(QLatin1Char(' '));
        }
    } else if (!applied.isEmpty()) {
        QStringList lines;
        QSet<QString> seen;
        for (const auto &entry : applied) {
            const auto entity = entry.toObject();
            const auto name = entity.value(QLatin1String("name")).toString().trimmed();
            const auto descriptor = entity.value(QLatin1String("descriptor")).toString().trimmed();
            const auto key = name + QStringLiteral(": ") + descriptor;
            if (descriptor.isEmpty() || seen.contains(key)) { continue; }
            seen.insert(key);
            lines.append(name.isEmpty() ? (QStringLiteral("- ") + descriptor)
                                        : (QStringLiteral("- ") + name + QStringLiteral(": ") + descriptor));
        }
        if (!lines.isEmpty()) {
            promptText += QStringLiteral("\n\nConsistency references:\n") + lines.join(QLatin1Char('\n'));
        }
    }

    if (promptText.trimmed().isEmpty()) {
        plan.error = tr("Describe the shot before rendering.");
        return plan;
    }

    const QString aspectRatio = doc.value(QLatin1String("aspectRatio")).toString(QStringLiteral("16:9"));
    const QString requestedResolution = options.value(QLatin1String("resolution")).toString().trimmed();
    const QString resolution = !requestedResolution.isEmpty()
        ? requestedResolution
        : (kind == QLatin1String("image") ? QStringLiteral("1K") : QStringLiteral("1080p"));
    plan.renderInputs = QJsonObject{
        {QStringLiteral("kind"), kind == QLatin1String("image") ? QStringLiteral("keyframe") : QStringLiteral("clip")},
        {QStringLiteral("prompt_hash"), sha256Hex(promptText)},
        {QStringLiteral("model"), model.value(QLatin1String("id"))},
        {QStringLiteral("aspect_ratio"), aspectRatio},
        {QStringLiteral("recorded_at"), QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs)},
    };
    if (kind == QLatin1String("image")) {
        plan.renderInputs.insert(QStringLiteral("reference_asset_ids"), entityRefIds);
    } else {
        plan.renderInputs.insert(QStringLiteral("render_mode"), mode);
        plan.renderInputs.insert(QStringLiteral("resolution"), resolution);
    }

    plan.request = QJsonObject{
        {QStringLiteral("mode"), kind},
        {QStringLiteral("prompt"), promptText},
        {QStringLiteral("provider"), model.value(QLatin1String("provider"))},
        {QStringLiteral("model"), model.value(QLatin1String("id"))},
        {QStringLiteral("aspect_ratio"), aspectRatio},
        {QStringLiteral("resolution"), resolution},
        {QStringLiteral("variations"), 1},
    };

    const auto inputOverride = options.value(QLatin1String("inputOverride")).toObject();
    const QString overrideKind = inputOverride.value(QLatin1String("kind")).toString();

    QString task = kind == QLatin1String("image")
        ? QStringLiteral("text_to_image")
        : (mode == QLatin1String("keyframe") ? QStringLiteral("image_to_video")
           : mode == QLatin1String("reference") ? QStringLiteral("reference_to_video")
                                                : QStringLiteral("text_to_video"));

    if (kind == QLatin1String("video")) {
        const double duration = plan.shot.value(QLatin1String("duration_seconds")).toDouble();
        if (duration > 0.0) { plan.request.insert(QStringLiteral("duration"), duration); }
        if (overrideKind == QLatin1String("none")) {
            task = QStringLiteral("text_to_video");
            plan.renderInputs.insert(QStringLiteral("render_mode"), QStringLiteral("direct"));
        } else if (overrideKind == QLatin1String("references")) {
            QJsonArray overrideIds;
            for (const auto &entry : inputOverride.value(QLatin1String("assetIds")).toArray()) {
                const QString assetId = entry.toString();
                if (!assetId.isEmpty()) { overrideIds.append(assetId); }
            }
            if (overrideIds.isEmpty()) {
                plan.error = tr("Reference rendering needs persisted reference images.");
                return plan;
            }
            QJsonArray refs;
            for (const auto &assetId : overrideIds) {
                refs.append(QJsonObject{{QStringLiteral("type"), QStringLiteral("image")},
                                        {QStringLiteral("asset_id"), assetId}});
            }
            plan.request.insert(QStringLiteral("reference_images"), refs);
            plan.request.insert(QStringLiteral("capability"), QStringLiteral("reference_to_video"));
            task = QStringLiteral("reference_to_video");
            plan.renderInputs.insert(QStringLiteral("render_mode"), QStringLiteral("reference"));
            plan.renderInputs.insert(QStringLiteral("reference_asset_ids"), overrideIds);
        } else if (overrideKind == QLatin1String("still") || mode == QLatin1String("keyframe")) {
            QString assetId = inputOverride.value(QLatin1String("assetId")).toString();
            if (assetId.isEmpty()) {
                assetId = plan.shot.value(QLatin1String("keyframe")).toObject()
                              .value(QLatin1String("asset_id")).toString();
            }
            if (assetId.isEmpty()) {
                plan.error = tr("Generate a persisted still first, or choose direct rendering.");
                return plan;
            }
            plan.request.insert(QStringLiteral("source_asset_id"), assetId);
            plan.renderInputs.insert(QStringLiteral("render_mode"), QStringLiteral("keyframe"));
            plan.renderInputs.insert(QStringLiteral("source_version_id"), assetId);
            task = QStringLiteral("image_to_video");
        } else if (mode == QLatin1String("reference")) {
            if (!entityRefIds.isEmpty()) {
                QJsonArray refs;
                for (const auto &assetId : entityRefIds) {
                    refs.append(QJsonObject{{QStringLiteral("type"), QStringLiteral("image")},
                                            {QStringLiteral("asset_id"), assetId}});
                }
                plan.request.insert(QStringLiteral("reference_images"), refs);
                plan.request.insert(QStringLiteral("capability"), QStringLiteral("reference_to_video"));
                plan.renderInputs.insert(QStringLiteral("reference_asset_ids"), entityRefIds);
            } else if (plan.shot.contains(QLatin1String("render_mode")) &&
                       plan.shot.value(QLatin1String("render_mode")).toString() == QLatin1String("reference")) {
                plan.error = tr("Reference rendering needs persisted reference images.");
                return plan;
            } else {
                task = QStringLiteral("text_to_video");
                plan.renderInputs.insert(QStringLiteral("reference_asset_ids"), QJsonArray{});
            }
        }
    }

    if (!supportedTasks.isEmpty() && !supportedTasks.contains(task)) {
        plan.error = tr("The selected model does not support %1.").arg(task);
        return plan;
    }
    return plan;
}

void StoryboardRenderController::render(const QJsonObject &board, const QString &shotId, const QString &kind,
                                        const QJsonObject &model, const QJsonObject &options) {
    if (busy()) { return; }
    // Merge options passed either via the 5th argument or embedded in compatModel by ShotRenderDialog.
    QJsonObject cleanModel = model;
    QJsonObject mergedOptions = options;
    if (!mergedOptions.contains(QLatin1String("resolution")) && cleanModel.contains(QLatin1String("resolution"))) {
        mergedOptions.insert(QStringLiteral("resolution"), cleanModel.value(QLatin1String("resolution")));
    }
    if (!mergedOptions.contains(QLatin1String("inputOverride")) && cleanModel.contains(QLatin1String("inputOverride"))) {
        mergedOptions.insert(QStringLiteral("inputOverride"), cleanModel.value(QLatin1String("inputOverride")));
    }
    cleanModel.remove(QLatin1String("resolution"));
    cleanModel.remove(QLatin1String("inputOverride"));
    cleanModel.remove(QLatin1String("reviewedRequest"));
    cleanModel.remove(QLatin1String("reviewedRequests"));
    cleanModel.remove(QLatin1String("productionBatchId"));

    const auto host = m_host.lock();
    const bool hasTestTransport = m_testEndpoint.isValid() && !m_testEndpoint.isEmpty();
    const bool hasRemoteTransport = host && !host->isLocal() && !host->baseUrl().isEmpty();
    const bool hasSidecarTransport = host && host->isLocal() && host->app().usesDaemon();
    if (!hasTestTransport && !hasRemoteTransport && !hasSidecarTransport) {
        if (host && host->isLocal()) {
            fail(tr("Start the local daemon or connect to a server to render shots."));
        } else {
            fail(tr("Connect to a server or start the local daemon to render shots."));
        }
        return;
    }
    if (host && host->readOnly()) {
        fail(tr("This project is read-only (%1).").arg(host->writerLockError()));
        return;
    }
    const auto documents = m_testDocuments ? m_testDocuments : (host ? host->documents() : nullptr);
    if (!documents) {
        fail(tr("Connect to a server or start the local daemon to render shots."));
        return;
    }

    // Fast synchronous pre-check before touching the network.
    const auto preflight = buildPlan(board, shotId, kind, cleanModel, {}, mergedOptions);
    const bool mayResolveEntityPrompt =
        preflight.error == tr("Describe the shot before rendering.") && !collectEntityIds(board, preflight.shotId).isEmpty();
    const bool mayResolveEntityRefs =
        preflight.error == tr("Reference rendering needs persisted reference images.") &&
        !collectEntityIds(board, preflight.shotId).isEmpty();
    if (!preflight.error.isEmpty() && !mayResolveEntityPrompt && !mayResolveEntityRefs) {
        fail(preflight.error);
        return;
    }

    beginPlanning(board, preflight.shotId, kind, cleanModel, mergedOptions);
}

void StoryboardRenderController::beginPlanning(const QJsonObject &board, const QString &shotId, const QString &kind,
                                               const QJsonObject &model, const QJsonObject &options) {
    ++m_epoch;
    clearPendingTasks();
    m_board = board;
    m_shotId = shotId;
    m_kind = kind;
    m_selectedModel = model;
    m_requestId = newRequestId();
    m_lookupId.clear();
    setError({});
    setProgress(0.0);
    setState(QStringLiteral("planning"));

    const auto host = m_host.lock();
    const auto rows = m_testRows ? m_testRows : (host ? host->rows() : nullptr);
    const quint64 epoch = m_epoch;
    const QPointer<StoryboardRenderController> guard(this);
    loadBoard(board, [guard, epoch, rows, shotId, kind, model, options](const QJsonObject &fresh) { // json-boundary: storyboard plan
        if (!guard || guard->m_epoch != epoch) { return; }
        const QStringList castIds = collectEntityIds(fresh, shotId);
        if (castIds.isEmpty() || !rows) {
            guard->finishPlanning(epoch, fresh, shotId, kind, model, options, {});
            return;
        }
        std::vector<std::string> ids;
        ids.reserve(static_cast<std::size_t>(castIds.size()));
        for (const auto &id : castIds) { ids.push_back(id.toStdString()); }
        guard->m_tasks.push_back(
            rows->getMany(nodetool::rows::Kind::Asset, ids, nodetool::Priority::Interactive)
                .then(guard->m_receiver,
                      [guard, epoch, fresh, shotId, kind, model, options](nodetool::Result<nodetool::Bytes> reply) {
                          if (!guard || guard->m_epoch != epoch) { return; }
                          const QJsonArray assets = reply ? decodeAssetsToJson(reply.value()) : QJsonArray{};
                          guard->finishPlanning(epoch, fresh, shotId, kind, model, options, assets);
                      }));
    });
}

template <typename Ready>
void StoryboardRenderController::loadBoard(const QJsonObject &board, Ready ready) { // json-boundary: revision-checked storyboard
    const auto host = m_host.lock();
    const auto documents = m_testDocuments ? m_testDocuments : (host ? host->documents() : nullptr);
    if (!documents) { fail(tr("Connect to a server or start the local daemon to open this storyboard.")); return; }
    const QString boardId = board.value(QLatin1String("id")).toString();
    const QString expectedUpdatedAt = board.value(QLatin1String("updatedAt")).toString();
    const quint64 epoch = m_epoch;
    const QPointer<StoryboardRenderController> guard(this);

    m_tasks.push_back(
        documents->load(nodetool::documents::DocumentKind::Storyboard, boardId.toStdString(),
                        nodetool::Priority::Interactive)
            .then(m_receiver, [guard, epoch, expectedUpdatedAt, ready = std::move(ready)](
                                  nodetool::Result<nodetool::documents::DocumentEnvelope> loaded) {
                if (!guard || guard->m_epoch != epoch) { return; }
                if (!loaded) {
                    guard->fail(QString::fromStdString(loaded.error().message));
                    return;
                }
                const auto view = loaded.value().body.view();
                const QByteArrayView bytes(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size()));
                const auto parsed = nt::qtjson::parseJsonValue(bytes);
                if (!parsed) { guard->fail(parsed.error); return; }
                auto fresh = parsed.value.toObject();
                if (!loaded.value().revision.updatedAt.empty()) {
                    fresh.insert(QStringLiteral("updatedAt"), QString::fromStdString(loaded.value().revision.updatedAt));
                }
                if (!fresh.contains(QLatin1String("id"))) {
                    fresh.insert(QStringLiteral("id"), QString::fromStdString(loaded.value().id));
                }
                if (!expectedUpdatedAt.isEmpty() && fresh.value(QLatin1String("updatedAt")).toString() != expectedUpdatedAt) {
                    guard->fail(tr("The storyboard changed. Reload it and try again."));
                    return;
                }
                guard->m_documentJson = nt::qtjson::jsonAt(bytes, {"document"});
                if (guard->m_documentJson.isEmpty() || !fresh.value("document").isObject()) {
                    guard->fail(tr("The storyboard document is missing."));
                    return;
                }
                ready(fresh);
            }));
}

void StoryboardRenderController::finishPlanning(quint64 epoch, const QJsonObject &freshBoard, const QString &shotId,
                                                const QString &kind, const QJsonObject &model,
                                                const QJsonObject &options, const QJsonArray &entityAssets) {
    if (m_epoch != epoch) { return; }
    const auto plan = buildPlan(freshBoard, shotId, kind, model, entityAssets, options);
    if (!plan.error.isEmpty()) {
        fail(plan.error);
        return;
    }
    m_board = freshBoard;
    m_shotId = plan.shotId;
    m_kind = kind;
    m_request = plan.request;
    m_renderInputs = plan.renderInputs;
    openTransport();
}

void StoryboardRenderController::openTransport() {
    setState(QStringLiteral("connecting"));
    if (m_testEndpoint.isValid() && !m_testEndpoint.isEmpty()) {
        connectSocket(m_testEndpoint, m_testToken, m_testUserId);
        return;
    }
    const auto host = m_host.lock();
    if (!host) {
        fail(tr("Connect to a server or start the local daemon to render shots."));
        return;
    }
    if (!host->isLocal()) {
        connectSocket(host->baseUrl(), host->token(), host->userId());
        return;
    }
    if (!host->app().usesDaemon()) {
        fail(tr("Start the local daemon or connect to a server to render shots."));
        return;
    }
    const QString dataDir = QDir(QString::fromStdU16String(host->app().dataDir().u16string())).absolutePath();
    const quint64 sidecarGen = ++m_sidecarGen;
    const quint64 epoch = m_epoch;
    const QString userId = host->userId();
    const QPointer<StoryboardRenderController> guard(this);
    nodetool::app::requestSidecar(dataDir, this,
                                  [guard, sidecarGen, epoch, userId](const nodetool::app::SidecarEndpoint &endpoint,
                                                                     const QString &failure) {
                                      if (!guard || guard->m_sidecarGen != sidecarGen || guard->m_epoch != epoch) { return; }
                                      if (!failure.isEmpty()) {
                                          guard->fail(failure);
                                          return;
                                      }
                                      guard->connectSocket(endpoint.url, endpoint.token, userId);
                                  });
}

void StoryboardRenderController::connectSocket(const QUrl &serverUrl, const QString &token, const QString &userId) {
    closeSocket();
    QUrl wsUrl = serverUrl;
    if (wsUrl.scheme() == QLatin1String("https")) {
        wsUrl.setScheme(QStringLiteral("wss"));
    } else if (wsUrl.scheme() == QLatin1String("http")) {
        wsUrl.setScheme(QStringLiteral("ws"));
    }
    if (!wsUrl.isValid() || wsUrl.host().isEmpty() ||
        (wsUrl.scheme() != QLatin1String("ws") && wsUrl.scheme() != QLatin1String("wss"))) {
        fail(tr("Invalid generation server URL."));
        return;
    }
    if (wsUrl.path().isEmpty() || wsUrl.path() == QLatin1String("/")) {
        wsUrl.setPath(QStringLiteral("/ws"));
    }
    wsUrl.setQuery(QString());
    wsUrl.setFragment(QString());

    nodetool::net::WsRequest request;
    request.url = wsUrl.toEncoded().toStdString();
    request.headers.push_back({"X-Nodetool-Client", kClientHeader});
    if (!token.isEmpty()) {
        request.headers.push_back({"Authorization", "Bearer " + token.toStdString()});
    }
    if (!userId.isEmpty()) {
        request.headers.push_back({"x-user-id", userId.toStdString()});
    }
    request.useSystemProxy = false;

    m_socketOpen = true;
    m_socketReady = false;
    const quint64 socketGen = ++m_socketGen;
    const quint64 epoch = m_epoch;
    const std::weak_ptr<nodetool::qt::Receiver> weakRx = m_receiver;
    const QPointer<StoryboardRenderController> guard(this);

    nodetool::net::WsHandlers handlers;
    handlers.onOpen = [weakRx, guard, socketGen, epoch](const nodetool::net::ResponseHead &) {
        if (auto rx = weakRx.lock()) {
            rx->post([guard, socketGen, epoch] {
                if (!guard || guard->m_socketGen != socketGen || guard->m_epoch != epoch || !guard->m_socketOpen) { return; }
                (void)guard->m_socket.sendText(R"({"command":"set_mode","data":{"mode":"text"}})");
                guard->m_modeTimeout.start();
            });
        }
    };
    handlers.onMessage = [weakRx, guard, socketGen, epoch](nodetool::net::WsMessage msg) {
        const bool isBinary = msg.kind == nodetool::net::WsFrameKind::Binary;
        QByteArray payload;
        if (!msg.payload.empty()) {
            const auto span = msg.payload.view();
            payload = QByteArray(reinterpret_cast<const char *>(span.data()), static_cast<qsizetype>(span.size())); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): raw WS payload bytes
        }
        if (auto rx = weakRx.lock()) {
            rx->post([guard, socketGen, epoch, isBinary, payload = std::move(payload)] {
                if (!guard || guard->m_socketGen != socketGen || guard->m_epoch != epoch || !guard->m_socketOpen) { return; }
                if (isBinary) {
                    if (isModeAcknowledgment(payload)) { guard->onModeReady(); }
                } else {
                    guard->onSocketText(QString::fromUtf8(payload));
                }
            });
        }
    };
    handlers.onClose = [weakRx, guard, socketGen, epoch](std::uint16_t, std::string) {
        if (auto rx = weakRx.lock()) {
            rx->post([guard, socketGen, epoch] {
                if (!guard || guard->m_socketGen != socketGen || guard->m_epoch != epoch) { return; }
                guard->m_modeTimeout.stop();
                guard->closeSocket();
                if (guard->m_state == QLatin1String("rendering")) {
                    guard->setError(tr("Connection lost while rendering. Reconnecting to check status…"));
                    guard->setState(QStringLiteral("recovering"));
                    guard->m_pollTimer.start();
                    guard->openTransport();
                } else if (guard->m_state == QLatin1String("connecting")) {
                    guard->fail(tr("Connection closed before shot render started."));
                }
            });
        }
    };
    handlers.onError = [weakRx, guard, socketGen, epoch](nodetool::Error err) {
        const QString text = QString::fromStdString(err.message);
        if (auto rx = weakRx.lock()) {
            rx->post([guard, socketGen, epoch, text] {
                if (!guard || guard->m_socketGen != socketGen || guard->m_epoch != epoch) { return; }
                guard->m_modeTimeout.stop();
                guard->closeSocket();
                if (guard->m_state == QLatin1String("connecting")) {
                    guard->fail(text.isEmpty() ? tr("Could not connect to the generation server.") : text);
                } else if (guard->m_state == QLatin1String("rendering")) {
                    guard->setError(text.isEmpty() ? tr("Connection interrupted. Checking render status…") : text);
                    guard->setState(QStringLiteral("recovering"));
                    guard->m_pollTimer.start();
                }
            });
        }
    };
    m_socket = nodetool::net::WebSocket::connect(std::move(request), std::move(handlers));
}

void StoryboardRenderController::closeSocket(bool drain) {
    ++m_socketGen;
    m_modeTimeout.stop();
    m_socketOpen = false;
    m_socketReady = false;
    if (m_socket && drain) {
        // The socket worker sends queued commands before the close frame.
        // Keep ownership until the next connection or controller teardown.
        m_socket.close();
    } else if (m_socket) {
        (void)m_socket.shutdown();
        m_socket = {};
    }
}

bool StoryboardRenderController::sendCommand(const QString &command, const QJsonObject &data, const QString &requestId) {
    if (!m_socketReady || !m_socketOpen || !m_socket || command.isEmpty() || requestId.isEmpty()) { return false; }
    const QJsonObject payload{{QStringLiteral("command"), command},
                              {QStringLiteral("request_id"), requestId},
                              {QStringLiteral("data"), data}}; // json-boundary: WS command envelope
    const QByteArray encoded = QJsonDocument(payload).toJson(QJsonDocument::Compact);
    return m_socket.sendText(std::string_view(encoded.constData(), static_cast<std::size_t>(encoded.size()))).has_value();
}

void StoryboardRenderController::onModeReady() {
    m_modeTimeout.stop();
    m_socketReady = true;
    if (m_state == QLatin1String("connecting")) {
        setState(QStringLiteral("rendering"));
        if (!sendCommand(QStringLiteral("generate_media"), m_request, m_requestId)) {
            fail(tr("Could not send shot render request."));
            return;
        }
        m_pollTimer.start();
    } else if (m_state == QLatin1String("recovering")) {
        pollGeneration();
        m_pollTimer.start();
    }
}

void StoryboardRenderController::pollGeneration() {
    if (!m_socketReady || m_requestId.isEmpty()) {
        if (m_state == QLatin1String("recovering") && !m_socketOpen) { openTransport(); }
        return;
    }
    if (m_state != QLatin1String("rendering") && m_state != QLatin1String("recovering")) {
        m_pollTimer.stop();
        return;
    }
    m_lookupId = newRequestId();
    (void)sendCommand(QStringLiteral("lookup_generations"),
                      QJsonObject{{QStringLiteral("request_ids"), QJsonArray{m_requestId}}}, m_lookupId);
}

void StoryboardRenderController::onSocketText(const QString &text) {
    const auto doc = QJsonDocument::fromJson(text.toUtf8()); // json-boundary: WS frame decode
    if (!doc.isObject()) { return; }
    const auto frame = doc.object();
    if (frame.value(QLatin1String("message")).toString() == QLatin1String("Mode set to text")) {
        onModeReady();
        return;
    }
    const QString type = frame.value(QLatin1String("type")).toString();
    if (type == QLatin1String("ping")) {
        (void)m_socket.sendText(R"({"type":"pong"})");
        return;
    }
    if (type == QLatin1String("generation_progress") || type == QLatin1String("progress")) {
        const QString reqId = frame.value(QLatin1String("request_id")).toString();
        if (reqId.isEmpty() || reqId == m_requestId) {
            if (frame.contains(QLatin1String("progress")) && frame.value(QLatin1String("progress")).isDouble()) {
                setProgress(std::clamp(frame.value(QLatin1String("progress")).toDouble(), 0.0, 1.0));
            }
        }
        return;
    }
    if (type != QLatin1String("rpc_response")) { return; }
    if (m_state != QLatin1String("rendering") && m_state != QLatin1String("recovering")) { return; }

    const QString frameReqId = frame.value(QLatin1String("request_id")).toString();
    if (frameReqId == m_requestId) {
        m_pollTimer.stop();
        if (frame.value(QLatin1String("error")).isObject()) {
            const auto msg = frame.value(QLatin1String("error")).toObject().value(QLatin1String("message")).toString();
            fail(msg.isEmpty() ? tr("Shot generation failed.") : msg);
            return;
        }
        handleOutcome(frame.value(QLatin1String("result")).toObject());
        return;
    }
    if (frameReqId == m_lookupId) {
        const auto generations = frame.value(QLatin1String("result")).toObject()
                                     .value(QLatin1String("generations")).toArray();
        for (const auto &entry : generations) {
            const auto row = entry.toObject();
            if (row.value(QLatin1String("request_id")).toString() != m_requestId) { continue; }
            const QString status = row.value(QLatin1String("status")).toString();
            if (row.contains(QLatin1String("progress")) && row.value(QLatin1String("progress")).isDouble()) {
                setProgress(std::clamp(row.value(QLatin1String("progress")).toDouble(), 0.0, 1.0));
            }
            if (status == QLatin1String("completed")) {
                m_pollTimer.stop();
                handleOutcome(row);
            } else if (status == QLatin1String("failed") || status == QLatin1String("cancelled") ||
                       status == QLatin1String("interrupted") || status == QLatin1String("needs_attention")) {
                m_pollTimer.stop();
                fail(row.value(QLatin1String("error")).toString(tr("Shot generation did not complete.")));
            }
            break;
        }
    }
}

void StoryboardRenderController::handleOutcome(const QJsonObject &outcome) {
    const auto assets = outcome.value(QLatin1String("asset_ids")).toArray();
    const QString assetId = !assets.isEmpty() ? assets.first().toString() : QString();
    if (assetId.isEmpty()) {
        fail(tr("Shot generation returned no stored asset."));
        return;
    }
    setProgress(1.0);
    const QJsonObject candidate{
        {QStringLiteral("type"), m_kind},
        {QStringLiteral("asset_id"), assetId},
        {QStringLiteral("uri"), QStringLiteral("asset://") + assetId},
        {QStringLiteral("requestId"), m_requestId},
        {QStringLiteral("candidateId"), m_requestId},
        {QStringLiteral("render_inputs"), m_renderInputs},
        {QStringLiteral("metadata"),
         QJsonObject{{QStringLiteral("request"), m_request},
                     {QStringLiteral("generatedAt"), QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs)}}},
    };
    const QJsonObject updated = appendAndSelectCandidate(m_board, m_shotId, m_kind, candidate, m_selectedModel);
    persistBoard(updated, assetId);
}

void StoryboardRenderController::persistBoard(const QJsonObject &nextBoard, const QString &newAssetId) {
    const auto host = m_host.lock();
    const auto documents = m_testDocuments ? m_testDocuments : (host ? host->documents() : nullptr);
    const QString boardId = nextBoard.value(QLatin1String("id")).toString();
    const QString baseUpdatedAt = nextBoard.value(QLatin1String("updatedAt")).toString();
    if (!documents || boardId.isEmpty() || baseUpdatedAt.isEmpty()) {
        fail(tr("Reload the storyboard before saving this change."));
        return;
    }
    closeSocket();
    m_pollTimer.stop();
    setState(QStringLiteral("saving"));

    QJsonObject body; // json-boundary: storyboard save metadata
    if (!nextBoard.value(QLatin1String("name")).toString().trimmed().isEmpty()) {
        body.insert(QStringLiteral("name"), nextBoard.value(QLatin1String("name")));
    }

    nodetool::documents::SaveRequest request;
    request.kind = nodetool::documents::DocumentKind::Storyboard;
    request.id = boardId.toStdString();
    request.base.updatedAt = baseUpdatedAt.toStdString();
    request.mutationId = newMutationId();
    const auto document = nt::qtjson::exactJson(nextBoard.value("document"), m_documentJson);
    const auto encoded = nt::qtjson::withDocument(body, document);
    if (encoded.isEmpty()) { fail(tr("The storyboard could not be encoded.")); return; }
    request.body = rowjson::bytesOf(encoded);

    const quint64 epoch = m_epoch;
    const QPointer<StoryboardRenderController> guard(this);
    m_tasks.push_back(
        documents->save(std::move(request))
            .then(m_receiver, [guard, epoch, nextBoard, document, newAssetId](nodetool::Result<nodetool::documents::SaveResult> reply) {
                if (!guard || guard->m_epoch != epoch) { return; }
                if (!reply) {
                    guard->fail(QString::fromStdString(reply.error().message));
                    return;
                }
                QJsonObject savedBoard = nextBoard;
                if (!reply.value().revision.updatedAt.empty()) {
                    savedBoard.insert(QStringLiteral("updatedAt"),
                                      QString::fromStdString(reply.value().revision.updatedAt));
                }
                guard->m_documentJson = document;
                guard->m_board = savedBoard;
                if (guard->m_storySource) {
                    guard->m_storySource->adoptResult(savedBoard, document);
                }
                if (guard->m_mediaBrowser && !newAssetId.isEmpty()) {
                    guard->m_mediaBrowser->invalidate(newAssetId);
                    guard->m_mediaBrowser->requestThumbnail(newAssetId);
                }
                guard->setError({});
                guard->setProgress(-1.0);
                guard->setState(QStringLiteral("completed"));
                emit guard->saved(savedBoard);
            }));
}

void StoryboardRenderController::accept(const QJsonObject &board, const QString &shotId, const QString &kind, int index) {
    if (busy()) { return; }
    const auto host = m_host.lock();
    const auto documents = m_testDocuments ? m_testDocuments : (host ? host->documents() : nullptr);
    if (!documents) {
        fail(tr("Connect to a server or start the local daemon to select a shot take."));
        return;
    }
    if (host && host->readOnly()) {
        fail(tr("This project is read-only (%1).").arg(host->writerLockError()));
        return;
    }
    if (board.value("id").toString().isEmpty() || board.value("updatedAt").toString().isEmpty()) {
        fail(tr("Reload the storyboard before selecting a shot take."));
        return;
    }
    ++m_epoch;
    clearPendingTasks();
    m_shotId = shotId;
    m_kind = kind;
    setError({});
    setState(QStringLiteral("planning"));
    const QPointer<StoryboardRenderController> guard(this);
    const auto select = [guard, shotId, kind, index](const QJsonObject &fresh) { // json-boundary: storyboard take
        if (!guard) { return; }
        const auto shots = fresh.value(QLatin1String("document")).toObject().value(QLatin1String("shots")).toArray();
        QStringList authorizedIds;
        authorizedIds.reserve(shots.size());
        for (const auto &entry : shots) { authorizedIds.append(entry.toObject().value(QLatin1String("id")).toString()); }
        bool ambiguous = false;
        const QString resolved = resolveResourceId(shotId, authorizedIds, ambiguous);
        if (resolved.isEmpty()) {
            guard->fail(ambiguous ? tr("Shot ID prefix is ambiguous.") : tr("The shot is missing."));
            return;
        }
        guard->m_shotId = resolved;
        bool changedTake = false;
        const auto next = acceptVersionAt(fresh, resolved, kind, index, changedTake);
        if (!changedTake) { guard->setState(QStringLiteral("completed")); return; }
        guard->m_board = next;
        guard->persistBoard(next);
    };
    // The QML projection may have rounded 64-bit fields. Use its ID and
    // revision to select the original document.
    if (m_storySource) {
        const auto loaded = QJsonObject::fromVariantMap(m_storySource->result().toMap()); // json-boundary: loaded storyboard
        if (loaded.value("id") == board.value("id") && loaded.value("updatedAt") == board.value("updatedAt") &&
            !m_storySource->documentBytes().isEmpty()) {
            m_documentJson = m_storySource->documentBytes();
            select(loaded);
            return;
        }
    }
    loadBoard(board, select);
}

bool StoryboardRenderController::isShotRendering(const QString &shotId) const {
    return busy() && !shotId.isEmpty() && m_shotId == shotId;
}

void StoryboardRenderController::cancelShotRender(const QString &shotId) {
    if (shotId.isEmpty() || m_shotId == shotId) { cancel(); }
}

void StoryboardRenderController::cancel() {
    bool queued = false;
    if ((m_state == QLatin1String("rendering") || m_state == QLatin1String("recovering")) &&
        m_socketReady && !m_requestId.isEmpty()) {
        queued = sendCommand(QStringLiteral("cancel_generation"),
                             QJsonObject{{QStringLiteral("request_ids"), QJsonArray{m_requestId}}}, newRequestId());
    }
    ++m_epoch;
    ++m_sidecarGen;
    m_modeTimeout.stop();
    m_pollTimer.stop();
    clearPendingTasks();
    closeSocket(queued);
    setProgress(-1.0);
    setState(QStringLiteral("cancelled"));
}

} // namespace nodetool::node_editor
