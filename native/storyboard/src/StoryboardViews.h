#pragma once

// Immutable value projections of storyboard shots and scenes for typed Qt models
// and selected-item editors. These are read-only projections of StoryWorkspace's
// document; mutations always route through StoryWorkspace operations.
//
// Thread affinity: value types, safe on any thread.

#include <QJsonArray>
#include <QJsonObject>
#include <QList>
#include <QObject>
#include <QString>
#include <QStringList>
#include <QVector>
#include <QtQmlIntegration/qqmlintegration.h>

#include <cmath>

namespace nt::storyboard {

struct ShotView {
    Q_GADGET
    QML_VALUE_TYPE(shotView)
    Q_PROPERTY(QString id MEMBER id CONSTANT)
    Q_PROPERTY(QString sceneId MEMBER sceneId CONSTANT)
    Q_PROPERTY(QString slug MEMBER slug CONSTANT)
    Q_PROPERTY(QString action MEMBER action CONSTANT)
    Q_PROPERTY(QString dialogue MEMBER dialogue CONSTANT)
    Q_PROPERTY(QString narration MEMBER narration CONSTANT)
    Q_PROPERTY(QString motion MEMBER motion CONSTANT)
    Q_PROPERTY(QString endState MEMBER endState CONSTANT)
    Q_PROPERTY(QString sound MEMBER sound CONSTANT)
    Q_PROPERTY(QString notes MEMBER notes CONSTANT)
    Q_PROPERTY(QString cameraFraming MEMBER cameraFraming CONSTANT)
    Q_PROPERTY(QString cameraAngle MEMBER cameraAngle CONSTANT)
    Q_PROPERTY(QString cameraMovement MEMBER cameraMovement CONSTANT)
    Q_PROPERTY(QString cameraLens MEMBER cameraLens CONSTANT)
    Q_PROPERTY(QString cameraEquipment MEMBER cameraEquipment CONSTANT)
    Q_PROPERTY(int index MEMBER index CONSTANT)
    Q_PROPERTY(int sceneNumber MEMBER sceneNumber CONSTANT)
    Q_PROPERTY(int shotNumberInScene MEMBER shotNumberInScene CONSTANT)
    Q_PROPERTY(QString caption MEMBER caption CONSTANT)
    Q_PROPERTY(double durationSeconds MEMBER durationSeconds CONSTANT)
    Q_PROPERTY(double startSeconds MEMBER startSeconds CONSTANT)
    Q_PROPERTY(QString durationSource MEMBER durationSource CONSTANT)
    Q_PROPERTY(QString renderMode MEMBER renderMode CONSTANT)
    Q_PROPERTY(QString status MEMBER status CONSTANT)
    Q_PROPERTY(QString mediaStatus MEMBER mediaStatus CONSTANT)
    Q_PROPERTY(QString failureReason MEMBER failureReason CONSTANT)
    Q_PROPERTY(QString keyframeAssetId MEMBER keyframeAssetId CONSTANT)
    Q_PROPERTY(QString keyframeUri MEMBER keyframeUri CONSTANT)
    Q_PROPERTY(QString clipAssetId MEMBER clipAssetId CONSTANT)
    Q_PROPERTY(QString clipUri MEMBER clipUri CONSTANT)
    Q_PROPERTY(double clipDurationMs MEMBER clipDurationMs CONSTANT)
    Q_PROPERTY(bool hasKeyframe MEMBER hasKeyframe CONSTANT)
    Q_PROPERTY(bool hasClip MEMBER hasClip CONSTANT)
    Q_PROPERTY(bool isGenerating MEMBER isGenerating CONSTANT)
    Q_PROPERTY(bool hasCoveredBy MEMBER hasCoveredBy CONSTANT)
    Q_PROPERTY(QStringList entityIds MEMBER entityIds CONSTANT)
    Q_PROPERTY(QStringList scriptLineIds MEMBER scriptLineIds CONSTANT)
    Q_PROPERTY(QStringList lookPresetIds MEMBER lookPresetIds CONSTANT)
    Q_PROPERTY(QString locationId MEMBER locationId CONSTANT)
    Q_PROPERTY(QString stillModelId MEMBER stillModelId CONSTANT)
    Q_PROPERTY(QString stillModelProvider MEMBER stillModelProvider CONSTANT)
    Q_PROPERTY(QString clipModelId MEMBER clipModelId CONSTANT)
    Q_PROPERTY(QString clipModelProvider MEMBER clipModelProvider CONSTANT)
    Q_PROPERTY(double costEstimate MEMBER costEstimate CONSTANT)
    Q_PROPERTY(QString scriptTextSnapshot MEMBER scriptTextSnapshot CONSTANT)
    Q_PROPERTY(QStringList keyframeVersionAssetIds MEMBER keyframeVersionAssetIds CONSTANT)
    Q_PROPERTY(QStringList keyframeVersionUris MEMBER keyframeVersionUris CONSTANT)
    Q_PROPERTY(QStringList clipVersionAssetIds MEMBER clipVersionAssetIds CONSTANT)
    Q_PROPERTY(QStringList clipVersionUris MEMBER clipVersionUris CONSTANT)
    Q_PROPERTY(QList<double> clipVersionDurations MEMBER clipVersionDurations CONSTANT)
public:
    QString id;
    QString sceneId;
    QString slug;
    QString action;
    QString dialogue;
    QString narration;
    QString motion;
    QString endState;
    QString sound;
    QString notes;
    QString cameraFraming;
    QString cameraAngle;
    QString cameraMovement;
    QString cameraLens;
    QString cameraEquipment;
    int index = 0;
    int sceneNumber = 1;
    int shotNumberInScene = 1;
    QString caption;
    double durationSeconds = 4.0;
    double startSeconds = 0.0;
    QString durationSource;
    QString renderMode = QStringLiteral("keyframe");
    QString status = QStringLiteral("planned");
    QString mediaStatus = QStringLiteral("Planned");
    QString failureReason;
    QString keyframeAssetId;
    QString keyframeUri;
    QString clipAssetId;
    QString clipUri;
    double clipDurationMs = 0.0;
    bool hasKeyframe = false;
    bool hasClip = false;
    bool isGenerating = false;
    bool hasCoveredBy = false;
    QStringList entityIds;
    QStringList scriptLineIds;
    QStringList lookPresetIds;
    QString locationId;
    QString stillModelId;
    QString stillModelProvider;
    QString clipModelId;
    QString clipModelProvider;
    double costEstimate = 0.0;
    QString scriptTextSnapshot;
    QStringList keyframeVersionAssetIds;
    QStringList keyframeVersionUris;
    QStringList clipVersionAssetIds;
    QStringList clipVersionUris;
    QList<double> clipVersionDurations;

    bool operator==(const ShotView& other) const = default;
};

struct SceneView {
    Q_GADGET
    QML_VALUE_TYPE(sceneView)
    Q_PROPERTY(QString id MEMBER id CONSTANT)
    Q_PROPERTY(QString slugline MEMBER slugline CONSTANT)
    Q_PROPERTY(QString lighting MEMBER lighting CONSTANT)
    Q_PROPERTY(QString actId MEMBER actId CONSTANT)
    Q_PROPERTY(int number MEMBER number CONSTANT)
    Q_PROPERTY(int shotCount MEMBER shotCount CONSTANT)
    Q_PROPERTY(double totalDurationSeconds MEMBER totalDurationSeconds CONSTANT)
    Q_PROPERTY(QStringList shotIds MEMBER shotIds CONSTANT)
public:
    QString id;
    QString slugline;
    QString lighting;
    QString actId;
    int number = 1;
    int shotCount = 0;
    double totalDurationSeconds = 0.0;
    QStringList shotIds;

    bool operator==(const SceneView& other) const = default;
};

inline QString extractAssetId(const QJsonObject& mediaRef) {
    const QString id = mediaRef.value(u"asset_id").toString().trimmed();
    if (!id.isEmpty()) {
        return id;
    }
    const QString uri = mediaRef.value(u"uri").toString().trimmed();
    if (uri.startsWith(QLatin1String("asset://"))) {
        return uri.mid(8).trimmed();
    }
    return {};
}

inline QStringList stringListFromArray(const QJsonArray& arr) {
    QStringList out;
    out.reserve(arr.size());
    for (const auto& entry : arr) {
        const QString s = entry.toString();
        if (!s.isEmpty()) {
            out.append(s);
        }
    }
    return out;
}

inline void projectMediaVersions(
    const QJsonArray& arr,
    bool isClip,
    double fallbackDurationSec,
    QStringList& assetIdsOut,
    QStringList& urisOut,
    QList<double>* durationsOut) {
    assetIdsOut.reserve(arr.size());
    urisOut.reserve(arr.size());
    if (durationsOut != nullptr) {
        durationsOut->reserve(arr.size());
    }
    for (const auto& entry : arr) {
        if (!entry.isObject()) {
            continue;
        }
        const QJsonObject obj = entry.toObject();
        const QString assetId = extractAssetId(obj);
        const QString uri = obj.value(u"uri").toString();
        if (assetId.isEmpty() && uri.isEmpty()) {
            continue;
        }
        assetIdsOut.append(assetId);
        urisOut.append(uri);
        if (isClip && durationsOut != nullptr) {
            const double durMs = obj.value(u"duration_ms").toDouble(0.0);
            const double durSec = obj.value(u"duration").toDouble(0.0);
            const double resolvedSec = durSec > 0.0
                ? durSec
                : (durMs > 0.0 ? durMs / 1000.0 : fallbackDurationSec);
            durationsOut->append(resolvedSec > 0.0 ? resolvedSec : 0.0);
        }
    }
}

inline QString computeMediaStatus(const ShotView& shot) {
    if (shot.isGenerating) {
        return shot.status == QLatin1String("clip_generating")
            ? QStringLiteral("Rendering clip")
            : QStringLiteral("Rendering still");
    }
    if (shot.status == QLatin1String("failed")) {
        return QStringLiteral("Failed");
    }
    if (shot.hasClip) {
        return QStringLiteral("Clip");
    }
    if (shot.hasCoveredBy) {
        return QStringLiteral("Covered");
    }
    if (shot.hasKeyframe) {
        return QStringLiteral("Still");
    }
    return QStringLiteral("Planned");
}

struct StoryboardProjection {
    QVector<ShotView> shots;
    QVector<SceneView> scenes;
    double totalDurationSeconds = 0.0;
    int clipCount = 0;
    int stillCount = 0;
    int unrenderedCount = 0;
};

inline StoryboardProjection projectStoryboardDocument(const QJsonObject& doc) {
    StoryboardProjection result;
    const QJsonArray rawShots = doc.value(u"shots").toArray();
    const QJsonArray rawScenes = doc.value(u"screenplay").toObject().value(u"scenes").toArray();

    QHash<QString, QJsonObject> sceneMetaById;
    QStringList orderedSceneIds;
    for (const auto& entry : rawScenes) {
        const QJsonObject sc = entry.toObject();
        const QString sid = sc.value(u"id").toString();
        if (!sid.isEmpty() && !sceneMetaById.contains(sid)) {
            sceneMetaById.insert(sid, sc);
            orderedSceneIds.append(sid);
        }
    }

    // Group shots by scene_id preserving first-seen order (matches shotDraft.js sceneOrder).
    QHash<QString, QVector<QJsonObject>> grouped;
    QStringList groupOrder;
    for (const auto& entry : rawShots) {
        const QJsonObject s = entry.toObject();
        const QString sid = s.value(u"scene_id").toString();
        if (!grouped.contains(sid)) {
            groupOrder.append(sid);
        }
        grouped[sid].append(s);
    }

    result.shots.reserve(rawShots.size());
    result.scenes.reserve(groupOrder.size());

    double runningStart = 0.0;
    int flatIndex = 0;
    for (int gi = 0; gi < groupOrder.size(); ++gi) {
        const QString& sid = groupOrder.at(gi);
        const QJsonObject scMeta = sceneMetaById.value(sid);
        SceneView sceneView;
        sceneView.id = sid;
        sceneView.slugline = scMeta.value(u"slugline").toString();
        sceneView.lighting = scMeta.value(u"lighting").toString();
        sceneView.actId = scMeta.value(u"act_id").toString();
        sceneView.number = gi + 1;

        const auto& sceneShots = grouped.value(sid);
        sceneView.shotCount = static_cast<int>(sceneShots.size());
        sceneView.shotIds.reserve(sceneShots.size());

        for (int si = 0; si < sceneShots.size(); ++si) {
            const QJsonObject& s = sceneShots.at(si);
            ShotView view;
            view.id = s.value(u"id").toString();
            view.sceneId = sid;
            view.slug = s.value(u"slug").toString();
            view.action = s.value(u"action").toString();
            view.dialogue = s.value(u"dialogue").toString();
            view.narration = s.value(u"narration").toString();
            view.motion = s.value(u"motion").toString();
            view.endState = s.value(u"end_state").toString();
            view.sound = s.value(u"sound").toString();
            view.notes = s.value(u"notes").toString();

            const QJsonValue camVal = s.value(u"camera");
            if (camVal.isObject()) {
                const QJsonObject cam = camVal.toObject();
                view.cameraFraming = cam.value(u"framing").toString();
                view.cameraAngle = cam.value(u"angle").toString();
                view.cameraMovement = cam.value(u"movement").toString();
                view.cameraLens = cam.value(u"lens").toString();
                view.cameraEquipment = cam.value(u"equipment").toString();
            } else if (camVal.isString()) {
                view.cameraMovement = camVal.toString().trimmed();
            }

            view.index = flatIndex++;
            view.sceneNumber = gi + 1;
            view.shotNumberInScene = si + 1;
            view.caption = QStringLiteral("Scene %1 | Shot %2").arg(view.sceneNumber).arg(view.shotNumberInScene);

            const double rawDur = s.value(u"duration_seconds").toDouble(4.0);
            view.durationSeconds = (rawDur > 0.0) ? rawDur : 4.0;
            view.startSeconds = runningStart;
            runningStart += view.durationSeconds;
            sceneView.totalDurationSeconds += view.durationSeconds;

            view.durationSource = s.value(u"duration_source").toString();
            const QString rm = s.value(u"render_mode").toString();
            view.renderMode = rm.isEmpty() ? QStringLiteral("keyframe") : rm;
            const QString st = s.value(u"status").toString();
            view.status = st.isEmpty() ? QStringLiteral("planned") : st;
            view.failureReason = s.value(u"failure_reason").toString();
            view.isGenerating = view.status == QLatin1String("keyframe_generating") ||
                                view.status == QLatin1String("clip_generating");
            view.hasCoveredBy = s.value(u"covered_by").isObject();

            if (s.value(u"keyframe").isObject()) {
                const QJsonObject kf = s.value(u"keyframe").toObject();
                view.keyframeAssetId = extractAssetId(kf);
                view.keyframeUri = kf.value(u"uri").toString();
                view.hasKeyframe = !view.keyframeAssetId.isEmpty();
            }
            if (s.value(u"clip").isObject()) {
                const QJsonObject cl = s.value(u"clip").toObject();
                view.clipAssetId = extractAssetId(cl);
                view.clipUri = cl.value(u"uri").toString();
                const double durMs = cl.value(u"duration_ms").toDouble(0.0);
                const double durSec = cl.value(u"duration").toDouble(0.0);
                view.clipDurationMs = durMs > 0.0 ? durMs : ((durSec > 0.0 ? durSec : view.durationSeconds) * 1000.0);
                view.hasClip = !view.clipAssetId.isEmpty();
            }

            view.mediaStatus = computeMediaStatus(view);
            view.entityIds = stringListFromArray(s.value(u"entity_ids").toArray());
            view.scriptLineIds = stringListFromArray(s.value(u"script_line_ids").toArray());
            view.lookPresetIds = stringListFromArray(s.value(u"look_preset_ids").toArray());
            view.locationId = s.value(u"location_id").toString();
            if (s.value(u"still_model").isObject()) {
                const QJsonObject sm = s.value(u"still_model").toObject();
                view.stillModelId = sm.value(u"id").toString();
                view.stillModelProvider = sm.value(u"provider").toString();
            }
            if (s.value(u"clip_model").isObject()) {
                const QJsonObject cm = s.value(u"clip_model").toObject();
                view.clipModelId = cm.value(u"id").toString();
                view.clipModelProvider = cm.value(u"provider").toString();
            }
            const double cost = s.value(u"cost_estimate").toDouble(0.0);
            view.costEstimate = (std::isfinite(cost) && cost > 0.0) ? cost : 0.0;
            view.scriptTextSnapshot = s.value(u"script_text_snapshot").toString();
            if (s.value(u"keyframe_versions").isArray()) {
                projectMediaVersions(
                    s.value(u"keyframe_versions").toArray(),
                    false,
                    view.durationSeconds,
                    view.keyframeVersionAssetIds,
                    view.keyframeVersionUris,
                    nullptr);
            }
            if (s.value(u"clip_versions").isArray()) {
                projectMediaVersions(
                    s.value(u"clip_versions").toArray(),
                    true,
                    view.durationSeconds,
                    view.clipVersionAssetIds,
                    view.clipVersionUris,
                    &view.clipVersionDurations);
            }

            if (view.hasClip) {
                ++result.clipCount;
            } else if (view.hasKeyframe) {
                ++result.stillCount;
            } else {
                ++result.unrenderedCount;
            }

            sceneView.shotIds.append(view.id);
            result.shots.append(std::move(view));
        }
        result.scenes.append(std::move(sceneView));
    }

    result.totalDurationSeconds = runningStart;
    return result;
}

} // namespace nt::storyboard

Q_DECLARE_METATYPE(nt::storyboard::ShotView)
Q_DECLARE_METATYPE(nt::storyboard::SceneView)
