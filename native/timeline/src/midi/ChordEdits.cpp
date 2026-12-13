#include "midi/ChordEdits.h"

#include "edit/tracks/TrackEdits.h"
#include "midi/ChordTrack.h"
#include "midi/HarmonyTables.h"

#include <QJsonArray>
#include <QSet>
#include <QUuid>

#include <algorithm>
#include <cmath>

namespace nt::midi {
namespace {

using chords::ChordList;
using chords::TempoInfo;

QString mintId() { return QUuid::createUuid().toString(QUuid::WithoutBraces); }

ChordList chordsOf(const schema::TimelineTrack& track) {
    ChordList out;
    if (track.chords) out.assign(track.chords->begin(), track.chords->end());
    return out;
}

const schema::TimelineTrack* writableChordTrack(const schema::Root& root, const QString& trackId) {
    const auto* track = app::findTrack(root, trackId);
    if (!track || track->typeOr() != u"chord" || track->lockedOr()) return nullptr;
    return track;
}

// The root with the chords of `trackId` replaced, or null when nothing changed.
app::EditResult writeChords(const schema::Root& root, const QString& trackId, const ChordList& next) {
    const auto* track = writableChordTrack(root, trackId);
    if (!track) return {};
    const auto sorted = chords::sortChords(next);
    if (sorted == chordsOf(*track)) return {};
    const auto changed = app::updateTrack(root, trackId, [&](schema::TimelineTrack t) {
        t.chords = schema::List<schema::TimelineChord>(sorted.begin(), sorted.end());
        schema::dropExtrasKey(t.extras, QStringLiteral("chords"));
        return t;
    });
    if (changed == root) return {};
    return {changed, {}};
}

bool clipWritable(const schema::Root& root, const schema::TimelineClip& clip) {
    if (clip.lockedOr() || clip.mediaTypeOr() != u"midi") return false;
    const auto* track = app::findTrack(root, clip.trackIdOr());
    return !track || !track->lockedOr();
}

const schema::TimelineTrack* followedChordTrack(const schema::Root& root, const QString& trackId) {
    const schema::TimelineTrack* first = nullptr;
    for (const auto& box : root->tracks) {
        const auto& t = box.get();
        if (t.typeOr() != u"chord") continue;
        if (!trackId.isEmpty() && t.idOr() == trackId) return &t;
        if (!first) first = &t;
    }
    return first;
}

double noteTicksToMs(double ticks, double bpm) { return ticks / 960.0 * (60000.0 / bpm); }

// Document tick of content tick 0 of `clip`.
double clipShift(const schema::TimelineClip& clip, const TempoInfo& tempo) {
    return std::round(tempo.msToTick(clip.startMsOr(0) - clip.inPointMsOr(0)) );
}

// The notes of a clip's window, repeated over its loop, in document ticks, cut at the clip end.
std::vector<chords::DetectNote> soundingNotes(const schema::TimelineClip& clip, const TempoInfo& tempo) {
    std::vector<chords::DetectNote> out;
    if (!clip.notes) return out;
    const double inPoint = clip.inPointMsOr(0);
    const double duration = clip.durationMsOr(0);
    const double loopMs = clip.loopLengthMsOr(0);
    const double windowMs = loopMs > 0 && loopMs < duration ? loopMs : duration;
    const double shift = clipShift(clip, tempo);
    const double clipEnd = std::round(tempo.msToTick(clip.startMsOr(0) + duration));
    const double loopTicks = windowMs / (60000.0 / tempo.bpm) * 960.0;
    const int repeats = windowMs > 0 ? static_cast<int>(std::ceil(duration / windowMs - 1e-9)) : 1;
    for (const auto& n : *clip.notes) {
        if (n.mutedOr()) continue;
        const double startMs = noteTicksToMs(static_cast<double>(n.startTickOr(0)), tempo.bpm);
        if (startMs < inPoint || startMs >= inPoint + windowMs) continue;
        for (int k = 0; k < repeats; ++k) {
            const double start = shift + static_cast<double>(n.startTickOr(0)) + k * loopTicks;
            const double end = std::min(start + static_cast<double>(n.durationTickOr(0)), clipEnd);
            if (end <= start) continue;
            out.push_back({static_cast<int>(n.pitchOr(0)), std::llround(start), std::llround(end) - std::llround(start)});
        }
    }
    return out;
}

QStringList stringList(const QJsonValue& value) {
    QStringList out;
    for (const auto& v : value.toArray()) out.append(v.toString());
    return out;
}

}  // namespace

app::EditResult placeChordEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) return {};
    const auto trackId = payload.value(u"trackId").toString();
    const auto* track = writableChordTrack(root, trackId);
    if (!track) return {};
    const auto c = payload.value(u"chord").toObject();
    const auto quality = c.value(u"quality").toString(QStringLiteral("maj")).toStdString();
    const auto start = static_cast<std::int64_t>(std::llround(c.value(u"startTick").toDouble()));
    const auto length = static_cast<std::int64_t>(std::llround(c.value(u"durationTick").toDouble()));
    if (start < 0 || length <= 0 || !harmony::findChordQuality(quality)) return {};
    const auto id = c.value(u"id").toString().isEmpty() ? mintId() : c.value(u"id").toString();
    const auto chord = chords::makeChord(id, start, length, c.value(u"root").toInt(), quality, c.value(u"inversion").toInt());
    return writeChords(root, trackId, chords::placeChord(chordsOf(*track), chord, mintId));
}

app::EditResult updateChordEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) return {};
    const auto trackId = payload.value(u"trackId").toString();
    const auto* track = writableChordTrack(root, trackId);
    if (!track) return {};
    const auto chordId = payload.value(u"chordId").toString();
    auto list = chordsOf(*track);
    const auto it = std::ranges::find_if(list, [&](const auto& c) { return c.idOr() == chordId; });
    if (it == list.end()) return {};
    const std::string quality = payload.contains(u"quality") ? payload.value(u"quality").toString().toStdString()
                                                             : std::string(chords::qualityId(*it));
    if (!harmony::findChordQuality(quality)) return {};
    const int root0 = payload.contains(u"root") ? payload.value(u"root").toInt() : static_cast<int>(it->rootOr(0));
    // A new quality with fewer tones clamps the inversion.
    const int inversion = payload.contains(u"inversion") ? payload.value(u"inversion").toInt() : static_cast<int>(it->inversionOr(0));
    *it = chords::makeChord(chordId, it->startTickOr(0), it->durationTickOr(0), root0, quality, inversion);
    return writeChords(root, trackId, list);
}

app::EditResult removeChordsEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) return {};
    const auto trackId = payload.value(u"trackId").toString();
    const auto* track = writableChordTrack(root, trackId);
    if (!track) return {};
    const auto ids = stringList(payload.value(u"chordIds"));
    auto list = chordsOf(*track);
    std::erase_if(list, [&](const auto& c) { return ids.contains(c.idOr()); });
    return writeChords(root, trackId, list);
}

app::EditResult fillProgressionEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) return {};
    const auto trackId = payload.value(u"trackId").toString();
    const auto* track = writableChordTrack(root, trackId);
    const int index = payload.value(u"index").toInt(-1);
    if (!track || index < 0 || static_cast<std::size_t>(index) >= chords::kProgressions.size()) return {};
    const auto tempo = chords::tempoOf(*root);
    const auto from = static_cast<std::int64_t>(std::llround(payload.value(u"fromTick").toDouble()));
    const auto to = static_cast<std::int64_t>(std::llround(payload.value(u"toTick").toDouble()));
    return writeChords(root, trackId,
                       chords::fillProgression(chordsOf(*track), static_cast<std::size_t>(index), payload.value(u"key").toInt(),
                                               from, to, tempo.barTicks(), mintId));
}

app::EditResult transposeChordsEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) return {};
    const auto trackId = payload.value(u"trackId").toString();
    const auto* track = writableChordTrack(root, trackId);
    const int semitones = payload.value(u"semitones").toInt();
    if (!track || semitones % 12 == 0) return {};
    auto list = chordsOf(*track);
    for (auto& c : list) c = c.withRoot(harmony::pitchClass(static_cast<int>(c.rootOr(0)) + semitones, 12));
    return writeChords(root, trackId, list);
}

app::EditResult detectChordsEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) return {};
    const auto tempo = chords::tempoOf(*root);
    std::vector<chords::DetectNote> notes;
    double first = std::numeric_limits<double>::infinity();
    double last = 0;
    for (const auto& id : stringList(payload.value(u"clipIds"))) {
        const auto* clip = app::findClip(root, id);
        if (!clip || clip->mediaTypeOr() != u"midi") continue;
        for (const auto& n : soundingNotes(*clip, tempo)) {
            notes.push_back(n);
            first = std::min(first, static_cast<double>(n.startTick));
            last = std::max(last, static_cast<double>(n.startTick + n.durationTick));
        }
    }
    if (notes.empty()) return {};
    const auto bar = tempo.barTicks();
    const auto from = std::max<std::int64_t>(0, static_cast<std::int64_t>(std::floor(first / static_cast<double>(bar) + 1e-6)) * bar);
    const auto to = std::max<std::int64_t>(from + bar, static_cast<std::int64_t>(std::ceil(last / static_cast<double>(bar) - 1e-6)) * bar);
    const auto resolution = payload.value(u"resolution").toString(QStringLiteral("bar"));
    const std::int64_t step = resolution == u"beat" ? tempo.beatTicks()
                              : resolution == u"half" ? static_cast<std::int64_t>(std::llround(static_cast<double>(bar) / 2.0)) : bar;
    std::vector<chords::DetectWindow> windows;
    for (auto at = from; at < to; at += step) windows.push_back({at, std::min(at + step, to)});
    const auto detected = chords::detectChordsFromNotes(notes, windows, mintId);
    if (detected.empty()) return {};

    schema::Root work = root;
    QString trackId = payload.value(u"trackId").toString();
    if (trackId.isEmpty()) {
        if (const auto* track = followedChordTrack(root, {})) {
            trackId = track->idOr();
        } else {
            const auto added = tracks::insertTrackEdit(root, {{"type", "chord"}, {"name", "Chords"}, {"atIndex", 0}});
            if (!added.root) return {};
            work = added.root;
            trackId = work->tracks[0]->idOr();
        }
    }
    const auto* track = writableChordTrack(work, trackId);
    if (!track) return {};
    auto list = chords::clearChordRange(chordsOf(*track), from, to, mintId);
    list.insert(list.end(), detected.begin(), detected.end());
    auto result = writeChords(work, trackId, list);
    if (!result.root && work != root) result.root = work;
    return result;
}

app::EditResult fitNotesToChordsEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) return {};
    const auto* track = followedChordTrack(root, payload.value(u"chordTrackId").toString());
    if (!track) return {};
    const auto list = chords::sortChords(chordsOf(*track));
    if (list.empty()) return {};
    const auto tempo = chords::tempoOf(*root);
    const bool scaleMode = payload.value(u"mode").toString(QStringLiteral("scale")) != u"chord";
    const int key = tempo.keyTonic >= 0 ? tempo.keyTonic : static_cast<int>(list.front().rootOr(0));
    const auto maskOf = [](const schema::TimelineChord& c) {
        const auto* q = harmony::findChordQuality(chords::qualityId(c));
        return q ? harmony::chordMask(static_cast<int>(c.rootOr(0)), *q) : 0;
    };
    const auto keyId = tempo.keyTonic >= 0 ? std::string_view(tempo.keyMinor ? "minor" : "major")
                                           : harmony::keyScale(list, key, maskOf, [](const auto& c) { return c.durationTickOr(0); });
    const int keyMask = harmony::scaleMask(key, keyId);
    const auto tableFor = [&](const schema::TimelineChord& c) {
        const auto* q = harmony::findChordQuality(chords::qualityId(c));
        if (!q) return harmony::scaleRemap(0xfff);
        const int r = static_cast<int>(c.rootOr(0));
        return scaleMode ? harmony::scaleRemap(harmony::scaleMask(r, harmony::chordScale(r, *q, keyMask).id))
                         : harmony::scaleRemap(harmony::chordMask(r, *q));
    };
    schema::Root work = root;
    for (const auto& id : stringList(payload.value(u"clipIds"))) {
        const auto* clip = app::findClip(work, id);
        if (!clip || !clipWritable(work, *clip) || !clip->notes) continue;
        const double shift = clipShift(*clip, tempo);
        const double inPoint = clip->inPointMsOr(0);
        const double windowEnd = inPoint + clip->durationMsOr(0);
        const int transpose = static_cast<int>(clip->transposeOr(0));
        std::vector<schema::MidiNote> notes(clip->notes->begin(), clip->notes->end());
        bool moved = false;
        for (auto& n : notes) {
            const double startMs = noteTicksToMs(static_cast<double>(n.startTickOr(0)), tempo.bpm);
            if (startMs < inPoint || startMs >= windowEnd) continue;
            const double tick = shift + static_cast<double>(n.startTickOr(0)) + 1e-6;
            const auto it = std::ranges::find_if(list, [&](const auto& c) {
                return tick >= static_cast<double>(c.startTickOr(0)) && tick < static_cast<double>(c.startTickOr(0) + c.durationTickOr(0));
            });
            if (it == list.end()) continue;
            const int heard = std::clamp(static_cast<int>(n.pitchOr(0)) + transpose, 0, 127);
            const int fitted = harmony::remapNote(tableFor(*it), heard);
            if (fitted == heard) continue;
            n = n.withPitch(std::clamp(fitted - transpose, 0, 127));
            moved = true;
        }
        if (!moved) continue;
        std::stable_sort(notes.begin(), notes.end(), [](const auto& a, const auto& b) {
            return a.startTickOr(0) != b.startTickOr(0) ? a.startTickOr(0) < b.startTickOr(0) : a.pitchOr(0) < b.pitchOr(0);
        });
        work = app::updateClip(work, id, [&](schema::TimelineClip c) {
            c.notes = schema::List<schema::MidiNote>(notes.begin(), notes.end());
            return c;
        });
    }
    if (work == root) return {};
    return {work, {}};
}

namespace {
app::EditResult writeHarmony(const schema::Root& root, const QString& clipId, const QJsonObject& next) {
    const auto* clip = app::findClip(root, clipId);
    if (!clip || !clipWritable(root, *clip)) return {};
    const auto harmony = schema::ClipHarmony::fromJson(next);  // json-boundary: the panel patches harmony by document key
    if (const auto current = clip->harmony(); current && current->get() == harmony) return {};
    const auto changed = app::updateClip(root, clipId, [&](schema::TimelineClip c) {
        c.editCold([&](auto& cold) { cold.harmony = schema::Box<schema::ClipHarmony>(harmony); });
        schema::dropExtrasKey(c.extras, QStringLiteral("harmony"));
        return c;
    });
    if (changed == root) return {};
    return {changed, {}};
}

QJsonObject storedHarmony(const schema::TimelineClip& clip) {
    if (const auto current = clip.harmony()) return current->get().toJson();  // json-boundary: base of the key patch
    return QJsonObject{{"style", "off"}, {"input", "chords"}};
}
}  // namespace

app::EditResult setClipHarmonyEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) return {};
    const auto clipId = payload.value(u"clipId").toString();
    const auto* clip = app::findClip(root, clipId);
    if (!clip) return {};
    auto next = storedHarmony(*clip);
    const auto patch = payload.value(u"harmony").toObject();
    for (auto it = patch.begin(); it != patch.end(); ++it) {
        if (it.value().isNull()) {
            next.remove(it.key());
        } else {
            next.insert(it.key(), it.value());
        }
    }
    return writeHarmony(root, clipId, next);
}

app::EditResult loadCompEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) return {};
    const auto clipId = payload.value(u"clipId").toString();
    const auto* clip = app::findClip(root, clipId);
    const int index = payload.value(u"index").toInt(-1);
    if (!clip || index < 0 || static_cast<std::size_t>(index) >= chords::kCompLibrary.size()) return {};
    const auto& e = chords::kCompLibrary[static_cast<std::size_t>(index)];
    QJsonArray comp;
    QJsonArray ties;
    QJsonArray accents;
    const auto steps = chords::compSteps(e);
    for (int i = 0; i < chords::kStepCount; ++i) {
        comp.append(steps[static_cast<std::size_t>(i)]);
        ties.append(((e.ties >> i) & 1U) != 0);
        accents.append(((e.accents >> i) & 1U) != 0);
    }
    auto next = storedHarmony(*clip);
    next.insert(QStringLiteral("comp"), comp);
    next.insert(QStringLiteral("ties"), ties);
    next.insert(QStringLiteral("accents"), accents);
    next.insert(QStringLiteral("rate"), e.rate);
    next.insert(QStringLiteral("gate"), e.gate);
    next.insert(QStringLiteral("strumMs"), e.strum);
    next.insert(QStringLiteral("strumDirection"), QString::fromLatin1(e.strumDir.data(), static_cast<qsizetype>(e.strumDir.size())));
    next.insert(QStringLiteral("voicing"), QString::fromLatin1(e.voicing.data(), static_cast<qsizetype>(e.voicing.size())));
    next.insert(QStringLiteral("style"), QStringLiteral("comp"));
    next.insert(QStringLiteral("input"), QStringLiteral("chords"));
    return writeHarmony(root, clipId, next);
}

app::EditResult addChordTrackEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) return {};
    const auto clipId = payload.value(u"clipId").toString();
    const auto* clip = app::findClip(root, clipId);
    if (!clip || !clipWritable(root, *clip)) return {};
    const auto at = app::findTrackIndex(root, clip->trackIdOr()).value_or(0);
    QSet<QString> before;
    for (const auto& t : root->tracks) before.insert(t->idOr());
    const auto added = tracks::insertTrackEdit(
        root, {{"type", "chord"}, {"name", payload.value(u"name").toString(QStringLiteral("Chords"))}, {"atIndex", static_cast<double>(at)}});
    if (!added.root) return {};
    QString trackId;
    for (const auto& t : added.root->tracks) {
        if (!before.contains(t->idOr())) trackId = t->idOr();
    }
    auto next = storedHarmony(*clip);
    next.insert(QStringLiteral("chordTrackId"), trackId);
    next.insert(QStringLiteral("input"), QStringLiteral("chords"));
    auto result = writeHarmony(added.root, clipId, next);
    if (!result.root) result.root = added.root;
    return result;
}

}  // namespace nt::midi
