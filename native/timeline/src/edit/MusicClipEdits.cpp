#include "edit/MusicClipEdits.h"

#include "edit/ClipOps.h"
#include "edit/MusicMoveClip.h"
#include "edit/MusicSectionEdits.h"
#include "edit/MusicTypedClip.h"
#include "edit/TimingEdits.h"
#include "edit/TypedEdits.h"
#include "midi/PatternExpand.h"
#include "model/DocumentFields.h"
#include "music/MusicDocument.h"
#include "music/MusicPlan.h"

#include <QJsonArray>
#include <QMap>

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace nt::edit {

namespace {
using schema::TimelineClip;
using mclip::SECTION_EPS;

schema::Root withDocument(schema::Document next) {
    return std::make_shared<const schema::Document>(std::move(next));
}

// The clip reference of the payload: clipId, else clip, else target (a present key that is no string reads "").
QString clipRef(const QJsonObject& p) {
    return p.value(u"clipId").toString(p.value(u"clip").toString(p.value(u"target").toString()));
}

std::size_t findClip(const schema::Document& doc, const QString& target) {
    for (std::size_t i = 0; i < doc.clips.size(); ++i) {
        if (doc.clips[i]->idOr() == target) { return i; }
    }
    throw OpError(("No clip: " + target).toStdString());
}

void setLoopLengthMs(TimelineClip& clip, std::optional<double> value) {
    if (clip.loopLengthMs() != value) { clip.editCold([&](auto& cold) { cold.loopLengthMs = value; }); }
    schema::dropExtrasKey(clip.extras, QStringLiteral("loopLengthMs"));
}

// MusicPlan tempoFromJson on a typed tempo: a missing number reads NaN.
music::MusicTempo tempoNumbers(const schema::TimelineTempo& tempo) {
    const double nan = std::nan("");
    using Signature = schema::TimelineTempoTimeSignature::Field;
    music::MusicTempo out{tempo.bpmOr(nan), tempo.offsetMsOr(nan), nan, nan};
    if (tempo.has(schema::TimelineTempo::Field::TimeSignature)) {
        const auto& signature = tempo.timeSignature;
        out.beatsPerBar = signature.has(Signature::BeatsPerBar) ? double(signature.beatsPerBar)
                                                                : signature.extras.value(u"beatsPerBar").toDouble(nan);
        out.beatUnit = signature.has(Signature::BeatUnit) ? double(signature.beatUnit) : signature.extras.value(u"beatUnit").toDouble(nan);
    } else {
        const auto signature = tempo.extras.value(u"timeSignature").toObject();
        out.beatsPerBar = signature.value(u"beatsPerBar").toDouble(nan);
        out.beatUnit = signature.value(u"beatUnit").toDouble(nan);
    }
    return out;
}

// JavaScript truthiness of a JSON value (MusicPlan.cpp truthy).
bool truthy(const QJsonValue& value) {
    switch (value.type()) {
    case QJsonValue::Bool: return value.toBool();
    case QJsonValue::Double: return value.toDouble() != 0 && !std::isnan(value.toDouble());
    case QJsonValue::String: return !value.toString().isEmpty();
    case QJsonValue::Array:
    case QJsonValue::Object: return true;
    default: return false;
    }
}

// MusicPlan tempoChangeRefusal on the typed document.
QString tempoChangeRefusal(const schema::Document& doc, const schema::TimelineTempo& next) {
    music::MusicTempo before;
    if (doc.tempo()) {
        before = tempoNumbers(doc.tempo()->get());
    } else if (doc.extras.value(u"tempo").isObject()) {
        before = music::tempoFromJson(doc.extras.value(u"tempo").toObject());
    }
    const auto after = tempoNumbers(next);
    // `!=` is JavaScript's `!==` on numbers, NaN included.
    const bool changed = before.bpm != after.bpm || before.offsetMs != after.offsetMs || before.beatsPerBar != after.beatsPerBar ||
                         before.beatUnit != after.beatUnit;
    const bool audio = std::any_of(doc.clips.begin(), doc.clips.end(), [](const auto& c) { return c->mediaTypeOr() == u"audio"; });
    if (changed && audio) {
        return QString::fromUtf8(music::kTempoLockedMessage.data(), static_cast<qsizetype>(music::kTempoLockedMessage.size()));
    }
    const bool musicProject = doc.music().has_value() || truthy(doc.extras.value(u"music"));
    return musicProject ? QString::fromStdString(music::musicTempoRefusal(after)) : QString();
}

app::EditResult replaceClip(const schema::Root& root, std::size_t index, TimelineClip next) {
    if (next == root->clips[index].get()) { return {}; }
    return {withDocument(root->withClips(root->clips.set(index, schema::Box<TimelineClip>(std::move(next))))), {}};
}
}  // namespace

app::EditResult loopClipEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const auto target = resolveResourceId(doc.clips, clipRef(p), "clip");
    const auto index = findClip(doc, target);
    auto clip = doc.clips[index].get();
    if (sectionLocked(doc, clip)) { throw OpError(("Clip is locked: " + clip.nameOr()).toStdString()); }
    const auto type = clip.mediaTypeOr();
    if (type != u"audio" && type != u"midi") { throw OpError("Only a MIDI or audio clip loops"); }
    const int ends = int(p.contains(u"times")) + int(p.contains(u"untilMs")) + int(p.contains(u"untilBar"));
    if (ends > 1) { throw OpError("Send one of times, untilMs or untilBar"); }
    const auto assertSource = [&](double out) {
        if (clip.sourceTypeOr() == u"imported" && p.value(u"maxSourceDurationMs").isDouble() &&
            out > p.value(u"maxSourceDurationMs").toDouble() + SECTION_EPS) {
            throw OpError("The loop would read past the source end");
        }
    };
    const double in = clipInPointMs(clip);
    if (p.value(u"loopLengthMs").isNull()) {
        if (ends > 0) { throw OpError("loopLengthMs: null removes a loop and takes no endpoint"); }
        setLoopLengthMs(clip, std::nullopt);
        if (type == u"audio") {
            const double out = in + clip.durationMsOr() * sourceRate(clip);
            assertSource(out);
            setClipOutPointMs(clip, out);
        }
    } else {
        if (hasTimeRemapKey(clip)) { throw OpError("Clear the time remap before looping a clip"); }
        const double window = p.contains(u"loopLengthMs") ? p.value(u"loopLengthMs").toDouble(-1)
                                                         : clip.loopLengthMs().value_or(clip.durationMsOr());
        if (!std::isfinite(window) || window <= 0) { throw OpError("The loop window must be longer than 0 ms"); }
        double duration = clip.durationMsOr();
        if (p.contains(u"times")) {
            const double times = p.value(u"times").toDouble();
            if (!std::isfinite(times) || times <= 0) { throw OpError("times must be positive"); }
            duration = window * times;
        } else if (p.contains(u"untilMs")) {
            duration = p.value(u"untilMs").toDouble() - clip.startMsOr();
        } else if (p.contains(u"untilBar")) {
            duration = section::barMs(doc, p.value(u"untilBar").toDouble(-1)) - clip.startMsOr();
        } else if (!p.contains(u"loopLengthMs")) {
            throw OpError("Send times, untilMs, untilBar or loopLengthMs");
        }
        if (!std::isfinite(duration) || duration <= 0) { throw OpError("The loop end must lie after the clip start"); }
        setClipDurationMs(clip, duration);
        setLoopLengthMs(clip, duration > window + SECTION_EPS ? std::optional<double>(window) : std::nullopt);
        if (type == u"audio") {
            const double out = in + std::min(window, duration) * sourceRate(clip);
            assertSource(out);
            setClipOutPointMs(clip, out);
        }
    }
    return replaceClip(root, index, std::move(clip));
}

app::EditResult splitClipEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const auto target = resolveResourceId(doc.clips, clipRef(p), "clip");
    const auto index = findClip(doc, target);
    const auto& clip = doc.clips[index].get();
    if (sectionLocked(doc, clip)) { throw OpError(("Clip is locked: " + clip.nameOr()).toStdString()); }
    const double at = section::musicTime(doc, p, QStringLiteral("atMs"));
    if (at <= clip.startMsOr() || at >= clipEndMs(clip)) { throw OpError("Split point must be inside the clip"); }
    std::vector<schema::MediaTrack> media;
    if (doc.mediaTracks()) { media.assign(doc.mediaTracks()->begin(), doc.mediaTracks()->end()); }
    const auto pieces = section::cutClips({doc.clips[index]}, at, nt::doc::tempoBpm(doc), media,
                                          p.value(u"crossing").toString(QStringLiteral("shorten")), nt::doc::tempoOffsetMs(doc));
    auto clips = doc.clips.take(index);
    for (const auto& piece : pieces) { clips = clips.push_back(piece); }
    clips = clips + doc.clips.drop(index + 1);
    auto next = doc.withClips(std::move(clips));
    if (doc.mediaTracks()) {
        schema::List<schema::MediaTrack> tracks;
        for (const auto& track : media) { tracks = tracks.push_back(track); }
        if (!(tracks == *doc.mediaTracks())) {
            next.editCold([&](auto& cold) { cold.mediaTracks = tracks; });
        }
    }
    if (next == doc) { return {}; }
    return {withDocument(std::move(next)), {}};
}

app::EditResult setAutoCrossfadeEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const auto value = p.value(u"autoCrossfadeMs");
    if (!doc.music()) { throw OpError("Automatic crossfade requires a music project"); }
    if (!value.isDouble() || !std::isfinite(value.toDouble()) || value.toDouble() < 0 || value.toDouble() > 1000) {
        throw OpError("autoCrossfadeMs must be from 0 to 1000");
    }
    auto music = doc.music()->get();
    music.autoCrossfadeMs = value.toDouble();
    schema::dropExtrasKey(music.extras, QStringLiteral("autoCrossfadeMs"));
    if (music == doc.music()->get()) { return {}; }
    auto next = doc;
    next.editCold([&](auto& cold) { cold.music = schema::Box<schema::TimelineMusic>(std::move(music)); });
    return {withDocument(std::move(next)), {}};
}

app::EditResult setTempoEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto& doc = *root;
    schema::TimelineTempo tempo;
    if (doc.tempo()) {
        tempo = doc.tempo()->get();
    } else {
        tempo = tempo.withBpm(120).withOffsetMs(0).withTimeSignature(
            schema::TimelineTempoTimeSignature{}.withBeatsPerBar(4).withBeatUnit(4));
    }
    const schema::TimelineTempo previous = tempo;
    auto signature = tempo.timeSignature;
    bool hasTempo = false;
    for (const auto* name : {"bpm", "offset_ms", "beats_per_bar", "beat_unit"}) {
        const QLatin1String key(name);
        if (!p.contains(key)) { continue; }
        const auto value = p.value(key);
        const double n = value.toDouble(-1);
        const bool integer = key == u"beats_per_bar" || key == u"beat_unit";
        if (!value.isDouble() || !std::isfinite(n) || (key == u"offset_ms" ? n < 0 : n <= 0) || (integer && std::floor(n) != n)) {
            throw OpError("Invalid tempo parameter");
        }
        if (key == u"bpm") {
            tempo = tempo.withBpm(n);
        } else if (key == u"offset_ms") {
            tempo = tempo.withOffsetMs(n);
        } else if (key == u"beats_per_bar") {
            signature = signature.withBeatsPerBar(static_cast<int64_t>(n));
        } else {
            signature = signature.withBeatUnit(static_cast<int64_t>(n));
        }
        hasTempo = true;
    }
    tempo = tempo.withTimeSignature(signature);
    if (p.contains(u"key")) {
        const auto value = p.value(u"key");
        if (value.isNull()) {
            tempo.key.reset();
            schema::dropExtrasKey(tempo.extras, QStringLiteral("key"));
        } else {
            const auto key = value.toObject();
            const auto tonic = key.value(u"tonic").toString().toStdString();
            const auto mode = key.value(u"mode").toString();
            if (!value.isObject() || std::ranges::find(nt::music::kMusicKeyTonics, tonic) == nt::music::kMusicKeyTonics.end() ||
                (mode != u"major" && mode != u"minor")) {
                throw OpError("Invalid project key");
            }
            tempo.key = schema::Box<schema::MusicKey>(schema::MusicKey::fromJson(key));  // json-boundary: the payload key
            schema::dropExtrasKey(tempo.extras, QStringLiteral("key"));
        }
        hasTempo = true;
    }
    if (!hasTempo && !p.contains(u"auto_crossfade_ms")) { throw OpError("Send a tempo field or auto_crossfade_ms"); }
    if (const auto reason = tempoChangeRefusal(doc, tempo); !reason.isEmpty()) { throw OpError(reason.toStdString()); }
    schema::Root current = root;
    if (p.contains(u"auto_crossfade_ms")) {
        if (const auto crossfade = setAutoCrossfadeEdit(current, {{"autoCrossfadeMs", p.value(u"auto_crossfade_ms")}}); crossfade.root) {
            current = crossfade.root;
        }
    }
    if (!hasTempo) { return {current == root ? schema::Root{} : current, {}}; }
    const double scale = previous.bpmOr(120) / tempo.bpmOr(120);
    const double origin = previous.offsetMsOr();
    const double nextOrigin = tempo.offsetMsOr();
    auto next = *current;
    if (scale != 1 || origin != nextOrigin) {
        IdSet midiTracks;
        for (const auto& track : next.tracks) {
            if (track->typeOr() == u"midi") { midiTracks.insert(track->idOr()); }
        }
        auto clips = next.clips;
        for (std::size_t i = 0; i < clips.size(); ++i) {
            auto clip = clips[i].get();
            if (clip.mediaTypeOr() != u"midi" && !midiTracks.contains(clip.trackIdOr())) { continue; }
            setClipStartMs(clip, nextOrigin + (clip.startMsOr() - origin) * scale);
            setClipDurationMs(clip, clip.durationMsOr() * scale);
            if (clip.loopLengthMs()) { setLoopLengthMs(clip, *clip.loopLengthMs() * scale); }
            if (clip.inPointMs) { setClipInPointMs(clip, *clip.inPointMs * scale); }
            if (clip.outPointMs) { setClipOutPointMs(clip, *clip.outPointMs * scale); }
            if (clip.startMsOr() < 0) {
                const double overhang = -clip.startMsOr();
                setClipStartMs(clip, 0);
                setClipDurationMs(clip, std::max(1.0, clip.durationMsOr() - overhang));
                setClipInPointMs(clip, clipInPointMs(clip) + overhang);
            }
            clips = clips.set(i, schema::Box<TimelineClip>(std::move(clip)));
        }
        next = next.withClips(std::move(clips));
    }
    next.editCold([&](auto& cold) { cold.tempo = schema::Box<schema::TimelineTempo>(tempo); });
    if (next == *root) { return {}; }
    return {withDocument(std::move(next)), {}};
}

namespace {
using Clips = std::vector<TimelineClip>;
constexpr double SOURCE_BOUND_TOLERANCE_MS = 0.000001;

schema::Rows<TimelineClip> rowsOf(const schema::Document& doc, const std::vector<schema::Box<TimelineClip>>& boxes) {
    auto rows = schema::Rows<TimelineClip>{};
    for (const auto& box : boxes) { rows = rows.push_back(box); }
    (void)doc;
    return rows;
}

// pruneSectionLinks: a link of `touched` that keeps one clip goes.
void pruneLinks(std::vector<schema::Box<TimelineClip>>& clips, const IdSet& touched) {
    if (touched.empty()) { return; }
    QHash<QString, int> counts;
    for (const auto& box : clips) {
        if (const auto link = clipLinkId(*box); !link.isEmpty()) { ++counts[link]; }
    }
    for (auto& box : clips) {
        const auto link = clipLinkId(*box);
        if (touched.contains(link) && counts.value(link) < 2) {
            auto clip = box.get();
            mclip::removeKey(clip, u"linkId");
            if (!(clip == box.get())) { box = schema::Box<TimelineClip>(std::move(clip)); }
        }
    }
}

// The pattern library (midi/PatternExpand.h) reads JSON only. Its context is the
// tempo, the instrument of the clip track and the chord tracks: a few values, never the document.
QJsonObject patternContext(const schema::Document& doc, const QString& trackId) {
    QJsonObject tempo{{"bpm", nt::doc::tempoBpm(doc)}, {"offsetMs", nt::doc::tempoOffsetMs(doc)}};
    if (doc.tempo() && doc.tempo()->get().key) { tempo.insert(QStringLiteral("key"), doc.tempo()->get().key->get().toJson()); }
    QJsonArray tracks;
    for (const auto& box : doc.tracks) {
        const auto& track = *box;
        QJsonObject entry{{"id", track.idOr()}, {"type", track.typeOr()}};
        if (track.idOr() == trackId && track.instrument) { entry.insert(QStringLiteral("instrument"), schema::toJson_MidiInstrument(track.instrument->get())); }
        if (track.typeOr() == u"chord" && track.chords) {
            QJsonArray chords;
            for (const auto& chord : *track.chords) { chords.append(chord.toJson()); }
            entry.insert(QStringLiteral("chords"), chords);
        }
        tracks.append(entry);
    }
    return {{"tempo", tempo}, {"tracks", tracks}};
}

double phaseOf(const TimelineClip& c, double ticksPerMs) {
    return double(c.patternPhaseTicksOr(0)) + std::max(0.0, std::floor(c.inPointMsOr(0.0) * ticksPerMs + 0.5));
}

QJsonObject rowCycles(const TimelineClip& c) { return c.cold().patternRowCycles.value_or(QJsonValue()).toObject(); }

QString laneKey(const schema::MidiControllerLane& lane) {
    const auto kind = lane.has(schema::MidiControllerLane::Field::Kind) ? schema::toJsonString(lane.kind) : lane.extras.value(u"kind").toString();
    return kind + ":" + QString::number(lane.cc.value_or(-1)) + ":" + QString::number(lane.pitch.value_or(-1)) + ":" +
           QString::number(lane.channel.value_or(0));
}
}  // namespace

app::EditResult joinClipsEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const auto refs = p.value(u"clips").toArray(p.value(u"selectedClipIds").toArray());
    IdSet available;
    for (const auto& box : doc.clips) { available.insert(box->idOr()); }
    IdSet ids;
    for (const auto& ref : refs) {
        const auto id = ref.toString();
        ids.insert(available.contains(id) ? id : resolveResourceId(doc.clips, id, "clip"));
    }
    if (ids.size() < 2) { throw OpError("join_clips needs at least two clips"); }
    const double bpm = nt::doc::tempoBpm(doc);
    const double gridOffset = nt::doc::tempoOffsetMs(doc);
    Clips parts;
    for (const auto& box : doc.clips) {
        if (!ids.contains(box->idOr())) { continue; }
        if (sectionLocked(doc, *box)) { throw OpError(("Unlock clip " + box->nameOr()).toStdString()); }
        for (auto& part : mclip::unrollClip(*box, bpm, gridOffset)) { parts.push_back(std::move(part)); }
    }
    std::stable_sort(parts.begin(), parts.end(), [](const auto& a, const auto& b) { return a.startMsOr() < b.startMsOr(); });
    auto head = parts.front();
    const auto type = head.mediaTypeOr();
    if (type != u"midi" && type != u"audio") { throw OpError("Only MIDI or audio clips join"); }
    double end = clipEndMs(head);
    for (const auto& c : parts) {
        if (c.trackIdOr() != head.trackIdOr() || c.mediaTypeOr() != type) { throw OpError("Join clips of one kind on one track"); }
        end = std::max(end, clipEndMs(c));
    }
    const double ticksPerMs = bpm * 960 / 60000;
    const auto phase = [ticksPerMs](const TimelineClip& c) { return phaseOf(c, ticksPerMs); };
    // The pattern value enters the pattern library as JSON.
    const auto pattern = head.pattern() ? nt::midi::normalizePattern(head.pattern()->get().toJson()) : QJsonObject{};
    bool invariant = true;
    for (const auto& value : pattern.value(u"rows").toArray()) {
        const auto row = value.toObject();
        const auto playback = row.value(u"playback").toString();
        if (playback == u"shuffle" || playback == u"random" || playback == u"wander") { invariant = false; }
        for (const auto& item : row.value(u"steps").toArray()) {
            const auto step = item.toObject();
            if (step.value(u"chance").toDouble(100) != 100 ||
                (step.value(u"condition").isObject() && step.value(u"condition").toObject().value(u"type").toString() != u"always")) {
                invariant = false;
            }
        }
    }
    bool keepPattern = type == u"midi" && mclip::hasPattern(head);
    for (std::size_t i = 0; keepPattern && i < parts.size(); ++i) {
        const auto& c = parts[i];
        keepPattern = mclip::hasPattern(c) && nt::midi::normalizePattern(c.pattern()->get().toJson()) == pattern &&
                      c.transposeOr(0) == head.transposeOr(0) && c.velocityOffsetOr(0) == head.velocityOffsetOr(0) &&
                      c.quantize() == head.quantize();
        if (i == 0 || !keepPattern) { continue; }
        const auto& prev = parts[i - 1];
        if (std::abs(c.startMsOr() - clipEndMs(prev)) > 1 || !rowCycles(prev).isEmpty() || !rowCycles(c).isEmpty()) {
            keepPattern = false;
            break;
        }
        const double expected = phase(prev) + std::floor(prev.durationMsOr() * ticksPerMs + 0.5);
        if (std::abs(phase(c) - expected) <= 2) { continue; }
        if (phase(c) != 0 || !invariant) {
            keepPattern = false;
            break;
        }
        for (const auto& value : pattern.value(u"rows").toArray()) {
            std::int64_t cycle = 0;
            for (const auto& entry : nt::midi::rowSchedule(value.toObject(), static_cast<std::uint32_t>(pattern.value(u"seed").toDouble()), 0)) {
                cycle += entry.lengthTicks;
            }
            if (cycle > 0 && static_cast<std::int64_t>(expected) % cycle != 0) {
                keepPattern = false;
                break;
            }
        }
    }
    auto tracks = doc.tracks;
    if (keepPattern) {
        if (phase(head) > 0) {
            mclip::setPatternPhaseTicks(head, phase(head));
        } else {
            mclip::removeKey(head, u"patternPhaseTicks");
        }
        mclip::removeKey(head, u"notes");
        mclip::removeKey(head, u"controllers");
        setClipInPointMs(head, 0);
        if (mclip::hasKey(head, u"outPointMs")) { setClipOutPointMs(head, end - head.startMsOr()); }
    } else if (type == u"audio") {
        for (std::size_t k = 1; k < parts.size(); ++k) {
            const auto& a = parts[k - 1];
            const auto& b = parts[k];
            if (a.sourceTypeOr() != u"imported" || b.sourceTypeOr() != u"imported" || a.currentAssetId().value_or(QString()).isEmpty() ||
                a.currentAssetId() != b.currentAssetId() || std::abs(sourceRate(a) - sourceRate(b)) > 1e-9 || a.volumeDb != b.volumeDb ||
                std::abs(b.startMsOr() - clipEndMs(a)) > 1 ||
                std::abs(b.inPointMsOr(0.0) - a.inPointMsOr(0.0) - a.durationMsOr() * sourceRate(a)) > 1) {
                throw OpError("Cannot join audio: needs bounce");
            }
        }
        const auto& last = parts.back();
        head.fadeOutMs = last.fadeOutMs;
        schema::dropExtrasKey(head.extras, QStringLiteral("fadeOutMs"));
        if (last.extras.contains(u"fadeOutMs")) { head.extras.insert(QStringLiteral("fadeOutMs"), last.extras.value(u"fadeOutMs")); }
        if (head.fadeOutShape() != last.fadeOutShape()) { head.editCold([&](auto& c) { c.fadeOutShape = last.fadeOutShape(); }); }
        schema::dropExtrasKey(head.extras, QStringLiteral("fadeOutShape"));
        if (last.extras.contains(u"fadeOutShape")) { head.extras.insert(QStringLiteral("fadeOutShape"), last.extras.value(u"fadeOutShape")); }
        if (mclip::hasKey(head, u"outPointMs") && last.outPointMs) { setClipOutPointMs(head, *last.outPointMs); }
    } else {
        std::vector<std::size_t> patternParts;
        for (std::size_t k = 0; k < parts.size(); ++k) {
            if (mclip::hasPattern(parts[k])) { patternParts.push_back(k); }
        }
        if (!patternParts.empty()) {
            const auto context = patternContext(doc, head.trackIdOr());
            QJsonArray patternClips;
            for (const auto k : patternParts) { patternClips.append(parts[k].toJson()); }
            for (std::size_t t = 0; t < tracks.size(); ++t) {
                const auto& track = *tracks[t];
                if (track.idOr() != head.trackIdOr()) { continue; }
                QJsonArray stored;
                for (const auto& lane : track.automation.value_or(schema::List<schema::AutomationLane>{})) { stored.append(lane.toJson()); }
                const auto lanes = nt::midi::deriveTrackAutomationFromPatterns(
                    QJsonObject{{"id", track.idOr()}, {"automation", stored}}, patternClips, context);
                if (!lanes.isEmpty() || track.automation) {
                    auto next = track;
                    schema::List<schema::AutomationLane> list;
                    for (const auto& lane : lanes) { list = list.push_back(schema::AutomationLane::fromJson(lane.toObject())); }
                    next.automation = list;
                    schema::dropExtrasKey(next.extras, QStringLiteral("automation"));
                    if (!(next == track)) { tracks = tracks.set(t, schema::Box<schema::TimelineTrack>(std::move(next))); }
                }
            }
            for (const auto k : patternParts) {
                auto& c = parts[k];
                const auto expanded = nt::midi::expandPatternClip(c.toJson(), context);
                if (expanded.contains(u"error")) { throw OpError(expanded.value(u"error").toString().toStdString()); }
                schema::List<schema::MidiNote> notes;
                for (const auto& note : expanded.value(u"notes").toArray()) { notes = notes.push_back(schema::MidiNote::fromJson(note.toObject())); }
                c.notes = notes;
                schema::dropExtrasKey(c.extras, QStringLiteral("notes"));
                const auto controllers = expanded.value(u"controllers").toArray();
                if (controllers.isEmpty()) {
                    mclip::removeKey(c, u"controllers");
                } else {
                    schema::List<schema::MidiControllerLane> lanes;
                    for (const auto& lane : controllers) { lanes = lanes.push_back(schema::MidiControllerLane::fromJson(lane.toObject())); }
                    c.controllers = lanes;
                    schema::dropExtrasKey(c.extras, QStringLiteral("controllers"));
                }
                setClipInPointMs(c, 0);
                for (const auto key : {u"pattern", u"patternPhaseTicks", u"patternRowCycles", u"loopLengthMs"}) { mclip::removeKey(c, key); }
            }
            head = parts.front();
        }
        for (auto& part : parts) { part = mclip::bakeRegionQuantize(part, bpm, gridOffset); }
        const bool sameParams = std::all_of(parts.begin(), parts.end(), [&parts](const auto& c) {
            return c.transposeOr(0) == parts.front().transposeOr(0) && c.velocityOffsetOr(0) == parts.front().velocityOffsetOr(0);
        });
        if (!sameParams) {
            for (auto& part : parts) { part = mclip::applyRegionParams(part, bpm, gridOffset); }
            mclip::removeKey(head, u"transpose");
            mclip::removeKey(head, u"velocityOffset");
        }
        mclip::removeKey(head, u"quantize");
        std::vector<schema::MidiNote> notes;
        QMap<QString, schema::MidiControllerLane> lanes;
        QMap<QString, std::vector<schema::MidiControllerPoint>> lanePoints;
        QStringList laneOrder;
        const bool hadControllers = std::any_of(parts.begin(), parts.end(), [](const auto& c) { return mclip::hasKey(c, u"controllers"); });
        IdSet seenNotes;
        IdSet seenPoints;
        for (const auto& c : parts) {
            const double from = std::floor(c.inPointMsOr(0.0) * ticksPerMs + 0.5);
            const double to = from + std::floor(c.durationMsOr() * ticksPerMs + 0.5);
            const double shift = std::floor((c.startMsOr() - head.startMsOr()) * ticksPerMs + 0.5) - from;
            for (const auto& stored : c.notes.value_or(schema::List<schema::MidiNote>{})) {
                const double tick = double(stored.startTick);
                if (tick < from || tick >= to) { continue; }
                const double length = std::min(double(stored.durationTick), to - tick);
                if (length < 1) { continue; }
                auto n = length < double(stored.durationTick) ? mclip::cutNoteExpression(stored, length) : stored;
                n = n.withDurationTick(static_cast<std::int64_t>(length)).withStartTick(static_cast<std::int64_t>(tick + shift));
                if (seenNotes.contains(n.id)) { n = n.withId(newId()); }
                seenNotes.insert(n.id);
                notes.push_back(std::move(n));
            }
            const auto visible = mclip::midiSplitControllers(c.controllers.value_or(schema::List<schema::MidiControllerLane>{}), from, to, to).first;
            for (const auto& lane : visible) {
                const auto key = laneKey(lane);
                if (!lanes.contains(key)) {
                    laneOrder.append(key);
                    lanes.insert(key, lane);
                    lanePoints.insert(key, {});
                }
                auto& points = lanePoints[key];
                for (const auto& stored : lane.points) {
                    auto point = stored.withTick(static_cast<std::int64_t>(double(stored.tick) + shift));
                    if (seenPoints.contains(point.id)) { point = point.withId(newId()); }
                    seenPoints.insert(point.id);
                    points.push_back(std::move(point));
                }
            }
        }
        std::stable_sort(notes.begin(), notes.end(), [](const auto& a, const auto& b) {
            if (a.startTick != b.startTick) { return a.startTick < b.startTick; }
            if (a.pitch != b.pitch) { return a.pitch < b.pitch; }
            return a.id < b.id;
        });
        const bool hadNotes = std::any_of(parts.begin(), parts.end(), [](const auto& c) { return mclip::hasKey(c, u"notes"); });
        if (hadNotes) {
            schema::List<schema::MidiNote> list;
            for (const auto& note : notes) { list = list.push_back(note); }
            head.notes = list;
            schema::dropExtrasKey(head.extras, QStringLiteral("notes"));
        } else {
            mclip::removeKey(head, u"notes");
        }
        if (hadControllers) {
            schema::List<schema::MidiControllerLane> list;
            for (const auto& key : laneOrder) {
                auto points = lanePoints.value(key);
                std::stable_sort(points.begin(), points.end(), [](const auto& a, const auto& b) { return a.tick < b.tick; });
                schema::List<schema::MidiControllerPoint> sorted;
                for (const auto& point : points) { sorted = sorted.push_back(point); }
                list = list.push_back(lanes.value(key).withPoints(std::move(sorted)));
            }
            head.controllers = list;
            schema::dropExtrasKey(head.extras, QStringLiteral("controllers"));
        }
        setClipInPointMs(head, 0);
        if (mclip::hasKey(head, u"outPointMs")) { setClipOutPointMs(head, end - head.startMsOr()); }
    }
    setClipDurationMs(head, end - head.startMsOr());
    std::vector<schema::Box<TimelineClip>> result;
    IdSet touchedLinks;
    const auto headId = head.idOr();
    for (const auto& box : doc.clips) {
        if (box->idOr() == headId) {
            result.push_back(head == box.get() ? box : schema::Box<TimelineClip>(head));
        } else if (!ids.contains(box->idOr())) {
            result.push_back(box);
        } else if (const auto link = clipLinkId(*box); !link.isEmpty()) {
            touchedLinks.insert(link);
        }
    }
    pruneLinks(result, touchedLinks);
    auto next = doc.withClips(rowsOf(doc, result)).withTracks(std::move(tracks));
    if (doc.mediaTracks()) {
        schema::List<schema::MediaTrack> media;
        for (const auto& track : *doc.mediaTracks()) {
            if (!ids.contains(track.clipId) || track.clipId == headId) { media = media.push_back(track); }
        }
        if (!(media == *doc.mediaTracks())) { next.editCold([&](auto& cold) { cold.mediaTracks = media; }); }
    }
    if (next == doc) { return {}; }
    return {withDocument(std::move(next)), {}};
}

app::EditResult duplicateClipEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const auto target = resolveResourceId(doc.clips, clipRef(p), "clip");
    const auto& clip = doc.clips[findClip(doc, target)].get();
    if (p.contains(u"count") && !p.value(u"count").isDouble()) { throw OpError("count must be a whole number from 1 to 64"); }
    const double count = p.value(u"count").toDouble(1);
    if (!std::isfinite(count) || std::floor(count) != count || count < 1 || count > 64) {
        throw OpError("count must be a whole number from 1 to 64");
    }
    const double step = clip.durationMsOr() + p.value(u"gapMs").toDouble();
    const double first = p.contains(u"atBar") || p.contains(u"atMs") ? section::musicTime(doc, p, QStringLiteral("atMs")) : clip.startMsOr() + step;
    if (!std::isfinite(step) || first < 0 || first + (count - 1) * step < 0) { throw OpError("The repeat would start before zero"); }
    Clips sources{clip};
    if (isGroupClip(clip)) {
        QHash<QString, Clips> children;
        for (const auto& box : doc.clips) { children[box->parentIdOr()].push_back(*box); }
        for (std::size_t i = 0; i < sources.size(); ++i) {
            for (const auto& child : children.value(sources[i].idOr())) { sources.push_back(child); }
        }
    }
    Clips relative;
    for (auto source : sources) {
        const double offset = source.startMsOr() - clip.startMsOr();
        if (std::min(first, first + (count - 1) * step) + offset < 0) { throw OpError("A repeated child would start before zero"); }
        setClipStartMs(source, offset);
        relative.push_back(std::move(source));
    }
    std::vector<double> ats;
    for (int n = 0; n < static_cast<int>(count); ++n) { ats.push_back(first + n * step); }
    return section::placeClips(root, relative, clip.durationMsOr(), ats);
}

namespace {
// ── Payload checks of set_clip_params (the payload stays JSON) ──

bool finiteNumber(const QJsonValue& value) { return value.isDouble() && std::isfinite(value.toDouble()); }

void validateStyleRange(const QJsonObject& style, const QString& key, double minimum,
                        double maximum = std::numeric_limits<double>::infinity(), bool positive = false) {
    if (!style.contains(key)) { return; }
    const auto value = style.value(key);
    if (!finiteNumber(value) || value.toDouble() < minimum || value.toDouble() > maximum || (positive && value.toDouble() == minimum)) {
        throw OpError(("Invalid style range: " + key).toStdString());
    }
}

void validateFontFamily(const QJsonValue& value) {
    if (value.isUndefined()) { return; }
    if (!value.isString()) { throw OpError("Font family must be text"); }
    auto family = value.toString().section(',', 0, 0).trimmed();
    if (family.startsWith('"') || family.startsWith('\'')) { family.remove(0, 1); }
    if (family.endsWith('"') || family.endsWith('\'')) { family.chop(1); }
    if (QStringList{"sans-serif", "serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif", "ui-serif", "ui-monospace",
                    "ui-rounded", "math", "emoji", "fangsong", "-apple-system", "blinkmacsystemfont"}
            .contains(family.trimmed().toLower())) {
        throw OpError("Name a typeface instead of a generic font family");
    }
}

void validateStyleFields(const QJsonObject& style, const QStringList& numbers, const QStringList& words) {
    for (auto field = style.begin(); field != style.end(); ++field) {
        if (numbers.contains(field.key()) && !finiteNumber(field.value())) { throw OpError("Style field must be numeric"); }
        if (words.contains(field.key()) && !field.value().isString()) { throw OpError("Style field must be text"); }
    }
}

void validateStyleDecoration(const QJsonValue& value, const QStringList& requiredNumbers) {
    if (value.isUndefined()) { return; }
    if (!value.isObject()) { throw OpError("Style decoration must be an object"); }
    const auto decoration = value.toObject();
    if (!decoration.value(u"color").isString()) { throw OpError("Style decoration requires a color"); }
    for (const auto& field : requiredNumbers) {
        if (!finiteNumber(decoration.value(field))) { throw OpError("Style decoration requires numeric dimensions"); }
        if (field != u"offsetX" && field != u"offsetY") { validateStyleRange(decoration, field, 0); }
    }
    validateStyleRange(decoration, QStringLiteral("radiusPx"), 0);
}

void validateStyleFill(const QJsonValue& value) {
    if (value.isUndefined()) { return; }
    if (!value.isObject()) { throw OpError("Style fill must be an object"); }
    const auto fill = value.toObject();
    const auto type = fill.value(u"type").toString();
    if (type == u"solid") {
        if (!fill.value(u"color").isString()) { throw OpError("Solid fill requires a color"); }
        return;
    }
    if ((type != u"linear" && type != u"radial") || !fill.value(u"stops").isArray() || (type == u"linear" && !finiteNumber(fill.value(u"angle"))) ||
        fill.value(u"stops").toArray().size() < 2) {
        throw OpError("Invalid gradient fill");
    }
    for (const auto& item : fill.value(u"stops").toArray()) {
        const auto stop = item.toObject();
        if (!finiteNumber(stop.value(u"offset")) || stop.value(u"offset").toDouble() < 0 || stop.value(u"offset").toDouble() > 1 ||
            !stop.value(u"color").isString()) {
            throw OpError("Invalid gradient stop");
        }
    }
}

// ── One clip field set from one payload value ──

// Copies the field `key` of `from` to `to`, with its stale `extras` entry, as a JSON insert of that key does.
void copyField(TimelineClip& to, const TimelineClip& from, const QString& key) {
#define NT_HOT(field) \
    if (key == QLatin1String(#field)) { to.field = from.field; }
#define NT_COLD(field)                                                                                     \
    if (key == QLatin1String(#field) && !(to.cold().field == from.cold().field)) {                         \
        to.editCold([&](auto& cold) { cold.field = from.cold().field; });                                  \
    }
    if (key == u"name") { to = to.withName(from.cold().name); }
    NT_HOT(opacity) NT_HOT(volumeDb) NT_HOT(fadeInMs) NT_HOT(fadeOutMs) NT_HOT(audioEffects) NT_HOT(transform)
    NT_COLD(labelColor) NT_COLD(transpose) NT_COLD(velocityOffset) NT_COLD(quantize) NT_COLD(blendMode) NT_COLD(borderRadius)
    NT_COLD(crop) NT_COLD(muted) NT_COLD(hidden) NT_COLD(fadeInShape) NT_COLD(fadeOutShape) NT_COLD(shapeStyle) NT_COLD(textStyle)
    NT_COLD(caption)
#undef NT_HOT
#undef NT_COLD
    schema::dropExtrasKey(to.extras, key);
    if (from.extras.contains(key)) { to.extras.insert(key, from.extras.value(key)); }
}

// `insert(key, value)` on a typed clip: the value parses as that one field.
void setField(TimelineClip& clip, const QString& key, const QJsonValue& value) {
    copyField(clip, TimelineClip::fromJson(QJsonObject{{key, value}}), key);  // json-boundary: one payload value parses as its clip field
}

// `remove(key)` on a typed clip.
void removeField(TimelineClip& clip, const QString& key) { copyField(clip, TimelineClip{}, key); }

// A transform with each required field absent: the typed form of the JSON object {}.
schema::ClipTransform absentTransform() {
    schema::ClipTransform transform;
    using TF = schema::ClipTransform::Field;
    for (const auto field : {TF::Position, TF::Scale, TF::Rotation, TF::Anchor}) { transform.setOmitted(field, true); }
    return transform;
}

// One point of a transform (position, scale or anchor) with the axes of `update` set. An axis
// that `update` lacks keeps its value, else takes `fallback`, as `point.value(axis).toDouble(fallback)` did.
template <typename Point>
void mergeTransformPoint(schema::ClipTransform& transform, Point& point, schema::ClipTransform::Field bit, const QString& name,
                         const QJsonValue& update, double fallback) {
    if (!update.isUndefined() && !update.isObject()) { throw OpError("Transform coordinates must be objects"); }
    if (!transform.has(bit)) {
        // The JSON point was absent or not an object: it starts empty.
        point = Point{};
        point.setOmitted(Point::Field::X, true);
        point.setOmitted(Point::Field::Y, true);
    }
    for (const auto axis : {Point::Field::X, Point::Field::Y}) {
        const QString axisKey = axis == Point::Field::X ? QStringLiteral("x") : QStringLiteral("y");
        const auto n = update.toObject().value(axisKey);
        if (!n.isUndefined() && !finiteNumber(n)) { throw OpError("Transform coordinates must be numbers"); }
        double& slot = axis == Point::Field::X ? point.x : point.y;
        slot = n.isUndefined() ? (point.has(axis) ? slot : fallback) : n.toDouble();
        point.setOmitted(axis, false);
        schema::dropExtrasKey(point.extras, axisKey);
    }
    transform.setOmitted(bit, false);
    schema::dropExtrasKey(transform.extras, name);
}

// One optional style field set from a payload value, as the generated fromJson reads that key: a
// value of the wrong type stays in the extras. An undefined value removes the field.
template <typename T>
void putStyleField(std::optional<T>& field, QJsonObject& extras, const QString& key, const QJsonValue& value) {
    field.reset();
    schema::dropExtrasKey(extras, key);
    if (value.isUndefined()) { return; }
    if constexpr (std::is_same_v<T, QString>) {
        if (value.isString()) { field = value.toString(); return; }
    } else if constexpr (std::is_same_v<T, double>) {
        if (value.isDouble()) { field = value.toDouble(); return; }
    } else if constexpr (std::is_same_v<T, bool>) {
        if (value.isBool()) { field = value.toBool(); return; }
    } else if constexpr (std::is_same_v<T, schema::ClipTextStyleAlign>) {
        if (value.isString()) {
            if (const auto align = schema::fromJsonString_ClipTextStyleAlign(value.toString())) { field = *align; return; }
        }
    } else if constexpr (std::is_same_v<T, schema::Box<schema::ShapeFill>>) {
        field = T(schema::fromJson_ShapeFill(value));  // json-boundary: the payload's fill object
        return;
    } else {
        using Part = std::decay_t<decltype(std::declval<const T&>().get())>;
        if (value.isObject()) { field = T(Part::fromJson(value.toObject())); return; }  // json-boundary: the payload's decoration object
    }
    extras.insert(key, value);
}

// One required style field (text, fontSizePx, color) set from a payload value. A value of the
// wrong type leaves the field absent and stays in the extras.
template <typename Style, typename T>
void putRequiredStyleField(Style& style, T& field, typename Style::Field bit, const QString& key, const QJsonValue& value) {
    schema::dropExtrasKey(style.extras, key);
    bool set = false;
    if constexpr (std::is_same_v<T, QString>) {
        set = value.isString();
        field = set ? value.toString() : QString();
    } else {
        set = value.isDouble();
        field = set ? value.toDouble() : T{};
    }
    style.setOmitted(bit, !set);
    if (!set) { style.extras.insert(key, value); }
}

// `style.insert(key, value)` on a typed caption style, field by field.
void setCaptionStyleField(schema::CaptionStyle& style, const QString& key, const QJsonValue& value) {
#define NT_STYLE(f) if (key == QLatin1String(#f)) { putStyleField(style.f, style.extras, key, value); return; }
    NT_STYLE(fontFamily) NT_STYLE(fontSizeFrac) NT_STYLE(color) NT_STYLE(activeColor) NT_STYLE(outline)
    NT_STYLE(bottomMarginFrac) NT_STYLE(background)
#undef NT_STYLE
    schema::dropExtrasKey(style.extras, key);
    if (!value.isUndefined()) { style.extras.insert(key, value); }
}

// `style.insert(key, value)` on a typed text style, field by field. An undefined value removes the key.
void setTextStyleField(schema::ClipTextStyle& style, const QString& key, const QJsonValue& value) {
    using F = schema::ClipTextStyle::Field;
    if (key == u"text") { putRequiredStyleField(style, style.text, F::Text, key, value); return; }
    if (key == u"fontSizePx") { putRequiredStyleField(style, style.fontSizePx, F::FontSizePx, key, value); return; }
    if (key == u"color") { putRequiredStyleField(style, style.color, F::Color, key, value); return; }
#define NT_STYLE(f) if (key == QLatin1String(#f)) { putStyleField(style.f, style.extras, key, value); return; }
    NT_STYLE(path) NT_STYLE(fontFamily) NT_STYLE(fontWeight) NT_STYLE(align) NT_STYLE(maxWidthFrac) NT_STYLE(fontStyle)
    NT_STYLE(letterSpacingPx) NT_STYLE(lineHeight) NT_STYLE(verticalAlign) NT_STYLE(strikethrough) NT_STYLE(stroke)
    NT_STYLE(shadow) NT_STYLE(background) NT_STYLE(fill)
#undef NT_STYLE
    schema::dropExtrasKey(style.extras, key);
    if (!value.isUndefined()) { style.extras.insert(key, value); }
}

// A text style with each required field absent: the typed form of the JSON object {}.
schema::ClipTextStyle absentTextStyle() {
    schema::ClipTextStyle style;
    using F = schema::ClipTextStyle::Field;
    for (const auto field : {F::Text, F::FontSizePx, F::Color}) { style.setOmitted(field, true); }
    return style;
}

double outPointOf(const TimelineClip& c) {
    const double in = c.inPointMsOr(0.0);
    return c.outPointMsOr(in + c.durationMsOr() * sourceRate(c));
}

// EditActions moveUnitIds on the current clips: the roots, their children and their link groups.
IdSet moveUnit(const Clips& clips, const QString& rootId, bool followLinks) {
    QHash<QString, std::size_t> byId;
    QHash<QString, std::vector<QString>> byLink;
    QHash<QString, std::vector<QString>> children;
    for (std::size_t i = 0; i < clips.size(); ++i) {
        byId.insert(clips[i].idOr(), i);
        if (const auto link = clipLinkId(clips[i]); !link.isEmpty()) { byLink[link].push_back(clips[i].idOr()); }
        if (const auto parent = clips[i].parentIdOr(); !parent.isEmpty()) { children[parent].push_back(clips[i].idOr()); }
    }
    IdSet found;
    std::vector<QString> pending{rootId};
    while (!pending.empty()) {
        const auto id = pending.back();
        pending.pop_back();
        if (!byId.contains(id) || found.count(id)) { continue; }
        found.insert(id);
        for (const auto& child : children.value(id)) { pending.push_back(child); }
        const auto link = clipLinkId(clips[byId.value(id)]);
        if (followLinks && !link.isEmpty()) {
            for (const auto& member : byLink.value(link)) { pending.push_back(member); }
        }
    }
    return found;
}

IdSet descendantsOf(const Clips& clips, const QString& groupId) {
    IdSet found;
    std::vector<QString> pending{groupId};
    while (!pending.empty()) {
        const auto id = pending.back();
        pending.pop_back();
        for (const auto& clip : clips) {
            if (clip.parentIdOr() == id && !found.count(clip.idOr())) {
                found.insert(clip.idOr());
                pending.push_back(clip.idOr());
            }
        }
    }
    return found;
}

// GroupOps clampToWindow: a child trimmed into the window, kept whole when it cannot fit.
TimelineClip clampToWindow(const TimelineClip& clip, double startMs, double endMs) {
    try {
        auto next = clip;
        if (next.startMsOr() < startMs) { next = trimClip(next, QStringLiteral("start"), next.startMsOr() - startMs); }
        const double overhang = clipEndMs(next) - endMs;
        if (overhang > 0) { next = trimClip(next, QStringLiteral("end"), -overhang); }
        return next;
    } catch (const OpError&) {
        return clip;
    }
}

// GroupOps trimGroup on the current clips.
Clips trimGroup(const Clips& clips, const QString& groupId, const QString& edge, double deltaMs) {
    const auto group = std::find_if(clips.begin(), clips.end(), [&](const auto& c) { return c.idOr() == groupId; });
    if (group == clips.end()) { return clips; }
    const auto trimmed = trimClip(*group, edge, deltaMs);
    const auto descendants = descendantsOf(clips, groupId);
    auto next = clips;
    for (auto& clip : next) {
        if (clip.idOr() == groupId) {
            clip = trimmed;
        } else if (descendants.count(clip.idOr())) {
            clip = clampToWindow(clip, trimmed.startMsOr(), clipEndMs(trimmed));
        }
    }
    return next;
}

const QStringList kGrids{"1/4", "1/8", "1/16", "1/32", "1/8T", "1/16T"};
const QStringList kBlendModes{"normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge",
                              "color-burn", "hard-light", "soft-light", "difference", "exclusion", "add"};
}  // namespace

app::EditResult setClipParamsEdit(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const auto sourceLimit = p.value(u"maxSourceDurationMs");
    if (!sourceLimit.isUndefined() && (!finiteNumber(sourceLimit) || sourceLimit.toDouble() <= 0)) {
        throw OpError("maxSourceDurationMs must be finite and positive");
    }
    const auto target = resolveResourceId(doc.clips, p.value(u"clipId").toString(p.value(u"target").toString()), "clip");
    const bool linked = p.value(u"linked").toBool(true);
    auto patch = p.contains(u"patch") ? p.value(u"patch").toObject() : p;
    patch.remove(QStringLiteral("linked"));
    patch.remove(QStringLiteral("maxSourceDurationMs"));
    const auto index = findClip(doc, target);
    auto c = doc.clips[index].get();
    auto lockProbe = c;
    auto statePatch = patch;
    statePatch.remove(QStringLiteral("clipId"));
    statePatch.remove(QStringLiteral("target"));
    if (statePatch.size() == 1 && statePatch.value(u"locked") == QJsonValue(false)) { lockProbe = lockProbe.withLocked(false); }
    if (sectionLocked(doc, lockProbe)) { throw OpError("Unlock the clip first"); }
    for (auto it = patch.begin(); it != patch.end(); ++it) {
        const auto key = it.key();
        const auto value = it.value();
        if (key == u"clipId" || key == u"target") { continue; }
        if (key == u"name" || key == u"labelColor") {
            if (!value.isString() && !(key == u"labelColor" && value.isNull())) { throw OpError("Name and label color must be text"); }
            if (key == u"labelColor" && value.isString() && (value.toString().isEmpty() || value.toString().size() > 64)) {
                throw OpError("Label color must contain 1 to 64 characters");
            }
        } else if (key == u"transpose" || key == u"velocityOffset" || key == u"quantize") {
            if (c.mediaTypeOr() != u"midi") { throw OpError("Region parameters require a MIDI clip"); }
            if (!value.isNull()) {
                if (key == u"quantize") {
                    const auto q = value.toObject();
                    if (!value.isObject() || q.size() != 2 || !kGrids.contains(q.value(u"grid").toString()) || !q.value(u"strength").isDouble() ||
                        !std::isfinite(q.value(u"strength").toDouble()) || q.value(u"strength").toDouble() < 0 || q.value(u"strength").toDouble() > 100) {
                        throw OpError("Invalid region quantize");
                    }
                } else {
                    const double n = value.toDouble();
                    const int limit = key == u"transpose" ? 48 : 127;
                    if (!value.isDouble() || !std::isfinite(n) || std::floor(n) != n || std::abs(n) > limit) {
                        throw OpError("Invalid MIDI region parameter");
                    }
                }
            }
        } else if (key == u"startMs" || key == u"durationMs" || key == u"inPointMs" || key == u"outPointMs") {
            if (!value.isDouble() || !std::isfinite(value.toDouble()) || value.toDouble() < 0 || (key == u"durationMs" && value.toDouble() == 0)) {
                throw OpError("Invalid clip timing");
            }
            continue;
        } else if (key == u"trackId") {
            if (!value.isString()) { throw OpError("trackId must be a track id"); }
            continue;
        } else if (key == u"shapeStyle") {
            if (!value.isObject() || !value.toObject().value(u"kind").isString()) { throw OpError("shapeStyle requires a kind"); }
            auto style = value.toObject();
            validateStyleFields(style, {"strokeWidthPx", "x", "y", "width", "height", "x2", "y2", "sides", "innerRadius", "cornerRadius", "trimStart", "trimEnd"},
                                {"kind", "stroke", "d", "lineCap", "lineJoin"});
            if (!QStringList{"rect", "ellipse", "line", "polygon", "star", "path"}.contains(style.value(u"kind").toString())) {
                throw OpError("Invalid shape kind");
            }
            if (style.contains(u"lineCap") && !QStringList{"butt", "round", "square"}.contains(style.value(u"lineCap").toString())) {
                throw OpError("Invalid shape line cap");
            }
            if (style.contains(u"lineJoin") && !QStringList{"miter", "round", "bevel"}.contains(style.value(u"lineJoin").toString())) {
                throw OpError("Invalid shape line join");
            }
            for (const auto* field : {"strokeWidthPx", "cornerRadius", "width", "height"}) { validateStyleRange(style, QLatin1String(field), 0); }
            for (const auto* field : {"innerRadius", "trimStart", "trimEnd"}) { validateStyleRange(style, QLatin1String(field), 0, 1); }
            validateStyleRange(style, QStringLiteral("sides"), 3, static_cast<double>(std::numeric_limits<int>::max()) / 2);
            if (style.contains(u"sides") && std::floor(style.value(u"sides").toDouble()) != style.value(u"sides").toDouble()) {
                throw OpError("Shape sides must be an integer");
            }
            if (style.contains(u"fill") && !style.value(u"fill").isString()) { validateStyleFill(style.value(u"fill")); }
            validateStyleFill(style.value(u"fillStyle"));
            if (style.contains(u"dash")) {
                if (!style.value(u"dash").isArray()) { throw OpError("Shape dash must be an array"); }
                for (const auto& dash : style.value(u"dash").toArray()) {
                    if (!finiteNumber(dash) || dash.toDouble() < 0) { throw OpError("Shape dash must contain numbers"); }
                }
            }
            if (style.value(u"kind").toString() == u"line") {
                if (!style.contains(u"stroke")) { style.insert(QStringLiteral("stroke"), "#FFFFFF"); }
                if (!style.contains(u"strokeWidthPx")) { style.insert(QStringLiteral("strokeWidthPx"), 8); }
            } else if (!style.contains(u"fill") && !style.contains(u"fillStyle") && !style.contains(u"stroke")) {
                style.insert(QStringLiteral("fill"), "#FFFFFF");
            } else if (style.contains(u"stroke") && !style.contains(u"strokeWidthPx")) {
                style.insert(QStringLiteral("strokeWidthPx"), 8);
            }
            setField(c, key, style);
            continue;
        } else if (key == u"captionStyle") {
            if (!value.isObject() || !c.caption()) { throw OpError("Clip carries no caption to style"); }
            const auto update = value.toObject();
            validateFontFamily(update.value(u"fontFamily"));
            validateStyleRange(update, QStringLiteral("fontSizeFrac"), 0, 1, true);
            validateStyleRange(update, QStringLiteral("bottomMarginFrac"), 0, 1);
            validateStyleFields(update, {"fontSizeFrac", "bottomMarginFrac"}, {"fontFamily", "color", "activeColor"});
            validateStyleDecoration(update.value(u"outline"), {"widthPx"});
            validateStyleDecoration(update.value(u"background"), {"paddingPx"});
            // A clip parses every caption object, so an extras caption is never an object here.
            auto caption = c.caption()->get();
            // An extras style is not an object (the caption parses every style object): it merges as {}.
            auto style = caption.style ? caption.style->get() : schema::CaptionStyle{};
            for (auto field = update.begin(); field != update.end(); ++field) { setCaptionStyleField(style, field.key(), field.value()); }
            caption.style = schema::Box<schema::CaptionStyle>(std::move(style));
            schema::dropExtrasKey(caption.extras, QStringLiteral("style"));
            setClipCaption(c, std::move(caption));
            continue;
        } else if (key == u"fontSizePx") {
            if (!finiteNumber(value) || value.toDouble() <= 0) { throw OpError("fontSizePx must be positive and finite"); }
            continue;
        } else if (key == u"textStyle") {
            if (!value.isObject()) { throw OpError("textStyle must be an object"); }
            continue;
        } else if (key == u"blendMode") {
            if (!value.isNull() && (!value.isString() || !kBlendModes.contains(value.toString()))) { throw OpError("Invalid blendMode"); }
        } else if (key == u"borderRadius") {
            if (!finiteNumber(value) || value.toDouble() < 0) { throw OpError("borderRadius must be nonnegative and finite"); }
        } else if (key == u"crop") {
            if (!value.isNull()) {
                if (!value.isObject()) { throw OpError("crop must be an object or null"); }
                const auto crop = value.toObject();
                for (const auto* edge : {"left", "right", "top", "bottom"}) {
                    const auto n = crop.value(QLatin1String(edge));
                    if (!finiteNumber(n) || n.toDouble() < 0 || n.toDouble() > 1) { throw OpError("Crop insets must be numbers from 0 to 1"); }
                }
                if (crop.value(u"left").toDouble() + crop.value(u"right").toDouble() >= 1 - 1e-4 ||
                    crop.value(u"top").toDouble() + crop.value(u"bottom").toDouble() >= 1 - 1e-4) {
                    throw OpError("Crop keeps no picture");
                }
            }
        } else if (key == u"transform") {
            if (!value.isObject()) { throw OpError("transform must be an object"); }
            // A transform that did not decode (a stale non-object in `extras`) merges as an empty object.
            auto transform = c.transform ? c.transform->get() : absentTransform();
            const auto change = value.toObject();
            for (auto field = change.begin(); field != change.end(); ++field) {
                if (field.key() == u"position" || field.key() == u"scale" || field.key() == u"anchor") { continue; }
                if (!QStringList{"rotation", "rotationX", "rotationY", "perspective"}.contains(field.key()) ||
                    (!finiteNumber(field.value()) || (field.key() == u"perspective" && field.value().toDouble() <= 0))) {
                    throw OpError("Invalid transform field");
                }
                const double number = field.value().toDouble();
                if (field.key() == u"rotation") {
                    transform.rotation = number;
                    transform.setOmitted(schema::ClipTransform::Field::Rotation, false);
                } else if (field.key() == u"rotationX") {
                    transform.rotationX = number;
                } else if (field.key() == u"rotationY") {
                    transform.rotationY = number;
                } else {
                    transform.perspective = number;
                }
                schema::dropExtrasKey(transform.extras, field.key());
            }
            using TF = schema::ClipTransform::Field;
            mergeTransformPoint(transform, transform.position, TF::Position, QStringLiteral("position"), change.value(u"position"), 0);
            mergeTransformPoint(transform, transform.scale, TF::Scale, QStringLiteral("scale"), change.value(u"scale"), 1);
            mergeTransformPoint(transform, transform.anchor, TF::Anchor, QStringLiteral("anchor"), change.value(u"anchor"), 0.5);
            if (!transform.has(TF::Rotation) && !transform.extras.contains(u"rotation")) {
                transform.rotation = 0;
                transform.setOmitted(TF::Rotation, false);
            }
            c.transform = schema::Box<schema::ClipTransform>(std::move(transform));
            schema::dropExtrasKey(c.extras, key);
            continue;
        } else if (key == u"audioEffects") {
            if (!value.isArray()) { throw OpError("audioEffects must be an array"); }
            const QMap<QString, QStringList> fields{{"gain", {"gainDb"}},
                                                    {"eq3", {"lowFreq", "lowGainDb", "midFreq", "midQ", "midGainDb", "highFreq", "highGainDb"}},
                                                    {"filter", {"frequency", "q"}},
                                                    {"compressor", {"thresholdDb", "ratio", "attackMs", "releaseMs", "kneeDb"}},
                                                    {"echo", {"delayMs", "feedback", "mix"}},
                                                    {"reverb", {"decaySec", "mix"}},
                                                    {"distortion", {"driveDb", "outputDb"}}};
            const QMap<QString, std::pair<double, double>> bounds{{"delayMs", {1, 5000}}, {"feedback", {0, 0.95}}, {"mix", {0, 1}},
                                                                  {"decaySec", {0.05, 20}}, {"driveDb", {0, 60}}, {"outputDb", {-60, 24}}};
            IdSet effectIds;
            for (const auto& entry : value.toArray()) {
                const auto effect = entry.toObject();
                const auto type = effect.value(u"type").toString();
                if (!entry.isObject() || !fields.contains(type) || !effect.value(u"id").isString() || !effect.value(u"enabled").isBool() ||
                    !effectIds.insert(effect.value(u"id").toString()).second) {
                    throw OpError("Invalid clip audio effect");
                }
                auto allowed = fields.value(type);
                for (const auto& field : allowed) {
                    const auto number = effect.value(field);
                    if (!number.isDouble() || !std::isfinite(number.toDouble()) ||
                        (bounds.contains(field) &&
                         (number.toDouble() < bounds.value(field).first || number.toDouble() > bounds.value(field).second))) {
                        throw OpError(("Invalid audio effect field: " + field).toStdString());
                    }
                }
                if (type == u"filter") {
                    if (!QStringList{"lowpass", "highpass", "bandpass"}.contains(effect.value(u"mode").toString())) { throw OpError("Invalid filter mode"); }
                    allowed.append(QStringLiteral("mode"));
                }
                allowed.append({"id", "type", "enabled"});
                for (auto field = effect.begin(); field != effect.end(); ++field) {
                    if (!allowed.contains(field.key())) { throw OpError(("Unsupported audio effect field: " + field.key()).toStdString()); }
                }
            }
        } else if (key == u"speedMultiplier") {
            if (!value.isDouble() || !std::isfinite(value.toDouble()) || value.toDouble() <= 0) { throw OpError("Speed must be positive"); }
            const auto link = linked ? clipLinkId(c) : QString();
            for (const auto& box : doc.clips) {
                const auto& member = *box;
                if (member.idOr() != target && (link.isEmpty() || clipLinkId(member) != link)) { continue; }
                if (sectionLocked(doc, member) || isGroupClip(member) || hasTimeRemap(member)) {
                    throw OpError("Speed requires unlocked clips without a group or time remap");
                }
            }
            continue;
        } else if (key == u"volumeDb" || key == u"fadeInMs" || key == u"fadeOutMs" || key == u"opacity") {
            if (!value.isDouble() || !std::isfinite(value.toDouble()) || (key == u"opacity" && (value.toDouble() < 0 || value.toDouble() > 1))) {
                throw OpError("Invalid clip number");
            }
        } else if (key == u"muted" || key == u"hidden" || key == u"locked") {
            if (!value.isBool()) { throw OpError("Clip state must be boolean"); }
            if (key == u"locked") { continue; }
        } else if (key == u"fadeInShape" || key == u"fadeOutShape") {
            if (!QStringList{"linear", "sCurve", "plus3dB", "minus3dB"}.contains(value.toString())) { throw OpError("Invalid fade shape"); }
        } else {
            throw OpError(("Unsupported clip parameter: " + key).toStdString());
        }
        if (value.isNull() || ((key == u"transpose" || key == u"velocityOffset") && value.toDouble() == 0)) {
            removeField(c, key);
        } else {
            setField(c, key, value);
        }
    }
    if (patch.contains(u"textStyle") || patch.contains(u"fontSizePx")) {
        // A clip parses every text style object, so an extras text style merges as {}.
        auto style = c.textStyle() ? c.textStyle()->get() : absentTextStyle();
        auto update = patch.value(u"textStyle").toObject();
        if (patch.contains(u"fontSizePx") && update.isEmpty() && style == absentTextStyle()) { throw OpError("Clip carries no text to size"); }
        const QStringList required{"text", "fontSizePx", "color"};
        for (auto field = update.begin(); field != update.end(); ++field) {
            const bool remove = field.value().isNull() && !required.contains(field.key());
            setTextStyleField(style, field.key(), remove ? QJsonValue(QJsonValue::Undefined) : field.value());
        }
        for (auto field = update.begin(); field != update.end();) {
            if (field.value().isNull() && !required.contains(field.key())) {
                field = update.erase(field);
            } else {
                ++field;
            }
        }
        if (patch.contains(u"fontSizePx")) {
            setTextStyleField(style, QStringLiteral("fontSizePx"), patch.value(u"fontSizePx"));
            update.insert(QStringLiteral("fontSizePx"), patch.value(u"fontSizePx"));
        }
        using TF = schema::ClipTextStyle::Field;
        if (!style.has(TF::Color) && !style.extras.contains(u"color")) { style = style.withColor(QStringLiteral("#FFFFFF")); }
        if (!style.has(TF::Text) || !style.has(TF::FontSizePx) || !style.has(TF::Color)) {
            throw OpError("Text style requires text, fontSizePx and color");
        }
        const QStringList numbers{"fontSizePx", "fontWeight", "maxWidthFrac", "letterSpacingPx", "lineHeight"};
        const QStringList words{"text", "path", "fontFamily", "color", "fontStyle", "verticalAlign"};
        for (auto field = update.begin(); field != update.end(); ++field) {
            if (numbers.contains(field.key()) && !finiteNumber(field.value())) { throw OpError("Text style field must be numeric"); }
            if (words.contains(field.key()) && !field.value().isString()) { throw OpError("Text style field must be text"); }
            if (field.key() == u"strikethrough" && !field.value().isBool()) { throw OpError("strikethrough must be boolean"); }
            if (field.key() == u"align" && !QStringList{"left", "center", "right"}.contains(field.value().toString())) {
                throw OpError("Invalid text alignment");
            }
            if (QStringList{"stroke", "shadow", "background", "fill"}.contains(field.key()) && !field.value().isObject()) {
                throw OpError("Text decoration must be an object");
            }
        }
        validateStyleDecoration(update.value(u"stroke"), {"widthPx"});
        validateStyleDecoration(update.value(u"shadow"), {"blurPx", "offsetX", "offsetY"});
        validateStyleDecoration(update.value(u"background"), {"paddingPx"});
        validateStyleFill(update.value(u"fill"));
        validateFontFamily(update.value(u"fontFamily"));
        for (const auto* field : {"fontSizePx", "fontWeight", "lineHeight"}) {
            validateStyleRange(update, QLatin1String(field), 0, std::numeric_limits<double>::infinity(), true);
        }
        validateStyleRange(update, QStringLiteral("maxWidthFrac"), 0, 1, true);
        if (update.contains(u"fontStyle") && !QStringList{"normal", "italic"}.contains(update.value(u"fontStyle").toString())) {
            throw OpError("Invalid font style");
        }
        if (update.contains(u"verticalAlign") && !QStringList{"top", "middle", "bottom"}.contains(update.value(u"verticalAlign").toString())) {
            throw OpError("Invalid vertical alignment");
        }
        c.editCold([&](auto& cold) { cold.textStyle = schema::Box<schema::ClipTextStyle>(std::move(style)); });
        schema::dropExtrasKey(c.extras, QStringLiteral("textStyle"));
    }
    Clips clips(doc.clips.begin(), doc.clips.end());
    for (std::size_t i = 0; i < clips.size(); ++i) { clips[i] = *doc.clips[i]; }
    clips[index] = c;
    const bool timing = patch.contains(u"durationMs") || patch.contains(u"inPointMs") || patch.contains(u"outPointMs");
    if (timing) {
        const bool sourceEdit = patch.contains(u"inPointMs") || patch.contains(u"outPointMs");
        const auto link = linked ? clipLinkId(c) : QString();
        const double deltaDuration = patch.contains(u"durationMs") ? patch.value(u"durationMs").toDouble() - c.durationMsOr() : 0;
        const double ticksPerMs = nt::doc::tempoBpm(doc) * 960 / 60000;
        const auto effectiveIn = [ticksPerMs](const TimelineClip& member) {
            return member.inPointMsOr(0.0) + (mclip::hasPattern(member) ? double(member.patternPhaseTicksOr(0)) / ticksPerMs : 0);
        };
        const double sourceShiftMs = patch.contains(u"inPointMs") ? (patch.value(u"inPointMs").toDouble() - effectiveIn(c)) / sourceRate(c) : 0;
        const Clips members = clips;
        if (isGroupClip(c)) {
            if (sourceEdit) { throw OpError("Groups carry no source media"); }
            const auto unit = moveUnit(members, target, linked);
            for (const auto& member : members) {
                if (unit.count(member.idOr()) && sectionLocked(doc, member)) { throw OpError("Group trim requires unlocked clips and tracks"); }
            }
            auto trimmed = members;
            for (std::size_t j = 0; j < members.size(); ++j) {
                const auto& member = members[j];
                if (member.idOr() != target && (link.isEmpty() || clipLinkId(member) != link)) { continue; }
                if (!(trimmed[j] == member)) { continue; }
                if (isGroupClip(member)) {
                    trimmed = trimGroup(trimmed, member.idOr(), QStringLiteral("end"), deltaDuration);
                } else {
                    trimmed[j] = trimClip(member, QStringLiteral("end"), deltaDuration);
                }
            }
            if (linked) {
                QHash<QString, std::vector<std::size_t>> byLink;
                std::vector<std::size_t> pending;
                IdSet propagated;
                for (std::size_t j = 0; j < members.size(); ++j) {
                    if (!clipLinkId(members[j]).isEmpty()) { byLink[clipLinkId(members[j])].push_back(j); }
                    if (!(trimmed[j] == members[j])) { pending.push_back(j); }
                }
                // A child trimmed by the group carries its linked media with it too.
                for (std::size_t cursor = 0; cursor < pending.size(); ++cursor) {
                    const auto at = pending[cursor];
                    const auto memberLink = clipLinkId(members[at]);
                    if (memberLink.isEmpty() || !propagated.insert(memberLink).second) { continue; }
                    const double headDelta = members[at].startMsOr() - trimmed[at].startMsOr();
                    const double tailDelta = clipEndMs(trimmed[at]) - clipEndMs(members[at]);
                    for (const auto peer : byLink.value(memberLink)) {
                        if (!(trimmed[peer] == members[peer])) { continue; }
                        if (isGroupClip(members[peer])) {
                            const auto before = trimmed;
                            if (headDelta != 0) { trimmed = trimGroup(trimmed, members[peer].idOr(), QStringLiteral("start"), headDelta); }
                            if (tailDelta != 0) { trimmed = trimGroup(trimmed, members[peer].idOr(), QStringLiteral("end"), tailDelta); }
                            for (std::size_t k = 0; k < trimmed.size(); ++k) {
                                if (!(trimmed[k] == before[k])) { pending.push_back(k); }
                            }
                        } else {
                            if (headDelta != 0) { trimmed[peer] = trimClip(trimmed[peer], QStringLiteral("start"), headDelta); }
                            if (tailDelta != 0) { trimmed[peer] = trimClip(trimmed[peer], QStringLiteral("end"), tailDelta); }
                            pending.push_back(peer);
                        }
                    }
                }
            }
            for (const auto& member : trimmed) {
                if (unit.count(member.idOr()) && !sourceLimit.isUndefined() &&
                    outPointOf(member) > sourceLimit.toDouble() + SOURCE_BOUND_TOLERANCE_MS) {
                    throw OpError("Group trim exceeds source duration");
                }
            }
            clips = std::move(trimmed);
        } else {
            for (auto& member : clips) {
                const bool primary = member.idOr() == target;
                if (!primary && (link.isEmpty() || clipLinkId(member) != link || (!patch.contains(u"inPointMs") && !patch.contains(u"durationMs")))) {
                    continue;
                }
                if (sectionLocked(doc, member) || isGroupClip(member)) { throw OpError("Source edits require unlocked media clips"); }
                if (sourceEdit) { mclip::assertNotTimeRemapped(member, "set_clip_params"); }
                const auto originalAnimations = member.animations;
                const double oldIn = effectiveIn(member);
                double nextIn = !patch.contains(u"inPointMs") ? member.inPointMsOr(0.0)
                                : primary                     ? patch.value(u"inPointMs").toDouble()
                                                              : oldIn + sourceShiftMs * sourceRate(member);
                if (!std::isfinite(nextIn) || nextIn < -SOURCE_BOUND_TOLERANCE_MS) { throw OpError("Linked slip extends before source start"); }
                nextIn = std::max(0.0, nextIn);
                if (sourceEdit && patch.contains(u"inPointMs")) {
                    setClipInPointMs(member, nextIn);
                    const double loop = member.loopLengthMsOr(0.0);
                    const double window = loop > 0 && loop < member.durationMsOr() ? loop : member.durationMsOr();
                    setClipOutPointMs(member, nextIn + window * sourceRate(member));
                    if (member.caption()) { setClipCaption(member, retimeCaption(member.caption()->get(), -(nextIn - oldIn) / sourceRate(member))); }
                }
                if (patch.contains(u"durationMs")) { member = trimClip(member, QStringLiteral("end"), deltaDuration); }
                if (primary && patch.contains(u"outPointMs")) { setClipOutPointMs(member, patch.value(u"outPointMs").toDouble()); }
                if (member.outPointMs && *member.outPointMs <= nextIn) { throw OpError("outPointMs must exceed inPointMs"); }
                if (!sourceLimit.isUndefined() && outPointOf(member) > sourceLimit.toDouble() + SOURCE_BOUND_TOLERANCE_MS) {
                    throw OpError("outPointMs exceeds source duration");
                }
                if (mclip::hasPattern(member) && patch.contains(u"inPointMs")) {
                    const double phase = std::floor(nextIn * ticksPerMs + 0.5);
                    if (phase > 0) {
                        mclip::setPatternPhaseTicks(member, phase);
                    } else {
                        mclip::removeKey(member, u"patternPhaseTicks");
                    }
                    setClipOutPointMs(member, member.outPointMsOr(0.0) - nextIn);
                    setClipInPointMs(member, 0);
                }
                if (sourceEdit && member.animations && originalAnimations) {
                    auto animations = *member.animations;
                    const auto& originals = *originalAnimations;
                    for (std::size_t k = 0; k < animations.size() && k < originals.size(); ++k) {
                        if (isSourceAnchoredClipAnimation(originals[k])) {
                            animations = animations.set(k, sliceSourceClipAnimation(originals[k], member.inPointMsOr(0.0), outPointOf(member),
                                                                                    member.durationMsOr()));
                        }
                    }
                    member.animations = animations;
                }
            }
        }
    }
    std::optional<schema::List<schema::MediaTrack>> media;
    if (doc.mediaTracks()) { media = *doc.mediaTracks(); }
    if (timing && media) {
        QHash<QString, std::size_t> changedById;
        for (std::size_t j = 0; j < clips.size(); ++j) {
            if (!(clips[j] == *doc.clips[j])) { changedById.insert(clips[j].idOr(), j); }
        }
        for (std::size_t j = 0; j < media->size(); ++j) {
            const auto& track = (*media)[j];
            const auto member = changedById.constFind(track.clipId);
            if (member == changedById.cend()) { continue; }
            media = media->set(j, mclip::sliceMediaTrack(track, clips[*member]).withId(track.id));
        }
    }
    auto rows = doc.clips;
    for (std::size_t j = 0; j < clips.size(); ++j) {
        if (!(clips[j] == *doc.clips[j])) { rows = rows.set(j, schema::Box<TimelineClip>(clips[j])); }
    }
    auto next = doc.withClips(std::move(rows));
    if (media && !(*media == *doc.mediaTracks())) { next.editCold([&](auto& cold) { cold.mediaTracks = *media; }); }
    schema::Root current = next == doc ? root : withDocument(std::move(next));
    if (patch.contains(u"startMs") || patch.contains(u"trackId")) {
        QJsonObject move{{"clipId", target}, {"linked", linked}};
        for (const auto* key : {"startMs", "trackId"}) {
            if (patch.contains(QLatin1String(key))) { move.insert(QLatin1String(key), patch.value(QLatin1String(key))); }
        }
        if (auto moved = applyMusicMoveClip(current, move)) { current = std::move(moved); }
    }
    if (patch.contains(u"speedMultiplier")) {
        if (auto sped = timing::setClipSpeed(current, {{"clipId", target}, {"speedMultiplier", patch.value(u"speedMultiplier")}, {"linked", linked}});
            sped.root) {
            current = std::move(sped.root);
        }
    }
    if (patch.contains(u"locked")) {
        for (std::size_t j = 0; j < current->clips.size(); ++j) {
            if (current->clips[j]->idOr() != target) { continue; }
            const auto locked = current->clips[j]->withLocked(patch.value(u"locked").toBool());
            if (!(locked == current->clips[j].get())) {
                current = withDocument(current->withClips(current->clips.set(j, schema::Box<TimelineClip>(locked))));
            }
            break;
        }
    }
    if (current == root) { return {}; }
    return {current, {}};
}

}  // namespace nt::edit
