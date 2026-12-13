// The keyframe edits (`keyframes.<action>`) on the typed clip. Each rule is the port of
// one JSON rule of Keyframes.cpp: the same defaults for absent keys, the same tolerances,
// orders and refusals. A rule changes one copy of the clip in place, as the JSON rules
// merged their patches into the clip. The payload is the JSON boundary. No clip is
// converted to JSON.
//
// Thread affinity: pure functions on values. Any thread.

#include "Keyframes.h"
#include "KeyframeSpecs.h"
#include "edit/ClipChromeEdits.h"
#include "model/generated/TimelineSchema.h"
#include "scene/Animation.h"
#include "scene/ParamCurves.h"

#include <QHash>
#include <QJsonArray>
#include <QSet>
#include <QUuid>

#include <algorithm>
#include <cmath>
#include <limits>
#include <optional>
#include <span>
#include <type_traits>
#include <variant>
#include <vector>

namespace nt::keyframes {
namespace {

namespace schema = nt::schema;
using schema::TimelineClip;
using Key = schema::AnimationKeyframe;
using Curve = schema::AnimationPropertyCurve;
using Animation = schema::ClipAnimation;
using Curves = std::vector<Curve>;
using spec::Input;

const QString kAnimations = QStringLiteral("animations");
const QString kParamCurves = QStringLiteral("paramCurves");
const QString kEasing = QStringLiteral("easing");

// A struct as the JSON `{}` decodes it: every non-optional field omitted.
template <typename T>
T absent() {
    T value{};
    if constexpr (requires { value.omittedFields_.set(); }) {
        value.omittedFields_.set();
    }
    return value;
}

template <typename T>
schema::List<T> toList(const std::vector<T>& items) {
    schema::List<T> list;
    for (const auto& item : items) {
        list = list.push_back(item);
    }
    return list;
}

template <typename T>
std::vector<T> toVector(const schema::List<T>& list) {
    return {list.begin(), list.end()};
}

// ── Keys ──

double keyT(const Key& key) { return key.tOr(0); }
double keyValue(const Key& key) { return key.valueOr(0); }

// `easing` as `toString("linear")` read it: a value of another type reads as linear.
QString easingName(const Key& key) { return key.easing ? *key.easing : QStringLiteral("linear"); }

// `easing` as the JSON key held it, when present.
std::optional<QJsonValue> keyEasing(const Key& key) {
    if (key.easing) {
        return QJsonValue(*key.easing);
    }
    if (key.extras.contains(kEasing)) {
        return key.extras.value(kEasing);
    }
    return std::nullopt;
}

// `k.insert("easing", value)`: a string decodes into the field, any other value stays in `extras`.
void setKeyEasing(Key& key, const QJsonValue& value) {
    schema::dropExtrasKey(key.extras, kEasing);
    if (value.isString()) {
        key.easing = value.toString();
        return;
    }
    key.easing.reset();
    if (!value.isUndefined()) {
        key.extras.insert(kEasing, value);
    }
}

// The JSON rules read `k["t"]` on a mutable key object, which wrote `"t": null` into a key
// without `t`. The keys those loops read keep that mark.
void markT(Key& key) {
    if (!key.has(Key::Field::T) && !key.extras.contains(QStringLiteral("t"))) {
        key.extras.insert(QStringLiteral("t"), QJsonValue(QJsonValue::Null));
    }
}

Key newKey(double t, double value) { return absent<Key>().withT(t).withValue(value); }

std::vector<Key> sortedKeys(std::vector<Key> keys) {
    std::stable_sort(keys.begin(), keys.end(), [](const Key& a, const Key& b) { return keyT(a) < keyT(b); });
    return keys;
}

// ── Clip time ──

double durationOf(const TimelineClip& clip) { return clip.durationMsOr(0); }
double toT(const TimelineClip& clip, double ms) {
    const double duration = durationOf(clip);
    return duration <= 0 ? 0 : std::clamp(ms / duration, 0.0, 1.0);
}
// Keys less than half a millisecond apart are one key (keyframes.ts keyTimeTolerance).
double tolerance(double durationMs) { return durationMs > 0 ? 0.5 / durationMs : 1e-4; }
double tolerance(const TimelineClip& clip) { return tolerance(durationOf(clip)); }

// ── The keyframe animation and the curves ──

bool isKeyAnimation(const Animation& animation) {
    return animation.presetOr() == u"custom" && animation.roleOr() == u"emphasis" && animation.delayMsOr(0) == 0 &&
           animation.params && animation.params->toObject().value(u"keyframed") == QJsonValue(true);
}
std::optional<std::size_t> animationIndex(const TimelineClip& clip) {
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
const Animation* keyAnimation(const TimelineClip& clip) {
    const auto index = animationIndex(clip);
    return index ? &(*clip.animations)[*index] : nullptr;
}
// Every curve of the clip, on the keyframe animation and in `paramCurves`.
Curves curvesOf(const TimelineClip& clip) {
    Curves all;
    if (const auto* animation = keyAnimation(clip); animation && animation->custom) {
        for (const auto& curve : animation->custom->get().curves) {
            all.push_back(curve);
        }
    }
    if (clip.paramCurves) {
        for (const auto& curve : *clip.paramCurves) {
            all.push_back(curve);
        }
    }
    return all;
}
// The keys of the first curve of `property`.
std::vector<Key> keysOf(const TimelineClip& clip, const QString& property) {
    if (const auto* animation = keyAnimation(clip); animation && animation->custom) {
        for (const auto& curve : animation->custom->get().curves) {
            if (curve.has(Curve::Field::Property) && curve.property == property) {
                return toVector(curve.keyframes);
            }
        }
    }
    if (clip.paramCurves) {
        for (const auto& curve : *clip.paramCurves) {
            if (curve.has(Curve::Field::Property) && curve.property == property) {
                return toVector(curve.keyframes);
            }
        }
    }
    return {};
}
bool keyed(const TimelineClip& clip, const QString& property) { return !keysOf(clip, property).empty(); }

bool hasKeyAt(const TimelineClip& clip, const QString& property, double ms) {
    const double t = toT(clip, ms);
    const auto keys = keysOf(clip, property);
    return std::any_of(keys.begin(), keys.end(), [&](const Key& key) { return std::abs(keyT(key) - t) < tolerance(clip); });
}

// An easing on the keyframe animation overrides its segments. Param curves are not on it.
std::optional<QJsonValue> easingOverride(const TimelineClip& clip, const QString& property) {
    if (nt::scene::isParamCurveProperty(property)) {
        return std::nullopt;
    }
    const auto* animation = keyAnimation(clip);
    if (!animation) {
        return std::nullopt;
    }
    if (animation->easing) {
        return QJsonValue(*animation->easing);
    }
    if (animation->extras.contains(kEasing)) {
        return animation->extras.value(kEasing);
    }
    return std::nullopt;
}

double valueAt(const TimelineClip& clip, const QString& property, double ms) {
    const auto keys = sortedKeys(keysOf(clip, property));
    if (keys.empty()) {
        return spec::identity(property);
    }
    const auto override = easingOverride(clip, property);
    const auto easing = [&](const Key& key) {
        return override ? override->toString(QStringLiteral("linear")) : easingName(key);
    };
    const double t = toT(clip, ms);
    if (t <= keyT(keys.front())) {
        return keyValue(keys.front());
    }
    if (t >= keyT(keys.back())) {
        return keyValue(keys.back());
    }
    for (std::size_t i = 1; i < keys.size(); ++i) {
        const auto& b = keys[i];
        if (t > keyT(b)) {
            continue;
        }
        const auto& a = keys[i - 1];
        const double span = keyT(b) - keyT(a);
        const double f = span > 0 ? nt::scene::ease(easing(b).toStdString(), (t - keyT(a)) / span) : 1;
        return keyValue(a) + (keyValue(b) - keyValue(a)) * f;
    }
    return keyValue(keys.back());
}

// ── Curve storage ──

void setAnimations(TimelineClip& clip, schema::List<Animation> animations) {
    clip.animations = std::move(animations);
    schema::dropExtrasKey(clip.extras, kAnimations);
}
schema::List<Animation> animationsOf(const TimelineClip& clip) { return clip.animations ? *clip.animations : schema::List<Animation>{}; }

// `paramCurves`, when the clip has or gets any. The edit removes an empty list at its end.
void storeParamCurves(TimelineClip& clip, const Curves& params) {
    if (params.empty() && !clip.paramCurves && !clip.extras.contains(kParamCurves)) {
        return;
    }
    clip.paramCurves = toList(params);
    schema::dropExtrasKey(clip.extras, kParamCurves);
}

// The clip's `durationMs` as the JSON rule copied it onto the animation.
void copyDuration(Animation& animation, const TimelineClip& clip) {
    schema::dropExtrasKey(animation.extras, QStringLiteral("durationMs"));
    if (clip.has(TimelineClip::Field::DurationMs)) {
        animation = animation.withDurationMs(clip.durationMs);
        return;
    }
    animation.durationMs = 0;
    animation.setOmitted(Animation::Field::DurationMs);
    if (clip.extras.contains(QStringLiteral("durationMs"))) {
        animation.extras.insert(QStringLiteral("durationMs"), clip.extras.value(QStringLiteral("durationMs")));
    }
}

schema::CustomClipAnimation withCustomCurves(const Animation& animation, const Curves& curves) {
    auto custom = animation.custom ? animation.custom->get() : absent<schema::CustomClipAnimation>();
    custom.curves = toList(curves);
    custom.setOmitted(schema::CustomClipAnimation::Field::Curves, false);
    schema::dropExtrasKey(custom.extras, QStringLiteral("curves"));
    return custom;
}

// Stores `updated`: names with a channel on the keyframe animation, others in `paramCurves`.
// A curve with no key leaves. The animation leaves with its last channel.
void storeCurves(TimelineClip& clip, const Curves& updated) {
    auto animations = animationsOf(clip);
    const auto index = animationIndex(clip);
    Curves live;
    Curves params;
    for (const auto& curve : updated) {
        if (curve.keyframes.empty()) {
            continue;
        }
        (nt::scene::isParamCurveProperty(curve.propertyOr()) ? params : live).push_back(curve);
    }
    if (live.empty()) {
        if (index) {
            animations = animations.erase(*index);
        }
        setAnimations(clip, std::move(animations));
        storeParamCurves(clip, params);
        return;
    }
    auto next = index ? animations[*index] : absent<Animation>();
    if (!next.has(Animation::Field::Id) && !next.extras.contains(QStringLiteral("id"))) {
        next = next.withId(QUuid::createUuid().toString(QUuid::Id128));
    }
    next = next.withRole(schema::ClipAnimationRole::Emphasis).withPreset(QStringLiteral("custom"));
    copyDuration(next, clip);
    next.delayMs = 0.0;
    schema::dropExtrasKey(next.extras, QStringLiteral("delayMs"));
    next.enabled = true;
    schema::dropExtrasKey(next.extras, QStringLiteral("enabled"));
    next.params = QJsonValue(QJsonObject{{QStringLiteral("keyframed"), true}});
    schema::dropExtrasKey(next.extras, QStringLiteral("params"));
    next.custom = schema::Box<schema::CustomClipAnimation>(withCustomCurves(next, live));
    schema::dropExtrasKey(next.extras, QStringLiteral("custom"));
    animations = index ? animations.set(*index, std::move(next)) : animations.push_back(std::move(next));
    setAnimations(clip, std::move(animations));
    storeParamCurves(clip, params);
}

// Stores curves whose keys now carry every easing themselves: an easing on the keyframe
// animation is written onto its keys, and leaves the animation.
void storeEasedCurves(TimelineClip& clip, const Curves& result) {
    Curves own;
    Curves params;
    for (const auto& curve : result) {
        (nt::scene::isParamCurveProperty(curve.propertyOr()) ? params : own).push_back(curve);
    }
    auto animations = animationsOf(clip);
    if (const auto index = animationIndex(clip)) {
        auto animation = animations[*index];
        animation.easing.reset();
        schema::dropExtrasKey(animation.extras, kEasing);
        animation.custom = schema::Box<schema::CustomClipAnimation>(withCustomCurves(animation, own));
        schema::dropExtrasKey(animation.extras, QStringLiteral("custom"));
        animations = animations.set(*index, std::move(animation));
    }
    setAnimations(clip, std::move(animations));
    storeParamCurves(clip, params);
}

// `{"animations": clip["animations"].toArray()}`: the list is present afterwards.
void touchAnimations(TimelineClip& clip) { setAnimations(clip, animationsOf(clip)); }

// A list the schema would refuse cannot be saved, so a key past its limits does not land.
bool paramKeyFits(const TimelineClip& clip, const QString& property, double t) {
    if (!nt::scene::isParamCurveProperty(property)) {
        return true;
    }
    const auto list = clip.paramCurves ? *clip.paramCurves : schema::List<Curve>{};
    for (const auto& curve : list) {
        if (curve.propertyOr() != property) {
            continue;
        }
        if (static_cast<qsizetype>(curve.keyframes.size()) < nt::scene::kMaxParamCurveKeys) {
            return true;
        }
        const double near = tolerance(clip);
        return std::any_of(curve.keyframes.begin(), curve.keyframes.end(),
                           [&](const Key& key) { return std::abs(keyT(key) - t) < near; });
    }
    return static_cast<qsizetype>(list.size()) < nt::scene::kMaxParamCurves;
}

Curve newCurve(const QString& property, const std::vector<Key>& keys) {
    return absent<Curve>().withProperty(property).withKeyframes(toList(keys));
}

void setKey(TimelineClip& clip, const QString& property, double ms, double value) {
    const double t = toT(clip, ms);
    if (!paramKeyFits(clip, property, t)) {
        storeCurves(clip, curvesOf(clip));
        return;
    }
    Curves others;
    std::vector<Key> existing;
    bool found = false;
    for (const auto& curve : curvesOf(clip)) {
        if (curve.propertyOr() != property) {
            others.push_back(curve);
        } else if (!found) {
            existing = toVector(curve.keyframes);
            found = true;
        }
    }
    auto replacement = newKey(t, value);
    std::vector<Key> kept;
    bool replaced = false;
    for (const auto& key : existing) {
        if (!replaced && std::abs(keyT(key) - t) < tolerance(clip)) {
            if (const auto easing = keyEasing(key)) {
                setKeyEasing(replacement, *easing);
            }
            replaced = true;
        } else {
            kept.push_back(key);
        }
    }
    kept.push_back(replacement);
    others.push_back(newCurve(property, sortedKeys(std::move(kept))));
    storeCurves(clip, others);
}

struct Entry {
    QString property;
    double value;
};
void setKeys(TimelineClip& clip, const std::vector<Entry>& entries, double ms) {
    if (entries.empty()) {
        touchAnimations(clip);
        return;
    }
    for (const auto& entry : entries) {
        setKey(clip, entry.property, ms, entry.value);
    }
}

enum class Update { Clear, Remove, Move, Easing };
void updateKeys(TimelineClip& clip, const QStringList& properties, Update action, double ms, double toMs = 0,
                const QString& easing = {}) {
    const double t = toT(clip, ms);
    const double target = toT(clip, toMs);
    const double near = tolerance(clip);
    Curves result;
    for (const auto& curve : curvesOf(clip)) {
        if (!properties.contains(curve.propertyOr())) {
            result.push_back(curve);
            continue;
        }
        if (action == Update::Clear) {
            continue;
        }
        const auto keys = toVector(curve.keyframes);
        std::optional<std::size_t> moving;
        for (std::size_t i = 0; i < keys.size(); ++i) {
            if (std::abs(keyT(keys[i]) - t) < near) {
                moving = i;
                break;
            }
        }
        std::vector<Key> kept;
        for (std::size_t i = 0; i < keys.size(); ++i) {
            auto key = keys[i];
            markT(key);
            const bool hit = std::abs(keyT(key) - t) < near;
            if (action == Update::Remove && hit) {
                continue;
            }
            if (action == Update::Move && moving && (i == *moving || std::abs(keyT(key) - target) < near)) {
                continue;
            }
            if (action == Update::Easing && hit) {
                setKeyEasing(key, easing);
            }
            kept.push_back(std::move(key));
        }
        if (action == Update::Move && moving) {
            kept.push_back(keys[*moving].withT(target));
            kept = sortedKeys(std::move(kept));
        }
        result.push_back(curve.withKeyframes(toList(kept)));
    }
    storeCurves(clip, result);
}

void setEasing(TimelineClip& clip, const QStringList& properties, double ms, const QString& easing) {
    const auto all = curvesOf(clip);
    const auto* animation = keyAnimation(clip);
    if (all.empty() && !(animation && animation->custom)) {
        touchAnimations(clip);
        return;
    }
    const double t = toT(clip, ms);
    Curves result;
    for (const auto& curve : all) {
        const auto override = easingOverride(clip, curve.propertyOr());
        const bool selected = properties.contains(curve.propertyOr());
        std::vector<Key> keys;
        for (auto key : curve.keyframes) {
            if (selected) {
                markT(key);
            }
            if (selected && std::abs(keyT(key) - t) < tolerance(clip)) {
                setKeyEasing(key, easing);
            } else if (override) {
                setKeyEasing(key, *override);
            }
            keys.push_back(std::move(key));
        }
        result.push_back(curve.withKeyframes(toList(keys)));
    }
    storeEasedCurves(clip, result);
}

// ── Static values ──

const schema::ClipTransform& defaultTransform() {
    static const auto value = schema::ClipTransform::fromJson(  // json-boundary: a constant default
        {{"position", QJsonObject{{"x", 0}, {"y", 0}}}, {"scale", QJsonObject{{"x", 1}, {"y", 1}}}, {"rotation", 0},
         {"anchor", QJsonObject{{"x", 0.5}, {"y", 0.5}}}});
    return value;
}
schema::ClipTransform transformOf(const TimelineClip& clip) { return clip.transform ? clip.transform->get() : defaultTransform(); }

const schema::ClipModel3DStyle& defaultCameraStyle() {
    static const auto value = schema::ClipModel3DStyle::fromJson(  // json-boundary: a constant default
        {{"camera", QJsonObject{{"mode", "orbit"}, {"azimuthDeg", 45}, {"elevationDeg", 25}, {"fovDeg", 35}, {"zoom", 1}}},
         {"animation", QJsonObject{{"loop", true}, {"speed", 1}}},
         {"lighting", "studio"},
         {"lightIntensity", 1},
         {"background", QJsonObject{{"transparent", true}}}});
    return value;
}
schema::ClipModel3DStyle cameraStyleOf(const TimelineClip& clip) {
    return clip.model3dStyle() ? clip.model3dStyle()->get() : defaultCameraStyle();
}

template <typename T, typename Owner>
T partOf(const Owner& owner, typename Owner::Field field, const T& part) {
    return owner.has(field) ? part : absent<T>();
}

using TField = schema::ClipTransform::Field;

double transformMember(const schema::ClipTransform& transform, const QString& group, const QString& member, double fallback) {
    if (group == u"position") {
        const auto part = partOf(transform, TField::Position, transform.position);
        return member == u"x" ? part.xOr(fallback) : part.yOr(fallback);
    }
    if (group == u"scale") {
        const auto part = partOf(transform, TField::Scale, transform.scale);
        return member == u"x" ? part.xOr(fallback) : part.yOr(fallback);
    }
    if (group == u"anchor") {
        const auto part = partOf(transform, TField::Anchor, transform.anchor);
        return member == u"x" ? part.xOr(fallback) : part.yOr(fallback);
    }
    if (member == u"rotation") {
        return transform.rotationOr(fallback);
    }
    if (member == u"rotationX") {
        return transform.rotationXOr(fallback);
    }
    if (member == u"rotationY") {
        return transform.rotationYOr(fallback);
    }
    if (member == u"perspective") {
        return transform.perspectiveOr(fallback);
    }
    if (member == u"depthPx") {
        return transform.depthPxOr(fallback);
    }
    return fallback;
}
void setTransformMember(schema::ClipTransform& transform, const QString& group, const QString& member, double value) {
    const auto setPart = [&](auto part) {
        return member == u"x" ? part.withX(value) : part.withY(value);
    };
    if (group == u"position") {
        transform = transform.withPosition(setPart(partOf(transform, TField::Position, transform.position)));
    } else if (group == u"scale") {
        transform = transform.withScale(setPart(partOf(transform, TField::Scale, transform.scale)));
    } else if (group == u"anchor") {
        transform = transform.withAnchor(setPart(partOf(transform, TField::Anchor, transform.anchor)));
    } else if (member == u"rotation") {
        transform = transform.withRotation(value);
    } else {
        auto& slot = member == u"rotationX" ? transform.rotationX
                     : member == u"rotationY" ? transform.rotationY
                     : member == u"perspective" ? transform.perspective
                                                : transform.depthPx;
        slot = value;
        schema::dropExtrasKey(transform.extras, member);
    }
}
void storeTransform(TimelineClip& clip, schema::ClipTransform transform) {
    clip.transform = schema::Box<schema::ClipTransform>(std::move(transform));
    schema::dropExtrasKey(clip.extras, QStringLiteral("transform"));
}

double cropEdge(const schema::ClipCrop& crop, const QString& edge, double fallback) {
    return edge == u"left" ? crop.leftOr(fallback) : edge == u"right" ? crop.rightOr(fallback)
                                                    : edge == u"top"  ? crop.topOr(fallback)
                                                                      : crop.bottomOr(fallback);
}

double cameraMember(const schema::ClipModel3DCamera& camera, const QString& member, double fallback) {
    if (member == u"azimuthDeg") {
        return camera.azimuthDegOr(fallback);
    }
    if (member == u"elevationDeg") {
        return camera.elevationDegOr(fallback);
    }
    if (member == u"fovDeg") {
        return camera.fovDegOr(fallback);
    }
    if (member == u"rollDeg") {
        return camera.rollDegOr(fallback);
    }
    if (member.startsWith(u"position.") || member.startsWith(u"target.")) {
        const bool isPos = member.startsWith(u"position.");
        const int axis = member.mid(isPos ? 9 : 7).toInt();
        if (axis >= 0 && axis < 3) {
            const auto& vec = isPos ? camera.position : camera.target;
            if (vec) {
                return (*vec)[static_cast<std::size_t>(axis)];
            }
            const auto arr = camera.extras.value(isPos ? QStringLiteral("position") : QStringLiteral("target")).toArray();
            if (axis < arr.size() && arr[axis].isDouble()) {
                return arr[axis].toDouble();
            }
        }
        return fallback;
    }
    return camera.zoomOr(fallback);
}
schema::ClipModel3DCamera withCameraMember(const schema::ClipModel3DCamera& camera, const QString& member, double value) {
    if (member == u"azimuthDeg") {
        return camera.withAzimuthDeg(value);
    }
    if (member == u"elevationDeg") {
        return camera.withElevationDeg(value);
    }
    if (member == u"fovDeg") {
        return camera.withFovDeg(value);
    }
    if (member == u"rollDeg") {
        auto copy = camera;
        copy.rollDeg = value;
        schema::dropExtrasKey(copy.extras, QStringLiteral("rollDeg"));
        return copy;
    }
    if (member.startsWith(u"position.") || member.startsWith(u"target.")) {
        const bool isPos = member.startsWith(u"position.");
        const QString key = isPos ? QStringLiteral("position") : QStringLiteral("target");
        const int axis = member.mid(isPos ? 9 : 7).toInt();
        auto copy = camera;
        if (axis >= 0 && axis < 3) {
            std::array<double, 3> vec = isPos ? std::array<double, 3>{0.0, 1.6, 5.0}
                                              : std::array<double, 3>{0.0, 1.0, 0.0};
            const auto& existing = isPos ? copy.position : copy.target;
            if (existing) {
                vec = *existing;
            } else if (copy.extras.contains(key)) {
                const auto arr = copy.extras.value(key).toArray();
                for (int k = 0; k < 3; ++k) {
                    if (k < arr.size() && arr[k].isDouble()) {
                        vec[static_cast<std::size_t>(k)] = arr[k].toDouble();
                    }
                }
            }
            vec[static_cast<std::size_t>(axis)] = value;
            (isPos ? copy.position : copy.target) = vec;
            schema::dropExtrasKey(copy.extras, key);
        }
        return copy;
    }
    return camera.withZoom(value);
}

// ── Video effect parameters ──

template <typename S>
struct ParamAccess {
    const char* key;
    double (*read)(const S&, double);
    void (*write)(S&, double);
};

template <typename T>
double readOptional(const std::optional<T>& member, const QJsonObject& extras, const char* key, double fallback) {
    return member ? static_cast<double>(*member) : extras.value(QLatin1StringView(key)).toDouble(fallback);
}
// `effect.insert(key, value)`: a whole number decodes into an integer field, any other value stays in `extras`.
template <typename T>
void writeOptional(std::optional<T>& member, QJsonObject& extras, const QString& key, double value) {
    schema::dropExtrasKey(extras, key);
    if constexpr (std::is_integral_v<T>) {
        if (!std::isfinite(value) || value != std::floor(value)) {
            member.reset();
            extras.insert(key, value);
            return;
        }
    }
    member = static_cast<T>(value);
}

#define NT_REQUIRED(S, m, M)                                                                                  \
    ParamAccess<S> {                                                                                          \
        #m, [](const S& s, double fallback) {                                                                 \
            return s.has(S::Field::M) ? static_cast<double>(s.m) : s.extras.value(QLatin1StringView(#m)).toDouble(fallback); \
        },                                                                                                    \
            [](S& s, double v) { s = s.with##M(v); }                                                          \
    }
#define NT_OPTIONAL(S, m)                                                                                     \
    ParamAccess<S> {                                                                                          \
        #m, [](const S& s, double fallback) { return readOptional(s.m, s.extras, #m, fallback); },            \
            [](S& s, double v) { writeOptional(s.m, s.extras, QStringLiteral(#m), v); }                       \
    }

// The typed fields of the keyable effect parameters (spec::effectParams lists the same pairs).
template <typename S>
std::span<const ParamAccess<S>> accessors() {
    return {};
}
template <>
std::span<const ParamAccess<schema::ClipDenoiseEffect>> accessors() {
    using S = schema::ClipDenoiseEffect;
    static constexpr ParamAccess<S> table[] = {NT_OPTIONAL(S, lumaStrength), NT_OPTIONAL(S, chromaStrength),
                                               NT_OPTIONAL(S, temporalStrength), NT_OPTIONAL(S, radius)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipStabilizeEffect>> accessors() {
    using S = schema::ClipStabilizeEffect;
    static constexpr ParamAccess<S> table[] = {NT_OPTIONAL(S, strength), NT_OPTIONAL(S, maxZoom)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipDeflickerEffect>> accessors() {
    using S = schema::ClipDeflickerEffect;
    static constexpr ParamAccess<S> table[] = {NT_OPTIONAL(S, strength)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipDebandEffect>> accessors() {
    using S = schema::ClipDebandEffect;
    static constexpr ParamAccess<S> table[] = {NT_OPTIONAL(S, strength), NT_OPTIONAL(S, range), NT_OPTIONAL(S, threshold),
                                               NT_OPTIONAL(S, dither)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipSecondaryColorEffect>> accessors() {
    using S = schema::ClipSecondaryColorEffect;
    static constexpr ParamAccess<S> table[] = {
        NT_OPTIONAL(S, hueCenter),    NT_OPTIONAL(S, hueWidth),     NT_OPTIONAL(S, hueSoftness),
        NT_OPTIONAL(S, saturationMin), NT_OPTIONAL(S, saturationMax), NT_OPTIONAL(S, lightnessMin),
        NT_OPTIONAL(S, lightnessMax), NT_OPTIONAL(S, rangeSoftness), NT_OPTIONAL(S, hueShift),
        NT_OPTIONAL(S, saturation),   NT_OPTIONAL(S, lightness)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipExposureEffect>> accessors() {
    using S = schema::ClipExposureEffect;
    static constexpr ParamAccess<S> table[] = {NT_OPTIONAL(S, exposure), NT_OPTIONAL(S, rolloff), NT_OPTIONAL(S, whites),
                                               NT_OPTIONAL(S, blacks)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipBlurEffect>> accessors() {
    using S = schema::ClipBlurEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, radius, Radius)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipGlowEffect>> accessors() {
    using S = schema::ClipGlowEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, radius, Radius), NT_REQUIRED(S, intensity, Intensity)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipDropShadowEffect>> accessors() {
    using S = schema::ClipDropShadowEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, offsetX, OffsetX), NT_REQUIRED(S, offsetY, OffsetY),
                                               NT_REQUIRED(S, blur, Blur), NT_OPTIONAL(S, opacity)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipSharpenEffect>> accessors() {
    using S = schema::ClipSharpenEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, amount, Amount), NT_OPTIONAL(S, radius)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipChromaKeyEffect>> accessors() {
    using S = schema::ClipChromaKeyEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, tolerance, Tolerance), NT_REQUIRED(S, softness, Softness),
                                               NT_OPTIONAL(S, spill)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipLevelsEffect>> accessors() {
    using S = schema::ClipLevelsEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, inBlack, InBlack), NT_REQUIRED(S, inWhite, InWhite),
                                               NT_REQUIRED(S, gamma, Gamma), NT_REQUIRED(S, outBlack, OutBlack),
                                               NT_REQUIRED(S, outWhite, OutWhite)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipGrainEffect>> accessors() {
    using S = schema::ClipGrainEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, amount, Amount), NT_OPTIONAL(S, size), NT_OPTIONAL(S, roughness),
                                               NT_OPTIONAL(S, softness), NT_OPTIONAL(S, colorAmount)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipPixelateEffect>> accessors() {
    using S = schema::ClipPixelateEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, cellSize, CellSize)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipPosterizeEffect>> accessors() {
    using S = schema::ClipPosterizeEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, levels, Levels)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipDirectionalBlurEffect>> accessors() {
    using S = schema::ClipDirectionalBlurEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, radius, Radius), NT_REQUIRED(S, angle, Angle)};
    return table;
}
template <>
std::span<const ParamAccess<schema::ClipLensDistortionEffect>> accessors() {
    using S = schema::ClipLensDistortionEffect;
    static constexpr ParamAccess<S> table[] = {NT_REQUIRED(S, amount, Amount)};
    return table;
}
#undef NT_REQUIRED
#undef NT_OPTIONAL

template <typename T>
double readParam(const T& item, const QString& key, double fallback) {
    if constexpr (std::is_same_v<T, QJsonValue>) {
        return item.toObject().value(key).toDouble(fallback);
    } else {
        for (const auto& access : accessors<T>()) {
            if (key == QLatin1StringView(access.key)) {
                return access.read(item, fallback);
            }
        }
        return item.extras.value(key).toDouble(fallback);
    }
}
template <typename T>
void writeParam(T& item, const QString& key, double value) {
    if constexpr (std::is_same_v<T, QJsonValue>) {
        auto object = item.toObject();
        object.insert(key, value);
        item = object;
    } else {
        for (const auto& access : accessors<T>()) {
            if (key == QLatin1StringView(access.key)) {
                access.write(item, value);
                return;
            }
        }
        item.extras.insert(key, value);
    }
}
double effectParam(const schema::ClipEffect& effect, const QString& key, double fallback) {
    return nt::edit::chrome::detail::visitEffect(effect, [&](const auto& item) { return readParam(item, key, fallback); });
}
void setEffectParam(schema::ClipEffect& effect, const QString& key, double value) {
    std::visit(
        [&](auto& item) {
            using T = std::decay_t<decltype(item)>;
            if constexpr (std::is_same_v<T, schema::ClipEffectOption0>) {
                std::visit([&](auto& inner) { writeParam(inner, key, value); }, item);
            } else {
                writeParam(item, key, value);
            }
        },
        effect);
}

std::optional<std::size_t> effectIndex(const TimelineClip& clip, const QString& id) {
    if (!clip.effects) {
        return std::nullopt;
    }
    for (std::size_t i = 0; i < clip.effects->size(); ++i) {
        if (nt::edit::chrome::effectId((*clip.effects)[i]) == id) {
            return i;
        }
    }
    return std::nullopt;
}
const schema::ClipEffect* effectOfRow(const TimelineClip& clip, const QString& row) {
    const auto name = nt::scene::parseEffectCurveName(row);
    if (!name) {
        return nullptr;
    }
    const auto index = effectIndex(clip, name->effectId);
    return index ? &(*clip.effects)[*index] : nullptr;
}
QString effectTypeOfRow(const TimelineClip& clip, const QString& row) {
    const auto* effect = effectOfRow(clip, row);
    return effect ? nt::edit::chrome::effectType(*effect) : QString();
}

// An enabled style track already animates this parameter, in a document from the web.
bool effectParamHasStyleTrack(const TimelineClip& clip, const QString& effectId, const QString& param) {
    if (!clip.animations) {
        return false;
    }
    const auto target = QStringLiteral("effect.%1.%2").arg(effectId, param);
    for (const auto& animation : *clip.animations) {
        if (!animation.enabledOr(true) || !animation.styleTracks) {
            continue;
        }
        for (const auto& track : *animation.styleTracks) {
            if (track.targetOr() == target) {
                return true;
            }
        }
    }
    return false;
}
// The row names a parameter this build can key, on an effect the clip has, with nothing else animating it.
bool effectRowUsable(const TimelineClip& clip, const QString& row) {
    const auto name = nt::scene::parseEffectCurveName(row);
    return name && spec::findEffectParam(effectTypeOfRow(clip, row), name->param) &&
           !effectParamHasStyleTrack(clip, name->effectId, name->param);
}

// ── Inputs ──

double baseValue(const TimelineClip& clip, const Input& input) {
    if (spec::onClip(input)) {
        return input.member == u"opacity"    ? clip.opacityOr(input.defaultValue)
               : input.member == u"volumeDb" ? clip.volumeDbOr(input.defaultValue)
                                             : clip.borderRadiusOr(input.defaultValue);
    }
    if (input.group == u"crop") {
        return clip.crop() ? cropEdge(clip.crop()->get(), input.member, input.defaultValue) : input.defaultValue;
    }
    if (input.group.startsWith(u"effect:")) {
        const auto* effect = effectOfRow(clip, input.property);
        if (!effect) {
            return 0;
        }
        const auto* param = spec::findEffectParam(nt::edit::chrome::effectType(*effect), input.member);
        return effectParam(*effect, input.member, param ? param->fallback : 0);
    }
    if (input.group == u"camera") {
        const auto style = cameraStyleOf(clip);
        return cameraMember(partOf(style, schema::ClipModel3DStyle::Field::Camera, style.camera), input.member,
                            input.defaultValue);
    }
    return transformMember(transformOf(clip), input.group, input.member, input.defaultValue);
}

void applyBase(TimelineClip& clip, const Input& input, double value) {
    if (spec::onClip(input)) {
        schema::dropExtrasKey(clip.extras, input.member);
        if (input.member == u"opacity") {
            clip.opacity = value;
        } else if (input.member == u"volumeDb") {
            clip.volumeDb = value;
        } else {
            clip.editCold([&](auto& cold) { cold.borderRadius = value; });
        }
        return;
    }
    if (input.group.startsWith(u"effect:")) {
        const auto index = effectIndex(clip, input.group.mid(7));
        if (!index) {
            return;
        }
        auto effect = (*clip.effects)[*index];
        const auto* param = spec::findEffectParam(nt::edit::chrome::effectType(effect), input.member);
        setEffectParam(effect, input.member, param && param->whole ? std::round(value) : value);
        clip.effects = clip.effects->set(*index, std::move(effect));
        schema::dropExtrasKey(clip.extras, QStringLiteral("effects"));
        return;
    }
    if (input.group == u"crop") {
        auto crop = clip.crop() ? clip.crop()->get() : absent<schema::ClipCrop>();
        const auto& edge = input.member;
        crop = edge == u"left"    ? crop.withLeft(value)
               : edge == u"right" ? crop.withRight(value)
               : edge == u"top"   ? crop.withTop(value)
                                  : crop.withBottom(value);
        using CField = schema::ClipCrop::Field;
        // `edit` removes a crop of nothing.
        if (!crop.has(CField::Left) && !crop.extras.contains(QStringLiteral("left"))) { crop = crop.withLeft(0); }
        if (!crop.has(CField::Right) && !crop.extras.contains(QStringLiteral("right"))) { crop = crop.withRight(0); }
        if (!crop.has(CField::Top) && !crop.extras.contains(QStringLiteral("top"))) { crop = crop.withTop(0); }
        if (!crop.has(CField::Bottom) && !crop.extras.contains(QStringLiteral("bottom"))) { crop = crop.withBottom(0); }
        clip.editCold([&](auto& cold) { cold.crop = schema::Box<schema::ClipCrop>(std::move(crop)); });
        schema::dropExtrasKey(clip.extras, QStringLiteral("crop"));
        return;
    }
    if (input.group == u"camera") {
        auto style = cameraStyleOf(clip);
        using SField = schema::ClipModel3DStyle::Field;
        style = style.withCamera(withCameraMember(partOf(style, SField::Camera, style.camera), input.member, value));
        // model3dStyleWithPatch always materializes the animation object.
        if (!style.has(SField::Animation)) {
            style = style.withAnimation(absent<schema::ClipModel3DAnimation>());
        }
        clip.editCold([&](auto& cold) { cold.model3dStyle = schema::Box<schema::ClipModel3DStyle>(std::move(style)); });
        schema::dropExtrasKey(clip.extras, QStringLiteral("model3dStyle"));
        return;
    }
    auto transform = transformOf(clip);
    setTransformMember(transform, input.group, input.member, value);
    storeTransform(clip, std::move(transform));
}

double inputValue(const TimelineClip& clip, const QString& row, int index, double atMs) {
    const auto specs = spec::inputs(row);
    if (index < 0 || static_cast<std::size_t>(index) >= specs.size()) {
        return 0;
    }
    const auto& input = specs[static_cast<std::size_t>(index)];
    const double base = baseValue(clip, input);
    return keyed(clip, input.property) ? spec::compose(input.property, base, valueAt(clip, input.property, atMs)) : base;
}

// What a property's new key holds, so that adding it changes nothing on screen.
double newKeyValue(const TimelineClip& clip, const QString& row, const QString& property, double ms) {
    if (keyed(clip, property) || !spec::replace(property)) {
        return valueAt(clip, property, ms);
    }
    for (const auto& input : spec::inputs(row)) {
        if (input.property == property) {
            return baseValue(clip, input);
        }
    }
    return spec::identity(property);
}

bool rowKeyed(const TimelineClip& clip, const QString& row) {
    const auto ps = properties(row);
    return std::any_of(ps.begin(), ps.end(), [&](const QString& p) { return keyed(clip, p); });
}
bool rowHas(const TimelineClip& clip, const QString& row, double ms) {
    const auto ps = properties(row);
    return std::any_of(ps.begin(), ps.end(), [&](const QString& p) { return hasKeyAt(clip, p, ms); });
}

std::vector<Entry> rowEntries(const TimelineClip& clip, const QString& row, double ms) {
    std::vector<Entry> entries;
    for (const auto& p : properties(row)) {
        entries.push_back({p, newKeyValue(clip, row, p, ms)});
    }
    return entries;
}

// keyframeTimesMs: the distinct key times in ms, sorted. A key a trim cut off is not shown.
std::vector<double> timesOf(const TimelineClip& clip, const QStringList& ps) {
    std::vector<double> found;
    const double near = tolerance(clip);
    for (const auto& curve : curvesOf(clip)) {
        if (!ps.isEmpty() && !ps.contains(curve.propertyOr())) {
            continue;
        }
        for (const auto& key : curve.keyframes) {
            const double t = keyT(key);
            if (t < -near || t > 1 + near) {
                continue;
            }
            found.push_back(t * durationOf(clip));
        }
    }
    std::sort(found.begin(), found.end());
    found.erase(std::unique(found.begin(), found.end()), found.end());
    return found;
}

// ── Row actions. Each returns false where the JSON rule returned no patch. ──

bool stopwatch(TimelineClip& clip, const QString& row, const QJsonValue& at) {
    if (at.isNull() || at.isUndefined()) {
        return false;
    }
    const double ms = at.toDouble();
    if (!rowKeyed(clip, row)) {
        setKeys(clip, rowEntries(clip, row, ms), ms);
        return true;
    }
    const auto original = clip;
    const auto specs = spec::inputs(row);
    for (std::size_t i = 0; i < specs.size(); ++i) {
        applyBase(clip, specs[i], inputValue(original, row, static_cast<int>(i), ms));
    }
    updateKeys(clip, properties(row), Update::Clear, 0);
    return true;
}

bool toggle(TimelineClip& clip, const QString& row, const QJsonValue& at) {
    if (at.isNull() || at.isUndefined()) {
        return false;
    }
    const double ms = at.toDouble();
    if (!rowHas(clip, row, ms)) {
        setKeys(clip, rowEntries(clip, row, ms), ms);
        return true;
    }
    // Deleting the last key turns the stopwatch off and keeps the value, as
    // the web's toggleRowKeyframeAt decides it: on what is left after removal.
    auto removed = clip;
    updateKeys(removed, properties(row), Update::Remove, ms);
    if (rowKeyed(removed, row)) {
        clip = std::move(removed);
        return true;
    }
    return stopwatch(clip, row, at);
}

bool commitInput(TimelineClip& clip, const QString& row, int index, double value, const QJsonValue& at) {
    const auto specs = spec::inputs(row);
    if (!std::isfinite(value) || index < 0 || static_cast<std::size_t>(index) >= specs.size()) {
        return false;
    }
    const auto& input = specs[static_cast<std::size_t>(index)];
    double bottom = input.min;
    double top = input.max;
    if (input.group.startsWith(u"effect:")) {
        const auto* param = spec::findEffectParam(effectTypeOfRow(clip, row), input.member);
        if (!param) {
            return false;
        }
        bottom = param->min;
        top = param->max;
    }
    if (input.group == u"crop") {
        // Opposite edges leave at least 5% of the picture, as the crop edit does.
        static const QHash<QString, QString> opposite{
            {"cropLeft", "cropRight"}, {"cropRight", "cropLeft"}, {"cropTop", "cropBottom"}, {"cropBottom", "cropTop"}};
        const double ms = at.isDouble() ? at.toDouble() : 0;
        top = std::max(input.min, input.max - inputValue(clip, opposite.value(row), 0, ms));
    }
    const double composed = std::clamp(value, bottom, top);
    if (!rowKeyed(clip, row)) {
        applyBase(clip, input, composed);
        return true;
    }
    if (at.isNull() || at.isUndefined()) {
        return false;
    }
    const double ms = at.toDouble();
    auto key = spec::inverse(input.property, baseValue(clip, input), composed);
    if (!key) {
        const auto ts = timesOf(clip, {input.property});
        applyBase(clip, input, 1);
        for (const double t : ts) {
            setKey(clip, input.property, t, 0);
        }
        key = composed;
    }
    std::vector<Entry> entries;
    for (const auto& p : properties(row)) {
        entries.push_back({p, p == input.property ? *key : newKeyValue(clip, row, p, ms)});
    }
    setKeys(clip, entries, ms);
    return true;
}

// A set of keyframes named by row and clip time, per curve property: one sort, then a
// binary search per stored keyframe.
struct KeyRequest {
    double t = 0;
    double ms = 0;
};
using KeySet = QHash<QString, std::vector<KeyRequest>>;
std::optional<KeySet> keySet(const TimelineClip& clip, const QJsonValue& value) {
    const auto list = value.toArray();
    if (list.isEmpty()) {
        return std::nullopt;
    }
    KeySet result;
    for (const auto& item : list) {
        const auto key = item.toObject();
        const auto ps = properties(key.value(u"row").toString());
        if (ps.isEmpty() || !key.value(u"atMs").isDouble()) {
            return std::nullopt;
        }
        const double ms = key.value(u"atMs").toDouble();
        for (const auto& p : ps) {
            result[p].push_back({toT(clip, ms), ms});
        }
    }
    for (auto& requests : result) {
        std::sort(requests.begin(), requests.end(), [](const auto& a, const auto& b) { return a.t < b.t; });
    }
    return result;
}
const KeyRequest* findRequest(const std::vector<KeyRequest>& requests, double t, double near) {
    const auto hit = std::lower_bound(requests.begin(), requests.end(), t - near,
                                      [](const KeyRequest& a, double b) { return a.t <= b; });
    return hit != requests.end() && std::abs(hit->t - t) < near ? &*hit : nullptr;
}
bool nearSorted(const std::vector<double>& sortedTimes, double t, double near) {
    const auto hit = std::upper_bound(sortedTimes.begin(), sortedTimes.end(), t - near);
    return hit != sortedTimes.end() && std::abs(*hit - t) < near;
}

// Moves a selection by one delta, clamped so that every key stays on the clip. Ported
// from FilmCraft crates/engine/src/keyframe_move.rs (licenses/FilmCraft-MIT.txt): all the
// originals leave before any key lands, so keys can move into each other's old positions.
// A key that lands on an unselected one replaces it, as the single move does.
bool moveMany(TimelineClip& clip, const QJsonObject& payload) {
    const auto selection = keySet(clip, payload.value(u"keys"));
    const double duration = durationOf(clip);
    if (!selection || duration <= 0) {
        return false;
    }
    double low = -std::numeric_limits<double>::infinity();
    double high = std::numeric_limits<double>::infinity();
    for (const auto& requests : *selection) {
        for (const auto& request : requests) {
            low = std::max(low, -request.ms);
            high = std::min(high, duration - request.ms);
        }
    }
    if (low > high) {
        return false;
    }
    const double delta = std::clamp(payload.value(u"deltaMs").toDouble(), low, high);
    if (delta == 0) {
        return false;
    }
    const double near = tolerance(clip);
    Curves result;
    for (const auto& curve : curvesOf(clip)) {
        const auto requests = selection->constFind(curve.propertyOr());
        if (requests == selection->constEnd()) {
            result.push_back(curve);
            continue;
        }
        const auto keys = toVector(curve.keyframes);
        std::vector<Key> moved;
        std::vector<double> targets;
        QSet<const KeyRequest*> used;
        std::vector<bool> leaving(keys.size(), false);
        for (std::size_t i = 0; i < keys.size(); ++i) {
            const auto* request = findRequest(*requests, keyT(keys[i]), near);
            if (!request || used.contains(request)) {
                continue;
            }
            used.insert(request);
            leaving[i] = true;
            const double target = toT(clip, request->ms + delta);
            moved.push_back(keys[i].withT(target));
            targets.push_back(target);
        }
        std::sort(targets.begin(), targets.end());
        std::vector<Key> kept;
        for (std::size_t i = 0; i < keys.size(); ++i) {
            if (!leaving[i] && !nearSorted(targets, keyT(keys[i]), near)) {
                kept.push_back(keys[i]);
            }
        }
        const bool anyMoved = !moved.empty();
        kept.insert(kept.end(), moved.begin(), moved.end());
        result.push_back(curve.withKeyframes(toList(anyMoved ? sortedKeys(std::move(kept)) : kept)));
    }
    storeCurves(clip, result);
    return true;
}

bool easingMany(TimelineClip& clip, const QJsonObject& payload) {
    const auto selection = keySet(clip, payload.value(u"keys"));
    const auto all = curvesOf(clip);
    const auto* animation = keyAnimation(clip);
    if (!selection || (all.empty() && !(animation && animation->custom)) || !payload.value(u"easing").isString()) {
        return false;
    }
    const auto easing = payload.value(u"easing").toString();
    const double near = tolerance(clip);
    Curves result;
    for (const auto& curve : all) {
        const auto requests = selection->constFind(curve.propertyOr());
        const auto override = easingOverride(clip, curve.propertyOr());
        std::vector<Key> keys;
        for (auto key : curve.keyframes) {
            if (requests != selection->constEnd()) {
                markT(key);
            }
            if (requests != selection->constEnd() && findRequest(*requests, keyT(key), near)) {
                setKeyEasing(key, easing);
            } else if (override) {
                setKeyEasing(key, *override);
            }
            keys.push_back(std::move(key));
        }
        result.push_back(curve.withKeyframes(toList(keys)));
    }
    storeEasedCurves(clip, result);
    return true;
}

// Deletes per row, as toggling each key off would: a row left with no key stops animating
// at the value of its last key.
bool deleteMany(TimelineClip& clip, const QJsonObject& payload) {
    const auto list = payload.value(u"keys").toArray();
    const auto selection = keySet(clip, payload.value(u"keys"));
    if (!selection) {
        return false;
    }
    // The rows in the order the selection names them first, as the web's Map keeps them.
    std::vector<std::pair<QString, std::vector<double>>> rows;
    for (const auto& item : list) {
        const auto key = item.toObject();
        const auto name = key.value(u"row").toString();
        auto row = std::find_if(rows.begin(), rows.end(), [&](const auto& r) { return r.first == name; });
        if (row == rows.end()) {
            row = rows.insert(rows.end(), {name, {}});
        }
        row->second.push_back(key.value(u"atMs").toDouble());
    }
    for (auto& [rowName, removing] : rows) {
        const auto ps = properties(rowName);
        std::sort(removing.begin(), removing.end());
        bool remaining = false;
        for (const double t : timesOf(clip, ps)) {
            const auto hit = std::lower_bound(removing.begin(), removing.end(), t - 0.5);
            remaining = remaining || hit == removing.end() || std::abs(*hit - t) > 0.5;
        }
        if (remaining) {
            const double near = tolerance(clip);
            Curves result;
            for (const auto& curve : curvesOf(clip)) {
                const auto property = curve.propertyOr();
                if (!ps.contains(property)) {
                    result.push_back(curve);
                    continue;
                }
                const auto& requests = selection->find(property).value();
                std::vector<Key> kept;
                for (const auto& key : curve.keyframes) {
                    if (!findRequest(requests, keyT(key), near)) {
                        kept.push_back(key);
                    }
                }
                result.push_back(curve.withKeyframes(toList(kept)));
            }
            storeCurves(clip, result);
        } else if (!stopwatch(clip, rowName, removing.back())) {
            return false;
        }
    }
    return true;
}

// ── Fixed effect groups ──

// A clip with no keys left carries no empty `paramCurves` or `animations`.
void tidy(TimelineClip& clip) {
    if ((clip.paramCurves && clip.paramCurves->empty()) || clip.extras.contains(kParamCurves)) {
        clip.paramCurves.reset();
        schema::dropExtrasKey(clip.extras, kParamCurves);
    }
    if ((clip.animations && clip.animations->empty()) || clip.extras.contains(kAnimations)) {
        clip.animations.reset();
        schema::dropExtrasKey(clip.extras, kAnimations);
    }
}

using Stash = schema::ClipBypassedFixedEffects;

bool stashHas(const Stash& stash, const QString& group) {
    if (stash.extras.contains(group)) {
        return true;
    }
    return group == u"motion" ? stash.motion.has_value() : group == u"opacity" ? stash.opacity.has_value()
                                                                               : stash.volume.has_value();
}
std::optional<Stash> stashOf(const TimelineClip& clip) {
    if (!clip.bypassedFixedEffects()) {
        return std::nullopt;
    }
    return clip.bypassedFixedEffects()->get();
}

bool rowSwitchedOff(const TimelineClip& clip, const QString& row) {
    if (nt::scene::parseEffectCurveName(row)) {
        const auto* effect = effectOfRow(clip, row);
        return !(effect && nt::edit::chrome::effectEnabled(*effect));
    }
    const auto stash = stashOf(clip);
    if (!stash) {
        return false;
    }
    const auto ps = properties(row);
    for (const auto* group : {"motion", "opacity", "volume"}) {
        if (!stashHas(*stash, QLatin1StringView(group))) {
            continue;
        }
        const auto fixed = spec::fixedGroup(QLatin1StringView(group));
        for (const auto& property : ps) {
            if (fixed->curveProperties.contains(property)) {
                return true;
            }
        }
    }
    return false;
}
bool rowRefusesEdits(const TimelineClip& clip, const QString& row) {
    return rowSwitchedOff(clip, row) || (nt::scene::parseEffectCurveName(row) && !effectRowUsable(clip, row));
}

// Puts a stashed group back: its fields, any other key it held, then its curves, which win
// over a curve the document grew for the same property meanwhile.
template <typename Saved>
void restoreGroup(TimelineClip& clip, const Saved& saved) {
    if constexpr (std::is_same_v<Saved, schema::ClipBypassedFixedEffectsMotion>) {
        if (saved.transform) {
            clip.transform = saved.transform;
            schema::dropExtrasKey(clip.extras, QStringLiteral("transform"));
        }
    } else if constexpr (std::is_same_v<Saved, schema::ClipBypassedFixedEffectsOpacity>) {
        if (saved.opacity) {
            clip.opacity = saved.opacity;
            schema::dropExtrasKey(clip.extras, QStringLiteral("opacity"));
        }
    } else {
        if (saved.volumeDb) {
            clip.volumeDb = saved.volumeDb;
            schema::dropExtrasKey(clip.extras, QStringLiteral("volumeDb"));
        }
    }
    auto other = saved.extras;
    other.remove(QStringLiteral("curves"));
    if (!other.isEmpty()) {
        schema::applyPatch(clip, other);
    }
    if (!saved.curves || saved.curves->empty()) {
        return;
    }
    QSet<QString> restoring;
    for (const auto& curve : *saved.curves) {
        restoring.insert(curve.propertyOr());
    }
    Curves all;
    for (const auto& curve : curvesOf(clip)) {
        if (!restoring.contains(curve.propertyOr())) {
            all.push_back(curve);
        }
    }
    for (const auto& curve : *saved.curves) {
        all.push_back(curve);
    }
    storeCurves(clip, all);
    tidy(clip);
}

// Moves the group's field and curves aside into `saved`.
template <typename Saved>
Saved switchOff(TimelineClip& clip, const spec::FixedGroup& fixed) {
    Saved saved{};
    const auto& field = fixed.fields.front();
    if constexpr (std::is_same_v<Saved, schema::ClipBypassedFixedEffectsMotion>) {
        saved.transform = clip.transform;
        clip.transform.reset();
    } else if constexpr (std::is_same_v<Saved, schema::ClipBypassedFixedEffectsOpacity>) {
        saved.opacity = clip.opacity;
        clip.opacity.reset();
    } else {
        saved.volumeDb = clip.volumeDb;
        clip.volumeDb.reset();
    }
    if (clip.extras.contains(field)) {
        saved.extras.insert(field, clip.extras.value(field));
        clip.extras.remove(field);
    }
    // An animation-wide easing stays on the animation, so each saved key takes it along.
    Curves savedCurves;
    for (const auto& curve : curvesOf(clip)) {
        if (!fixed.curveProperties.contains(curve.propertyOr())) {
            continue;
        }
        const auto override = easingOverride(clip, curve.propertyOr());
        if (!override) {
            savedCurves.push_back(curve);
            continue;
        }
        std::vector<Key> keys;
        for (auto key : curve.keyframes) {
            setKeyEasing(key, *override);
            keys.push_back(std::move(key));
        }
        savedCurves.push_back(curve.withKeyframes(toList(keys)));
    }
    if (!savedCurves.empty()) {
        saved.curves = toList(savedCurves);
        updateKeys(clip, fixed.curveProperties, Update::Clear, 0);
        tidy(clip);
    }
    return saved;
}

bool bypass(TimelineClip& clip, const QJsonObject& payload) {
    const auto group = payload.value(u"group").toString();
    const auto fixed = spec::fixedGroup(group);
    if (!fixed || !payload.value(u"enabled").isBool()) {
        return false;
    }
    auto stash = stashOf(clip).value_or(Stash{});
    const bool off = stashHas(stash, group);
    if (payload.value(u"enabled").toBool()) {
        if (!off) {
            return false;
        }
        if (group == u"motion") {
            if (stash.motion) { restoreGroup(clip, stash.motion->get()); }
            stash.motion.reset();
        } else if (group == u"opacity") {
            if (stash.opacity) { restoreGroup(clip, stash.opacity->get()); }
            stash.opacity.reset();
        } else {
            if (stash.volume) { restoreGroup(clip, stash.volume->get()); }
            stash.volume.reset();
        }
        stash.extras.remove(group);
    } else {
        if (off) {
            return false;
        }
        if (group == u"motion") {
            stash.motion = schema::Box<schema::ClipBypassedFixedEffectsMotion>(
                switchOff<schema::ClipBypassedFixedEffectsMotion>(clip, *fixed));
        } else if (group == u"opacity") {
            stash.opacity = schema::Box<schema::ClipBypassedFixedEffectsOpacity>(
                switchOff<schema::ClipBypassedFixedEffectsOpacity>(clip, *fixed));
        } else {
            stash.volume = schema::Box<schema::ClipBypassedFixedEffectsVolume>(
                switchOff<schema::ClipBypassedFixedEffectsVolume>(clip, *fixed));
        }
    }
    const bool empty = !stash.motion && !stash.opacity && !stash.volume && stash.extras.isEmpty();
    clip.editCold([&](auto& cold) {
        if (empty) {
            cold.bypassedFixedEffects.reset();
        } else {
            cold.bypassedFixedEffects = schema::Box<Stash>(std::move(stash));
        }
    });
    schema::dropExtrasKey(clip.extras, QStringLiteral("bypassedFixedEffects"));
    return true;
}

// ── Other actions ──

bool setField(TimelineClip& clip, const QJsonObject& payload) {
    const auto field = payload.value(u"field").toString();
    const double value = payload.value(u"value").toDouble(std::numeric_limits<double>::quiet_NaN());
    if (!std::isfinite(value)) {
        return false;
    }
    auto transform = transformOf(clip);
    if (field == u"anchorX" || field == u"anchorY") {
        setTransformMember(transform, QStringLiteral("anchor"), field == u"anchorX" ? QStringLiteral("x") : QStringLiteral("y"),
                           std::clamp(value, 0.0, 1.0));
    } else if (field == u"rotationX" || field == u"rotationY" || field == u"depthPx" || field == u"perspective") {
        if (field == u"perspective" && value <= 0) {
            return false;
        }
        setTransformMember(transform, {}, field, value);
    } else {
        return false;
    }
    storeTransform(clip, std::move(transform));
    return true;
}

void setAnimationList(TimelineClip& clip, const QJsonValue& value) {
    if (value.isUndefined()) {
        // `{"animations": undefined}` is an empty patch.
        return;
    }
    if (value.isNull()) {
        // A JSON null stays on the clip, where the schema keeps an invalid value.
        clip.animations.reset();
        clip.extras.insert(kAnimations, value);
    } else {
        schema::applyPatch(clip, {{kAnimations, value}});
    }
}

// The edit's cleanup after a patch: a crop of nothing, an empty `paramCurves` and an
// `animations` list the clip did not have before leave.
void tidyAfterPatch(TimelineClip& clip, const TimelineClip& before) {
    if (const auto& crop = clip.crop()) {
        const auto& c = crop->get();
        if (c.leftOr(0) == 0 && c.rightOr(0) == 0 && c.topOr(0) == 0 && c.bottomOr(0) == 0) {
            clip.editCold([](auto& cold) { cold.crop.reset(); });
        }
    } else if (clip.extras.contains(QStringLiteral("crop"))) {
        clip.extras.remove(QStringLiteral("crop"));
    }
    if ((clip.paramCurves && clip.paramCurves->empty()) || clip.extras.contains(kParamCurves)) {
        clip.paramCurves.reset();
        schema::dropExtrasKey(clip.extras, kParamCurves);
    }
    const bool hadAnimations = before.animations || before.extras.contains(kAnimations);
    if (!hadAnimations && (!clip.animations || clip.animations->empty())) {
        clip.animations.reset();
        schema::dropExtrasKey(clip.extras, kAnimations);
    }
}

bool editClip(TimelineClip& clip, const QJsonObject& payload) {
    const auto action = payload.value(u"action").toString();
    const auto row = payload.value(u"row").toString();
    const auto at = payload.contains(u"atMs") ? payload.value(u"atMs") : QJsonValue(QJsonValue::Null);
    // A switched-off group shows its rows disabled, and Alt+K and the assistant respect that.
    if (rowRefusesEdits(clip, row)) {
        return false;
    }
    // A selection can outlast the switch.
    for (const auto& key : payload.value(u"keys").toArray()) {
        if (rowRefusesEdits(clip, key.toObject().value(u"row").toString())) {
            return false;
        }
    }
    const auto before = clip;
    bool patched = false;
    if (action == u"input") {
        patched = commitInput(clip, row, payload.value(u"input").toInt(),
                              payload.value(u"value").toDouble(std::numeric_limits<double>::quiet_NaN()), at);
    } else if (action == u"stopwatch") {
        patched = stopwatch(clip, row, at);
    } else if (action == u"toggle") {
        patched = toggle(clip, row, at);
    } else if (action == u"delete") {
        patched = rowHas(clip, row, at.toDouble()) && toggle(clip, row, at);
    } else if (action == u"key") {
        // Keys every named row at its current value and never removes one (Alt+C, web keyFreeCameraPatch).
        const auto rows = payload.value(u"rows").toArray();
        if (at.isNull() || at.isUndefined() || rows.isEmpty()) { return false; }
        for (const auto& name : rows) {
            if (rowRefusesEdits(clip, name.toString())) { return false; }
        }
        for (const auto& name : rows) {
            setKeys(clip, rowEntries(clip, name.toString(), at.toDouble()), at.toDouble());
        }
        patched = true;
    } else if (action == u"move" || action == u"easing") {
        auto ps = properties(row);
        if (row.isEmpty()) {
            for (const auto& curve : curvesOf(clip)) {
                ps.append(curve.propertyOr());
            }
        }
        if (action == u"move") {
            updateKeys(clip, ps, Update::Move, payload.value(u"fromMs").toDouble(), payload.value(u"toMs").toDouble());
        } else {
            setEasing(clip, ps, at.toDouble(), payload.value(u"easing").toString());
        }
        patched = true;
    } else if (action == u"field") {
        patched = setField(clip, payload);
    } else if (action == u"animations") {
        setAnimationList(clip, payload.value(u"animations"));
        patched = true;
    } else if (action == u"moveMany") {
        patched = moveMany(clip, payload);
    } else if (action == u"easingMany") {
        patched = easingMany(clip, payload);
    } else if (action == u"deleteMany") {
        patched = deleteMany(clip, payload);
    } else if (action == u"bypass") {
        return bypass(clip, payload);
    }
    if (!patched) {
        return false;
    }
    tidyAfterPatch(clip, before);
    return true;
}

}  // namespace

nt::app::EditResult editTyped(const nt::schema::Root& root, const QJsonObject& payload) {
    const auto wanted = payload.value(u"clipId");
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        const auto& clip = root->clips[i].get();
        const auto id = clip.has(TimelineClip::Field::Id) ? QJsonValue(clip.id) : clip.extras.value(u"id");
        if (id != wanted || clip.lockedOr()) {
            continue;
        }
        if (nt::edit::chrome::clipOrTrackLocked(root, clip)) {
            return {};
        }
        auto next = clip;
        if (!editClip(next, payload)) {
            return {};
        }
        return {nt::edit::chrome::replaceClipRow(root, i, std::move(next)), {}};
    }
    return {};
}

}  // namespace nt::keyframes
