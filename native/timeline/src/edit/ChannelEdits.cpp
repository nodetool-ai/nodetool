#include "edit/ChannelEdits.h"

#include "audio/automation/Automation.h"
#include "edit/TypedEdits.h"
#include "edit/audioroles/AudioRoleJson.h"
#include "scene/Animation.h"

#include <QJsonDocument>
#include <QRegularExpression>
#include <QSet>
#include <QUuid>

#include <algorithm>
#include <cmath>
#include <map>
#include <stdexcept>
#include <string_view>
#include <utility>
#include <type_traits>
#include <variant>
#include <vector>

namespace nt::edit::channel {

namespace {

using schema::AutomationLane;
using schema::AutomationLanePointsItem;
using schema::List;
using schema::TimelineMasterChannel;
using schema::TimelineTrack;
using schema::TrackEffect;
using Point = AutomationLanePointsItem;

QString newId() { return QUuid::createUuid().toString(QUuid::Id128); }

[[noreturn]] void fail(const char* text) { throw std::runtime_error(text); }

void requireKeys(const QJsonObject& object, const QStringList& allowed) {
    for (auto it = object.begin(); it != object.end(); ++it) {
        if (!allowed.contains(it.key())) { fail("Unexpected automation parameter."); }
    }
}

// ── Effects ──

QString effectType(const TrackEffect& effect) {
    return std::visit(
        [](const auto& item) -> QString {
            using T = std::decay_t<decltype(item)>;
            if constexpr (std::is_same_v<T, QJsonValue>) { return item.toObject().value(QStringLiteral("type")).toString(); }
            else { return item.typeOr(); }
        },
        effect);
}

QJsonValue effectKeyValue(const TrackEffect& effect, const QString& key) {
    return std::visit(
        [&](const auto& item) -> QJsonValue {
            using T = std::decay_t<decltype(item)>;
            if constexpr (std::is_same_v<T, QJsonValue>) {
                return item.toObject().value(key);
            } else if (key == u"type") {
                return item.has(T::Field::Type) ? QJsonValue(item.type) : item.extras.value(key);
            } else if (key == u"enabled") {
                return item.has(T::Field::Enabled) ? QJsonValue(item.enabled) : item.extras.value(key);
            } else {
                return item.extras.value(key);
            }
        },
        effect);
}

// One patch key on one typed effect. A value that does not decode into its field goes to `extras`, as a parse does.
#define NT_REQ(M, F)                                                                          \
    if (key == QLatin1String(#M)) {                                                           \
        const auto probe = T::fromJson(QJsonObject{{key, value}});  /* json-boundary: one payload value parses as its effect field */ \
        if (probe.has(T::Field::F)) {                                                         \
            e.M = probe.M;                                                                    \
            e.setOmitted(T::Field::F, false);                                                 \
            schema::dropExtrasKey(e.extras, key);                                             \
        } else {                                                                              \
            e.setOmitted(T::Field::F, true);                                                  \
            e.extras.insert(key, value);                                                      \
        }                                                                                     \
        return;                                                                               \
    }
#define NT_OPT(M)                                                                             \
    if (key == QLatin1String(#M)) {                                                           \
        const auto probe = T::fromJson(QJsonObject{{key, value}});  /* json-boundary: one payload value parses as its effect field */ \
        if (probe.M.has_value()) {                                                            \
            e.M = probe.M;                                                                    \
            schema::dropExtrasKey(e.extras, key);                                             \
        } else {                                                                              \
            e.M.reset();                                                                      \
            e.extras.insert(key, value);                                                      \
        }                                                                                     \
        return;                                                                               \
    }
#define NT_COMMON NT_REQ(id, Id) NT_REQ(enabled, Enabled)
#define NT_END e.extras.insert(key, value);

void patchKey(schema::TrackGainEffect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackGainEffect;
    NT_COMMON NT_REQ(gainDb, GainDb) NT_END
}
void patchKey(schema::TrackEq3Effect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackEq3Effect;
    NT_COMMON NT_REQ(lowFreq, LowFreq) NT_REQ(lowGainDb, LowGainDb) NT_REQ(midFreq, MidFreq) NT_REQ(midQ, MidQ)
    NT_REQ(midGainDb, MidGainDb) NT_REQ(highFreq, HighFreq) NT_REQ(highGainDb, HighGainDb) NT_END
}
void patchKey(schema::TrackFilterEffect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackFilterEffect;
    NT_COMMON NT_REQ(mode, Mode) NT_REQ(frequency, Frequency) NT_REQ(q, Q) NT_END
}
void patchKey(schema::TrackCompressorEffect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackCompressorEffect;
    NT_COMMON NT_REQ(thresholdDb, ThresholdDb) NT_REQ(ratio, Ratio) NT_REQ(attackMs, AttackMs)
    NT_REQ(releaseMs, ReleaseMs) NT_REQ(kneeDb, KneeDb) NT_END
}
void patchKey(schema::TrackFableEffect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackFableEffect;
    NT_COMMON NT_REQ(kind, Kind) NT_REQ(params, Params) NT_END
}
void patchKey(schema::TrackVstEffect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackVstEffect;
    NT_COMMON NT_OPT(plugin) NT_OPT(state) NT_REQ(wet, Wet) NT_END
}
void patchKey(schema::TrackColorCorrectionEffect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackColorCorrectionEffect;
    NT_COMMON NT_REQ(brightness, Brightness) NT_REQ(contrast, Contrast) NT_REQ(saturation, Saturation) NT_REQ(hue, Hue)
    NT_REQ(temperature, Temperature) NT_REQ(tint, Tint) NT_REQ(shadows, Shadows) NT_REQ(highlights, Highlights)
    NT_OPT(exposure) NT_OPT(rolloff) NT_OPT(whites) NT_END
}
void patchKey(schema::TrackVideoBlurEffect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackVideoBlurEffect;
    NT_COMMON NT_REQ(radius, Radius) NT_END
}
void patchKey(schema::TrackSharpenEffect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackSharpenEffect;
    NT_COMMON NT_REQ(amount, Amount) NT_REQ(threshold, Threshold) NT_END
}
void patchKey(schema::TrackVignetteEffect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackVignetteEffect;
    NT_COMMON NT_REQ(intensity, Intensity) NT_REQ(radius, Radius) NT_REQ(softness, Softness) NT_OPT(centerX)
    NT_OPT(centerY) NT_OPT(roundness) NT_END
}
void patchKey(schema::TrackChromaKeyEffect& e, const QString& key, const QJsonValue& value) {
    using T = schema::TrackChromaKeyEffect;
    NT_COMMON NT_REQ(keyColor, KeyColor) NT_REQ(tolerance, Tolerance) NT_REQ(softness, Softness) NT_REQ(spill, Spill) NT_END
}
#undef NT_REQ
#undef NT_OPT
#undef NT_COMMON
#undef NT_END

// The keys of a typed effect as the JSON form held them, except `type`: a type change keeps them in `extras`.
using Fields = std::vector<std::pair<QString, QJsonValue>>;

QJsonValue fieldValue(const schema::VstPluginRef& ref) {
    QJsonObject obj = ref.extras;
    if (ref.has(schema::VstPluginRef::Field::Uid)) { obj.insert(QStringLiteral("uid"), ref.uid); }
    if (ref.has(schema::VstPluginRef::Field::Name)) { obj.insert(QStringLiteral("name"), ref.name); }
    if (ref.has(schema::VstPluginRef::Field::Vendor)) { obj.insert(QStringLiteral("vendor"), ref.vendor); }
    if (ref.has(schema::VstPluginRef::Field::Path)) { obj.insert(QStringLiteral("path"), ref.path); }
    if (ref.format.has_value()) { obj.insert(QStringLiteral("format"), schema::toJsonString(*ref.format)); }
    return obj;
}

template <typename V>
QJsonValue fieldValue(const V& value) {
    if constexpr (std::is_enum_v<V>) { return schema::toJsonString(value); }
    else if constexpr (std::is_same_v<V, QJsonValue>) { return value; }
    else if constexpr (requires { value.get(); }) { return fieldValue(value.get()); }
    else { return QJsonValue(value); }
}

#define NT_F(M, F) if (e.has(T::Field::F)) { out.emplace_back(QStringLiteral(#M), fieldValue(e.M)); }
#define NT_O(M) if (e.M.has_value()) { out.emplace_back(QStringLiteral(#M), fieldValue(*e.M)); }
#define NT_BASE                                                                                \
    for (auto it = e.extras.begin(); it != e.extras.end(); ++it) { out.emplace_back(it.key(), it.value()); } \
    NT_F(id, Id) NT_F(enabled, Enabled)

Fields fieldsOf(const schema::TrackGainEffect& e) { using T = schema::TrackGainEffect; Fields out; NT_BASE NT_F(gainDb, GainDb) return out; }
Fields fieldsOf(const schema::TrackEq3Effect& e) {
    using T = schema::TrackEq3Effect; Fields out; NT_BASE NT_F(lowFreq, LowFreq) NT_F(lowGainDb, LowGainDb) NT_F(midFreq, MidFreq)
    NT_F(midQ, MidQ) NT_F(midGainDb, MidGainDb) NT_F(highFreq, HighFreq) NT_F(highGainDb, HighGainDb) return out;
}
Fields fieldsOf(const schema::TrackFilterEffect& e) { using T = schema::TrackFilterEffect; Fields out; NT_BASE NT_F(mode, Mode) NT_F(frequency, Frequency) NT_F(q, Q) return out; }
Fields fieldsOf(const schema::TrackCompressorEffect& e) {
    using T = schema::TrackCompressorEffect; Fields out; NT_BASE NT_F(thresholdDb, ThresholdDb) NT_F(ratio, Ratio)
    NT_F(attackMs, AttackMs) NT_F(releaseMs, ReleaseMs) NT_F(kneeDb, KneeDb) return out;
}
Fields fieldsOf(const schema::TrackFableEffect& e) { using T = schema::TrackFableEffect; Fields out; NT_BASE NT_F(kind, Kind) NT_F(params, Params) return out; }
Fields fieldsOf(const schema::TrackVstEffect& e) { using T = schema::TrackVstEffect; Fields out; NT_BASE NT_O(plugin) NT_O(state) NT_F(wet, Wet) return out; }
Fields fieldsOf(const schema::TrackColorCorrectionEffect& e) {
    using T = schema::TrackColorCorrectionEffect; Fields out; NT_BASE NT_F(brightness, Brightness) NT_F(contrast, Contrast)
    NT_F(saturation, Saturation) NT_F(hue, Hue) NT_F(temperature, Temperature) NT_F(tint, Tint) NT_F(shadows, Shadows)
    NT_F(highlights, Highlights) NT_O(exposure) NT_O(rolloff) NT_O(whites) return out;
}
Fields fieldsOf(const schema::TrackVideoBlurEffect& e) { using T = schema::TrackVideoBlurEffect; Fields out; NT_BASE NT_F(radius, Radius) return out; }
Fields fieldsOf(const schema::TrackSharpenEffect& e) { using T = schema::TrackSharpenEffect; Fields out; NT_BASE NT_F(amount, Amount) NT_F(threshold, Threshold) return out; }
Fields fieldsOf(const schema::TrackVignetteEffect& e) {
    using T = schema::TrackVignetteEffect; Fields out; NT_BASE NT_F(intensity, Intensity) NT_F(radius, Radius)
    NT_F(softness, Softness) NT_O(centerX) NT_O(centerY) NT_O(roundness) return out;
}
Fields fieldsOf(const schema::TrackChromaKeyEffect& e) {
    using T = schema::TrackChromaKeyEffect; Fields out; NT_BASE NT_F(keyColor, KeyColor) NT_F(tolerance, Tolerance)
    NT_F(softness, Softness) NT_F(spill, Spill) return out;
}
#undef NT_F
#undef NT_O
#undef NT_BASE

template <typename T>
T emptyTypedEffect(const QString& type) {
    T out;
    out.omittedFields_.set();
    out.type = type;
    out.setOmitted(T::Field::Type, false);
    return out;
}

TrackEffect emptyEffectForType(const QJsonValue& typeValue) {
    if (typeValue.isString()) {
        const QString type = typeValue.toString();
        if (type == u"gain") { return emptyTypedEffect<schema::TrackGainEffect>(type); }
        if (type == u"eq3") { return emptyTypedEffect<schema::TrackEq3Effect>(type); }
        if (type == u"filter") { return emptyTypedEffect<schema::TrackFilterEffect>(type); }
        if (type == u"compressor") { return emptyTypedEffect<schema::TrackCompressorEffect>(type); }
        if (type == u"fable") { return emptyTypedEffect<schema::TrackFableEffect>(type); }
        if (type == u"vst") { return emptyTypedEffect<schema::TrackVstEffect>(type); }
        if (type == u"colorCorrection") { return emptyTypedEffect<schema::TrackColorCorrectionEffect>(type); }
        if (type == u"videoBlur") { return emptyTypedEffect<schema::TrackVideoBlurEffect>(type); }
        if (type == u"sharpen") { return emptyTypedEffect<schema::TrackSharpenEffect>(type); }
        if (type == u"vignette") { return emptyTypedEffect<schema::TrackVignetteEffect>(type); }
        if (type == u"chromaKey") { return emptyTypedEffect<schema::TrackChromaKeyEffect>(type); }
    }
    QJsonObject object;
    if (!typeValue.isUndefined()) { object.insert(QStringLiteral("type"), typeValue); }
    return QJsonValue(object);
}

// `effect.insert(key, value)` on a typed effect. A new `type` makes a new effect of that type. The keys of the
// old effect stay on it: a key that the new type has is typed, any other is in `extras`.
void applyKey(TrackEffect& effect, const QString& key, const QJsonValue& value) {
    if (auto* untyped = std::get_if<QJsonValue>(&effect)) {
        auto object = untyped->toObject();
        if (key != u"type") {
            object.insert(key, value);
            *untyped = object;
            return;
        }
        auto next = emptyEffectForType(value);
        for (auto it = object.constBegin(); it != object.constEnd(); ++it) {
            if (it.key() != u"type") { applyKey(next, it.key(), it.value()); }
        }
        effect = std::move(next);
        return;
    }
    if (key == u"type") {
        if (effectKeyValue(effect, key) == value) { return; }
        auto next = emptyEffectForType(value);
        const auto old = std::visit(
            [](const auto& item) -> Fields {
                if constexpr (std::is_same_v<std::decay_t<decltype(item)>, QJsonValue>) { return {}; }
                else { return fieldsOf(item); }
            },
            effect);
        for (const auto& [oldKey, oldValue] : old) {
            if (oldKey != u"type") { applyKey(next, oldKey, oldValue); }
        }
        effect = std::move(next);
        return;
    }
    std::visit(
        [&](auto& item) {
            if constexpr (!std::is_same_v<std::decay_t<decltype(item)>, QJsonValue>) { patchKey(item, key, value); }
        },
        effect);
}

TrackEffect mergePatch(TrackEffect effect, const QJsonObject& patch) {
    for (auto field = patch.begin(); field != patch.end(); ++field) { applyKey(effect, field.key(), field.value()); }
    return effect;
}

List<TrackEffect> effectsOf(const TimelineTrack& track) { return track.effects.value_or(List<TrackEffect>{}); }

void setEffects(TimelineTrack& track, List<TrackEffect> effects) {
    track.effects = std::move(effects);
    schema::dropExtrasKey(track.extras, QStringLiteral("effects"));
}

// ── Master channel ──

bool hasVolume(const TimelineMasterChannel& master) {
    return master.has(TimelineMasterChannel::Field::VolumeDb) || master.extras.contains(QStringLiteral("volumeDb"));
}

double mixerDb(const QJsonValue& value) {
    const double db = value.toDouble();
    return std::isnan(db) ? 0 : std::clamp(db, -120., 24.);
}

QJsonObject makeTrackEffect(const QString& type) {
    const QString storedType = type.startsWith(u"fable:") ? QStringLiteral("fable") : type;
    QJsonObject effect{{"id", newId()}, {"type", storedType}, {"enabled", true}};
    const auto defaults = nt::automation::trackEffectDefaults(type);
    if (defaults.isEmpty()) { return {}; }
    for (auto i = defaults.begin(); i != defaults.end(); ++i) { effect[i.key()] = i.value(); }
    return effect;
}

void editMaster(TimelineMasterChannel& master, const QString& action, const QJsonObject& p) {
    if (action == u"setMasterVolume") {
        master = master.withVolumeDb(mixerDb(p[QStringLiteral("db")]));
    } else if (action == u"setMasterPan") {
        const double pan = p[QStringLiteral("pan")].toDouble();
        if (!hasVolume(master)) { master = master.withVolumeDb(0.0); }
        master.pan = std::isfinite(pan) ? std::clamp(pan, -1., 1.) : 0;
        schema::dropExtrasKey(master.extras, QStringLiteral("pan"));
    } else if (action == u"setMasterLimiter") {
        if (!p.value(QStringLiteral("enabled")).isBool()) { return; }
        if (!hasVolume(master)) { master = master.withVolumeDb(0.0); }
        master.limiter = p[QStringLiteral("enabled")].toBool();
        schema::dropExtrasKey(master.extras, QStringLiteral("limiter"));
    } else {
        auto effects = master.effects.value_or(List<TrackEffect>{});
        if (action.startsWith(u"add")) {
            const auto value = p[QStringLiteral("effect")];
            const auto effect = value.isString() ? makeTrackEffect(value.toString()) : value.toObject();
            if (effect.empty()) { return; }
            effects = std::move(effects).push_back(schema::fromJson_TrackEffect(effect));  // json-boundary: the payload effect
            if (!hasVolume(master)) { master = master.withVolumeDb(0.0); }
        } else {
            bool found = false;
            std::vector<TrackEffect> next;
            for (const auto& effect : effects) {
                if (effectIdValue(effect) == p[QStringLiteral("effectId")]) {
                    found = true;
                    if (action.startsWith(u"remove")) { continue; }
                    next.push_back(mergePatch(effect, p[QStringLiteral("patch")].toObject()));
                } else {
                    next.push_back(effect);
                }
            }
            if (!found) { return; }
            effects = List<TrackEffect>(next.begin(), next.end());
        }
        master.effects = std::move(effects);
        schema::dropExtrasKey(master.extras, QStringLiteral("effects"));
    }
}

// ── Automation lanes ──

Point makePoint(double timeMs, double value) {
    Point point;
    point.timeMs = timeMs;
    point.value = value;
    return point;
}

bool hasKey(const Point& point, const char* key) {
    if (QLatin1String(key) == QLatin1String("easing")) { return point.easing.has_value() || point.extras.contains(QStringLiteral("easing")); }
    return point.extras.contains(QLatin1String(key));
}

QString laneKey(const AutomationLane& lane) {
    if (!lane.has(AutomationLane::Field::Target)) { return nt::automation::automationTargetKey({}); }
    return std::visit(
        [](const auto& target) -> QString {
            using T = std::decay_t<decltype(target)>;
            if constexpr (std::is_same_v<T, QJsonValue>) {
                return nt::automation::automationTargetKey(target.toObject());
            } else if constexpr (std::is_same_v<T, schema::AutomationTargetClip>) {
                return target.kindOr() + u':' + target.propertyOr();
            } else if constexpr (std::is_same_v<T, schema::AutomationTargetDevice>) {
                return target.kindOr() + u':' + target.deviceIdOr() + u':' + target.paramOr();
            } else {
                return target.kindOr() + u':' + target.paramOr();
            }
        },
        lane.target);
}

bool isVolumeLane(const AutomationLane& lane) {
    if (!lane.has(AutomationLane::Field::Target)) { return false; }
    const auto* mixer = std::get_if<schema::AutomationTargetMixer>(&lane.target);
    return mixer && mixer->kindOr() == u"mixer" && mixer->paramOr() == u"volumeDb";
}

schema::AutomationTarget targetOf(const QJsonObject& target) { return schema::fromJson_AutomationTarget(target); }  // json-boundary: the payload target

QString instrumentType(const TimelineTrack& track) {
    if (!track.instrument) { return {}; }
    return std::visit(
        [](const auto& instrument) -> QString {
            using T = std::decay_t<decltype(instrument)>;
            if constexpr (std::is_same_v<T, QJsonValue>) { return instrument.toObject().value(QStringLiteral("type")).toString(); }
            else { return instrument.typeOr(); }
        },
        track.instrument->get());
}

bool acceptsTarget(const TimelineTrack& track, const QJsonObject& target) {
    const auto kind = target[QStringLiteral("kind")].toString();
    const auto type = track.typeOr();
    if (kind == u"clip") { return type == u"video" || type == u"overlay"; }
    if (kind == u"mixer") { return type == u"audio" || type == u"midi"; }
    const auto device = target.value(QStringLiteral("deviceId"));
    if (device == QJsonValue(QStringLiteral("instrument"))) { return type == u"midi"; }
    if (track.effects) {
        for (const auto& effect : *track.effects) {
            if (effectIdValue(effect) == device) { return true; }
        }
    }
    return false;
}

QJsonArray targetRange(const TimelineTrack& track, const QJsonObject& target) {
    if (!acceptsTarget(track, target)) { return {}; }
    const auto kind = target[QStringLiteral("kind")].toString();
    auto type = kind;
    auto param = target[kind == u"clip" ? QStringLiteral("property") : QStringLiteral("param")].toString();
    if (kind == u"device") {
        const auto device = target.value(QStringLiteral("deviceId"));
        if (device == QJsonValue(QStringLiteral("instrument"))) {
            type = instrumentType(track);
            if (type == u"drum" && param.startsWith(u"pad")) {
                static const QRegularExpression pattern(QStringLiteral("^pad([0-9]+)\\.(.+)$"));
                const auto match = pattern.match(param);
                if (!match.hasMatch() || match.captured(1).toDouble() >= 16) { return {}; }
                type = QStringLiteral("drumPad");
                param = match.captured(2);
            }
        } else if (track.effects) {
            for (const auto& effect : *track.effects) {
                if (effectIdValue(effect) == device) { type = effectType(effect); break; }
            }
        }
    }
    return nt::automation::automationRangeTable()[type].toObject()[param].toArray();
}

TimelineTrack editAutomation(TimelineTrack track, const QString& action, const QJsonObject& p) {
    using nt::automation::MaxAutomationLanesPerTrack;
    using nt::automation::MaxAutomationPointsPerLane;
    using nt::automation::MaxAutomationTimeMs;
    if (track.lockedOr()) { fail("Track is locked."); }
    if (!QStringList{"automation.addPoints", "automation.movePoints", "automation.deletePoints", "automation.clearLane",
                     "automation.setLaneEnabled"}.contains(action)) {
        fail("Unknown automation action.");
    }
    QStringList keys{"trackId", "target"};
    if (action == u"automation.addPoints") { keys << "points"; }
    else if (action == u"automation.movePoints") { keys << "fromMs" << "toMs" << "deltaMs" << "deltaValue"; }
    else if (action == u"automation.deletePoints") { keys << "fromMs" << "toMs"; }
    else if (action == u"automation.setLaneEnabled") { keys << "enabled"; }
    requireKeys(p, keys);
    const bool needsRange = action == u"automation.addPoints" || action == u"automation.movePoints";
    auto target = p[QStringLiteral("target")].toObject();
    const auto kind = target[QStringLiteral("kind")].toString();
    requireKeys(target, kind == u"device" ? QStringList{"kind", "deviceId", "param"}
                        : kind == u"clip" ? QStringList{"kind", "property"} : QStringList{"kind", "param"});
    const auto nameKey = kind == u"clip" ? QStringLiteral("property") : QStringLiteral("param");
    if ((kind != u"device" && kind != u"clip" && kind != u"mixer") || !target[nameKey].isString() ||
        target[nameKey].toString().isEmpty() ||
        (kind == u"device" && (!target[QStringLiteral("deviceId")].isString() || target[QStringLiteral("deviceId")].toString().isEmpty())) ||
        (kind == u"mixer" && target[QStringLiteral("param")] != QStringLiteral("volumeDb") &&
         target[QStringLiteral("param")] != QStringLiteral("pan"))) {
        fail("Invalid automation target.");
    }
    auto lanes = track.automation.value_or(List<AutomationLane>{});
    if (target[QStringLiteral("kind")] == QStringLiteral("device") &&
        target[QStringLiteral("deviceId")] != QStringLiteral("instrument")) {
        const auto ref = target[QStringLiteral("deviceId")].toString();
        std::vector<QJsonValue> ids;
        if (track.effects) { for (const auto& effect : *track.effects) { ids.push_back(effectIdValue(effect)); } }
        if (!needsRange) {
            QSet<QString> known;
            for (const auto& id : ids) { known.insert(id.toString()); }
            for (const auto& lane : lanes) {
                const auto* device = std::get_if<schema::AutomationTargetDevice>(&lane.target);
                if (!device || !lane.has(AutomationLane::Field::Target)) { continue; }
                const auto id = device->deviceIdOr();
                if (!known.contains(id)) { ids.emplace_back(id); known.insert(id); }
            }
        }
        QString exact;
        for (const auto& id : ids) {
            if (id == QJsonValue(ref)) { exact = ref; break; }
        }
        if (exact.isEmpty()) {
            if (ref.size() != 12 || std::ranges::any_of(ref, [](QChar c) { return !(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f'); })) {
                fail("Device id is missing or ambiguous.");
            }
            int matches = 0;
            for (const auto& value : ids) {
                const auto id = value.toString();
                if (id.startsWith(ref)) { exact = id; ++matches; }
            }
            if (matches != 1) { fail("Device id is missing or ambiguous."); }
        }
        target[QStringLiteral("deviceId")] = exact;
    }
    const auto range = needsRange ? targetRange(track, target) : QJsonArray{};
    if (needsRange && range.size() != 2) {
        if (!acceptsTarget(track, target)) { fail("Track cannot take this automation target."); }
        if (instrumentType(track) == u"drum" && target[QStringLiteral("param")].toString().startsWith(u"pad")) { fail("Invalid drum pad."); }
        fail("Unknown automation parameter.");
    }
    const auto wanted = nt::automation::automationTargetKey(target);
    std::optional<std::size_t> index;
    for (std::size_t i = 0; i < lanes.size(); ++i) {
        if (laneKey(lanes[i]) == wanted) { index = i; break; }
    }
    AutomationLane lane;
    if (index) {
        lane = lanes[*index];
    } else {
        lane.target = targetOf(target);
        lane.points = {};
    }
    if (!index && action != u"automation.addPoints") { fail("Automation lane does not exist."); }
    auto points = lane.points;
    if (needsRange) {
        for (const auto& point : points) {
            using F = Point::Field;
            if (!point.has(F::TimeMs) || !std::isfinite(point.timeMs) || point.timeMs < 0 || point.timeMs > MaxAutomationTimeMs ||
                !point.has(F::Value) || !std::isfinite(point.value)) {
                fail("Invalid stored automation point.");
            }
        }
    }
    const auto finite = [&](const char* key) {
        const auto value = p[QLatin1String(key)];
        return value.isDouble() && std::isfinite(value.toDouble()) &&
               (QLatin1String(key) == QLatin1String("deltaValue") || std::abs(value.toDouble()) <= MaxAutomationTimeMs);
    };
    if (action == u"automation.clearLane") {
        lanes = std::move(lanes).erase(*index);
    } else {
        if (action == u"automation.setLaneEnabled") {
            if (!p[QStringLiteral("enabled")].isBool()) { fail("enabled must be a boolean."); }
            lane.enabled = p[QStringLiteral("enabled")].toBool() ? std::nullopt : std::optional<bool>(false);
            schema::dropExtrasKey(lane.extras, QStringLiteral("enabled"));
        } else if (action == u"automation.addPoints") {
            const auto list = p[QStringLiteral("points")];
            if (!list.isArray() || list.toArray().empty() || list.toArray().size() > MaxAutomationPointsPerLane) {
                fail("Invalid automation point count.");
            }
            std::map<double, Point> merged;
            const auto insert = [&](Point point) {
                const auto time = point.timeMs;
                const auto replaced = merged.upper_bound(time - .5);
                if (replaced != merged.end() && std::abs(replaced->first - time) < .5) {
                    if (!hasKey(point, "easing") && hasKey(replaced->second, "easing")) {
                        if (replaced->second.easing) { point.easing = replaced->second.easing; }
                        else { point.extras.insert(QStringLiteral("easing"), replaced->second.extras.value(QStringLiteral("easing"))); }
                    }
                    merged.erase(replaced);
                }
                merged[time] = point;
            };
            for (const auto& point : points) { merged[point.timeMsOr()] = point; }
            for (const auto& value : list.toArray()) {
                auto raw = value.toObject();
                requireKeys(raw, {"timeMs", "value", "easing"});
                if (raw.contains(QStringLiteral("easing")) &&
                    (!raw[QStringLiteral("easing")].isString() || raw[QStringLiteral("easing")].toString().size() > 256 ||
                     !nt::scene::isKnownEasing(raw[QStringLiteral("easing")].toString().toStdString()))) {
                    fail("Invalid automation easing.");
                }
                if (!raw[QStringLiteral("timeMs")].isDouble() || !raw[QStringLiteral("value")].isDouble() ||
                    !std::isfinite(raw[QStringLiteral("timeMs")].toDouble()) ||
                    std::abs(raw[QStringLiteral("timeMs")].toDouble()) > MaxAutomationTimeMs ||
                    !std::isfinite(raw[QStringLiteral("value")].toDouble())) {
                    fail("Invalid automation point.");
                }
                auto point = makePoint(std::max(0., raw[QStringLiteral("timeMs")].toDouble()),
                                       std::clamp(raw[QStringLiteral("value")].toDouble(), range[0].toDouble(), range[1].toDouble()));
                if (raw.contains(QStringLiteral("easing"))) { point.easing = raw[QStringLiteral("easing")].toString(); }
                insert(std::move(point));
            }
            std::vector<Point> out;
            for (const auto& [time, point] : merged) { out.push_back(point); }
            points = List<Point>(out.begin(), out.end());
        } else {
            const auto from = p[QStringLiteral("fromMs")].toDouble();
            const auto to = p[QStringLiteral("toMs")].toDouble();
            if (!finite("fromMs") || !finite("toMs") || from < 0 || to < 0) { fail("Invalid automation selection range."); }
            if (to < from) { fail("toMs must be at or after fromMs."); }
            if (action == u"automation.movePoints" && (!finite("deltaMs") || !finite("deltaValue"))) { fail("Invalid automation move offset."); }
            std::vector<Point> next;
            for (const bool selected : {false, true}) {
                for (const auto& point : points) {
                    const auto time = point.timeMsOr();
                    if ((time >= from && time <= to) != selected) { continue; }
                    if (!selected) { next.push_back(point); continue; }
                    if (action == u"automation.deletePoints") { continue; }
                    const auto movedTime = time + p[QStringLiteral("deltaMs")].toDouble();
                    const auto movedValue = point.valueOr() + p[QStringLiteral("deltaValue")].toDouble();
                    if (!std::isfinite(movedTime) || movedTime > MaxAutomationTimeMs || !std::isfinite(movedValue)) { fail("Automation move overflow."); }
                    next.push_back(point.withTimeMs(std::max(0., movedTime))
                                       .withValue(std::clamp(movedValue, range[0].toDouble(), range[1].toDouble())));
                }
            }
            if (action == u"automation.movePoints") {
                std::map<double, Point> unique;
                for (const auto& point : next) { unique[point.timeMsOr()] = point; }
                next.clear();
                for (const auto& [time, point] : unique) { next.push_back(point); }
            }
            points = List<Point>(next.begin(), next.end());
        }
        if (static_cast<qsizetype>(points.size()) > MaxAutomationPointsPerLane ||
            (!index && static_cast<qsizetype>(lanes.size()) >= MaxAutomationLanesPerTrack)) {
            fail("Automation capacity exceeded.");
        }
        lane = lane.withPoints(points);
        if (!index) {
            lane = lane.withId(newId());
            lanes = std::move(lanes).push_back(lane);
        } else {
            lanes = std::move(lanes).set(*index, lane);
        }
    }
    if (lanes.empty()) { track.automation.reset(); } else { track.automation = lanes; }
    schema::dropExtrasKey(track.extras, QStringLiteral("automation"));
    return track;
}

// ── Automation pass (a recording) ──

double valueAt(const List<Point>& points, double time, double fallback) {
    if (points.empty()) { return fallback; }
    const auto& first = points[0];
    const auto& last = points[points.size() - 1];
    if (time <= first.timeMsOr()) { return first.valueOr(); }
    if (time >= last.timeMsOr()) { return last.valueOr(); }
    std::size_t lo = 1;
    std::size_t hi = points.size();
    while (lo < hi) {
        const auto mid = lo + (hi - lo) / 2;
        if (points[mid].timeMsOr() < time) { lo = mid + 1; } else { hi = mid; }
    }
    if (lo == points.size()) { return last.valueOr(); }
    const auto& b = points[lo];
    const auto& a = points[lo - 1];
    const double end = b.timeMsOr();
    const double start = a.timeMsOr();
    const double f = end > start ? nt::scene::ease(b.easingOr(QStringLiteral("linear")).toStdString(), (time - start) / (end - start)) : 1;
    return a.valueOr() + (b.valueOr() - a.valueOr()) * f;
}

List<Point> writePass(const List<Point>& points, const QJsonObject& pass, double baseValue, double returnMs, double tolerance) {
    const double start = pass[QStringLiteral("startMs")].toDouble();
    const double end = pass[QStringLiteral("endMs")].toDouble() + returnMs;
    const double after = valueAt(points, end, baseValue);
    std::vector<Point> next;
    for (const auto& point : points) {
        const double time = point.timeMsOr();
        if (time < start || time > end) { next.push_back(point); }
    }
    for (const auto& sample : nt::automation::thinAutomationSamples(pass[QStringLiteral("samples")].toArray(), tolerance)) {
        const auto raw = sample.toObject();
        next.push_back(Point::fromJson(QJsonObject{{"timeMs", raw[QStringLiteral("timeMs")]}, {"value", raw[QStringLiteral("value")]}}));  // json-boundary: the payload samples
    }
    next.push_back(makePoint(end, after));
    std::stable_sort(next.begin(), next.end(), [](const Point& a, const Point& b) { return a.timeMsOr() < b.timeMsOr(); });
    return List<Point>(next.begin(), next.end());
}

double trackNumber(const TimelineTrack& track, const QString& key) {
    if (key == u"volumeDb") { return track.volumeDbOr(); }
    if (key == u"pan") { return track.panOr(); }
    if (key == u"index") { return static_cast<double>(track.indexOr()); }
    if (key == u"heightPx") { return track.heightPxOr(); }
    return track.extras.value(key).toDouble();
}

TimelineTrack writeTrackPass(TimelineTrack track, const QJsonObject& p) {
    if (track.lockedOr()) { return track; }
    const auto param = p[QStringLiteral("param")].toString();
    const auto target = p[QStringLiteral("target")].isObject() ? p[QStringLiteral("target")].toObject()
                                                                 : QJsonObject{{"kind", "mixer"}, {"param", param}};
    if (target[QStringLiteral("kind")] != QStringLiteral("device") && param != u"volumeDb" && param != u"pan") { return track; }
    auto lanes = track.automation.value_or(List<AutomationLane>{});
    const auto wanted = nt::automation::automationTargetKey(target);
    std::optional<std::size_t> index;
    for (std::size_t i = 0; i < lanes.size(); ++i) {
        if (laneKey(lanes[i]) == wanted) { index = i; break; }
    }
    AutomationLane lane;
    if (index) {
        lane = lanes[*index];
    } else {
        lane.id = newId();
        lane.target = targetOf(target);
    }
    const bool device = target[QStringLiteral("kind")] == QStringLiteral("device");
    const double base = p[QStringLiteral("base")].isDouble() ? p[QStringLiteral("base")].toDouble() : trackNumber(track, param);
    lane = lane.withPoints(writePass(lane.points, p[QStringLiteral("pass")].toObject(), base, 200,
                                     device ? 0. : (param == u"pan" ? 2 : 66) * .005));
    lane.enabled.reset();
    schema::dropExtrasKey(lane.extras, QStringLiteral("enabled"));
    lanes = index ? std::move(lanes).set(*index, lane) : std::move(lanes).push_back(lane);
    track.automation = lanes;
    schema::dropExtrasKey(track.extras, QStringLiteral("automation"));
    if (p[QStringLiteral("wasWrite")].toBool() && track.automationModeOr(QStringLiteral("read")) == u"write") {
        track.automationMode = schema::TimelineTrackAutomationMode::Latch;
        schema::dropExtrasKey(track.extras, QStringLiteral("automationMode"));
    }
    return track;
}

TimelineTrack editTrack(TimelineTrack track, const QString& action, const QJsonObject& p) {
    if (action.startsWith(u"automation.")) { return editAutomation(std::move(track), action, p); }
    if (action == u"setTrackVolume") {
        track.volumeDb = mixerDb(p[QStringLiteral("db")]);
        schema::dropExtrasKey(track.extras, QStringLiteral("volumeDb"));
    } else if (action == u"setTrackPan") {
        const double pan = p[QStringLiteral("pan")].toDouble();
        track.pan = std::isfinite(pan) ? std::clamp(pan, -1., 1.) : 0;
        schema::dropExtrasKey(track.extras, QStringLiteral("pan"));
    } else if (action == u"writeTrackAutomationPass") {
        return writeTrackPass(std::move(track), p);
    } else if (action == u"setTrackAutomationMode") {
        const auto mode = schema::fromJsonString_TimelineTrackAutomationMode(p[QStringLiteral("mode")].toString());
        if (!track.lockedOr() && mode) {
            track.automationMode = *mode;
            schema::dropExtrasKey(track.extras, QStringLiteral("automationMode"));
        }
    } else if (action == u"setTrackAutomation") {
        if (track.lockedOr()) { return track; }
        const auto automation = p[QStringLiteral("automation")].toArray();
        if (automation.empty()) {
            track.automation.reset();
        } else {
            std::vector<AutomationLane> lanes;
            for (const auto& value : automation) { lanes.push_back(AutomationLane::fromJson(value.toObject())); }  // json-boundary: the payload automation
            track.automation = List<AutomationLane>(lanes.begin(), lanes.end());
        }
        schema::dropExtrasKey(track.extras, QStringLiteral("automation"));
    }
    return track;
}

}  // namespace

// ── TrackChanges ──

const TimelineTrack& TrackChanges::track(std::size_t index) const {
    const auto it = m_changed.find(index);
    return it != m_changed.end() ? it->second : m_root->tracks[index].get();
}

TimelineMasterChannel TrackChanges::master() const {
    if (m_master) { return *m_master; }
    if (m_root->master) { return m_root->master->get(); }
    TimelineMasterChannel empty;
    empty.setOmitted(TimelineMasterChannel::Field::VolumeDb);
    return empty;
}

schema::Root TrackChanges::commit() const {
    std::optional<schema::Document> next;
    for (const auto& [index, track] : m_changed) {
        if (track == m_root->tracks[index].get()) { continue; }
        if (!next) { next = *m_root; }
        next->tracks = next->tracks.set(index, schema::Box<TimelineTrack>(track));
        next->setOmitted(schema::Document::Field::Tracks, false);
    }
    if (m_master) {
        TimelineMasterChannel before;
        before.setOmitted(TimelineMasterChannel::Field::VolumeDb);
        if (m_root->master) { before = m_root->master->get(); }
        if (*m_master != before) {
            if (!next) { next = *m_root; }
            next->master = schema::Box<TimelineMasterChannel>(*m_master);
        }
    }
    return next ? std::make_shared<const schema::Document>(std::move(*next)) : nullptr;
}

QJsonValue trackIdValue(const TimelineTrack& track) {
    return track.has(TimelineTrack::Field::Id) ? QJsonValue(track.id) : track.extras.value(QStringLiteral("id"));
}

QJsonValue effectIdValue(const TrackEffect& effect) {
    return std::visit(
        [](const auto& item) -> QJsonValue {
            using T = std::decay_t<decltype(item)>;
            if constexpr (std::is_same_v<T, QJsonValue>) {
                return item.toObject().value(QStringLiteral("id"));
            } else {
                return item.has(T::Field::Id) ? QJsonValue(item.id) : item.extras.value(QStringLiteral("id"));
            }
        },
        effect);
}

// ── Track effects ──

std::optional<schema::TrackFableEffect> findFableEffect(const schema::Root& root, const QJsonValue& trackId, const QJsonValue& effectId) {
    if (!root) { return std::nullopt; }
    for (const auto& track : root->tracks) {
        if (trackIdValue(track.get()) != trackId) { continue; }
        if (track->effects) {
            for (const auto& effect : *track->effects) {
                if (effectIdValue(effect) != effectId) { continue; }
                const auto* fable = std::get_if<schema::TrackFableEffect>(&effect);
                return fable ? std::optional<schema::TrackFableEffect>(*fable) : std::nullopt;
            }
        }
        break;
    }
    return std::nullopt;
}

app::EditResult editTrackEffects(const QString& action, const schema::Root& root, const QJsonObject& payload,
                                 const QJsonObject& reference) {
    if (!root) { return {}; }
    const auto trackId = payload.value(QStringLiteral("trackId"));
    const auto effectId = payload.value(QStringLiteral("effectId"));
    if (action == u"updateTrackEffect") {
        const TrackEffect* current = nullptr;
        for (const auto& track : root->tracks) {
            if (trackIdValue(track.get()) != trackId) { continue; }
            if (track->effects) {
                for (const auto& effect : *track->effects) { if (effectIdValue(effect) == effectId) { current = &effect; break; } }
            }
            break;
        }
        if (!current) { return {}; }
        if (mergePatch(*current, payload.value(QStringLiteral("patch")).toObject()) == *current) { return {}; }
    }
    TrackChanges changes(root);
    for (std::size_t i = 0; i < root->tracks.size(); ++i) {
        auto track = root->tracks[i].get();
        if (trackIdValue(track) != trackId) { continue; }
        auto effects = effectsOf(track);
        if (action == u"addTrackEffect") {
            const auto input = payload.value(QStringLiteral("effect"));
            const auto name = input.toString();
            auto effect = input.isString()
                ? (name.startsWith(u"fable:") ? reference.value(QStringLiteral("fableDefaults")).toObject().value(name.mid(6)).toObject()
                                              : reference.value(QStringLiteral("defaults")).toObject().value(name).toObject())
                : input.toObject();
            if (input.isString()) {
                if (effect.isEmpty()) { return {}; }
                effect.insert(QStringLiteral("id"), newId());
            }
            effects = std::move(effects).push_back(schema::fromJson_TrackEffect(effect));  // json-boundary: the payload effect
        } else if (action == u"updateTrackEffect") {
            const auto patch = payload.value(QStringLiteral("patch")).toObject();
            for (std::size_t j = 0; j < effects.size(); ++j) {
                if (effectIdValue(effects[j]) != effectId) { continue; }
                effects = std::move(effects).set(j, mergePatch(effects[j], patch));
            }
        } else if (action == u"removeTrackEffect") {
            std::vector<TrackEffect> remaining;
            for (const auto& effect : effects) {
                if (effectIdValue(effect) != effectId) { remaining.push_back(effect); }
            }
            effects = List<TrackEffect>(remaining.begin(), remaining.end());
        } else {
            const double from = payload.value(QStringLiteral("oldIndex")).toDouble(-1);
            const double to = payload.value(QStringLiteral("newIndex")).toDouble(-1);
            const auto size = static_cast<double>(effects.size());
            if (!std::isfinite(from) || !std::isfinite(to) || from < 0 || to < 0 || from >= size || to >= size || from == to) { continue; }
            const auto moved = effects[static_cast<std::size_t>(std::trunc(from))];
            effects = std::move(effects).erase(static_cast<std::size_t>(std::trunc(from)));
            effects = std::move(effects).insert(static_cast<std::size_t>(std::trunc(to)), moved);
        }
        setEffects(track, std::move(effects));
        changes.set(i, std::move(track));
    }
    return {changes.commit(), {}};
}

// ── Mixer ──

const QStringList& mixerEditNames() {
    static const QStringList names{"automation.addPoints", "automation.movePoints", "automation.deletePoints",
                                   "automation.clearLane", "automation.setLaneEnabled", "setTrackVolume", "setTrackPan",
                                   "setTrackAutomationMode", "writeTrackAutomationPass", "setMasterVolume",
                                   "setMasterPan", "setMasterLimiter", "addMasterEffect", "updateMasterEffect", "removeMasterEffect",
                                   "setTrackAutomation"};
    return names;
}

app::EditResult editMixer(const QString& name, const schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    if (name == u"setTrackAutomationMode") {
        requireKeys(payload, {"trackId", "mode"});
        if (!QStringList{"off", "read", "touch", "latch", "write"}.contains(payload[QStringLiteral("mode")].toString())) {
            fail("Invalid automation mode.");
        }
        for (const auto& track : root->tracks) {
            if (trackIdValue(track.get()) == payload[QStringLiteral("trackId")] && track->lockedOr()) { fail("Track is locked."); }
        }
    }
    TrackChanges changes(root);
    if (name.contains(u"Master")) {
        auto master = changes.master();
        editMaster(master, name, payload);
        changes.setMaster(std::move(master));
    } else {
        for (std::size_t i = 0; i < root->tracks.size(); ++i) {
            if (trackIdValue(root->tracks[i].get()) == payload[QStringLiteral("trackId")]) {
                changes.set(i, editTrack(root->tracks[i].get(), name, payload));
                break;
            }
        }
    }
    return {changes.commit(), {}};
}

// ── Audio roles ──

namespace {

bool soundingType(const QString& mediaType) { return mediaType == u"audio" || mediaType == u"video"; }

QSet<QString> idSet(const QJsonValue& value) {
    QSet<QString> ids;
    for (const auto& id : value.toArray()) { ids.insert(id.toString()); }
    return ids;
}

bool editable(const schema::TimelineClip& clip, const IdSet& lockedTracks) {
    return soundingType(clip.mediaTypeOr()) && !clip.lockedOr() && !lockedTracks.contains(clip.trackIdOr());
}

constexpr double kSamePointMs = 0.5;   // the web editor's SAME_POINT_MS
constexpr int kMaxLanePoints = 10000;  // MAX_AUTOMATION_POINTS_PER_LANE in the protocol schema
constexpr int kMaxLanes = 256;         // MAX_AUTOMATION_LANES_PER_TRACK
constexpr double kEdgeMs = 1.0;

// The lane's points with those in [fromMs, toMs) replaced by the entry's. RoleAnalysis keeps them inside
// [fromMs, toMs - 1 ms]. A lane is a line between its points and holds its first and last value beyond them, so a
// dip that touches the start or the end of the range needs a flat point just outside it, or it would reach the
// clips before and after. Such a point is only added where no other point is, because there the neighbour's own
// point already says what the level is. A range with nothing to duck must still not let a dip next to it run
// through it, so then it gets flat points at its ends. Empty optional: the result would be more points than the
// web editor's schema accepts.
std::optional<List<Point>> replaceRange(const List<Point>& old, const QJsonObject& entry) {
    const double from = entry.value("fromMs").toDouble();
    const double to = entry.value("toMs").toDouble();
    const double base = entry.value("baseDb").toDouble();
    const auto differs = [base](double value) { return std::abs(value - base) > 1e-9; };
    std::vector<std::pair<double, Point>> kept;
    for (const auto& p : old) {
        const double t = p.timeMsOr();
        if (t >= from && t < to) { continue; }
        kept.emplace_back(t, p);
    }
    std::stable_sort(kept.begin(), kept.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
    std::vector<std::pair<double, double>> add;
    for (const auto& v : entry.value("points").toArray()) {
        const auto p = v.toObject();
        const double t = p.value("timeMs").toDouble();
        if (std::isfinite(t) && std::isfinite(p.value("value").toDouble()) && t >= 0) { add.emplace_back(t, p.value("value").toDouble()); }
    }
    std::vector<std::pair<double, double>> soft;  // added only into a free slot
    if (add.empty()) {
        double before = base;
        double after = base;
        for (const auto& k : kept) {
            if (k.first < from) { before = k.second.valueOr(); }
            else { after = k.second.valueOr(); break; }
        }
        if (!kept.empty() && (differs(before) || differs(after))) {
            add.emplace_back(from, base);
            if (to - kSamePointMs > from) { add.emplace_back(std::max(from, to - kEdgeMs), base); }
        }
    } else {
        // Beside a neighbour's point the lane already holds the level, so an anchor goes in only where the line to the
        // next point would otherwise cross the clips next to this one, and it holds what that neighbour's level is.
        const Point* before = nullptr;
        const Point* after = nullptr;
        for (const auto& k : kept) {
            if (k.first < from) { before = &k.second; }
            else { after = &k.second; break; }
        }
        const auto valueOf = [](const Point* p) { return p->valueOr(); };
        if (differs(add.front().second) && from >= kEdgeMs && (!before || std::abs(valueOf(before) - add.front().second) > 1e-9)) {
            soft.emplace_back(from - kEdgeMs, before ? valueOf(before) : base);
        }
        if (differs(add.back().second) && (!after || std::abs(valueOf(after) - add.back().second) > 1e-9)) {
            soft.emplace_back(to, after ? valueOf(after) : base);
        }
    }
    const auto near = [&kept](double t) {
        return std::any_of(kept.begin(), kept.end(), [t](const auto& k) { return std::abs(k.first - t) < kSamePointMs; });
    };
    for (const auto& added : add) {
        const double t = added.first;
        std::erase_if(kept, [t](const auto& k) { return std::abs(k.first - t) < kSamePointMs; });
        kept.emplace_back(t, makePoint(t, added.second));
    }
    for (const auto& added : soft) {
        if (!near(added.first)) { kept.emplace_back(added.first, makePoint(added.first, added.second)); }
    }
    if (kept.size() > static_cast<std::size_t>(kMaxLanePoints)) { return std::nullopt; }
    std::stable_sort(kept.begin(), kept.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
    std::vector<Point> out;
    for (const auto& k : kept) { out.push_back(k.second); }
    return List<Point>(out.begin(), out.end());
}

}  // namespace

// {selectedIds, role}. An empty role clears the field.
app::EditResult setClipsAudioRole(const schema::Root& root, const QJsonObject& payload) {
    const auto role = payload.value("role").toString();
    if (!role.isEmpty() && !nt::audioroles::roles().contains(role)) { return {}; }
    const auto selected = idSet(payload.value("selectedIds"));
    DocIndex index(root);
    ClipChanges changes(index);
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& clip = index.clipAt(i);
        if (!selected.contains(clip.idOr()) || !editable(clip, index.lockedTrackIds())) { continue; }
        auto next = clip;
        if (role.isEmpty()) {
            if (!clip.audioRole().has_value() && !clip.extras.contains(QStringLiteral("audioRole"))) { continue; }
            next.editCold([](auto& cold) { cold.audioRole.reset(); });
        } else {
            if (clip.audioRoleOr() == role) { continue; }
            const auto parsed = schema::fromJsonString_ClipAudioRole(role);
            next.editCold([&](auto& cold) { cold.audioRole = parsed; });
        }
        schema::dropExtrasKey(next.extras, QStringLiteral("audioRole"));
        changes.set(i, std::move(next));
    }
    return {changes.commit(), {}};
}

// {volumes: {clipId: db}}: the clip gain of several clips in one edit.
app::EditResult setClipsVolumeDb(const schema::Root& root, const QJsonObject& payload) {
    const auto volumes = payload.value("volumes").toObject();
    DocIndex index(root);
    ClipChanges changes(index);
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& clip = index.clipAt(i);
        const auto found = volumes.constFind(clip.idOr());
        if (found == volumes.constEnd() || !found->isDouble() || !std::isfinite(found->toDouble()) ||
            !editable(clip, index.lockedTrackIds())) {
            continue;
        }
        const double next = std::clamp(found->toDouble(), -120.0, 24.0);
        const bool contains = clip.volumeDb.has_value() || clip.extras.contains(QStringLiteral("volumeDb"));
        if (clip.volumeDbOr() == next && contains) { continue; }
        if (next == 0.0 && !contains) { continue; }
        auto copy = clip;
        copy.volumeDb = next;
        schema::dropExtrasKey(copy.extras, QStringLiteral("volumeDb"));
        changes.set(i, std::move(copy));
    }
    return {changes.commit(), {}};
}

// {entries: [{trackId, fromMs, toMs, points}]}. A lane that is switched off is left alone: its points would not be heard.
app::EditResult applyDucking(const schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    TrackChanges changes(root);
    for (const auto& value : payload.value("entries").toArray()) {
        const auto entry = value.toObject();
        const auto id = entry.value("trackId").toString();
        for (std::size_t t = 0; t < root->tracks.size(); ++t) {
            auto track = changes.track(t);
            const auto type = track.typeOr();
            if (track.idOr() != id || track.lockedOr() || (type != u"audio" && type != u"midi")) { continue; }
            auto lanes = track.automation.value_or(List<AutomationLane>{});
            std::optional<std::size_t> lane;
            for (std::size_t i = 0; i < lanes.size(); ++i) {
                if (isVolumeLane(lanes[i])) { lane = i; break; }
            }
            if (lane && !lanes[*lane].enabledOr(true)) { break; }
            if (!lane && lanes.size() >= static_cast<std::size_t>(kMaxLanes)) { break; }
            AutomationLane laneValue;
            if (lane) {
                laneValue = lanes[*lane];
            } else {
                laneValue.id = newId();
                schema::AutomationTargetMixer target;
                target.kind = QStringLiteral("mixer");
                target.param = schema::AutomationTargetMixerParam::VolumeDb;
                laneValue.target = target;
                laneValue.points = {};
            }
            const auto points = replaceRange(laneValue.points, entry);
            if (!points || *points == laneValue.points) { break; }
            if (points->empty()) {
                if (lane) { lanes = std::move(lanes).erase(*lane); }
            } else {
                laneValue = laneValue.withPoints(*points);
                lanes = lane ? std::move(lanes).set(*lane, laneValue) : std::move(lanes).push_back(laneValue);
            }
            if (lanes.empty()) { track.automation.reset(); } else { track.automation = lanes; }
            schema::dropExtrasKey(track.extras, QStringLiteral("automation"));
            changes.set(t, std::move(track));
            break;
        }
    }
    return {changes.commit(), {}};
}

}  // namespace nt::edit::channel
