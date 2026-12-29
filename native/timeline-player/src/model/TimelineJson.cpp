#include "model/StepPatternValidation.h"
#include "model/TimelineJson.h"

#include "scene/ClipScene.h"
#include "scene/TimeRemap.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>

#include <algorithm>
#include <cmath>

namespace nt {
namespace {

bool validAutomationMode(const QJsonValue& value) {
    if (value.isUndefined()) { return true; }
    if (!value.isString()) { return false; }
    const auto mode = value.toString();
    return mode == u"off" || mode == u"read" || mode == u"touch" || mode == u"latch" || mode == u"write";
}

bool validFableEffectKind(const QString& kind) {
    return kind == u"eq" || kind == u"ott" || kind == u"comp" || kind == u"drive" ||
           kind == u"lab" || kind == u"chorus" || kind == u"echo" || kind == u"reverb" ||
           kind == u"limiter";
}

bool validFableEffects(const QJsonArray& effects) {
    for (const QJsonValue& ev : effects) {
        const QJsonObject e = ev.toObject();
        if (e.value(u"type").toString() != u"fable") { continue; }
        if (!validFableEffectKind(e.value(u"kind").toString())) { return false; }
        const QJsonValue params = e.value(u"params");
        if (!params.isUndefined()) {
            if (!params.isObject()) { return false; }
            const QJsonObject obj = params.toObject();
            for (auto it = obj.begin(); it != obj.end(); ++it) {
                const bool ok = it.value().isBool() || (it.value().isDouble() && std::isfinite(it.value().toDouble()));
                if (!ok) { return false; }
            }
        }
    }
    return true;
}

std::optional<TrackType> trackTypeFrom(const QString& s) {
    if (s == u"video") return TrackType::Video;
    if (s == u"audio") return TrackType::Audio;
    if (s == u"overlay") return TrackType::Overlay;
    if (s == u"subtitle") return TrackType::Subtitle;
    if (s == u"midi") return TrackType::Midi;
    if (s == u"chord") return TrackType::Chord;
    return std::nullopt;
}

std::optional<MediaType> mediaTypeFrom(const QString& s) {
    if (s == u"image") return MediaType::Image;
    if (s == u"video") return MediaType::Video;
    if (s == u"audio") return MediaType::Audio;
    if (s == u"overlay") return MediaType::Overlay;
    if (s == u"text") return MediaType::Text;
    if (s == u"shape") return MediaType::Shape;
    if (s == u"model3d") return MediaType::Model3d;
    if (s == u"group") return MediaType::Group;
    if (s == u"adjustment") return MediaType::Adjustment;
    if (s == u"midi") return MediaType::Midi;
    return std::nullopt;
}

Vec2 vec2From(const QJsonValue& v, Vec2 fallback) {
    if (!v.isObject()) {
        return fallback;
    }
    const QJsonObject o = v.toObject();
    return Vec2{o.value(u"x").toDouble(fallback.x), o.value(u"y").toDouble(fallback.y)};
}

}  // namespace

QJsonObject normalizeMidiInstrument(QJsonObject instrument) {
    const QString type = instrument.value("type").toString();
    if (type == u"juce") {
        if (!instrument.value("device").isString()) { instrument.insert("device", "prophetx"); }
        const auto state = QByteArray::fromBase64Encoding(instrument.value("state").toString().toLatin1(), QByteArray::AbortOnBase64DecodingErrors);
        instrument.insert("state", state ? QString::fromLatin1(state.decoded.toBase64()) : QString());
        const double gain = instrument.value("gainDb").toDouble();
        instrument.insert("gainDb", std::isfinite(gain) ? std::clamp(gain, -120.0, 24.0) : 0.0);
        return instrument;
    }
    const QJsonObject env{{"attackMs", 5}, {"decayMs", 100}, {"sustain", 0.7}, {"releaseMs", 100}};
    const QJsonObject osc{{"table", "prime"}, {"position", 0}, {"semitones", 0},
                          {"fine", 0}, {"level", 0.75}, {"unison", 1}, {"detune", 0.2}};
    QJsonObject defaults;
    if (type == u"subtractive") {
        defaults = {{"waveform", "saw"}, {"attackMs", 5}, {"decayMs", 120}, {"sustain", 0.7},
                    {"releaseMs", 150}, {"cutoffHz", 4000}, {"resonance", 0.7}, {"gainDb", -6}};
    } else if (type == u"sampler") {
        defaults = {{"zones", QJsonArray{}}, {"oneShot", false}, {"attackMs", 2},
                    {"releaseMs", 120}, {"gainDb", -6}};
    } else if (type == u"vst") {
        defaults = {{"plugin", QJsonValue::Null}, {"state", QJsonValue::Null}, {"gainDb", 0}};
    } else if (type == u"drum") {
        defaults = {{"baseNote", 36}, {"pads", QJsonArray{}}, {"gainDb", 0}};
    } else if (type == u"wavetable" || type == u"bass") {
        defaults = {{"subLevel", 0}, {"subOctave", -1}, {"filterType", "lp24"},
                    {"cutoffHz", 8000}, {"resonance", 0.2}, {"drive", 0}, {"filterEnvAmount", 0},
                    {"keyTrack", 0}, {"ampEnv", env}, {"gainDb", -6}};
        if (type == u"wavetable") {
            defaults.insert("oscA", osc);
            auto oscB = osc;
            oscB.insert("level", 0);
            oscB.insert("table", "bloom");
            defaults.insert("oscB", oscB);
            defaults.insert("ampEnv", QJsonObject{{"attackMs", 4}, {"decayMs", 250}, {"sustain", 0.8}, {"releaseMs", 300}});
            defaults.insert("modEnv", QJsonObject{{"attackMs", 10}, {"decayMs", 350}, {"sustain", 0}, {"releaseMs", 300}});
            defaults.insert("cutoffHz", 9000);
            defaults.insert("resonance", 0.18);
            defaults.insert("gainDb", -8);
            defaults.insert("noiseLevel", 0);
        } else {
            defaults.insert("table", "prime");
            const auto wave = instrument.value("waveform").toString();
            defaults.insert("position", wave == u"square" ? 1.0 : wave == u"triangle" ? 0.33 : wave == u"sine" ? 0.0 : 0.66);
            defaults.insert("semitones", 0);
            defaults.insert("subShape", "sine");
            defaults.insert("filterAttackMs", 1);
            defaults.insert("filterDecayMs", 180);
            defaults.insert("ampEnv", QJsonObject{{"attackMs", 1}, {"decayMs", 300}, {"sustain", 0.5}, {"releaseMs", 80}});
            defaults.insert("cutoffHz", 340);
            defaults.insert("resonance", 0.62);
            defaults.insert("drive", 0.45);
            defaults.insert("filterEnvAmount", 2.8);
            defaults.insert("keyTrack", 0.3);
            defaults.insert("subLevel", 0.55);
            defaults.insert("accentAmount", 0.7);
            defaults.insert("accentVelocity", 100);
            defaults.insert("slideMs", 60);
        }
    }
    // Fill only missing or wrongly typed fields. Preserve native controls and
    // future extensions, including nested fields that the player does not use.
    const auto fill = [](auto&& self, QJsonObject value, const QJsonObject& fallback) -> QJsonObject {
        for (auto it = fallback.begin(); it != fallback.end(); ++it) {
            const auto current = value.value(it.key());
            if (it.key() == u"table" && current.isDouble()) {
                value.insert(it.key(), QStringList{"prime", "bloom", "pulse", "vox", "chime", "glitch"}
                                           .value(std::clamp(current.toInt(), 0, 5)));
            } else if (it.value().isObject()) {
                value.insert(it.key(), self(self, current.toObject(), it.value().toObject()));
            } else if (current.isUndefined() || (!it.value().isNull() && current.type() != it.value().type())) {
                value.insert(it.key(), it.value());
            }
        }
        return value;
    };
    const auto legacyFilter = instrument.value("filterType");
    instrument = fill(fill, instrument, defaults);
    if (legacyFilter.isDouble()) { instrument.insert("filterType", legacyFilter); }
    const auto table = [](QJsonObject value) {
        const QStringList names{"prime", "bloom", "pulse", "vox", "chime", "glitch"};
        const auto current = value.value("table");
        if (current.isDouble()) {
            value.insert("table", names.value(std::clamp(current.toInt(), 0, 5)));
        } else if (!names.contains(current.toString())) {
            value.insert("table", "prime");
        }
        return value;
    };
    if (type == u"wavetable" || type == u"bass") {
        const auto filterValue = instrument.value("filterType");
        auto filter = filterValue.toString().toLower().remove(' ');
        if (filterValue.isDouble()) {
            filter = QStringList{"lp12", "lp24", "bp12", "hp12", "hp24", "bp24", "none"}
                         .value(std::clamp(filterValue.toInt(), 0, 6));
        }
        if (filter == u"off") { filter = "none"; }
        if (!QStringList{"lp12", "lp24", "bp12", "hp12", "notch", "hp24", "bp24", "none"}.contains(filter)) {
            filter = "lp24";
        }
        instrument.insert("filterType", filter);
        if (type == u"wavetable") {
            for (const auto* key : {"oscA", "oscB"}) {
                instrument.insert(QLatin1String(key), table(instrument.value(QLatin1String(key)).toObject()));
            }
        } else {
            instrument = table(instrument);
        }
    }
    if (type == u"drum") {
        const QJsonObject padDefaults{{"name", "Pad"}, {"table", "thud"}, {"position", 0},
            {"semitones", 0}, {"pitchEnvAmount", 0}, {"pitchEnvDecayMs", 100}, {"noiseLevel", 0},
            {"noiseColor", 0}, {"ringHz", 440}, {"ringMix", 0}, {"attackMs", 0}, {"holdMs", 0},
            {"decayMs", 200}, {"curve", 0.5}, {"filter", QJsonValue::Null}, {"level", 1}, {"velocityToLevel", 1}};
        auto pads = instrument.value("pads").toArray();
        for (qsizetype i = 0; i < pads.size(); ++i) {
            auto pad = fill(fill, pads[i].toObject(), padDefaults);
            pads[i] = pad;
        }
        instrument.insert("pads", pads);
    }
    if (type == u"sampler") {
        auto zones = instrument.value("zones").toArray();
        const QJsonObject zoneDefaults{{"name", ""}, {"assetId", ""}, {"rootNote", 60},
            {"lowNote", 0}, {"highNote", 127}, {"gainDb", 0}};
        for (qsizetype i = 0; i < zones.size(); ++i) {
            auto zone = fill(fill, zones[i].toObject(), zoneDefaults);
            if (zone.value("id").toString().isEmpty()) {
                zone.insert("id", QStringLiteral("zone-%1").arg(i + 1));
            }
            zones[i] = zone;
        }
        instrument.insert("zones", zones);
    }
    if (type == u"modal") {
        // Float parameters can round just below decimal schema minima.
        const QJsonObject minima{{"abSplit", 0.01}, {"aHit", 0.02}, {"bHit", 0.02},
            {"aDecay", 0.01}, {"bDecay", 0.01}, {"aRatio", 0.1}, {"bRatio", 0.1},
            {"aRelease", 0.001}, {"bRelease", 0.001}, {"noiseFilterQ", 0.707}};
        for (auto it = minima.begin(); it != minima.end(); ++it) {
            if (instrument.value(it.key()).isDouble()) {
                instrument.insert(it.key(), std::max(it.value().toDouble(), instrument.value(it.key()).toDouble()));
            }
        }
    }
    const auto bound = [](QJsonObject value, const char* key, double low, double high) {
        const auto name = QLatin1String(key);
        if (value.value(name).isDouble()) {
            value.insert(name, std::clamp(value.value(name).toDouble(), low, high));
        }
        return value;
    };
    if (type == u"wavetable") {
        for (const auto* key : {"oscA", "oscB"}) {
            auto value = instrument.value(QLatin1String(key)).toObject();
            value = bound(value, "level", 0, 1.2);
            instrument.insert(QLatin1String(key), value);
        }
    }
    return instrument;
}

ParseResult parseTimelineJson(const QByteArray& json, const QString& baseDir) {
    QJsonParseError err{};
    const QJsonDocument doc = QJsonDocument::fromJson(json, &err);
    if (err.error != QJsonParseError::NoError) {
        ParseResult result;
        result.error = QStringLiteral("JSON parse error at %1: %2").arg(err.offset).arg(err.errorString());
        return result;
    }
    if (!doc.isObject()) {
        ParseResult result;
        result.error = QStringLiteral("root is not an object");
        return result;
    }
    auto parsed = parseTimeline(doc.object(), baseDir);
    if (parsed.timeline) { parsed.timeline->sourceJson = json; }
    return parsed;
}

ParseResult parseTimeline(const QJsonObject& root, const QString& baseDir) {
    ParseResult result;
    // Check before constructing a renderable or editable model. Keep the original
    // root untouched so an absent version stays absent on save.
    const auto version = root.value(u"workingColorSpaceVersion");
    if (!version.isUndefined() && (!version.isDouble() || version.toDouble() != 1.0)) {
        const auto encoded = QJsonDocument(QJsonArray{version}).toJson(QJsonDocument::Compact);
        result.unsupportedColorSpaceVersionText = QString::fromUtf8(encoded.mid(1, encoded.size() - 2));
        result.error = QStringLiteral("Document workingColorSpaceVersion is %1. This build supports versions up to 1. Open it with a build that supports this value.")
                           .arg(result.unsupportedColorSpaceVersionText);
        result.unsupportedColorSpaceVersion = true;
        return result;
    }
    Timeline tl;
    tl.id = root.value(u"id").toString().toStdString();
    tl.name = root.value(u"name").toString().toStdString();
    tl.fps = root.value(u"fps").toDouble(30.0);
    tl.dropFrame = root.value(u"dropFrame").toBool();
    tl.width = root.value(u"width").toInt(1920);
    tl.height = root.value(u"height").toInt(1080);
    tl.durationMs = root.value(u"durationMs").toDouble(0.0);
    tl.masterVolumeDb = root.value(u"master").toObject().value(u"volumeDb").toDouble(0.0);
    if (tl.fps <= 0.0 || tl.width <= 0 || tl.height <= 0) {
        result.error = QStringLiteral("fps, width and height must be positive");
        return result;
    }

    if (!validAutomationMode(root.value(u"master").toObject().value(u"automationMode"))) {
        result.error = QStringLiteral("master: invalid automationMode");
        return result;
    }
    if (!validFableEffects(root.value(u"master").toObject().value(u"effects").toArray())) {
        result.error = QStringLiteral("master: invalid fable effect");
        return result;
    }

    QJsonArray normalizedTracks;
    for (const QJsonValue& tv : root.value(u"tracks").toArray()) {
        QJsonObject t = tv.toObject();
        if (t.value("instrument").isObject()) {
            t.insert("instrument", normalizeMidiInstrument(t.value("instrument").toObject()));
        }
        normalizedTracks.append(t);
        Track track;
        track.id = t.value(u"id").toString().toStdString();
        track.name = t.value(u"name").toString().toStdString();
        const auto type = trackTypeFrom(t.value(u"type").toString());
        if (!type) {
            result.error = QStringLiteral("track %1: unknown type").arg(QString::fromStdString(track.id));
            return result;
        }
        track.type = *type;
        track.index = t.value(u"index").toInt(static_cast<int>(tl.tracks.size()));
        track.visible = t.value(u"visible").toBool(true);
        track.locked = t.value(u"locked").toBool(false);
        track.muted = t.value(u"muted").toBool(false);
        track.solo = t.value(u"solo").toBool(false);
        track.volumeDb = t.value(u"volumeDb").toDouble(0.0);
        track.pan = t.value(u"pan").toDouble(0.0);
        if (!validAutomationMode(t.value(u"automationMode"))) {
            result.error = QStringLiteral("track %1: invalid automationMode").arg(QString::fromStdString(track.id));
            return result;
        }
        if (!validFableEffects(t.value(u"effects").toArray())) {
            result.error = QStringLiteral("track %1: invalid fable effect").arg(QString::fromStdString(track.id));
            return result;
        }
        const auto stepTemplate = t.value(u"stepTemplate");
        if (!stepTemplate.isUndefined() && (!stepTemplate.isObject() ||
            !midi::validateStoredStepPattern(stepTemplate.toObject()).isEmpty())) {
            result.error = QStringLiteral("track %1: invalid step template").arg(QString::fromStdString(track.id));
            return result;
        }
        tl.tracks.push_back(std::move(track));
    }

    QJsonArray normalizedClips;
    for (const QJsonValue& cv : root.value(u"clips").toArray()) {
        QJsonObject c = cv.toObject();
        const auto sourceType = c.value(u"sourceType").toString();
        if (sourceType != u"imported" && sourceType != u"generated") {
            c.insert("sourceType", c.contains("workflowId") ? "generated" : "imported");
        }
        const auto status = c.value(u"status").toString();
        if (status != u"draft" && status != u"queued" && status != u"generating" && status != u"generated" &&
            status != u"stale" && status != u"failed" && status != u"locked" && status != u"missing") {
            c.insert("status", c.value(u"sourceType") == "imported" || c.value(u"mediaType") == "midi" ||
                c.contains("currentAssetId") ? "generated" : "draft");
        }
        if (!c.value(u"versions").isArray()) { c.insert("versions", QJsonArray{}); }
        Clip clip;
        clip.id = c.value(u"id").toString().toStdString();
        clip.trackId = c.value(u"trackId").toString().toStdString();
        clip.name = c.value(u"name").toString().toStdString();
        clip.startMs = c.value(u"startMs").toDouble();
        clip.durationMs = c.value(u"durationMs").toDouble();
        clip.inPointMs = c.value(u"inPointMs").toDouble(0.0);
        const auto media = mediaTypeFrom(c.value(u"mediaType").toString());
        if (!media) {
            result.error = QStringLiteral("clip %1: unknown mediaType").arg(QString::fromStdString(clip.id));
            return result;
        }
        clip.mediaType = *media;
        if (c.contains(u"width")) clip.width = c.value(u"width").toInt();
        if (c.contains(u"height")) clip.height = c.value(u"height").toInt();
        clip.hidden = c.value(u"hidden").toBool(false);
        clip.muted = c.value(u"muted").toBool(false);
        clip.opacity = c.value(u"opacity").toDouble(1.0);
        clip.fadeInMs = c.value(u"fadeInMs").toDouble(0.0);
        clip.fadeOutMs = c.value(u"fadeOutMs").toDouble(0.0);
        clip.hasFadeInMs = c.contains(u"fadeInMs");
        clip.hasFadeOutMs = c.contains(u"fadeOutMs");
        clip.fadeInShape = c.value(u"fadeInShape").toString().toStdString();
        clip.fadeOutShape = c.value(u"fadeOutShape").toString().toStdString();
        clip.speedMultiplier = c.value(u"speedMultiplier").toDouble(1.0);
        clip.speedBaked = c.value(u"speedBaked").toBool(false);
        clip.timeRemap = speed::parseTimeRemap(c.value(u"timeRemap"));
        clip.volumeDb = c.value(u"volumeDb").toDouble(0.0);
        clip.linkId = c.value(u"linkId").toString().toStdString();
        clip.status = c.value(u"status").toString().toStdString();
        if (c.value(u"transform").isObject()) {
            const QJsonObject t = c.value(u"transform").toObject();
            ClipTransform xf;
            xf.position = vec2From(t.value(u"position"), xf.position);
            xf.scale = vec2From(t.value(u"scale"), xf.scale);
            xf.rotation = t.value(u"rotation").toDouble(0.0);
            xf.anchor = vec2From(t.value(u"anchor"), xf.anchor);
            if (t.value(u"rotationX").isDouble()) xf.rotationX = t.value(u"rotationX").toDouble();
            if (t.value(u"rotationY").isDouble()) xf.rotationY = t.value(u"rotationY").toDouble();
            if (t.value(u"perspective").isDouble()) xf.perspective = t.value(u"perspective").toDouble();
            if (t.value(u"depthPx").isDouble()) xf.depthPx = t.value(u"depthPx").toDouble();
            clip.transform = xf;
        }
        if (c.value(u"transitionIn").isObject()) {
            const QJsonObject t = c.value(u"transitionIn").toObject();
            ClipTransitionIn tr;
            tr.type = t.value(u"type").toString().toStdString();
            tr.durationMs = t.value(u"durationMs").toDouble(0.0);
            tr.easing = t.value(u"easing").toString().toStdString();
            clip.transitionIn = tr;
        }
        // Prototype-only fields, resolved against the fixture's folder:
        // `mediaPath` (the picture) and `audioPath` (the sound, when the
        // picture file is a proxy with no audio track).
        const auto local = [&](const QString& path) {
            return (baseDir.isEmpty() || QFileInfo(path).isAbsolute()) ? path.toStdString()
                                                                         : QDir(baseDir).filePath(path).toStdString();
        };
        const QString mediaPath = c.value(u"mediaPath").toString();
        if (!mediaPath.isEmpty()) {
            clip.mediaPath = local(mediaPath);
            clip.pictureLoadState = MediaLoadState::Ready;
        }
        const QString originalMediaPath = c.value(u"originalMediaPath").toString();
        if (!originalMediaPath.isEmpty()) clip.originalMediaPath = local(originalMediaPath);
        const QString audioPath = c.value(u"audioPath").toString();
        if (!audioPath.isEmpty()) {
            clip.audioPath = local(audioPath);
            clip.audioLoadState = MediaLoadState::Ready;
        } else if (!clip.mediaPath.empty() &&
                   (clip.mediaType == MediaType::Video || clip.mediaType == MediaType::Audio)) {
            clip.audioLoadState = MediaLoadState::Ready;
        }
        const QJsonObject matteObj = c.value(u"generatedMatte").toObject();
        const QString matteMediaPath = matteObj.value(u"mediaPath").toString();
        if (!matteMediaPath.isEmpty() && matteObj.value(u"status").toString(QStringLiteral("ready")) == u"ready") {
            clip.matteLoadState = MediaLoadState::Ready;
        }
        clip.scene = scene::parseClipScene(c);
        if (!tl.findTrack(clip.trackId)) {
            result.error = QStringLiteral("clip %1: unknown trackId").arg(QString::fromStdString(clip.id));
            return result;
        }
        if (clip.durationMs <= 0.0) {
            result.error = QStringLiteral("clip %1: durationMs must be positive").arg(QString::fromStdString(clip.id));
            return result;
        }
        const QJsonValue patternVal = c.value(u"pattern");
        const bool hasPattern = !patternVal.isUndefined();
        if (hasPattern && !patternVal.isObject()) {
            result.error = QStringLiteral("clip %1: pattern must be an object").arg(QString::fromStdString(clip.id));
            return result;
        }
        const QJsonValue notesVal = c.value(u"notes");
        const bool hasNotes = !notesVal.isUndefined();
        if (hasPattern && hasNotes) {
            result.error = QStringLiteral("clip %1: cannot hold both pattern and notes").arg(QString::fromStdString(clip.id));
            return result;
        }
        if ((hasNotes && !notesVal.isArray()) ||
            (hasPattern && (clip.mediaType != MediaType::Midi || c.contains(u"controllers") ||
                            !midi::validateStoredStepPattern(patternVal.toObject()).isEmpty()))) {
            result.error = QStringLiteral("clip %1: invalid MIDI pattern or notes").arg(QString::fromStdString(clip.id));
            return result;
        }
        const auto nonnegativeInteger = [](const QJsonValue& value) {
            return value.isDouble() && std::isfinite(value.toDouble()) && value.toDouble() >= 0 &&
                   value.toDouble() <= 9007199254740991.0 && std::floor(value.toDouble()) == value.toDouble();
        };
        if (c.contains(u"patternPhaseTicks") && !nonnegativeInteger(c.value(u"patternPhaseTicks"))) {
            result.error = QStringLiteral("patternPhaseTicks must be a nonnegative integer.");
            return result;
        }
        if (c.contains(u"patternRowCycles")) {
            const auto cycles = c.value(u"patternRowCycles");
            if (!cycles.isObject()) { result.error = "patternRowCycles must be an object."; return result; }
            const auto states = cycles.toObject();
            for (auto it = states.begin(); it != states.end(); ++it) {
                const auto state = it.value().toObject();
                if (!it.value().isObject() || !nonnegativeInteger(state.value(u"cycleOffset")) ||
                    (state.contains(u"lastCycle") && !nonnegativeInteger(state.value(u"lastCycle"))) ||
                    (state.contains(u"wanderPos") && !nonnegativeInteger(state.value(u"wanderPos")))) {
                    result.error = "Invalid pattern row cycle state.";
                    return result;
                }
            }
        }
        normalizedClips.append(c);
        tl.clips.push_back(std::move(clip));
    }

    tl.scene = scene::parseSequenceScene(root);
    QJsonObject normalized = root;
    normalized.insert("clips", normalizedClips);
    normalized.insert("tracks", normalizedTracks);
    // The typed root of the normalized document (typed-document.md, D11).
    tl.root = std::make_shared<const schema::Document>(schema::Document::fromJson(normalized));
    if (tl.root->tracks.size() == tl.tracks.size()) {
        for (std::size_t i = 0; i < tl.tracks.size(); ++i) { tl.tracks[i].node = tl.root->tracks[i]; }
    }
    if (tl.root->clips.size() == tl.clips.size()) {
        for (std::size_t i = 0; i < tl.clips.size(); ++i) { tl.clips[i].node = tl.root->clips[i]; }
    }
    tl.indexClips();
    result.timeline = std::move(tl);
    return result;
}

namespace {
// The sequence-row fields of a file; everything else in the sequence is document.
constexpr const char* kSequenceRowKeys[] = {"id", "projectId", "workflowId", "name", "fps", "width", "height",
                                            "durationMs", "createdAt", "updatedAt"};
constexpr QLatin1StringView kTimelineFileFormat("nodetool.timeline");
constexpr QLatin1StringView kTimelineFileSuffix(".timeline.json");
}  // namespace

bool isTimelineFile(const QJsonObject& root) {
    return root.value(u"format").toString() == kTimelineFileFormat;
}

QJsonObject timelineFileSequence(const QJsonObject& file, const QString& name) {
    QJsonObject sequence = file.value(u"document").toObject();
    for (const char* key : kSequenceRowKeys) {
        sequence.remove(QLatin1String(key));
    }
    for (const char* key : {"id", "fps", "width", "height"}) {
        if (file.contains(QLatin1String(key))) {
            sequence.insert(QLatin1String(key), file.value(QLatin1String(key)));
        }
    }
    if (file.contains(u"duration_ms")) {
        sequence.insert(QStringLiteral("durationMs"), file.value(u"duration_ms"));
    }
    if (!name.isEmpty()) {
        sequence.insert(QStringLiteral("name"), name);
    }
    return sequence;
}

QJsonObject timelineFileWithSequence(const QJsonObject& file, const QJsonObject& sequence) {
    QJsonObject document = sequence;
    for (const char* key : kSequenceRowKeys) {
        document.remove(QLatin1String(key));
    }
    QJsonObject result = file;
    result.remove(QStringLiteral("name"));
    for (const char* key : {"fps", "width", "height"}) {
        if (sequence.contains(QLatin1String(key))) {
            result.insert(QLatin1String(key), sequence.value(QLatin1String(key)));
        }
    }
    // The server computes the duration from the clips. The number is informative.
    if (sequence.contains(u"durationMs")) {
        result.insert(QStringLiteral("duration_ms"), sequence.value(u"durationMs"));
    }
    result.insert(QStringLiteral("document"), document);
    return result;
}

ParseResult loadTimelineFile(const QString& path) {
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) {
        ParseResult result;
        result.error = QStringLiteral("cannot open %1: %2").arg(path, file.errorString());
        return result;
    }
    const QByteArray bytes = file.readAll();
    const QFileInfo info(path);
    const QString baseDir = info.absolutePath();
    const QString absolutePath = info.absoluteFilePath();
    const QJsonObject root = QJsonDocument::fromJson(bytes).object();
    if (!isTimelineFile(root)) {
        auto result = parseTimelineJson(bytes, baseDir);
        if (result.timeline) {
            result.timeline->sourcePath = absolutePath;
        }
        return result;
    }
    const QJsonValue version = root.value(u"version");
    if (version.toInt(-1) != kTimelineFileVersion || !version.isDouble()) {
        ParseResult result;
        result.error = QStringLiteral("%1 is a timeline file of version %2. This build reads version %3.")
                           .arg(path, QString::fromUtf8(QJsonDocument(QJsonArray{version}).toJson(QJsonDocument::Compact)).mid(1).chopped(1))
                           .arg(kTimelineFileVersion);
        return result;
    }
    if (!root.value(u"document").isObject()) {
        ParseResult result;
        result.error = QStringLiteral("%1: \"document\" must be an object").arg(path);
        return result;
    }
    QString name = info.fileName();
    if (name.endsWith(kTimelineFileSuffix)) {
        name.chop(kTimelineFileSuffix.size());
    }
    auto result = parseTimeline(timelineFileSequence(root, name), baseDir);
    if (result.timeline) {
        result.timeline->sourcePath = absolutePath;
    }
    return result;
}

}  // namespace nt
