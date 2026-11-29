#pragma once

// Typed-node reads for the audio, midi and instrument code (typed-document.md
// step 3.4). Each function gives what the former `raw` read gave. The JSON
// forms feed code that still takes a JSON object. Callers read no key from them.

#include "model/TimelineTypes.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QString>

#include <optional>
#include <variant>

namespace nt::audio::nodejson {

// `track.json.value("instrument").toObject()` for a JSON-taking function.
inline QJsonObject instrumentJson(const schema::TimelineTrack& track) {
    if (track.instrument) { return schema::toJson_MidiInstrument(track.instrument->get()).toObject(); }
    return track.extras.value(u"instrument").toObject();
}

// `track.json.value("instrument").toObject().value("type").toString()`
inline QString instrumentType(const schema::TimelineTrack& track) {
    if (!track.instrument) { return track.extras.value(u"instrument").toObject().value(u"type").toString(); }
    return std::visit(
        [](const auto& alt) -> QString {
            if constexpr (std::is_same_v<std::decay_t<decltype(alt)>, QJsonValue>) {
                return alt.toObject().value(u"type").toString();
            } else {
                return alt.typeOr();
            }
        },
        track.instrument->get());
}

// The Juce instrument of a track, or null.
inline const schema::JuceMidiInstrument* juceInstrument(const schema::TimelineTrack& track) {
    return track.instrument ? std::get_if<schema::JuceMidiInstrument>(&track.instrument->get()) : nullptr;
}

// The extras (keys the schema does not name) of a track instrument.
inline QJsonObject instrumentExtras(const schema::TimelineTrack& track) {
    if (!track.instrument) { return track.extras.value(u"instrument").toObject(); }
    return std::visit(
        [](const auto& alt) -> QJsonObject {
            if constexpr (std::is_same_v<std::decay_t<decltype(alt)>, QJsonValue>) {
                return alt.toObject();
            } else {
                return alt.extras;
            }
        },
        track.instrument->get());
}

// The VST instrument of a track: `instrument.type`, `.plugin.path`, `.plugin.uid`, `.state`, `.gainDb`.
struct VstInstrumentRead {
    bool isVst = false;
    QString path;
    QString uid;
    QString state;
    double gainDb = 0.0;
};
inline VstInstrumentRead vstInstrument(const schema::TimelineTrack& track) {
    VstInstrumentRead out;
    if (instrumentType(track) != u"vst") { return out; }
    out.isVst = true;
    const auto* vst = track.instrument ? std::get_if<schema::VstMidiInstrument>(&track.instrument->get()) : nullptr;
    if (vst) {
        if (vst->plugin) {
            out.path = vst->plugin->get().pathOr();
            out.uid = vst->plugin->get().uidOr();
        } else {
            const auto plugin = vst->extras.value(u"plugin").toObject();
            out.path = plugin.value(u"path").toString();
            out.uid = plugin.value(u"uid").toString();
        }
        out.state = vst->stateOr();
        out.gainDb = vst->gainDbOr(0.0);
        return out;
    }
    const auto object = instrumentExtras(track);
    const auto plugin = object.value(u"plugin").toObject();
    out.path = plugin.value(u"path").toString();
    out.uid = plugin.value(u"uid").toString();
    out.state = object.value(u"state").toString();
    out.gainDb = object.value(u"gainDb").toDouble(0.0);
    return out;
}

// The fields of an automation lane target that the engines read.
struct LaneTarget {
    QString kind;
    QString deviceId;
    QString param;
    std::optional<QString> property;  // empty when the target has no `property` key
};
inline LaneTarget laneTarget(const schema::AutomationLane& lane) {
    return std::visit(
        [](const auto& alt) -> LaneTarget {
            using T = std::decay_t<decltype(alt)>;
            if constexpr (std::is_same_v<T, QJsonValue>) {
                const auto o = alt.toObject();
                return {o.value(u"kind").toString(), o.value(u"deviceId").toString(), o.value(u"param").toString(),
                        o.contains(u"property") ? std::optional<QString>(o.value(u"property").toString()) : std::nullopt};
            } else if constexpr (std::is_same_v<T, schema::AutomationTargetMixer>) {
                return {alt.kindOr(), {}, alt.paramOr(), {}};
            } else if constexpr (std::is_same_v<T, schema::AutomationTargetDevice>) {
                return {alt.kindOr(), alt.deviceIdOr(), alt.paramOr(), {}};
            } else {
                if (alt.omittedFields_.test(1) && !alt.extras.contains(u"property")) { return {alt.kindOr(), {}, {}, std::nullopt}; }
                return {alt.kindOr(), {}, {}, alt.propertyOr()};
            }
        },
        lane.target);
}
// `lane.enabled != false`
inline bool laneEnabled(const schema::AutomationLane& lane) {
    return lane.enabled ? *lane.enabled : lane.extras.value(u"enabled") != false;
}
// The lane points for `automationBreakpoints`, which takes a JSON array.
inline QJsonArray lanePointsJson(const schema::AutomationLane& lane) {
    QJsonArray out;
    for (const auto& point : lane.points) { out.append(point.toJson()); }
    return out;
}
// The automation lanes of a track, empty when absent.
inline const schema::List<schema::AutomationLane>& automationLanes(const schema::TimelineTrack& track) {
    static const schema::List<schema::AutomationLane> none;
    return track.automation ? *track.automation : none;
}

// The `id` and `type` of a track effect.
struct EffectIdType {
    QString id;
    QString type;
};
inline EffectIdType effectIdType(const schema::TrackEffect& effect) {
    return std::visit(
        [](const auto& alt) -> EffectIdType {
            if constexpr (std::is_same_v<std::decay_t<decltype(alt)>, QJsonValue>) {
                const auto o = alt.toObject();
                return {o.value(u"id").toString(), o.value(u"type").toString()};
            } else {
                return {alt.idOr(), alt.typeOr()};
            }
        },
        effect);
}
inline const schema::List<schema::TrackEffect>& trackEffects(const schema::TimelineTrack& track) {
    static const schema::List<schema::TrackEffect> none;
    return track.effects ? *track.effects : none;
}
// The master channel effects, empty when absent.
inline const schema::List<schema::TrackEffect>& masterEffects(const Timeline& timeline) {
    static const schema::List<schema::TrackEffect> none;
    const auto& document = timeline.document();
    return document.master && document.master->get().effects ? *document.master->get().effects : none;
}
// The audio effects of a clip, empty when absent.
inline const schema::List<schema::ClipAudioEffect>& clipAudioEffects(const schema::TimelineClip& clip) {
    static const schema::List<schema::ClipAudioEffect> none;
    return clip.audioEffects ? *clip.audioEffects : none;
}

// The drum instrument `kit` and `preset`, empty when absent.
struct DrumKitPreset {
    QString kit;
    QString preset;
};
inline DrumKitPreset drumKitPreset(const schema::TimelineTrack& track) {
    if (!track.instrument) { return {}; }
    if (const auto* drum = std::get_if<schema::MidiInstrumentDrum>(&track.instrument->get())) {
        return {drum->kitOr(), drum->presetOr()};
    }
    const auto extras = instrumentExtras(track);
    return {extras.value(u"kit").toString(), extras.value(u"preset").toString()};
}

// The JSON of one effect, for the constructors that take JSON.
inline QJsonObject effectJson(const schema::TrackEffect& effect) { return schema::toJson_TrackEffect(effect).toObject(); }
inline QJsonObject effectJson(const schema::ClipAudioEffect& effect) { return schema::toJson_ClipAudioEffect(effect).toObject(); }

// The fields of a track effect that the VST stages read.
struct EffectRead {
    QString id;
    QString type;
    bool enabled = false;
    QString path;
    QString uid;
    QString state;
    double wet = 1.0;
    QString kind;  // fable effects only
};
template <typename EffectVariant>
inline EffectRead effectRead(const EffectVariant& effect) {
    return std::visit(
        [](const auto& alt) -> EffectRead {
            using T = std::decay_t<decltype(alt)>;
            if constexpr (std::is_same_v<T, QJsonValue>) {
                const auto o = alt.toObject();
                const auto plugin = o.value(u"plugin").toObject();
                return {o.value(u"id").toString(), o.value(u"type").toString(), o.value(u"enabled").toBool(false),
                        plugin.value(u"path").toString(), plugin.value(u"uid").toString(),
                        o.value(u"state").toString(), o.value(u"wet").toDouble(1.0), o.value(u"kind").toString()};
            } else if constexpr (std::is_same_v<T, schema::TrackFableEffect>) {
                return {alt.idOr(), alt.typeOr(), alt.enabledOr(false), {}, {}, {}, 1.0, alt.kindOr()};
            } else if constexpr (std::is_same_v<T, schema::TrackVstEffect>) {
                EffectRead out{alt.idOr(), alt.typeOr(), alt.enabledOr(false), {}, {}, alt.stateOr(), alt.wetOr(1.0), {}};
                if (alt.plugin) {
                    out.path = alt.plugin->get().pathOr();
                    out.uid = alt.plugin->get().uidOr();
                } else {
                    const auto plugin = alt.extras.value(u"plugin").toObject();
                    out.path = plugin.value(u"path").toString();
                    out.uid = plugin.value(u"uid").toString();
                }
                return out;
            } else {
                return {alt.idOr(), alt.typeOr(), alt.enabledOr(false), {}, {}, {}, 1.0, {}};
            }
        },
        effect);
}

// `instrument.zones` is not empty for a sampler instrument.
inline bool samplerHasZones(const schema::TimelineTrack& track) {
    if (!track.instrument) { return false; }
    if (const auto* sampler = std::get_if<schema::SamplerMidiInstrument>(&track.instrument->get())) {
        return !sampler->zones.empty();
    }
    if (const auto* value = std::get_if<QJsonValue>(&track.instrument->get())) {
        return !value->toObject().value(u"zones").toArray().isEmpty();
    }
    return false;
}

// `clip.json.value("pattern").isObject()`
inline bool isPatternClip(const schema::TimelineClip& clip) {
    return clip.pattern.has_value() || clip.extras.value(u"pattern").isObject();
}

// `document.json.value("music").isObject()`
inline bool hasMusic(const Timeline& timeline) {
    const auto& document = timeline.document();
    return document.music.has_value() || document.extras.value(u"music").isObject();
}

// `document.json.value("music").toObject().value("autoCrossfadeMs").toDouble(fallback)`
inline double autoCrossfadeMs(const Timeline& timeline, double fallback) {
    const auto& document = timeline.document();
    if (!document.music) { return document.extras.value(u"music").toObject().value(u"autoCrossfadeMs").toDouble(fallback); }
    const auto& music = document.music->get();
    return music.autoCrossfadeMs ? *music.autoCrossfadeMs : music.extras.value(u"autoCrossfadeMs").toDouble(fallback);
}

// The master channel `limiter` value: true unless the document sets a boolean false.
inline bool masterLimiter(const Timeline& timeline) {
    const auto& document = timeline.document();
    if (!document.master) {
        const auto master = document.extras.value(u"master");
        if (!master.isObject()) { return true; }
        const auto limiter = master.toObject().value(u"limiter");
        return limiter.isBool() ? limiter.toBool() : true;
    }
    const auto& master = document.master->get();
    if (master.limiter) { return *master.limiter; }
    const auto limiter = master.extras.value(u"limiter");
    return limiter.isBool() ? limiter.toBool() : true;
}

// the former clip JSON for a JSON-taking function.
inline QJsonObject clipJson(const Clip& clip) { return clip.node.get().toJson(); }
// the former track JSON for a JSON-taking function.
inline QJsonObject trackJson(const Track& track) { return track.node.get().toJson(); }
// the former timeline JSON for a JSON-taking function.
inline QJsonObject documentJson(const Timeline& timeline) { return timeline.document().toJson(); }

// A scratch track or clip with one key changed, for tests and previews.
inline void setTrackKey(Track& track, const QString& key, const QJsonValue& value) {
    auto json = trackJson(track);
    json.insert(key, value);
    track.node = schema::Box<schema::TimelineTrack>(schema::TimelineTrack::fromJson(json));
}
inline void setClipKey(Clip& clip, const QString& key, const QJsonValue& value) {
    auto json = clipJson(clip);
    json.insert(key, value);
    clip.node = schema::Box<schema::TimelineClip>(schema::TimelineClip::fromJson(json));
}

// The document JSON, encoded on the first use. One per function, so a loop over clips encodes once.
class LazyDocumentJson {
public:
    explicit LazyDocumentJson(const Timeline& timeline) : timeline_(timeline) {}
    const QJsonObject& get() const {
        if (!json_) { json_ = documentJson(timeline_); }
        return *json_;
    }

private:
    const Timeline& timeline_;
    mutable std::optional<QJsonObject> json_;
};

// The clips of the document as a JSON array.
inline QJsonArray clipsJson(const Timeline& timeline) {
    const auto& document = timeline.document();
    if (document.omittedFields_.test(8)) { return document.extras.value(u"clips").toArray(); }
    QJsonArray out;
    for (const auto& clip : document.clips) { out.append(clip.get().toJson()); }
    return out;
}

// The step pattern of a clip as a JSON object, empty when the clip has none.
inline QJsonObject patternJson(const schema::TimelineClip& clip) {
    if (clip.pattern) { return clip.pattern->get().toJson(); }
    return clip.extras.value(u"pattern").toObject();
}

}  // namespace nt::audio::nodejson
