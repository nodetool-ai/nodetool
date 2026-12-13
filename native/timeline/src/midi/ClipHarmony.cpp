#include "midi/ClipHarmony.h"

#include "midi/HarmonyTables.h"
#include "midi/PatternExpand.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <limits>
#include <map>
#include <set>
#include <vector>

namespace nt::midi {
namespace {

using namespace nt::midi::harmony;

constexpr double kEps = 1e-6;
// How far back a run or tie is traced before the clip's first step.
constexpr std::int64_t kLookbackSteps = 64;

constexpr int kCompBass = 1;
constexpr int kCompLow = 2;
constexpr int kCompMid = 4;
constexpr int kCompTop = 8;
constexpr std::size_t kCompMaxNotes = 8;

// JS Math.round: halves round up.
std::int64_t jsRound(double v) noexcept { return static_cast<std::int64_t>(std::floor(v + 0.5)); }

double msToTicks(double ms, double bpm) noexcept { return ms / (60000.0 / bpm) * static_cast<double>(kMidiPpq); }

// A chord on the document grid, read once.
struct Chord {
    QString key;
    std::int64_t startTick = 0;
    std::int64_t durationTick = 0;
    int root = 0;
    const ChordQualityDef* quality = nullptr;
    int inversion = 0;
};

struct Resolved {
    QString style = QStringLiteral("arp");
    QString input = QStringLiteral("chords");
    int octave = 3;
    QString order = QStringLiteral("up");
    double rate = 0.25;
    int octaves = 1;
    double gate = 0.65;
    std::array<bool, 16> hits{};
    std::array<bool, 16> accents{};
    std::int32_t seed = 1;
    std::array<int, 16> comp{};
    std::array<bool, 16> ties{};
    double strumMs = 0;
    QString strumDirection = QStringLiteral("up");
    QString voicing = QStringLiteral("close");
    QString scale = QStringLiteral("off");
    QString scaleType = QStringLiteral("auto");
    std::optional<int> scaleKey;
    QString chordTrackId;
};

template <typename T, typename V>
void fillLane(std::array<T, 16>& lane, const std::optional<std::vector<V>>& values) {
    if (!values) return;
    for (std::size_t i = 0; i < 16 && i < values->size(); ++i) lane[i] = static_cast<T>((*values)[i]);
}

Resolved resolve(const schema::ClipHarmony& h) {
    Resolved r;
    for (std::size_t i = 0; i < 16; ++i) {
        r.hits[i] = true;
        r.accents[i] = i % 4 == 0;
        // "BC . . . C . . . C . . . C . . ."
        r.comp[i] = i == 0 ? (kCompBass | kCompLow | kCompMid | kCompTop) : i % 4 == 0 ? (kCompLow | kCompMid | kCompTop) : 0;
    }
    r.style = h.styleOr(r.style);
    r.input = h.inputOr(r.input);
    r.chordTrackId = h.chordTrackIdOr();
    r.octave = static_cast<int>(h.octaveOr(r.octave));
    r.order = h.orderOr(r.order);
    const double rate = h.rateOr(0.0);
    r.rate = std::isfinite(rate) && rate > 0 ? rate : 0.25;
    r.octaves = std::clamp(static_cast<int>(h.octavesOr(1)), 1, 3);
    r.gate = std::clamp(h.gateOr(0.65), 0.05, 0.95);
    fillLane(r.hits, h.hits);
    fillLane(r.accents, h.accents);
    fillLane(r.comp, h.comp);
    fillLane(r.ties, h.ties);
    r.seed = static_cast<std::int32_t>(h.seedOr(1));
    r.strumMs = h.strumMsOr(0.0);
    r.strumDirection = h.strumDirectionOr(r.strumDirection);
    r.voicing = h.voicingOr(r.voicing);
    r.scale = h.scaleOr(r.scale);
    r.scaleType = h.scaleTypeOr(r.scaleType);
    if (h.scaleKey || h.extras.value(u"scaleKey").isDouble()) r.scaleKey = static_cast<int>(h.scaleKeyOr(0));
    return r;
}

bool active(const schema::ClipHarmony& h) {
    return h.styleOr(QStringLiteral("arp")) != u"off" || h.scaleOr(QStringLiteral("off")) != u"off";
}

const ChordQualityDef* qualityOf(const schema::TimelineChord& chord) {
    if (chord.has(schema::TimelineChord::Field::Quality)) {
        const auto idx = static_cast<std::size_t>(chord.quality);
        if (idx < kChordQualities.size()) return &kChordQualities[idx];
    }
    return findChordQuality(chord.extras.value(u"quality").toString().toStdString());
}

// The chords of the track a clip follows (`chordTrackId`, else the first chord track), sorted by onset.
std::vector<Chord> chordsFor(const QString& chordTrackId, const schema::Document* doc) {
    std::vector<Chord> out;
    if (!doc) return out;
    const schema::TimelineTrack* picked = nullptr;
    const schema::TimelineTrack* first = nullptr;
    for (const auto& box : doc->tracks) {
        const auto& t = box.get();
        if (t.typeOr() != u"chord") continue;
        if (!first) first = &t;
        if (!chordTrackId.isEmpty() && t.idOr() == chordTrackId) {
            picked = &t;
            break;
        }
    }
    const auto* track = picked ? picked : first;
    if (!track || !track->chords) return out;
    for (const auto& c : *track->chords) {
        const auto* q = qualityOf(c);
        if (!q) continue;
        Chord chord;
        chord.startTick = c.startTickOr(0);
        chord.durationTick = c.durationTickOr(0);
        chord.root = static_cast<int>(c.rootOr(0));
        chord.quality = q;
        chord.inversion = static_cast<int>(c.inversionOr(0));
        chord.key = QStringLiteral("%1|%2|%3|%4|%5")
                        .arg(c.idOr())
                        .arg(chord.startTick)
                        .arg(chord.root)
                        .arg(QString::fromLatin1(q->id.data(), static_cast<qsizetype>(q->id.size())))
                        .arg(chord.inversion);
        out.push_back(std::move(chord));
    }
    std::stable_sort(out.begin(), out.end(), [](const Chord& a, const Chord& b) { return a.startTick < b.startTick; });
    return out;
}

const Chord* chordAtTick(const std::vector<Chord>& chords, double tick) {
    for (const auto& c : chords) {
        if (tick >= static_cast<double>(c.startTick) && tick < static_cast<double>(c.startTick + c.durationTick)) return &c;
    }
    return nullptr;
}

int chordMaskOf(const Chord& c) { return chordMask(c.root, *c.quality); }

std::vector<int> chordNotes(const Chord& c, int base) {
    std::vector<int> notes;
    for (std::size_t i = 0; i < c.quality->count; ++i) notes.push_back(base + c.root + c.quality->iv[i]);
    const int n = static_cast<int>(notes.size());
    const int inv = std::clamp(c.inversion, 0, n - 1);
    std::vector<int> out;
    for (int i = inv; i < n; ++i) out.push_back(notes[static_cast<std::size_t>(i)]);
    for (int i = 0; i < inv; ++i) out.push_back(notes[static_cast<std::size_t>(i)] + 12);
    std::erase_if(out, [](int x) { return x < 0 || x > 127; });
    return out;
}

// The key scale on `key` that holds the most tick-weighted chord tones.
std::string_view keyScale(const std::vector<Chord>& chords, int key) {
    static constexpr std::array<std::string_view, 7> candidates{"minor", "major", "dorian", "mixolydian",
                                                                "phrygian", "lydian", "harmMinor"};
    std::string_view best = candidates[0];
    double bestMiss = std::numeric_limits<double>::infinity();
    for (const auto id : candidates) {
        const int k = scaleMask(key, id);
        double miss = 0;
        for (const auto& c : chords) miss += static_cast<double>(c.durationTick) * popcount12(chordMaskOf(c) & ~k);
        if (miss < bestMiss) {
            best = id;
            bestMiss = miss;
        }
    }
    return best;
}

// The notes an arp walks: deduplicated, sorted unless "played", spread over
// octaves, reversed for "down", folded back without repeating the ends for "updown".
std::vector<int> arpPool(const QString& order, int octaves, const std::vector<int>& input) {
    std::vector<int> base;
    for (int n : input) {
        if (n >= 0 && n <= 127 && std::find(base.begin(), base.end(), n) == base.end()) base.push_back(n);
    }
    if (order != u"played") std::sort(base.begin(), base.end());
    std::vector<int> pool;
    for (int oct = 0; oct < std::max(1, octaves); ++oct) {
        for (int n : base) {
            if (n + oct * 12 <= 127) pool.push_back(n + oct * 12);
        }
    }
    if (order == u"down") std::reverse(pool.begin(), pool.end());
    if (order == u"updown" && pool.size() > 2) {
        for (std::size_t i = pool.size() - 2; i >= 1; --i) pool.push_back(pool[i]);
    }
    return pool;
}

// A deterministic 32-bit value for step `step` of seed `seed` (arp.ts stepRandom).
std::uint32_t stepRandom(std::int32_t seed, std::int64_t step) {
    const auto s = static_cast<std::uint32_t>(seed);
    const auto k = static_cast<std::uint32_t>(static_cast<std::int32_t>(step));
    std::uint32_t h = ((s ^ 0x9e3779b9u) * 0x85ebca6bu) ^ (k * 0xc2b2ae35u);
    h ^= h >> 16;
    h *= 0x7feb352du;
    h ^= h >> 15;
    h *= 0x846ca68bu;
    h ^= h >> 16;
    return h;
}

std::vector<int> spreadVoicing(std::vector<int> v, const QString& kind) {
    const std::size_t n = v.size();
    if (n >= 3 && (kind == u"drop2" || kind == u"drop24")) v[n - 2] -= 12;
    if (n >= 4 && kind == u"drop24") v[n - 4] -= 12;
    if (n >= 3 && kind == u"open") {
        for (std::size_t i = 1; i < n; i += 2) v[i] += 12;
    }
    std::erase_if(v, [](int x) { return x < 0 || x > 127; });
    std::sort(v.begin(), v.end());
    return v;
}

bool strumDown(const QString& dir, int r, bool sixteenths) {
    if (dir != u"alt") return dir == u"down";
    return sixteenths ? r % 2 == 0 : r % 4 < 2;
}

std::vector<int> compVoices(int mask, const std::vector<int>& voicing, int bass) {
    const std::size_t n = voicing.size();
    std::set<int> out;
    if (!n) return {};
    if ((mask & kCompBass) && bass >= 0) out.insert(bass);
    if (mask & kCompLow) out.insert(voicing[0]);
    if (mask & kCompMid) {
        for (std::size_t i = 1; i + 1 < n; ++i) out.insert(voicing[i]);
    }
    if (mask & kCompTop) out.insert(voicing[n - 1]);
    std::vector<int> sorted(out.begin(), out.end());
    if (sorted.size() > kCompMaxNotes) sorted.resize(kCompMaxNotes);
    return sorted;
}

void sortNotes(std::vector<schema::MidiNote>& notes) {
    std::stable_sort(notes.begin(), notes.end(), [](const schema::MidiNote& a, const schema::MidiNote& b) {
        if (a.startTick != b.startTick) return a.startTick < b.startTick;
        if (a.pitch != b.pitch) return a.pitch < b.pitch;
        return a.id < b.id;
    });
}

double docBpm(const schema::Document* doc, std::optional<double> overrideBpm) {
    double bpm = 120.0;
    if (overrideBpm) {
        bpm = *overrideBpm;
    } else if (doc && doc->tempo()) {
        const auto& t = doc->tempo()->get();
        bpm = t.has(schema::TimelineTempo::Field::Bpm) ? t.bpm : t.extras.value(u"bpm").toDouble(120.0);
    } else if (doc) {
        bpm = doc->extras.value(u"tempo").toObject().value(u"bpm").toDouble(120.0);
    }
    return std::isfinite(bpm) && bpm > 0 ? bpm : 120.0;
}

double docOffsetMs(const schema::Document* doc) {
    double offset = 0.0;
    if (doc && doc->tempo()) {
        const auto& t = doc->tempo()->get();
        offset = t.has(schema::TimelineTempo::Field::OffsetMs) ? t.offsetMs : t.extras.value(u"offsetMs").toDouble(0.0);
    } else if (doc) {
        offset = doc->extras.value(u"tempo").toObject().value(u"offsetMs").toDouble(0.0);
    }
    return std::isfinite(offset) ? offset : 0.0;
}

struct StepSource {
    QString key;
    std::vector<int> notes;
    int bass = 0;
};

}  // namespace

bool isHarmonyActive(const schema::TimelineClip& clip) {
    return clip.harmony().has_value() && active(clip.harmony()->get());
}

schema::List<schema::MidiNote> expandClipHarmony(const schema::TimelineClip& clip,
                                                 const schema::List<schema::MidiNote>& written,
                                                 const schema::Document* doc, std::optional<double> overrideBpm) {
    if (!isHarmonyActive(clip)) return written;
    const Resolved h = resolve(clip.harmony()->get());
    const double bpm = docBpm(doc, overrideBpm);
    const auto chords = chordsFor(h.chordTrackId, doc);
    const double inPoint = clip.inPointMsOr(0.0);
    const double shift = msToTicks(clip.startMsOr(0.0) - inPoint - docOffsetMs(doc), bpm);
    const double winStart = msToTicks(inPoint, bpm);
    const double winEnd = msToTicks(inPoint + clip.durationMsOr(0.0), bpm);

    // Written notes moved into the KEY scale, or each chord's CHORDS scale.
    std::vector<schema::MidiNote> snapped(written.begin(), written.end());
    if (h.scale != u"off") {
        const int key = h.scaleKey ? *h.scaleKey : (chords.empty() ? 0 : chords.front().root);
        const auto keyId = h.scaleType == u"auto" ? keyScale(chords, key) : std::string_view{};
        const QByteArray typeId = h.scaleType.toLatin1();
        const int keyMask = scaleMask(key, h.scaleType == u"auto" ? keyId : std::string_view(typeId.constData(), static_cast<std::size_t>(typeId.size())));
        const auto keyTable = scaleRemap(keyMask, 1 << pitchClass(key, 12));
        std::map<const Chord*, std::array<int, 12>> tables;
        for (auto& n : snapped) {
            const std::array<int, 12>* table = &keyTable;
            if (h.scale == u"chords") {
                if (const auto* c = chordAtTick(chords, shift + static_cast<double>(n.startTick) + kEps)) {
                    auto it = tables.find(c);
                    if (it == tables.end()) {
                        const auto& sc = chordScale(c->root, *c->quality, keyMask);
                        it = tables.emplace(c, scaleRemap(scaleMask(c->root, sc.id), chordMaskOf(*c))).first;
                    }
                    table = &it->second;
                }
            }
            n.pitch = remapNote(*table, static_cast<int>(n.pitch));
        }
    }
    if (h.style == u"off") {
        sortNotes(snapped);
        return schema::List<schema::MidiNote>(snapped.begin(), snapped.end());
    }

    const double stepTicks = h.rate * static_cast<double>(kMidiPpq);
    const int base = (h.octave + 1) * 12;
    const auto kFirst = static_cast<std::int64_t>(std::ceil((shift + winStart) / stepTicks - kEps));
    const auto kLast = static_cast<std::int64_t>(std::ceil((shift + winEnd) / stepTicks - kEps)) - 1;
    if (kLast < kFirst) return {};

    std::map<std::int64_t, std::optional<StepSource>> sources;
    auto sourceAt = [&](std::int64_t k) -> const std::optional<StepSource>& {
        if (auto it = sources.find(k); it != sources.end()) return it->second;
        const double tick = static_cast<double>(k) * stepTicks + kEps;
        std::optional<StepSource> src;
        if (h.input == u"chords") {
            if (const auto* c = chordAtTick(chords, tick)) src = StepSource{c->key, chordNotes(*c, base), base - 12 + c->root};
        } else {
            std::vector<const schema::MidiNote*> held;
            for (const auto& n : snapped) {
                const double s = shift + static_cast<double>(n.startTick);
                if (tick >= s && tick < s + static_cast<double>(n.durationTick)) held.push_back(&n);
            }
            if (h.order == u"played") {
                std::stable_sort(held.begin(), held.end(), [](const auto* a, const auto* b) {
                    return a->startTick != b->startTick ? a->startTick < b->startTick : a->pitch < b->pitch;
                });
            } else {
                std::stable_sort(held.begin(), held.end(), [](const auto* a, const auto* b) { return a->pitch < b->pitch; });
            }
            if (!held.empty()) {
                StepSource s;
                QStringList parts;
                int low = 127;
                for (const auto* n : held) {
                    s.notes.push_back(static_cast<int>(n->pitch));
                    parts << QString::number(n->pitch);
                    low = std::min(low, static_cast<int>(n->pitch));
                }
                s.key = parts.join(u',');
                s.bass = low - 12;
                src = std::move(s);
            }
        }
        return sources.emplace(k, std::move(src)).first->second;
    };
    auto keyAt = [&](std::int64_t k) -> std::optional<QString> {
        const auto& s = sourceAt(k);
        return s ? std::optional<QString>(s->key) : std::nullopt;
    };
    auto lanePos = [](std::int64_t k) { return static_cast<int>(((k % 16) + 16) % 16); };
    auto contentTick = [&](double docTick) { return jsRound(docTick - shift); };

    const QString clipId = clip.idOr();
    std::vector<schema::MidiNote> out;
    auto push = [&](std::int64_t k, std::size_t i, int pitch, double docStart, double docLen, bool accent) {
        if (pitch < 0 || pitch > 127) return;
        schema::MidiNote note;
        note.id = QStringLiteral("%1:h%2:%3").arg(clipId).arg(k).arg(i);
        note.pitch = pitch;
        note.velocity = accent ? kHarmonyAccentVelocity : kHarmonyPlainVelocity;
        note.startTick = contentTick(docStart);
        note.durationTick = std::max<std::int64_t>(1, contentTick(docStart + docLen) - note.startTick);
        out.push_back(std::move(note));
    };

    if (h.style == u"arp") {
        std::int64_t runStart = kFirst;
        auto previousKey = keyAt(kFirst);
        if (previousKey) {
            // A sampled source can only change at a quantized start or end. Probe
            // those boundaries, not every step in the history of a trimmed clip.
            std::set<std::int64_t, std::greater<>> boundaries;
            auto addBoundary = [&](double tick) {
                const auto b = static_cast<std::int64_t>(std::ceil((tick - kEps) / stepTicks));
                if (b <= kFirst) boundaries.insert(b);
            };
            if (h.input == u"chords") {
                for (const auto& c : chords) {
                    addBoundary(static_cast<double>(c.startTick));
                    addBoundary(static_cast<double>(c.startTick + c.durationTick));
                }
            } else {
                for (const auto& n : snapped) {
                    addBoundary(shift + static_cast<double>(n.startTick));
                    addBoundary(shift + static_cast<double>(n.startTick + n.durationTick));
                }
            }
            for (const auto boundary : boundaries) {
                runStart = boundary;
                if (keyAt(boundary - 1) != previousKey) break;
            }
        }
        for (std::int64_t k = kFirst; k <= kLast; ++k) {
            const auto& src = sourceAt(k);
            const auto key = src ? std::optional<QString>(src->key) : std::nullopt;
            if (key != previousKey) {
                runStart = k;
                previousKey = key;
            }
            if (!src) continue;
            const int r = lanePos(k);
            if (!h.hits[static_cast<std::size_t>(r)]) continue;
            const auto pool = arpPool(h.order, h.octaves, src->notes);
            if (pool.empty()) continue;
            const auto size = static_cast<std::int64_t>(pool.size());
            const std::int64_t idx = h.order == u"random" ? static_cast<std::int64_t>((stepRandom(h.seed, k) >> 8) % pool.size())
                                                         : (k - runStart) % size;
            push(k, 0, pool[static_cast<std::size_t>(idx)], static_cast<double>(k) * stepTicks, stepTicks * h.gate,
                 h.accents[static_cast<std::size_t>(r)]);
        }
        sortNotes(out);
        return schema::List<schema::MidiNote>(out.begin(), out.end());
    }

    // Comp: walk from before the window so ties and held voicings carry in,
    // then past it so a struck voicing knows how many tied steps it holds.
    bool sixteenths = false;
    for (std::size_t r = 0; r < 16; ++r) sixteenths = sixteenths || (h.comp[r] && !h.ties[r] && r % 2 == 1);
    const double strumTicks = msToTicks(h.strumMs, bpm);
    struct Strike {
        std::int64_t k;
        std::vector<int> notes;
        bool accent;
        int len;
    };
    std::vector<Strike> strikes;
    int held = 0;
    // The strike a tie extends, as an index into strikes. A strike before the window is not kept.
    std::optional<std::size_t> open;
    const std::int64_t kEnd = kLast + kLookbackSteps;
    for (std::int64_t k = kFirst - kLookbackSteps; k <= kEnd; ++k) {
        const int r = lanePos(k);
        const auto& src = sourceAt(k);
        const bool changed = keyAt(k) != keyAt(k - 1);
        if (!src) {
            held = 0;
            open.reset();
            if (k > kLast) break;
            continue;
        }
        const auto ri = static_cast<std::size_t>(r);
        const int mask = h.ties[ri] ? held : h.comp[ri];
        if (h.ties[ri] && held && !changed) {
            if (open) ++strikes[*open].len;
            continue;
        }
        open.reset();
        if (k > kLast) break;
        held = mask;
        if (!mask) continue;
        auto notes = compVoices(mask, spreadVoicing(src->notes, h.voicing), src->bass);
        if (strumDown(h.strumDirection, r, sixteenths)) std::reverse(notes.begin(), notes.end());
        Strike strike{k, std::move(notes), h.accents[ri], 1};
        if (k >= kFirst) {
            strikes.push_back(std::move(strike));
            open = strikes.size() - 1;
        }
    }
    for (const auto& s : strikes) {
        const double off = (s.len - 1 + h.gate) * stepTicks;
        const std::size_t n = s.notes.size();
        const double gap = n > 1 ? std::min(strumTicks, off * 0.5 / static_cast<double>(n - 1)) : 0.0;
        for (std::size_t i = 0; i < n; ++i) {
            const double di = static_cast<double>(i);
            push(s.k, i, s.notes[i], static_cast<double>(s.k) * stepTicks + di * gap, off - di * gap, s.accent);
        }
    }
    sortNotes(out);
    return schema::List<schema::MidiNote>(out.begin(), out.end());
}

std::optional<schema::TimelineClip> harmonizedClip(const schema::TimelineClip& clip, const schema::Document* doc,
                                                   std::optional<double> overrideBpm) {
    if (clip.pattern().has_value() || !isHarmonyActive(clip)) return std::nullopt;
    auto next = clip;
    next.notes = expandClipHarmony(clip, clip.notes.value_or(schema::List<schema::MidiNote>{}), doc, overrideBpm);
    // The notes are already expanded: a second pass must not expand them again.
    next.editCold([](auto& cold) { cold.harmony.reset(); });
    next.extras.remove(QStringLiteral("harmony"));
    return next;
}

}  // namespace nt::midi
