#include "midi/ChordTrack.h"

#include "midi/HarmonyTables.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <set>

namespace nt::midi::chords {
namespace {

using harmony::findChordQuality;
using harmony::kChordQualities;
using harmony::pitchClass;

constexpr int kPpq = 960;
constexpr double kEps = 1e-9;

struct QualityText {
    std::string_view id;
    const char* label;   // display suffix (CHORD_QUALITIES.label)
    const char* name;    // long name (CHORD_QUALITIES.name)
    const char* symbol;  // ASCII suffix (CHORD_SYMBOL_SUFFIX)
    const char* numeral; // NUMERAL_SUFFIX
};

// The order of kChordQualities and of schema::ChordQuality.
constexpr std::array<QualityText, 28> kQualityText{{
    {"maj", "", "Major", "", ""},
    {"min", "m", "Minor", "m", ""},
    {"dim", "°", "Diminished", "dim", "dim"},
    {"aug", "+", "Augmented", "aug", "+"},
    {"sus2", "sus2", "Sus 2", "sus2", "sus2"},
    {"sus4", "sus4", "Sus 4", "sus4", "sus4"},
    {"five", "5", "Power", "5", "5"},
    {"six", "6", "Major 6", "6", "6"},
    {"m6", "m6", "Minor 6", "m6", "6"},
    {"dom7", "7", "Dominant 7", "7", "7"},
    {"maj7", "maj7", "Major 7", "maj7", "maj7"},
    {"m7", "m7", "Minor 7", "m7", "7"},
    {"mMaj7", "m(maj7)", "Minor maj 7", "m(maj7)", "maj7"},
    {"m7b5", "m7♭5", "Half-dim 7", "m7b5", "7b5"},
    {"dim7", "°7", "Diminished 7", "dim7", "dim7"},
    {"aug7", "+7", "Augmented 7", "aug7", "+7"},
    {"sus7", "7sus4", "7 sus 4", "7sus4", "7sus4"},
    {"add9", "add9", "Add 9", "add9", "add9"},
    {"madd9", "m(add9)", "Minor add 9", "m(add9)", "add9"},
    {"dom9", "9", "Dominant 9", "9", "9"},
    {"maj9", "maj9", "Major 9", "maj9", "maj9"},
    {"m9", "m9", "Minor 9", "m9", "9"},
    {"dom7b9", "7♭9", "7 flat 9", "7b9", "7b9"},
    {"dom7s9", "7♯9", "7 sharp 9", "7#9", "7#9"},
    {"m11", "m11", "Minor 11", "m11", "11"},
    {"dom11", "11", "Dominant 11", "11", "11"},
    {"maj13", "maj13", "Major 13", "maj13", "maj13"},
    {"dom13", "13", "Dominant 13", "13", "13"},
}};

const QualityText* textOf(std::string_view id) {
    for (const auto& q : kQualityText) {
        if (q.id == id) return &q;
    }
    return nullptr;
}

constexpr std::array<const char*, 12> kPitchNames{"C", "C♯", "D", "E♭", "E", "F",
                                                  "F♯", "G", "A♭", "A", "B♭", "B"};
constexpr std::array<const char*, 12> kSymbolRoots{"C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"};
constexpr std::array<const char*, 12> kRoman{"I", "bII", "II", "bIII", "III", "IV", "bV", "V", "bVI", "VI", "bVII", "VII"};

int toneCount(std::string_view quality) {
    const auto* q = findChordQuality(quality);
    return q ? static_cast<int>(q->count) : 3;
}

int tonicOf(const QString& tonic) {
    static constexpr std::array<std::pair<std::string_view, int>, 17> roots{{{"C", 0}, {"C#", 1}, {"Db", 1}, {"D", 2},
                                                                            {"D#", 3}, {"Eb", 3}, {"E", 4}, {"F", 5},
                                                                            {"F#", 6}, {"Gb", 6}, {"G", 7}, {"G#", 8},
                                                                            {"Ab", 8}, {"A", 9}, {"A#", 10}, {"Bb", 10},
                                                                            {"B", 11}}};
    const auto text = tonic.toStdString();
    for (const auto& [name, pc] : roots) {
        if (name == text) return pc;
    }
    return -1;
}

}  // namespace

std::int64_t TempoInfo::beatTicks() const {
    return std::llround(static_cast<double>(kPpq) * 4.0 / std::max(1, beatUnit));
}
std::int64_t TempoInfo::barTicks() const { return std::max<std::int64_t>(1, beatsPerBar * beatTicks()); }
double TempoInfo::msToTick(double ms) const { return (ms - offsetMs) / (60000.0 / bpm) * kPpq; }
double TempoInfo::tickToMs(double tick) const { return offsetMs + tick / kPpq * (60000.0 / bpm); }

TempoInfo tempoOf(const schema::Document& doc) {
    TempoInfo info;
    // json-boundary: the tempo is a handful of fields, read in one place.
    const auto stored = doc.tempo();
    const QJsonObject t = stored ? stored->get().toJson() : doc.extras.value(u"tempo").toObject();
    const double bpm = t.value(u"bpm").toDouble(120.0);
    info.bpm = std::isfinite(bpm) && bpm > 0 ? bpm : 120.0;
    const double offset = t.value(u"offsetMs").toDouble(0.0);
    info.offsetMs = std::isfinite(offset) ? offset : 0.0;
    const auto sig = t.value(u"timeSignature").toObject();
    info.beatsPerBar = std::max(1, sig.value(u"beatsPerBar").toInt(4));
    info.beatUnit = std::max(1, sig.value(u"beatUnit").toInt(4));
    const auto key = t.value(u"key").toObject();
    info.keyTonic = key.isEmpty() ? -1 : tonicOf(key.value(u"tonic").toString());
    info.keyMinor = key.value(u"mode").toString() == u"minor";
    return info;
}

QString pitchName(int pc) { return QString::fromUtf8(kPitchNames[static_cast<std::size_t>(pitchClass(pc, 12))]); }

QString chordName(int root, std::string_view quality) {
    const auto* q = textOf(quality);
    return pitchName(root) + QString::fromUtf8(q ? q->label : "");
}

QString chordSymbol(int root, std::string_view quality, int inversion) {
    const auto* q = textOf(quality);
    const auto* def = findChordQuality(quality);
    const int r = pitchClass(root, 12);
    QString out = QString::fromLatin1(kSymbolRoots[static_cast<std::size_t>(r)]) + QString::fromUtf8(q ? q->symbol : "");
    if (!def) return out;
    const int inv = std::clamp(inversion, 0, static_cast<int>(def->count) - 1);
    if (inv > 0) {
        out += u'/' + QString::fromLatin1(kSymbolRoots[static_cast<std::size_t>(pitchClass(r + def->iv[static_cast<std::size_t>(inv)], 12))]);
    }
    return out;
}

std::string_view qualityId(const schema::TimelineChord& chord) {
    if (chord.has(schema::TimelineChord::Field::Quality)) {
        const auto idx = static_cast<std::size_t>(chord.quality);
        if (idx < kChordQualities.size()) return kChordQualities[idx].id;
    }
    const auto* q = findChordQuality(chord.extras.value(u"quality").toString().toStdString());
    return q ? q->id : std::string_view{};
}

const std::array<std::string_view, 28>& qualityIds() {
    static constexpr auto ids = [] {
        std::array<std::string_view, 28> out{};
        for (std::size_t i = 0; i < out.size(); ++i) out[i] = kQualityText[i].id;
        return out;
    }();
    return ids;
}

QString qualityLongName(std::string_view quality) {
    const auto* q = textOf(quality);
    return QString::fromUtf8(q ? q->name : "");
}

int qualityToneCount(std::string_view quality) { return toneCount(quality); }

QStringList progressionNumerals(const ProgressionDef& p) {
    QStringList out;
    for (std::size_t i = p.first; i < p.first + p.count; ++i) {
        const auto& step = kProgressionSteps[i];
        const auto* def = findChordQuality(step.quality);
        const auto* text = textOf(step.quality);
        const bool minor = def && def->iv[1] == 3;
        QString base = QString::fromLatin1(kRoman[static_cast<std::size_t>(pitchClass(step.degree, 12))]);
        out.append((minor ? base.toLower() : base) + QString::fromUtf8(text ? text->numeral : ""));
    }
    return out;
}

schema::TimelineChord makeChord(const QString& id, std::int64_t startTick, std::int64_t durationTick, int root,
                                std::string_view quality, int inversion) {
    const auto parsed = schema::fromJsonString_ChordQuality(QString::fromLatin1(quality.data(), static_cast<qsizetype>(quality.size())));
    return schema::TimelineChord{}
        .withId(id)
        .withStartTick(startTick)
        .withDurationTick(durationTick)
        .withRoot(pitchClass(root, 12))
        .withQuality(parsed.value_or(schema::ChordQuality{}))
        .withInversion(std::clamp(inversion, 0, toneCount(quality) - 1));
}

ChordList sortChords(ChordList chords) {
    std::stable_sort(chords.begin(), chords.end(),
                     [](const auto& a, const auto& b) { return a.startTickOr(0) < b.startTickOr(0); });
    return chords;
}

ChordList placeChord(const ChordList& chords, const schema::TimelineChord& c, const MintId& mint) {
    const auto start = c.startTickOr(0);
    const auto end = start + c.durationTickOr(0);
    ChordList out;
    for (const auto& o : chords) {
        if (o.idOr() == c.idOr()) continue;
        const auto oStart = o.startTickOr(0);
        const auto oEnd = oStart + o.durationTickOr(0);
        if (oEnd <= start || oStart >= end) {
            out.push_back(o);
            continue;
        }
        if (oStart < start) out.push_back(o.withDurationTick(start - oStart));
        if (oEnd > end) {
            out.push_back(o.withId(oStart < start ? mint() : o.idOr()).withStartTick(end).withDurationTick(oEnd - end));
        }
    }
    out.push_back(c);
    return sortChords(std::move(out));
}

ChordList clearChordRange(const ChordList& chords, std::int64_t from, std::int64_t to, const MintId& mint) {
    if (to <= from) return sortChords(chords);
    ChordList out;
    for (const auto& c : sortChords(chords)) {
        const auto start = c.startTickOr(0);
        const auto end = start + c.durationTickOr(0);
        if (end <= from || start >= to) {
            out.push_back(c);
            continue;
        }
        if (start < from) out.push_back(c.withDurationTick(from - start));
        if (end > to) out.push_back(c.withId(start < from ? mint() : c.idOr()).withStartTick(to).withDurationTick(end - to));
    }
    return out;
}

namespace {
ChordList progressionChords(const ProgressionDef& p, int key, std::int64_t start, std::int64_t length, const MintId& mint) {
    ChordList out;
    const auto end = start + length;
    std::int64_t at = start;
    for (std::size_t i = 0; at < end && p.count > 0; ++i) {
        const auto& step = kProgressionSteps[p.first + (i % p.count)];
        const auto len = std::min<std::int64_t>(static_cast<std::int64_t>(step.beats) * kPpq, end - at);
        out.push_back(makeChord(mint(), at, len, key + step.degree, step.quality, 0));
        at += len;
    }
    return out;
}

std::int64_t progressionLength(const ProgressionDef& p) {
    std::int64_t sum = 0;
    for (std::size_t i = p.first; i < p.first + p.count; ++i) sum += static_cast<std::int64_t>(kProgressionSteps[i].beats) * kPpq;
    return sum;
}
}  // namespace

ChordList fillProgression(const ChordList& chords, std::size_t index, int key, std::int64_t fromTick, std::int64_t toTick,
                          std::int64_t barTicks, const MintId& mint) {
    if (index >= kProgressions.size() || barTicks <= 0) return chords;
    const auto bar = static_cast<double>(barTicks);
    const auto from = std::max<std::int64_t>(0, static_cast<std::int64_t>(std::floor(static_cast<double>(fromTick) / bar + kEps)) * barTicks);
    const auto to = std::max<std::int64_t>(from + barTicks,
                                           static_cast<std::int64_t>(std::ceil(static_cast<double>(toTick) / bar - kEps)) * barTicks);
    ChordList out = sortChords(chords);
    for (const auto& c : progressionChords(kProgressions[index], key, from, to - from, mint)) out = placeChord(out, c, mint);
    return out;
}

int progressionIndex(const ChordList& chords, int key) {
    if (chords.empty()) return -1;
    const auto sorted = sortChords(chords);
    const auto origin = sorted.front().startTickOr(0);
    for (std::size_t p = 0; p < kProgressions.size(); ++p) {
        int n = 0;
        const auto want = progressionChords(kProgressions[p], key, origin, progressionLength(kProgressions[p]),
                                            [&n] { return QString::number(n++); });
        if (want.size() != sorted.size()) continue;
        bool same = true;
        for (std::size_t i = 0; i < want.size() && same; ++i) {
            same = want[i].startTickOr(0) == sorted[i].startTickOr(0) && want[i].durationTickOr(0) == sorted[i].durationTickOr(0) &&
                   want[i].rootOr(0) == sorted[i].rootOr(0) && qualityId(want[i]) == qualityId(sorted[i]);
        }
        if (same) return static_cast<int>(p);
    }
    return -1;
}

namespace {
struct Guess {
    int root = 0;
    std::string_view quality;
    int inversion = 0;
};

constexpr std::array<std::string_view, 11> kDetectQualities{"maj", "min", "dim", "aug", "sus2", "sus4",
                                                            "dom7", "maj7", "m7", "m7b5", "dim7"};

std::optional<Guess> bestChord(const std::array<double, 12>& weights, int bass) {
    double total = 0;
    double maxW = 0;
    for (double w : weights) {
        total += w;
        maxW = std::max(maxW, w);
    }
    if (total <= 0) return std::nullopt;
    std::optional<Guess> best;
    double bestScore = 0;
    std::size_t bestTones = 0;
    for (int root = 0; root < 12; ++root) {
        for (const auto quality : kDetectQualities) {
            const auto* def = findChordQuality(quality);
            std::set<int> tones;
            for (std::size_t i = 0; i < def->count; ++i) tones.insert((root + def->iv[i]) % 12);
            double on = 0;
            int missing = 0;
            for (int t : tones) {
                on += weights[static_cast<std::size_t>(t)];
                if (weights[static_cast<std::size_t>(t)] <= 0) ++missing;
            }
            const double score = on - 0.5 * (total - on) - 0.3 * maxW * missing;
            bool better = !best;
            if (best) {
                if (score > bestScore + kEps) {
                    better = true;
                } else if (std::abs(score - bestScore) <= kEps) {
                    if (tones.size() != bestTones) {
                        better = tones.size() < bestTones;
                    } else {
                        const bool a = root == bass;
                        const bool b = best->root == bass;
                        better = a != b ? a : root < best->root;
                    }
                }
            }
            if (better) {
                best = Guess{root, quality, 0};
                bestScore = score;
                bestTones = tones.size();
            }
        }
    }
    if (best && bass >= 0) {
        const auto* def = findChordQuality(best->quality);
        for (std::size_t i = 0; i < def->count; ++i) {
            if ((best->root + def->iv[i]) % 12 == bass) {
                best->inversion = static_cast<int>(i);
                break;
            }
        }
    }
    return best;
}
}  // namespace

ChordList detectChordsFromNotes(const std::vector<DetectNote>& notes, const std::vector<DetectWindow>& windows,
                                const MintId& mint) {
    std::vector<std::array<double, 12>> weights(windows.size(), std::array<double, 12>{});
    std::vector<int> bassPitch(windows.size(), std::numeric_limits<int>::max());
    std::vector<double> bassTicks(windows.size(), 0);
    for (const auto& n : notes) {
        const auto end = n.startTick + n.durationTick;
        for (std::size_t wi = 0; wi < windows.size(); ++wi) {
            const auto& w = windows[wi];
            const auto overlap = std::min(end, w.endTick) - std::max(n.startTick, w.startTick);
            if (overlap <= 0) continue;
            weights[wi][static_cast<std::size_t>(pitchClass(n.pitch, 12))] += static_cast<double>(overlap);
            if (n.pitch < bassPitch[wi]) {
                bassPitch[wi] = n.pitch;
                bassTicks[wi] = static_cast<double>(overlap);
            } else if (n.pitch == bassPitch[wi]) {
                bassTicks[wi] += static_cast<double>(overlap);
            }
        }
    }
    ChordList out;
    for (std::size_t wi = 0; wi < windows.size(); ++wi) {
        const auto& w = windows[wi];
        if (bassPitch[wi] == std::numeric_limits<int>::max()) {
            if (!out.empty()) out.back() = out.back().withDurationTick(w.endTick - out.back().startTickOr(0));
            continue;
        }
        const int bass = pitchClass(bassPitch[wi], 12);
        weights[wi][static_cast<std::size_t>(bass)] += bassTicks[wi];
        const auto g = bestChord(weights[wi], bass);
        if (!g) continue;
        if (!out.empty()) {
            const auto& prev = out.back();
            if (prev.rootOr(0) == g->root && qualityId(prev) == g->quality && prev.inversionOr(0) == g->inversion) {
                out.back() = prev.withDurationTick(w.endTick - prev.startTickOr(0));
                continue;
            }
        }
        out.push_back(makeChord(mint(), w.startTick, w.endTick - w.startTick, g->root, g->quality, g->inversion));
    }
    return out;
}

std::array<int, kStepCount> compSteps(const CompEntry& entry) {
    std::array<int, kStepCount> out{};
    for (std::size_t i = 0; i < out.size() && i < entry.comp.size(); ++i) {
        const char ch = entry.comp[i];
        out[i] = ch >= 'a' ? ch - 'a' + 10 : ch - '0';
    }
    return out;
}

int compLibraryIndex(const std::array<int, kStepCount>& comp, unsigned ties, unsigned accents, double rate) {
    for (std::size_t i = 0; i < kCompLibrary.size(); ++i) {
        const auto& e = kCompLibrary[i];
        if (e.ties == ties && e.accents == accents && std::abs(e.rate - rate) < kEps && compSteps(e) == comp) {
            return static_cast<int>(i);
        }
    }
    return -1;
}

}  // namespace nt::midi::chords
