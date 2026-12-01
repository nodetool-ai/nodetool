#include "Model3dBridge.h"

#include "Model3dCameraMoves.h"
#include "edit/ClipChromeEdits.h"
#include "render3d/GltfLoader.h"
#include "scene/Animation.h"

#include <QCoreApplication>
#include <QDateTime>
#include <QFileInfo>
#include <QJsonObject>
#include <QThreadPool>
#include <QUuid>

#include <algorithm>
#include <array>
#include <cmath>
#include <mutex>
#include <optional>
#include <vector>

// Per-TimelineModel camera drag toggle state, parent-owned by TimelineModel.
// Thread affinity: UI thread only.
class Model3dCameraDragState : public QObject {
    Q_OBJECT
public:
    explicit Model3dCameraDragState(QObject* parent) : QObject(parent) {}

    bool enabled() const { return m_enabled; }
    void setEnabled(bool enabled) {
        if (m_enabled == enabled) {
            return;
        }
        m_enabled = enabled;
        emit changed();
    }

signals:
    void changed();

private:
    bool m_enabled = false;
};

struct Model3dBridge::AsyncState {
    // Guards `cancelled` between ~Model3dBridge() (UI thread) and QThreadPool workers.
    std::mutex mutex;
    bool cancelled = false;
};

namespace {

namespace schema = nt::schema;

constexpr int kMaxMetadataCacheEntries = 64;

template <typename T>
T absentStruct() {
    T value{};
    if constexpr (requires { value.omittedFields_.set(); }) {
        value.omittedFields_.set();
    }
    return value;
}

schema::ClipModel3DStyle defaultModel3dStyle() {
    schema::ClipModel3DCamera cam{};
    cam = cam.withMode(schema::ClipModel3DCameraMode::Orbit)
              .withAzimuthDeg(45.0)
              .withElevationDeg(25.0)
              .withFovDeg(35.0)
              .withZoom(1.0);
    schema::ClipModel3DAnimation anim{};
    anim = anim.withLoop(true).withSpeed(1.0);
    schema::ClipModel3DStyleBackgroundTrue bg{};
    bg = bg.withTransparent(true);
    schema::ClipModel3DStyle style{};
    style = style.withCamera(std::move(cam))
                .withAnimation(std::move(anim))
                .withLighting(schema::ClipModel3DStyleLighting::Studio)
                .withLightIntensity(1.0)
                .withBackground(std::move(bg));
    return style;
}

bool isKeyAnimation(const schema::ClipAnimation& animation) {
    return animation.presetOr() == u"custom" && animation.roleOr() == u"emphasis" && animation.delayMsOr(0) == 0 &&
           animation.params && animation.params->toObject().value(u"keyframed") == QJsonValue(true);
}

std::optional<std::size_t> keyAnimationIndex(const schema::TimelineClip& clip) {
    if (!clip.animations) {
        return std::nullopt;
    }
    for (std::size_t i = 0; i < clip.animations->size(); ++i) {
        if (isKeyAnimation((*clip.animations)[i])) {
            return i;
        }
    }
    return std::nullopt;
}

double evalCurveAtMs(const schema::TimelineClip& clip, const QString& property, double atMs, double durationMs) {
    const auto idx = keyAnimationIndex(clip);
    if (!idx) {
        return 0.0;
    }
    const auto& anim = (*clip.animations)[*idx];
    if (!anim.custom) {
        return 0.0;
    }
    const auto& curves = anim.custom->get().curves;
    for (const auto& curve : curves) {
        if (!curve.has(schema::AnimationPropertyCurve::Field::Property) || curve.property != property) {
            continue;
        }
        if (curve.keyframes.empty()) {
            return 0.0;
        }
        std::vector<schema::AnimationKeyframe> keys(curve.keyframes.begin(), curve.keyframes.end());
        std::stable_sort(keys.begin(), keys.end(),
                         [](const auto& a, const auto& b) { return a.tOr(0.0) < b.tOr(0.0); });
        const double t = durationMs > 0.0 ? std::clamp(atMs / durationMs, 0.0, 1.0) : 0.0;
        if (t <= keys.front().tOr(0.0)) {
            return keys.front().valueOr(0.0);
        }
        if (t >= keys.back().tOr(0.0)) {
            return keys.back().valueOr(0.0);
        }
        const std::optional<QString> overrideEasing = anim.easing;
        for (std::size_t i = 1; i < keys.size(); ++i) {
            const auto& b = keys[i];
            if (t > b.tOr(0.0)) {
                continue;
            }
            const auto& a = keys[i - 1];
            const double span = b.tOr(0.0) - a.tOr(0.0);
            const QString easing = overrideEasing ? *overrideEasing : (b.easing ? *b.easing : QStringLiteral("linear"));
            const double f = span > 0.0 ? nt::scene::ease(easing.toStdString(), (t - a.tOr(0.0)) / span) : 1.0;
            return a.valueOr(0.0) + (b.valueOr(0.0) - a.valueOr(0.0)) * f;
        }
        return keys.back().valueOr(0.0);
    }
    return 0.0;
}

template <typename T>
schema::List<T> toSchemaList(const std::vector<T>& items) {
    schema::List<T> list;
    for (const auto& item : items) {
        list = list.push_back(item);
    }
    return list;
}

QString unitString(nt::keyframes::Model3dCameraMoveUnit unit) {
    switch (unit) {
        case nt::keyframes::Model3dCameraMoveUnit::Degrees:
            return QStringLiteral("degrees");
        case nt::keyframes::Model3dCameraMoveUnit::Distance:
            return QStringLiteral("distance");
        case nt::keyframes::Model3dCameraMoveUnit::Factor:
            return QStringLiteral("factor");
    }
    return QStringLiteral("degrees");
}

QString metadataCacheKeyForFile(const QString& path) {
    const QFileInfo info(path);
    if (!info.exists()) {
        return path;
    }
    return QStringLiteral("%1|%2|%3")
        .arg(info.canonicalFilePath().isEmpty() ? path : info.canonicalFilePath())
        .arg(info.size())
        .arg(info.lastModified().toMSecsSinceEpoch());
}

}  // namespace

Model3dBridge::Model3dBridge(QObject* parent)
    : QObject(parent), m_asyncState(std::make_shared<AsyncState>()) {}

Model3dBridge::~Model3dBridge() {
    {
        const std::lock_guard<std::mutex> lock(m_asyncState->mutex);
        m_asyncState->cancelled = true;
    }
    disconnect(m_clipConnection);
    disconnect(m_docReplacedConnection);
    disconnect(m_dragStateConnection);
}

void Model3dBridge::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) {
        return;
    }
    const bool prevDrag = cameraDragEnabled();
    disconnect(m_clipConnection);
    disconnect(m_docReplacedConnection);
    disconnect(m_dragStateConnection);
    m_clipConnection = {};
    m_docReplacedConnection = {};
    m_dragStateConnection = {};
    m_connectedClipId.clear();

    m_timeline = timeline;
    updateTimelineConnections();
    emit timelineChanged();
    if (cameraDragEnabled() != prevDrag) {
        emit cameraDragEnabledChanged();
    }
    refreshFromClip();
}

void Model3dBridge::setClipId(const QString& clipId) {
    if (m_clipId == clipId) {
        return;
    }
    m_clipId = clipId;
    updateTimelineConnections();
    emit clipIdChanged();
    refreshFromClip();
}

void Model3dBridge::setAssetPath(const QString& path) {
    if (m_explicitAssetPath == path && m_activeAssetPath == path) {
        return;
    }
    m_explicitAssetPath = path;
    if (!path.isEmpty()) {
        if (m_activeAssetPath != path) {
            m_activeAssetPath = path;
            emit assetPathChanged();
        }
        if (m_metadataEnabled) {
            loadMetadataForPath(path);
        }
    } else {
        refreshFromClip();
    }
}

void Model3dBridge::setMetadataEnabled(bool enabled) {
    if (m_metadataEnabled == enabled) {
        return;
    }
    m_metadataEnabled = enabled;
    emit metadataEnabledChanged();
    if (m_metadataEnabled && !m_activeAssetPath.isEmpty()) {
        loadMetadataForPath(m_activeAssetPath);
    }
}

Model3dCameraDragState* Model3dBridge::dragState() const {
    if (!m_timeline) {
        return nullptr;
    }
    if (auto* existing = m_timeline->findChild<Model3dCameraDragState*>(QString(), Qt::FindDirectChildrenOnly)) {
        return existing;
    }
    // NOLINT(cppcoreguidelines-owning-memory): parented to m_timeline
    return new Model3dCameraDragState(m_timeline);
}

bool Model3dBridge::cameraDragEnabled() const {
    if (auto* state = dragState()) {
        return state->enabled();
    }
    return m_localCameraDragEnabled;
}

void Model3dBridge::setCameraDragEnabled(bool enabled) {
    if (auto* state = dragState()) {
        if (!m_dragStateConnection) {
            m_dragStateConnection =
                connect(state, &Model3dCameraDragState::changed, this, &Model3dBridge::cameraDragEnabledChanged);
        }
        state->setEnabled(enabled);
        return;
    }
    if (m_localCameraDragEnabled == enabled) {
        return;
    }
    m_localCameraDragEnabled = enabled;
    emit cameraDragEnabledChanged();
}

void Model3dBridge::updateTimelineConnections() {
    if (!m_timeline) {
        return;
    }
    if (!m_docReplacedConnection) {
        m_docReplacedConnection = connect(m_timeline, &TimelineModel::documentReplaced, this, [this] {
            m_connectedClipId.clear();
            updateTimelineConnections();
            refreshFromClip();
        });
    }
    if (!m_dragStateConnection) {
        if (auto* state = dragState()) {
            m_dragStateConnection =
                connect(state, &Model3dCameraDragState::changed, this, &Model3dBridge::cameraDragEnabledChanged);
        }
    }
    if (m_clipId != m_connectedClipId || (!m_clipId.isEmpty() && !m_clipConnection)) {
        disconnect(m_clipConnection);
        m_clipConnection = m_clipId.isEmpty()
                               ? QMetaObject::Connection{}
                               : connect(m_timeline->clipNotifier(m_clipId), &ChangeKeyNotifier::changed, this,
                                         [this](const ChangeSet&) { refreshFromClip(); });
        m_connectedClipId = m_clipId;
    }
}

void Model3dBridge::refreshFromClip() {
    bool nextBaked = false;
    QString resolvedPath = m_explicitAssetPath;
    if (m_timeline && !m_clipId.isEmpty()) {
        if (const auto* schemaClip = m_timeline->findSchemaClip(m_clipId)) {
            if (const auto& styleOpt = schemaClip->model3dStyle()) {
                const auto& style = styleOpt->get();
                nextBaked = style.bake.has_value() && !style.bake->get().assetIdOr().isEmpty();
            }
            if (resolvedPath.isEmpty()) {
                resolvedPath = schemaClip->extras.value(QStringLiteral("mediaPath")).toString();
            }
        }
        if (resolvedPath.isEmpty()) {
            if (const nt::Clip* projected = m_timeline->findClip(m_clipId); projected && !projected->mediaPath.empty()) {
                resolvedPath = QString::fromStdString(projected->mediaPath);
            }
        }
    }

    if (nextBaked != m_baked) {
        m_baked = nextBaked;
        emit bakedChanged();
    }

    if (resolvedPath != m_activeAssetPath) {
        m_activeAssetPath = resolvedPath;
        emit assetPathChanged();
    }

    if (!m_metadataEnabled) {
        return;
    }
    if (resolvedPath.isEmpty()) {
        clearMetadata();
        return;
    }
    loadMetadataForPath(resolvedPath);
}

void Model3dBridge::clearMetadata() {
    ++m_requestGeneration;
    m_loadedCacheKey.clear();
    const bool changed = !m_cameraNames.isEmpty() || !m_animationNames.isEmpty() || !m_bounds.isEmpty() ||
                         m_status != u"ready" || !m_statusMessage.isEmpty();
    m_cameraNames.clear();
    m_animationNames.clear();
    m_bounds.clear();
    m_status = QStringLiteral("ready");
    m_statusMessage.clear();
    if (changed) {
        emit metadataChanged();
    }
}

void Model3dBridge::applyMetadata(const CachedMetadata& metadata) {
    m_loadedCacheKey = metadata.cacheKey;
    m_cameraNames = metadata.cameraNames;
    m_animationNames = metadata.animationNames;
    m_bounds = metadata.bounds;
    m_status = metadata.status;
    m_statusMessage = metadata.statusMessage;
    emit metadataChanged();
}

void Model3dBridge::loadMetadataForPath(const QString& path) {
    const QString cacheKey = metadataCacheKeyForFile(path);
    if (cacheKey == m_loadedCacheKey && m_status != u"loading") {
        return;
    }
    if (const auto it = m_cache.constFind(cacheKey); it != m_cache.constEnd()) {
        applyMetadata(*it);
        return;
    }

    const std::uint64_t generation = ++m_requestGeneration;
    m_loadedCacheKey = cacheKey;
    m_cameraNames.clear();
    m_animationNames.clear();
    m_bounds.clear();
    m_status = QStringLiteral("loading");
    m_statusMessage.clear();
    emit metadataChanged();

    const QPointer<Model3dBridge> weakSelf(this);
    const std::shared_ptr<AsyncState> state = m_asyncState;
    QThreadPool::globalInstance()->start([weakSelf, state, path, cacheKey, generation]() {
        {
            const std::lock_guard<std::mutex> lock(state->mutex);
            if (state->cancelled) {
                return;
            }
        }
        const auto loaded = nt::render3d::loadModel3dFromFile(path);

        CachedMetadata result;
        result.cacheKey = cacheKey;
        if (loaded.ok()) {
            const auto& model = *loaded.model;
            result.cameraNames.reserve(static_cast<qsizetype>(model.cameraNames.size()));
            for (const auto& name : model.cameraNames) {
                result.cameraNames.append(QString::fromStdString(name));
            }
            result.animationNames.reserve(static_cast<qsizetype>(model.animationNames.size()));
            for (const auto& name : model.animationNames) {
                result.animationNames.append(QString::fromStdString(name));
            }
            if (model.bounds.valid) {
                result.bounds = QVariantMap{
                    {QStringLiteral("center"), QVariantList{static_cast<double>(model.bounds.center[0]),
                                                            static_cast<double>(model.bounds.center[1]),
                                                            static_cast<double>(model.bounds.center[2])}},
                    {QStringLiteral("radius"), static_cast<double>(model.bounds.radius)},
                    {QStringLiteral("min"), QVariantList{static_cast<double>(model.bounds.min[0]),
                                                         static_cast<double>(model.bounds.min[1]),
                                                         static_cast<double>(model.bounds.min[2])}},
                    {QStringLiteral("max"), QVariantList{static_cast<double>(model.bounds.max[0]),
                                                         static_cast<double>(model.bounds.max[1]),
                                                         static_cast<double>(model.bounds.max[2])}},
                };
            }
            result.status = QStringLiteral("ready");
        } else {
            result.status = QStringLiteral("unavailable");
            result.statusMessage = QString::fromStdString(loaded.error);
        }

        const std::lock_guard<std::mutex> lock(state->mutex);
        if (state->cancelled) {
            return;
        }
        auto* app = QCoreApplication::instance();
        if (!app) {
            return;
        }
        QMetaObject::invokeMethod(
            app,
            [weakSelf, generation, result = std::move(result)]() {
                if (!weakSelf || weakSelf->m_requestGeneration != generation) {
                    return;
                }
                if (weakSelf->m_cache.size() >= kMaxMetadataCacheEntries) {
                    weakSelf->m_cache.clear();
                }
                weakSelf->m_cache.insert(result.cacheKey, result);
                weakSelf->applyMetadata(result);
            },
            Qt::QueuedConnection);
    });
}

QVariantList Model3dBridge::cameraMoveSpecs() const {
    const auto& specs = nt::keyframes::model3dCameraMoveSpecs();
    QVariantList out;
    out.reserve(static_cast<qsizetype>(specs.size()));
    for (const auto& spec : specs) {
        out.append(QVariantMap{
            {QStringLiteral("id"), spec.idString},
            {QStringLiteral("label"), spec.label},
            {QStringLiteral("unit"), unitString(spec.unit)},
            {QStringLiteral("defaultAmount"), spec.defaultAmount},
            {QStringLiteral("describe"), spec.describe},
            {QStringLiteral("properties"), spec.properties},
            {QStringLiteral("sampled"), spec.sampled},
        });
    }
    return out;
}

QVariantMap Model3dBridge::orbitToFree(const QVariantMap& orbitCamera, double aspect) const {
    const auto readDouble = [](const QVariantMap& map, const QString& key, double fallback) {
        if (!map.contains(key)) {
            return fallback;
        }
        bool ok = false;
        const double value = map.value(key).toDouble(&ok);
        return ok && std::isfinite(value) ? value : fallback;
    };

    nt::keyframes::Model3dOrbitCamera orbit;
    orbit.azimuthDeg = readDouble(orbitCamera, QStringLiteral("azimuthDeg"), 45.0);
    orbit.elevationDeg = readDouble(orbitCamera, QStringLiteral("elevationDeg"), 25.0);
    orbit.fovDeg = readDouble(orbitCamera, QStringLiteral("fovDeg"), 35.0);
    orbit.zoom = readDouble(orbitCamera, QStringLiteral("zoom"), 1.0);
    const auto offsetList = orbitCamera.value(QStringLiteral("targetOffset")).toList();
    if (offsetList.size() == 3) {
        orbit.targetOffset = {offsetList[0].toDouble(), offsetList[1].toDouble(), offsetList[2].toDouble()};
    }

    nt::keyframes::Model3dOrbitFit fit;
    const auto centerList = m_bounds.value(QStringLiteral("center")).toList();
    if (centerList.size() == 3) {
        fit.center = {centerList[0].toDouble(), centerList[1].toDouble(), centerList[2].toDouble()};
    }
    const double r = readDouble(m_bounds, QStringLiteral("radius"), 1.0);
    if (r > 0.0) {
        fit.radius = r;
    }
    if (std::isfinite(aspect) && aspect > 0.0) {
        fit.aspect = aspect;
    }

    const auto pose = nt::keyframes::orbitCameraToFree(orbit, fit);
    return QVariantMap{
        {QStringLiteral("mode"), QStringLiteral("free")},
        {QStringLiteral("position"), QVariantList{pose.position[0], pose.position[1], pose.position[2]}},
        {QStringLiteral("target"), QVariantList{pose.target[0], pose.target[1], pose.target[2]}},
        {QStringLiteral("rollDeg"), pose.rollDeg},
        {QStringLiteral("fovDeg"), pose.fovDeg},
    };
}

bool Model3dBridge::applyCameraMove(const QString& clipId, const QString& moveId, double amount, double startMs,
                                    double durationMs, const QString& easing) {
    if (!m_timeline || m_timeline->readOnly() || !std::isfinite(amount) || !std::isfinite(startMs) ||
        !std::isfinite(durationMs) || !(durationMs > 0.0)) {
        return false;
    }
    const auto moveEnum = nt::keyframes::model3dCameraMoveIdFromString(moveId);
    if (!moveEnum) {
        return false;
    }
    const auto beforeRoot = m_timeline->root();
    const auto clipIndex = nt::edit::chrome::findClipRow(beforeRoot, clipId);
    if (!clipIndex) {
        return false;
    }
    const auto& clip = beforeRoot->clips[*clipIndex].get();
    if (nt::edit::chrome::clipOrTrackLocked(beforeRoot, clip)) {
        return false;
    }
    if (!clip.model3dStyle()) {
        return false;
    }
    const auto& style = clip.model3dStyle()->get();
    if (style.camera.modeOr() != u"free") {
        return false;
    }
    const double clipDuration = clip.durationMsOr(0.0);
    if (!(clipDuration > 0.0)) {
        return false;
    }
    const double moveStart = std::clamp(startMs, 0.0, clipDuration);
    const double moveEnd = std::clamp(moveStart + durationMs, 0.0, clipDuration);
    if (!(moveEnd > moveStart)) {
        return false;
    }

    // Start pose = clip's free camera folded with any existing keyframes at moveStart.
    nt::keyframes::Model3dFreeCameraPose startPose;
    startPose.position = style.camera.position.value_or(nt::keyframes::kDefaultFreeCameraPosition);
    startPose.target = style.camera.target.value_or(nt::keyframes::kDefaultFreeCameraTarget);
    startPose.rollDeg = style.camera.rollDegOr(0.0);
    startPose.fovDeg = style.camera.fovDegOr(35.0);

    startPose.position[0] += evalCurveAtMs(clip, QStringLiteral("cameraPosX"), moveStart, clipDuration);
    startPose.position[1] += evalCurveAtMs(clip, QStringLiteral("cameraPosY"), moveStart, clipDuration);
    startPose.position[2] += evalCurveAtMs(clip, QStringLiteral("cameraPosZ"), moveStart, clipDuration);
    startPose.target[0] += evalCurveAtMs(clip, QStringLiteral("cameraTargetX"), moveStart, clipDuration);
    startPose.target[1] += evalCurveAtMs(clip, QStringLiteral("cameraTargetY"), moveStart, clipDuration);
    startPose.target[2] += evalCurveAtMs(clip, QStringLiteral("cameraTargetZ"), moveStart, clipDuration);
    startPose.rollDeg += evalCurveAtMs(clip, QStringLiteral("cameraRoll"), moveStart, clipDuration);
    startPose.fovDeg = std::clamp(
        startPose.fovDeg + evalCurveAtMs(clip, QStringLiteral("cameraFov"), moveStart, clipDuration), 1.0, 170.0);

    const auto generated =
        nt::keyframes::model3dCameraMoveCurves(*moveEnum, startPose, moveStart, moveEnd, amount, easing);
    if (generated.empty()) {
        return false;
    }

    schema::TimelineClip next = clip;
    auto animations = next.animations ? *next.animations : schema::List<schema::ClipAnimation>{};
    const auto animIdx = keyAnimationIndex(next);

    std::vector<schema::AnimationPropertyCurve> curves;
    if (animIdx && animations[*animIdx].custom) {
        const auto& existing = animations[*animIdx].custom->get().curves;
        curves.assign(existing.begin(), existing.end());
    }

    const double tol = 0.5 / clipDuration;
    const double startT = std::clamp(moveStart / clipDuration, 0.0, 1.0);
    const double endT = std::clamp(moveEnd / clipDuration, 0.0, 1.0);

    for (const auto& genCurve : generated) {
        const double baseOffset = evalCurveAtMs(clip, genCurve.property, moveStart, clipDuration);
        std::vector<schema::AnimationKeyframe> mergedKeys;
        auto existingIt = std::find_if(curves.begin(), curves.end(), [&](const auto& c) {
            return c.has(schema::AnimationPropertyCurve::Field::Property) && c.property == genCurve.property;
        });
        if (existingIt != curves.end()) {
            for (const auto& kf : existingIt->keyframes) {
                const double kt = kf.tOr(0.0);
                if (kt < startT - tol || kt > endT + tol) {
                    mergedKeys.push_back(kf);
                }
            }
        }
        for (const auto& gkf : genCurve.keyframes) {
            auto kf = absentStruct<schema::AnimationKeyframe>()
                          .withT(std::clamp(gkf.atMs / clipDuration, 0.0, 1.0))
                          .withValue(baseOffset + gkf.value);
            if (!gkf.easing.isEmpty()) {
                kf.easing = gkf.easing;
            }
            mergedKeys.push_back(std::move(kf));
        }
        std::stable_sort(mergedKeys.begin(), mergedKeys.end(),
                         [](const auto& a, const auto& b) { return a.tOr(0.0) < b.tOr(0.0); });

        auto updatedCurve = absentStruct<schema::AnimationPropertyCurve>()
                                .withProperty(genCurve.property)
                                .withKeyframes(toSchemaList(mergedKeys));
        if (existingIt != curves.end()) {
            *existingIt = std::move(updatedCurve);
        } else {
            curves.push_back(std::move(updatedCurve));
        }
    }

    auto anim = animIdx ? animations[*animIdx] : absentStruct<schema::ClipAnimation>();
    if (!anim.has(schema::ClipAnimation::Field::Id) && !anim.extras.contains(QStringLiteral("id"))) {
        anim = anim.withId(QUuid::createUuid().toString(QUuid::Id128));
    }
    anim = anim.withRole(schema::ClipAnimationRole::Emphasis)
               .withPreset(QStringLiteral("custom"))
               .withDurationMs(clipDuration);
    anim.delayMs = 0.0;
    schema::dropExtrasKey(anim.extras, QStringLiteral("delayMs"));
    anim.enabled = true;
    schema::dropExtrasKey(anim.extras, QStringLiteral("enabled"));
    anim.params = QJsonValue(QJsonObject{{QStringLiteral("keyframed"), true}});
    schema::dropExtrasKey(anim.extras, QStringLiteral("params"));

    auto custom = anim.custom ? anim.custom->get() : absentStruct<schema::CustomClipAnimation>();
    custom.curves = toSchemaList(curves);
    custom.setOmitted(schema::CustomClipAnimation::Field::Curves, false);
    schema::dropExtrasKey(custom.extras, QStringLiteral("curves"));
    anim.custom = schema::Box<schema::CustomClipAnimation>(std::move(custom));
    schema::dropExtrasKey(anim.extras, QStringLiteral("custom"));

    animations = animIdx ? animations.set(*animIdx, std::move(anim)) : animations.push_back(std::move(anim));
    next.animations = std::move(animations);
    schema::dropExtrasKey(next.extras, QStringLiteral("animations"));

    const auto afterRoot = nt::edit::chrome::replaceClipRow(beforeRoot, *clipIndex, std::move(next));
    if (!afterRoot) {
        return false;
    }
    return m_timeline->commitRoot(QStringLiteral("Apply camera move"), beforeRoot, afterRoot) != 0;
}

bool Model3dBridge::setReferencePass(const QString& clipId, const QString& pass) {
    if (!m_timeline || m_timeline->readOnly()) {
        return false;
    }
    const bool isBeauty = (pass == u"beauty");
    const auto parsedPass = isBeauty ? std::nullopt : schema::fromJsonString_ClipModel3DStyleReferencePass(pass);
    if (!isBeauty && !parsedPass) {
        return false;
    }

    const auto beforeRoot = m_timeline->root();
    const auto clipIndex = nt::edit::chrome::findClipRow(beforeRoot, clipId);
    if (!clipIndex) {
        return false;
    }
    const auto& clip = beforeRoot->clips[*clipIndex].get();
    if (nt::edit::chrome::clipOrTrackLocked(beforeRoot, clip)) {
        return false;
    }

    auto style = clip.model3dStyle() ? clip.model3dStyle()->get() : defaultModel3dStyle();
    if (isBeauty) {
        if (!style.reference) {
            return true;
        }
        style.reference.reset();
        schema::dropExtrasKey(style.extras, QStringLiteral("reference"));
    } else {
        schema::ClipModel3DStyleReference ref =
            style.reference ? style.reference->get() : schema::ClipModel3DStyleReference{};
        if (!style.reference) {
            ref = ref.withAssetId(QString{}).withDependencyHash(QString{}).withPass(*parsedPass);
        } else {
            ref = ref.withPass(*parsedPass);
        }
        style.reference = schema::Box<schema::ClipModel3DStyleReference>(std::move(ref));
        schema::dropExtrasKey(style.extras, QStringLiteral("reference"));
    }

    schema::TimelineClip next = clip;
    next.editCold([&](auto& cold) { cold.model3dStyle = schema::Box<schema::ClipModel3DStyle>(std::move(style)); });
    schema::dropExtrasKey(next.extras, QStringLiteral("model3dStyle"));

    const auto afterRoot = nt::edit::chrome::replaceClipRow(beforeRoot, *clipIndex, std::move(next));
    if (!afterRoot) {
        return true;
    }
    return m_timeline->commitRoot(QStringLiteral("Set 3D reference pass"), beforeRoot, afterRoot) != 0;
}

#include "Model3dBridge.moc"
