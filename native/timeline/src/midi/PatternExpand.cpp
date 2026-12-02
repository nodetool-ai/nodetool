#include "midi/PatternExpand.h"
#include "model/StepPatternValidation.h"

#include "audio/automation/AutomationCurves.h"

#include <QCollator>
#include <QLocale>
#include <QHash>
#include <QRegularExpression>
#include <QSet>

#include <algorithm>
#include <charconv>
#include <cmath>
#include <limits>
#include <numeric>
#include <stdexcept>
#include <unordered_map>

namespace nt::midi {
namespace {

// Exact JavaScript `Math.round` semantics (ties toward +infinity, never -0).
double jsRound(double x) noexcept {
    if (!std::isfinite(x)) return x;
    const double f = std::floor(x);
    const double r = (x - f >= 0.5) ? (f + 1.0) : f;
    return r == 0.0 ? 0.0 : r;
}

std::int64_t jsRoundInt64(double x) noexcept {
    // Keep tick arithmetic inside the JavaScript safe-integer domain.
    if (!std::isfinite(x)) return 0;
    return static_cast<std::int64_t>(std::clamp(jsRound(x), -9007199254740991.0, 9007199254740991.0));
}

int clampInt(double v, int lo, int hi) noexcept {
    if (!std::isfinite(v)) return lo;
    const double r = jsRound(v);
    if (r <= static_cast<double>(lo)) return lo;
    if (r >= static_cast<double>(hi)) return hi;
    return static_cast<int>(r);
}

int floorMod(int a, int m) noexcept {
    return ((a % m) + m) % m;
}

double msPerQuarter(double bpm) noexcept {
    return 60000.0 / bpm;
}

double ticksToMs(double ticks, double bpm) noexcept {
    return (ticks / static_cast<double>(kMidiPpq)) * msPerQuarter(bpm);
}

double msToTicks(double ms, double bpm) noexcept {
    return (ms / msPerQuarter(bpm)) * static_cast<double>(kMidiPpq);
}

// ── Step rate table (SQ6) ───────────────────────────────────────────────────

struct RateEntry {
    std::string_view name;
    int ticks;
};

constexpr std::array<RateEntry, 22> kRateTable{{
    {"4", 15360},  {"2", 7680},  {"1", 3840},   {"1/2", 1920}, {"1/4", 960},  {"1/8", 480},
    {"1/16", 240}, {"1/32", 120}, {"1/64", 60}, {"1T", 2560},  {"2T", 1280},  {"4T", 640},
    {"8T", 320},   {"16T", 160}, {"32T", 80},   {"1D", 5760},  {"2D", 2880},  {"4D", 1440},
    {"8D", 720},   {"16D", 360}, {"32D", 180},  {"64D", 90},
}};

int stepRateTicksOrDefault(const QString& rate, int fallback = 240) noexcept {
    const auto utf8 = rate.toUtf8();
    const auto ticks = stepRateTicks(std::string_view(utf8.constData(), static_cast<std::size_t>(utf8.size())));
    return ticks.value_or(fallback);
}

constexpr std::uint32_t kPlayOrderSaltShuffle = 0x51a7f1e1u;
constexpr std::uint32_t kPlayOrderSaltRandom = 0x72616e64u;
constexpr std::uint32_t kPlayOrderSaltWander = 0x77616e64u;

std::vector<int> wanderCycle(int n, std::uint32_t wSeed, std::uint32_t rowKey, std::uint32_t cycle, int startPos,
                             bool startAtZero) {
    std::vector<int> out;
    out.reserve(static_cast<std::size_t>(n));
    int pos = startPos;
    if (startAtZero) {
        out.push_back(pos);
        for (int i = 1; i < n; ++i) {
            const int dir = stepHash(wSeed, rowKey, static_cast<std::uint32_t>(i), cycle) < 0.5 ? -1 : 1;
            pos = (pos + dir + n) % n;
            out.push_back(pos);
        }
    } else {
        for (int i = 0; i < n; ++i) {
            const int dir = stepHash(wSeed, rowKey, static_cast<std::uint32_t>(i), cycle) < 0.5 ? -1 : 1;
            pos = (pos + dir + n) % n;
            out.push_back(pos);
        }
    }
    return out;
}

// ── Harmony tables (mirrors packages/timeline/src/harmony/{scales,chords}.ts)

struct ScaleDef {
    std::string_view id;
    std::array<int, 8> iv;
    std::size_t count;
};

constexpr std::array<ScaleDef, 19> kScales{{
    {"major", {0, 2, 4, 5, 7, 9, 11, 0}, 7},
    {"minor", {0, 2, 3, 5, 7, 8, 10, 0}, 7},
    {"dorian", {0, 2, 3, 5, 7, 9, 10, 0}, 7},
    {"mixolydian", {0, 2, 4, 5, 7, 9, 10, 0}, 7},
    {"phrygian", {0, 1, 3, 5, 7, 8, 10, 0}, 7},
    {"lydian", {0, 2, 4, 6, 7, 9, 11, 0}, 7},
    {"locrian", {0, 1, 3, 5, 6, 8, 10, 0}, 7},
    {"harmMinor", {0, 2, 3, 5, 7, 8, 11, 0}, 7},
    {"melMinor", {0, 2, 3, 5, 7, 9, 11, 0}, 7},
    {"phrygDom", {0, 1, 4, 5, 7, 8, 10, 0}, 7},
    {"lydDom", {0, 2, 4, 6, 7, 9, 10, 0}, 7},
    {"locrian2", {0, 2, 3, 5, 6, 8, 10, 0}, 7},
    {"altered", {0, 1, 3, 4, 6, 8, 10, 0}, 7},
    {"wholeTone", {0, 2, 4, 6, 8, 10, 0, 0}, 6},
    {"dimHW", {0, 1, 3, 4, 6, 7, 9, 10}, 8},
    {"dimWH", {0, 2, 3, 5, 6, 8, 9, 11}, 8},
    {"majPent", {0, 2, 4, 7, 9, 0, 0, 0}, 5},
    {"minPent", {0, 3, 5, 7, 10, 0, 0, 0}, 5},
    {"blues", {0, 3, 5, 6, 7, 10, 0, 0}, 6},
}};

// Chord scales CHORDS picks from, in exact TS tie-break order (first 16 entries of kScales).
constexpr std::size_t kChordCandidateCount = 16;

const ScaleDef* findScale(std::string_view id) noexcept {
    for (const auto& s : kScales) {
        if (s.id == id) return &s;
    }
    return nullptr;
}

struct ChordQualityDef {
    std::string_view id;
    std::array<int, 6> iv;
    std::size_t count;
};

constexpr std::array<ChordQualityDef, 28> kChordQualities{{
    {"maj", {0, 4, 7, 0, 0, 0}, 3},
    {"min", {0, 3, 7, 0, 0, 0}, 3},
    {"dim", {0, 3, 6, 0, 0, 0}, 3},
    {"aug", {0, 4, 8, 0, 0, 0}, 3},
    {"sus2", {0, 2, 7, 0, 0, 0}, 3},
    {"sus4", {0, 5, 7, 0, 0, 0}, 3},
    {"five", {0, 7, 12, 0, 0, 0}, 3},
    {"six", {0, 4, 7, 9, 0, 0}, 4},
    {"m6", {0, 3, 7, 9, 0, 0}, 4},
    {"dom7", {0, 4, 7, 10, 0, 0}, 4},
    {"maj7", {0, 4, 7, 11, 0, 0}, 4},
    {"m7", {0, 3, 7, 10, 0, 0}, 4},
    {"mMaj7", {0, 3, 7, 11, 0, 0}, 4},
    {"m7b5", {0, 3, 6, 10, 0, 0}, 4},
    {"dim7", {0, 3, 6, 9, 0, 0}, 4},
    {"aug7", {0, 4, 8, 10, 0, 0}, 4},
    {"sus7", {0, 5, 7, 10, 0, 0}, 4},
    {"add9", {0, 4, 7, 14, 0, 0}, 4},
    {"madd9", {0, 3, 7, 14, 0, 0}, 4},
    {"dom9", {0, 4, 7, 10, 14, 0}, 5},
    {"maj9", {0, 4, 7, 11, 14, 0}, 5},
    {"m9", {0, 3, 7, 10, 14, 0}, 5},
    {"dom7b9", {0, 4, 7, 10, 13, 0}, 5},
    {"dom7s9", {0, 4, 7, 10, 15, 0}, 5},
    {"m11", {0, 3, 7, 10, 14, 17}, 6},
    {"dom11", {0, 4, 7, 10, 14, 17}, 6},
    {"maj13", {0, 4, 7, 11, 14, 21}, 6},
    {"dom13", {0, 4, 7, 10, 14, 21}, 6},
}};

const ChordQualityDef* findChordQuality(std::string_view id) noexcept {
    for (const auto& q : kChordQualities) {
        if (q.id == id) return &q;
    }
    return nullptr;
}

int popcount12(int m) noexcept {
    int n = 0;
    for (int b = m & 0xfff; b != 0; b &= b - 1) ++n;
    return n;
}

int scaleMask(int root, std::string_view scaleId) noexcept {
    const auto* def = findScale(scaleId);
    if (!def) def = &kScales[0];
    int m = 0;
    for (std::size_t i = 0; i < def->count; ++i) {
        m |= (1 << floorMod(root + def->iv[i], 12));
    }
    return m;
}

int chordMask(int root, const ChordQualityDef& q) noexcept {
    int m = 0;
    for (std::size_t i = 0; i < q.count; ++i) {
        m |= (1 << floorMod(root + q.iv[i], 12));
    }
    return m;
}

const ScaleDef& chordScale(int root, const ChordQualityDef& q, int keyMask) noexcept {
    const int t = chordMask(root, q);
    const int above = (((t << 1) | (t >> 11)) & 0xfff) & ~t;
    const ScaleDef* best = &kScales[0];
    int bestScore = std::numeric_limits<int>::min();
    for (std::size_t i = 0; i < kChordCandidateCount; ++i) {
        const auto& cand = kScales[i];
        const int s = scaleMask(root, cand.id);
        const int score = popcount12(s & t) * 100 + 4 * (popcount12(s & keyMask) - popcount12(s & ~keyMask)) -
                          3 * popcount12(s & above);
        if (score > bestScore) {
            best = &cand;
            bestScore = score;
        }
    }
    return *best;
}

std::array<int, 12> scaleRemap(int mask, int prefer = 0) noexcept {
    auto has = [](int pc, int m) noexcept -> bool { return ((m >> floorMod(pc, 12)) & 1) == 1; };
    std::array<int, 12> table{};
    for (int pc = 0; pc < 12; ++pc) {
        if (has(pc, mask)) {
            table[static_cast<std::size_t>(pc)] = 0;
            continue;
        }
        int offset = 0;
        for (int d = 1; d < 12; ++d) {
            const bool down = has(pc - d, mask);
            const bool up = has(pc + d, mask);
            if (down && up) {
                offset = (has(pc + d, prefer) && !has(pc - d, prefer)) ? d : -d;
                break;
            }
            if (down) {
                offset = -d;
                break;
            }
            if (up) {
                offset = d;
                break;
            }
        }
        table[static_cast<std::size_t>(pc)] = offset;
    }
    return table;
}

int remapNote(const std::array<int, 12>& table, int note) noexcept {
    return std::clamp(note + table[static_cast<std::size_t>(floorMod(note, 12))], 0, 127);
}

int degreeSemitones(std::string_view degree, int root, const ChordQualityDef& q, int keyMask) noexcept {
    std::array<int, 6> mods{};
    for (std::size_t i = 0; i < q.count; ++i) {
        mods[i] = floorMod(q.iv[i], 12);
    }
    const auto& sc = chordScale(root, q, keyMask);
    auto findIn = [&](std::initializer_list<int> cands) -> std::optional<int> {
        for (int c : cands) {
            for (std::size_t i = 0; i < q.count; ++i) {
                if (mods[i] == c) return c;
            }
        }
        return std::nullopt;
    };
    auto scaleAt = [&](std::size_t idx, int fallback) noexcept -> int {
        return idx < sc.count ? sc.iv[idx] : fallback;
    };
    if (degree == "root") return 0;
    if (degree == "2nd") return findIn({2, 1}).value_or(scaleAt(1, 2));
    if (degree == "3rd") return findIn({4, 3}).value_or(scaleAt(2, 4));
    if (degree == "4th") return findIn({5, 6}).value_or(scaleAt(3, 5));
    if (degree == "5th") return findIn({7, 6, 8}).value_or(scaleAt(4, 7));
    if (degree == "6th") return findIn({9, 8}).value_or(scaleAt(5, 9));
    if (degree == "7th") {
        if (q.id == "dim7") return 9;
        return findIn({10, 11}).value_or(scaleAt(6, 10));
    }
    return 0;
}

// ── GM drum lanes & aliases (mirrors stepEditor.ts + stepPattern.ts) ────────

struct GmDrumLane {
    int pitch;
    const char* name;
};

constexpr std::array<GmDrumLane, 16> kGmDrumLanes{{
    {36, "Kick"},         {38, "Snare"},         {40, "Snare 2"},     {37, "Side Stick"},
    {39, "Clap"},         {42, "Closed Hi-Hat"}, {44, "Pedal Hi-Hat"}, {46, "Open Hi-Hat"},
    {41, "Low Tom"},      {45, "Mid Tom"},       {48, "High Tom"},    {49, "Crash"},
    {51, "Ride"},         {53, "Ride Bell"},     {54, "Tambourine"},  {56, "Cowbell"},
}};

struct DrumAlias {
    const char* key;
    int pitch;
};

constexpr std::array<DrumAlias, 29> kDrumAliases{{
    {"kick", 36},          {"bd", 36},            {"bass drum", 36}, {"snare", 38},
    {"sd", 38},            {"snare 2", 40},       {"side stick", 37}, {"rim", 37},
    {"rimshot", 37},       {"clap", 39},          {"cp", 39},        {"closed hi-hat", 42},
    {"closed hat", 42},    {"hi-hat", 42},        {"hihat", 42},     {"hat", 42},
    {"ch", 42},            {"hh", 42},            {"pedal hi-hat", 44}, {"pedal hat", 44},
    {"open hi-hat", 46},   {"open hat", 46},      {"oh", 46},        {"low tom", 41},
    {"mid tom", 45},       {"high tom", 48},      {"crash", 49},     {"ride", 51},
    {"ride bell", 53},
}};

std::optional<int> findDrumAlias(const QString& lower) {
    for (const auto& a : kDrumAliases) {
        if (lower == QLatin1String(a.key)) return a.pitch;
    }
    if (lower == u"tambourine" || lower == u"tamb") return 54;
    if (lower == u"cowbell" || lower == u"cb") return 56;
    return std::nullopt;
}

const char* gmLaneNameForPitch(int pitch) noexcept {
    for (const auto& l : kGmDrumLanes) {
        if (l.pitch == pitch) return l.name;
    }
    return nullptr;
}

std::optional<int> tonicToPc(const QString& tonic) {
    static const QHash<QString, int> kMap{
        {QStringLiteral("C"), 0},   {QStringLiteral("C#"), 1}, {QStringLiteral("Db"), 1},
        {QStringLiteral("D"), 2},   {QStringLiteral("D#"), 3}, {QStringLiteral("Eb"), 3},
        {QStringLiteral("E"), 4},   {QStringLiteral("F"), 5},  {QStringLiteral("F#"), 6},
        {QStringLiteral("Gb"), 6},  {QStringLiteral("G"), 7},  {QStringLiteral("G#"), 8},
        {QStringLiteral("Ab"), 8},  {QStringLiteral("A"), 9},  {QStringLiteral("A#"), 10},
        {QStringLiteral("Bb"), 10}, {QStringLiteral("B"), 11},
    };
    const auto it = kMap.constFind(tonic);
    return it == kMap.constEnd() ? std::nullopt : std::optional<int>(it.value());
}

// ── Expansion internals ─────────────────────────────────────────────────────

bool conditionPasses(const QJsonObject& cond, std::int64_t cycle, std::int64_t lastCycle) {
    if (cond.isEmpty()) return true;
    const auto type = cond.value(u"type").toString();
    if (type.isEmpty() || type == u"always") return true;
    if (type == u"first") return cycle == 0;
    if (type == u"last") return cycle == lastCycle;
    if (type == u"recurrence") {
        const int cycles = std::max(1, cond.value(u"cycles").toInt(2));
        const int iteration = cond.value(u"iteration").toInt(1);
        return (cycle % cycles) == (iteration - 1);
    }
    return true;
}

struct Segment {
    int segIdx = 0;
    std::int64_t segStart = 0;
    std::int64_t segEnd = 0;
    std::int64_t segLen = 0;
    std::int64_t phase = 0;
};

std::vector<Segment> buildSegments(double clipLengthTicks, std::optional<double> loopLengthTicks,
                                   double patternPhaseTicks) {
    const std::int64_t total = std::max<std::int64_t>(0, jsRoundInt64(clipLengthTicks));
    if (total <= 0) return {};
    const std::int64_t phase = std::max<std::int64_t>(0, jsRoundInt64(patternPhaseTicks));
    const bool hasLoop = loopLengthTicks.has_value() && std::isfinite(*loopLengthTicks) && *loopLengthTicks > 0.0 &&
                         *loopLengthTicks < static_cast<double>(total);
    if (!hasLoop) {
        return {Segment{0, 0, total, total, phase}};
    }
    const std::int64_t loopLen = std::max<std::int64_t>(1, jsRoundInt64(*loopLengthTicks));
    std::vector<Segment> out;
    for (int r = 0; static_cast<std::int64_t>(r) * loopLen < total; ++r) {
        const std::int64_t segStart = static_cast<std::int64_t>(r) * loopLen;
        const std::int64_t segEnd = segStart + std::min(loopLen, total - segStart);
        out.push_back(Segment{r, segStart, segEnd, segEnd - segStart, r == 0 ? phase : 0});
    }
    return out;
}

std::pair<int, int> controllerValueRange(const QString& kind) noexcept {
    if (kind == u"pitchBend") return {-8192, 8191};
    return {0, 127};
}

std::uint32_t readSeed(const QJsonValue& val, std::uint32_t fallback = 1u) noexcept {
    if (!val.isDouble()) return fallback;
    const double d = val.toDouble();
    if (!std::isfinite(d)) return fallback;
    const double modular = std::fmod(std::trunc(d), 4294967296.0);
    return static_cast<std::uint32_t>(modular < 0 ? modular + 4294967296.0 : modular);
}

int kitPadPitchRaw(int pad, const QJsonObject& instrument) {
    const auto type = instrument.value(u"type").toString();
    if (type == u"drum") {
        return clampInt(instrument.value(u"baseNote").toDouble(36) + static_cast<double>(pad), 0, 127);
    }
    if (type == u"sampler") {
        const auto zones = instrument.value(u"zones").toArray();
        if (pad >= 0 && pad < zones.size()) {
            return std::clamp(zones.at(pad).toObject().value(u"rootNote").toInt(60), 0, 127);
        }
    }
    return clampInt(36.0 + static_cast<double>(pad), 0, 127);
}

// ── CE6 region params for playback (mirrors regionParams.ts + edit.ts) ──────

std::optional<double> quantizeDivisionTicks(const QString& grid) noexcept {
    if (grid == u"1/4") return static_cast<double>(kMidiPpq);
    if (grid == u"1/8") return static_cast<double>(kMidiPpq) / 2.0;
    if (grid == u"1/16") return static_cast<double>(kMidiPpq) / 4.0;
    if (grid == u"1/32") return static_cast<double>(kMidiPpq) / 8.0;
    if (grid == u"1/8T") return (static_cast<double>(kMidiPpq) / 2.0) * (2.0 / 3.0);
    if (grid == u"1/16T") return (static_cast<double>(kMidiPpq) / 4.0) * (2.0 / 3.0);
    return std::nullopt;
}

}  // namespace

// ── Step rates ──────────────────────────────────────────────────────────────

std::optional<int> stepRateTicks(std::string_view rate) noexcept {
    for (const auto& e : kRateTable) {
        if (e.name == rate) return e.ticks;
    }
    return std::nullopt;
}

bool isValidStepRate(std::string_view rate) noexcept {
    return stepRateTicks(rate).has_value();
}

std::string_view nudgeStepRate(std::string_view rate, int delta) noexcept {
    int idx = -1;
    for (std::size_t i = 0; i < kStepRatesByTicks.size(); ++i) {
        if (kStepRatesByTicks[i] == rate) {
            idx = static_cast<int>(i);
            break;
        }
    }
    if (idx < 0) return rate;
    const int next = std::clamp(idx + delta, 0, static_cast<int>(kStepRatesByTicks.size()) - 1);
    return kStepRatesByTicks[static_cast<std::size_t>(next)];
}

// ── Deterministic hashing ───────────────────────────────────────────────────

std::uint32_t fnv1a32Bytes(std::span<const std::uint8_t> bytes) noexcept {
    std::uint32_t h = 0x811c9dc5u;
    for (std::uint8_t b : bytes) {
        h ^= static_cast<std::uint32_t>(b);
        h *= 0x01000193u;
    }
    return h;
}

std::uint32_t rowKeyHash(std::string_view rowId) noexcept {
    return fnv1a32Bytes(
        std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t*>(rowId.data()), rowId.size()));
}

std::uint32_t fnv1a32Uints(std::uint32_t a, std::uint32_t b, std::uint32_t c, std::uint32_t d) noexcept {
    const std::array<std::uint32_t, 4> u{a, b, c, d};
    std::uint32_t h = 0x811c9dc5u;
    for (std::uint32_t v : u) {
        h ^= (v & 0xffu);
        h *= 0x01000193u;
        h ^= ((v >> 8) & 0xffu);
        h *= 0x01000193u;
        h ^= ((v >> 16) & 0xffu);
        h *= 0x01000193u;
        h ^= ((v >> 24) & 0xffu);
        h *= 0x01000193u;
    }
    return h;
}

double mulberry32(std::uint32_t state) noexcept {
    std::uint32_t t = state + 0x6d2b79f5u;
    t = (t ^ (t >> 15)) * (t | 1u);
    t ^= t + ((t ^ (t >> 7)) * (t | 61u));
    return static_cast<double>(t ^ (t >> 14)) / 4294967296.0;
}

double stepHash(std::uint32_t seed, std::uint32_t rowKey, std::uint32_t step, std::uint32_t cycle) noexcept {
    return mulberry32(fnv1a32Uints(seed, rowKey, step, cycle));
}

double stepHash(std::uint32_t seed, std::string_view rowId, std::uint32_t step, std::uint32_t cycle) noexcept {
    return stepHash(seed, rowKeyHash(rowId), step, cycle);
}

// ── Playback order & scheduling ─────────────────────────────────────────────

std::vector<int> playOrder(int n, std::string_view mode, std::uint32_t seed, std::int64_t cycle, std::uint32_t rowKey,
                           std::optional<int> prevPos) {
    if (n <= 0) return {};
    if (n == 1) return {0};
    if (mode == "forward") {
        std::vector<int> out(static_cast<std::size_t>(n));
        std::iota(out.begin(), out.end(), 0);
        return out;
    }
    if (mode == "backward") {
        std::vector<int> out(static_cast<std::size_t>(n));
        for (int i = 0; i < n; ++i) out[static_cast<std::size_t>(i)] = n - 1 - i;
        return out;
    }
    if (mode == "pingPong") {
        std::vector<int> out;
        out.reserve(static_cast<std::size_t>(n) * 2);
        for (int i = 0; i < n; ++i) out.push_back(i);
        for (int i = n - 1; i >= 0; --i) out.push_back(i);
        return out;
    }
    if (mode == "pendulum") {
        std::vector<int> out;
        out.reserve(static_cast<std::size_t>(n * 2 - 2));
        for (int i = 0; i < n; ++i) out.push_back(i);
        for (int i = n - 2; i >= 1; --i) out.push_back(i);
        return out;
    }
    if (mode == "shuffle") {
        const std::uint32_t sSeed = seed ^ kPlayOrderSaltShuffle;
        std::vector<int> arr(static_cast<std::size_t>(n));
        std::iota(arr.begin(), arr.end(), 0);
        for (int i = n - 1; i > 0; --i) {
            const int j = static_cast<int>(
                std::floor(stepHash(sSeed, rowKey, static_cast<std::uint32_t>(i), cycle) * static_cast<double>(i + 1)));
            std::swap(arr[static_cast<std::size_t>(i)], arr[static_cast<std::size_t>(j)]);
        }
        return arr;
    }
    if (mode == "random") {
        const std::uint32_t rSeed = seed ^ kPlayOrderSaltRandom;
        std::vector<int> out;
        out.reserve(static_cast<std::size_t>(n));
        for (int i = 0; i < n; ++i) {
            out.push_back(static_cast<int>(
                std::floor(stepHash(rSeed, rowKey, static_cast<std::uint32_t>(i), cycle) * static_cast<double>(n))));
        }
        return out;
    }
    if (mode == "wander") {
        const std::uint32_t wSeed = seed ^ kPlayOrderSaltWander;
        if (cycle <= 0) return wanderCycle(n, wSeed, rowKey, 0u, 0, true);
        if (prevPos.has_value()) {
            return wanderCycle(n, wSeed, rowKey, cycle, floorMod(*prevPos, n), false);
        }
        if (cycle > 16384) throw std::length_error("Wander replay exceeds the work budget. Supply wanderPos.");
        int pos = 0;
        for (std::int64_t c = 0; c < cycle; ++c) {
            const auto ord = wanderCycle(n, wSeed, rowKey, c, pos, c == 0);
            pos = ord.back();
        }
        return wanderCycle(n, wSeed, rowKey, cycle, pos, false);
    }
    // Unknown mode falls back to forward.
    std::vector<int> out(static_cast<std::size_t>(n));
    std::iota(out.begin(), out.end(), 0);
    return out;
}

std::vector<int> playOrder(int n, std::string_view mode, std::uint32_t seed, std::int64_t cycle,
                           std::string_view rowId, std::optional<int> prevPos) {
    return playOrder(n, mode, seed, cycle, rowKeyHash(rowId), prevPos);
}

// ── Swing & repeats ─────────────────────────────────────────────────────────

std::int64_t swingDelay(std::int64_t tick, std::string_view division, double swing) noexcept {
    if (swing <= 0) return 0;
    const auto divOpt = stepRateTicks(division);
    if (!divOpt) return 0;
    const std::int64_t divTicks = *divOpt;
    if (tick < 0 || tick % divTicks != 0) return 0;
    const std::int64_t slot = tick / divTicks;
    if (slot % 2 != 1) return 0;
    return jsRoundInt64((static_cast<double>(divTicks) * static_cast<double>(swing)) / 200.0);
}

std::vector<std::int64_t> repeatPositions(std::int64_t totalTicks, int repeat, double distribution) {
    const int n = std::max(1, repeat);
    if (n == 1) return {0};
    const double exponent = std::pow(2.0, -static_cast<double>(distribution) / 100.0);
    std::vector<std::int64_t> out;
    out.reserve(static_cast<std::size_t>(n));
    for (int k = 0; k < n; ++k) {
        out.push_back(jsRoundInt64(static_cast<double>(totalTicks) *
                                   std::pow(static_cast<double>(k) / static_cast<double>(n), exponent)));
    }
    return out;
}

std::vector<int> repeatVelocities(int velocity, int repeat, double velocityRamp, double velocityCurve) {
    const int n = std::max(1, repeat);
    if (n == 1) return {clampInt(velocity, 1, 127)};
    const double curveExp = std::pow(2.0, static_cast<double>(velocityCurve) / 50.0);
    std::vector<int> out;
    out.reserve(static_cast<std::size_t>(n));
    for (int k = 0; k < n; ++k) {
        const double x = static_cast<double>(k) / static_cast<double>(n - 1);
        const double scaled =
            static_cast<double>(velocity) * (1.0 + (static_cast<double>(velocityRamp) / 100.0) * std::pow(x, curveExp));
        out.push_back(clampInt(scaled, 1, 127));
    }
    return out;
}

// ── Pitch resolution ────────────────────────────────────────────────────────

StepKey resolveStepKey(const QJsonValue& keyValue) {
    if (!keyValue.isObject()) return StepKey{0, "major"};
    const auto obj = keyValue.toObject();
    const auto mode = obj.value(u"mode").toString(QStringLiteral("major")).toStdString();
    const auto tonicVal = obj.value(u"tonic");
    if (tonicVal.isDouble()) {
        return StepKey{floorMod(static_cast<int>(std::fmod(jsRound(tonicVal.toDouble()), 12.0)), 12), mode};
    }
    if (tonicVal.isString()) {
        return StepKey{tonicToPc(tonicVal.toString()).value_or(0), mode};
    }
    return StepKey{0, mode};
}

int shortestTonicDelta(int fromTonic, int toTonic) noexcept {
    int d = floorMod(toTonic - fromTonic, 12);
    if (d > 6) d -= 12;
    return d;
}

QStringList validateStepPattern(const QJsonObject& pattern) {
    return validateStoredStepPattern(pattern);
}

QString stepNoteName(int pitch) {
    static constexpr std::array<const char*, 12> kNames{
        "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"};
    const int p = std::clamp(pitch, 0, 127);
    const int oct = static_cast<int>(std::floor(static_cast<double>(p) / 12.0)) - 2;
    return QString::fromLatin1(kNames[static_cast<std::size_t>(p % 12)]) + QString::number(oct);
}

std::optional<int> parseStepNoteName(const QString& name) {
    static const QRegularExpression re(QStringLiteral("^([A-Ga-g])([#b]?)(-?\\d)$"));
    const auto m = re.match(name.trimmed());
    if (!m.hasMatch()) return std::nullopt;
    const QChar letter = m.captured(1).toUpper().at(0);
    int base = 0;
    switch (letter.toLatin1()) {
        case 'C': base = 0; break;
        case 'D': base = 2; break;
        case 'E': base = 4; break;
        case 'F': base = 5; break;
        case 'G': base = 7; break;
        case 'A': base = 9; break;
        case 'B': base = 11; break;
        default: return std::nullopt;
    }
    const QString accStr = m.captured(2);
    const int acc = (accStr == u"#") ? 1 : (accStr == u"b" ? -1 : 0);
    const int oct = m.captured(3).toInt();
    const int pitch = (oct + 2) * 12 + base + acc;
    return (pitch >= 0 && pitch <= 127) ? std::optional<int>(pitch) : std::nullopt;
}

std::vector<ParsedPatternLine> parsePatternTextLines(const QString& text, QString* error) {
    if (error) error->clear();
    static const QRegularExpression lineSplit(QStringLiteral("\\r?\\n"));
    static const QRegularExpression wsOrPipe(QStringLiteral("[\\s|]+"));
    const QStringList lines = text.split(lineSplit);
    std::vector<ParsedPatternLine> parsed;
    for (const QString& raw : lines) {
        const QString trimmed = raw.trimmed();
        if (trimmed.isEmpty() || trimmed.startsWith(u'#')) continue;
        const qsizetype colon = trimmed.lastIndexOf(u':');
        if (colon <= 0) {
            if (error) {
                *error = QStringLiteral("Invalid pattern text line \"%1\". Expected \"<row name> [| rate]: <steps>\".")
                             .arg(trimmed);
            }
            return {};
        }
        const QString header = trimmed.left(colon).trimmed();
        const QString stepsPart = trimmed.mid(colon + 1);
        QString name = header;
        std::optional<QString> stepRate;
        const qsizetype pipe = header.lastIndexOf(u'|');
        if (pipe > 0) {
            name = header.left(pipe).trimmed();
            const QString rateText = header.mid(pipe + 1).trimmed();
            if (!isValidStepRate(rateText.toStdString())) {
                if (error) *error = QStringLiteral("Invalid step rate \"%1\" on row \"%2\".").arg(rateText, name);
                return {};
            }
            stepRate = rateText;
        }
        QString compactChars = stepsPart;
        compactChars.remove(wsOrPipe);
        if (compactChars.isEmpty()) {
            if (error) *error = QStringLiteral("Row \"%1\" has no step characters after \":\".").arg(name);
            return {};
        }
        if (compactChars.size() > kStepPatternMaxSteps) {
            if (error) {
                *error = QStringLiteral("Row \"%1\" has %2 steps; maximum is %3.")
                             .arg(name)
                             .arg(compactChars.size())
                             .arg(kStepPatternMaxSteps);
            }
            return {};
        }
        QJsonArray steps;
        for (qsizetype i = 0; i < compactChars.size(); ++i) {
            const QChar ch = compactChars.at(i);
            if (ch == u'x') steps.append(QJsonObject{{QStringLiteral("on"), true}});
            else if (ch == u'X') steps.append(QJsonObject{{QStringLiteral("on"), true}, {QStringLiteral("velocity"), 127}});
            else if (ch == u'o') steps.append(QJsonObject{{QStringLiteral("on"), true}, {QStringLiteral("velocity"), 50}});
            else if (ch == u'.') steps.append(QJsonObject{});
            else if (ch == u'-') steps.append(QJsonObject{{QStringLiteral("tie"), true}});
            else if (ch == u'_') steps.append(QJsonObject{{QStringLiteral("skip"), true}});
            else {
                if (error) {
                    *error = QStringLiteral(
                                 "Invalid pattern step character \"%1\". Valid characters: x (on), X (vel 127), o "
                                 "(vel 50), . (off), - (tie), _ (skip).")
                                 .arg(ch);
                }
                return {};
            }
        }
        parsed.push_back(ParsedPatternLine{name, stepRate, steps});
    }
    return parsed;
}

std::optional<std::vector<int>> parseStepSelection(const QJsonValue& spec, int maxSteps, QString* error) {
    if (error) error->clear();
    QSet<int> out;
    auto add1Based = [&](double d) -> bool {
        if (!std::isfinite(d) || std::floor(d) != d || d < 1.0 || d > static_cast<double>(maxSteps)) {
            if (error) *error = QStringLiteral("Step %1 is out of range. Valid steps are 1..%2.").arg(d).arg(maxSteps);
            return false;
        }
        out.insert(static_cast<int>(d) - 1);
        return true;
    };
    if (spec.isArray()) {
        for (const auto& item : spec.toArray()) {
            if (!item.isDouble() || !add1Based(item.toDouble())) return std::nullopt;
        }
    } else if (spec.isString()) {
        const QString trimmed = spec.toString().trimmed();
        if (trimmed.isEmpty()) {
            if (error) *error = QStringLiteral("Empty step list. Valid steps are 1..%1.").arg(maxSteps);
            return std::nullopt;
        }
        static const QRegularExpression rangeRe(QStringLiteral("^(\\d+)\\s*-\\s*(\\d+)$"));
        static const QRegularExpression numRe(QStringLiteral("^\\d+$"));
        for (const QString& part : trimmed.split(u',')) {
            const QString token = part.trimmed();
            if (token.isEmpty()) continue;
            if (const auto m = rangeRe.match(token); m.hasMatch()) {
                const int a = m.captured(1).toInt();
                const int b = m.captured(2).toInt();
                if (a > b) {
                    if (error) *error = QStringLiteral("Invalid step range \"%1\": start must be <= end.").arg(token);
                    return std::nullopt;
                }
                for (int k = a; k <= b; ++k) {
                    if (!add1Based(static_cast<double>(k))) return std::nullopt;
                }
            } else if (numRe.match(token).hasMatch()) {
                if (!add1Based(static_cast<double>(token.toInt()))) return std::nullopt;
            } else {
                if (error) {
                    *error = QStringLiteral("Invalid step selector \"%1\". Use 1-based numbers or ranges like \"1-4,9\".")
                                 .arg(token);
                }
                return std::nullopt;
            }
        }
    } else {
        if (error) *error = QStringLiteral("Invalid step selector. Use 1-based numbers or ranges like \"1-4,9\".");
        return std::nullopt;
    }
    std::vector<int> sorted(out.begin(), out.end());
    std::sort(sorted.begin(), sorted.end());
    return sorted;
}

// ── Row and pattern transforms (SQ35, SQ53; TS stepPattern.ts) ─────────────

double jsToFixed(double value, int digits) {
    if (!std::isfinite(value) || digits < 0 || digits > 20 || std::fabs(value) >= 1e21) return value;
    // The exact decimal expansion of a double in this range ends well before 1100 digits.
    std::array<char, 1400> buf{};
    const auto res = std::to_chars(buf.data(), buf.data() + buf.size(), std::fabs(value), std::chars_format::fixed, 1100);
    if (res.ec != std::errc{}) return value;
    std::string text(buf.data(), res.ptr);
    const auto dot = text.find('.');
    std::string whole = text.substr(0, dot);
    std::string frac = dot == std::string::npos ? std::string{} : text.substr(dot + 1);
    frac.resize(std::max<std::size_t>(frac.size(), static_cast<std::size_t>(digits) + 1), '0');
    // Ties go up: JS picks the larger n when two are equally close.
    const bool roundUp = frac[static_cast<std::size_t>(digits)] >= '5';
    std::string kept = whole + frac.substr(0, static_cast<std::size_t>(digits));
    if (roundUp) {
        int i = static_cast<int>(kept.size()) - 1;
        while (i >= 0 && kept[static_cast<std::size_t>(i)] == '9') kept[static_cast<std::size_t>(i--)] = '0';
        if (i < 0) kept.insert(kept.begin(), '1');
        else ++kept[static_cast<std::size_t>(i)];
    }
    const std::size_t split = kept.size() - static_cast<std::size_t>(digits);
    const std::string out = kept.substr(0, split) + (digits > 0 ? "." + kept.substr(split) : std::string{});
    const double parsed = std::strtod(out.c_str(), nullptr);
    return value < 0 && parsed != 0 ? -parsed : parsed;
}

const char* gmDrumLaneName(int pitch) noexcept { return gmLaneNameForPitch(pitch); }

std::optional<int> drumAliasPitch(const QString& lower) { return findDrumAlias(lower); }

std::vector<std::pair<int, QString>> gmDrumLanes() {
    std::vector<std::pair<int, QString>> out;
    out.reserve(kGmDrumLanes.size());
    for (const auto& lane : kGmDrumLanes) out.emplace_back(lane.pitch, QString::fromLatin1(lane.name));
    return out;
}

// ── Typed Step Pattern engine (D9) ──────────────────────────────────────────

namespace {

using namespace Qt::Literals::StringLiterals;

template <class... Fs>
struct Overloaded : Fs... {
    using Fs::operator()...;
};
template <class... Fs>
Overloaded(Fs...) -> Overloaded<Fs...>;

int stepRateTicksEnum(schema::StepRate rate) noexcept {
    switch (rate) {
        case schema::StepRate::V_4: return 15360;
        case schema::StepRate::V_2: return 7680;
        case schema::StepRate::V_1: return 3840;
        case schema::StepRate::V_12: return 1920;
        case schema::StepRate::V_14: return 960;
        case schema::StepRate::V_18: return 480;
        case schema::StepRate::V_116: return 240;
        case schema::StepRate::V_132: return 120;
        case schema::StepRate::V_164: return 60;
        case schema::StepRate::V_1T: return 2560;
        case schema::StepRate::V_2T: return 1280;
        case schema::StepRate::V_4T: return 640;
        case schema::StepRate::V_8T: return 320;
        case schema::StepRate::V_16T: return 160;
        case schema::StepRate::V_32T: return 80;
        case schema::StepRate::V_1D: return 5760;
        case schema::StepRate::V_2D: return 2880;
        case schema::StepRate::V_4D: return 1440;
        case schema::StepRate::V_8D: return 720;
        case schema::StepRate::V_16D: return 360;
        case schema::StepRate::V_32D: return 180;
        case schema::StepRate::V_64D: return 90;
    }
    return 240;
}

std::string_view playbackModeView(schema::StepPlaybackMode mode) noexcept {
    switch (mode) {
        case schema::StepPlaybackMode::Forward: return "forward";
        case schema::StepPlaybackMode::Backward: return "backward";
        case schema::StepPlaybackMode::PingPong: return "pingPong";
        case schema::StepPlaybackMode::Pendulum: return "pendulum";
        case schema::StepPlaybackMode::Wander: return "wander";
        case schema::StepPlaybackMode::Shuffle: return "shuffle";
        case schema::StepPlaybackMode::Random: return "random";
    }
    return "forward";
}

std::string_view scaleIdView(schema::StepScaleId scale) noexcept {
    switch (scale) {
        case schema::StepScaleId::Chromatic: return "chromatic";
        case schema::StepScaleId::Major: return "major";
        case schema::StepScaleId::Minor: return "minor";
        case schema::StepScaleId::Dorian: return "dorian";
        case schema::StepScaleId::Mixolydian: return "mixolydian";
        case schema::StepScaleId::Phrygian: return "phrygian";
        case schema::StepScaleId::Lydian: return "lydian";
        case schema::StepScaleId::Locrian: return "locrian";
        case schema::StepScaleId::HarmMinor: return "harmMinor";
        case schema::StepScaleId::MelMinor: return "melMinor";
        case schema::StepScaleId::PhrygDom: return "phrygDom";
        case schema::StepScaleId::LydDom: return "lydDom";
        case schema::StepScaleId::Locrian2: return "locrian2";
        case schema::StepScaleId::Altered: return "altered";
        case schema::StepScaleId::WholeTone: return "wholeTone";
        case schema::StepScaleId::DimHW: return "dimHW";
        case schema::StepScaleId::DimWH: return "dimWH";
        case schema::StepScaleId::MajPent: return "majPent";
        case schema::StepScaleId::MinPent: return "minPent";
        case schema::StepScaleId::Blues: return "blues";
    }
    return "chromatic";
}

std::string_view degreeView(schema::StepDegree deg) noexcept {
    switch (deg) {
        case schema::StepDegree::Root: return "root";
        case schema::StepDegree::V_2nd: return "2nd";
        case schema::StepDegree::V_3rd: return "3rd";
        case schema::StepDegree::V_4th: return "4th";
        case schema::StepDegree::V_5th: return "5th";
        case schema::StepDegree::V_6th: return "6th";
        case schema::StepDegree::V_7th: return "7th";
    }
    return "root";
}

std::uint32_t readSeedDouble(double d, std::uint32_t fallback = 1u) noexcept {
    if (!std::isfinite(d)) return fallback;
    const double modular = std::fmod(std::trunc(d), 4294967296.0);
    return static_cast<std::uint32_t>(modular < 0 ? modular + 4294967296.0 : modular);
}

std::uint32_t readPatternSeed(const schema::StepPattern& pattern) noexcept {
    if (pattern.has(schema::StepPattern::Field::Seed)) {
        return readSeedDouble(static_cast<double>(pattern.seed), 1u);
    }
    if (!pattern.extras.isEmpty()) {
        return readSeed(pattern.extras.value(u"seed"), 1u);
    }
    return 1u;
}

inline bool stepBool(const std::optional<bool>& v, const QJsonObject& extras, QLatin1StringView key,
                     bool fallback = false) noexcept {
    if (v.has_value()) return *v;
    if (!extras.isEmpty()) return extras.value(key).toBool(fallback);
    return fallback;
}

inline double stepDouble(const std::optional<int64_t>& v, const QJsonObject& extras, QLatin1StringView key,
                         double fallback) noexcept {
    if (v.has_value()) return static_cast<double>(*v);
    if (!extras.isEmpty()) return extras.value(key).toDouble(fallback);
    return fallback;
}

inline std::optional<double> stepDoubleMaybe(const std::optional<int64_t>& v, const QJsonObject& extras,
                                             QLatin1StringView key) noexcept {
    if (v.has_value()) return static_cast<double>(*v);
    if (!extras.isEmpty()) {
        const auto ev = extras.value(key);
        if (ev.isDouble()) return ev.toDouble();
    }
    return std::nullopt;
}

inline std::optional<double> stepValueMaybe(const schema::StepCell& step) noexcept {
    if (step.value.has_value()) return *step.value;
    if (!step.extras.isEmpty()) {
        const auto ev = step.extras.value(u"value");
        if (ev.isDouble()) return ev.toDouble();
    }
    return std::nullopt;
}

inline int stepRateTicksForCell(const schema::StepCell& step, int rowRateTicks) noexcept {
    if (step.stepRate.has_value()) return stepRateTicksEnum(*step.stepRate);
    if (!step.extras.isEmpty() && step.extras.contains(u"stepRate")) {
        return stepRateTicksOrDefault(step.extras.value(u"stepRate").toString());
    }
    return rowRateTicks;
}

inline int resolveRowRateTicks(const schema::StepRow& row) noexcept {
    if (row.has(schema::StepRow::Field::StepRate)) return stepRateTicksEnum(row.stepRate);
    if (!row.extras.isEmpty()) return stepRateTicksOrDefault(row.extras.value(u"stepRate").toString(QStringLiteral("1/16")));
    return 240;
}

inline std::string resolveRowPlayback(const schema::StepRow& row) {
    if (row.has(schema::StepRow::Field::Playback)) return std::string(playbackModeView(row.playback));
    if (!row.extras.isEmpty()) return row.extras.value(u"playback").toString(QStringLiteral("forward")).toStdString();
    return "forward";
}

inline QString resolveRowAutomationMode(const schema::StepRow& row) {
    if (row.has(schema::StepRow::Field::AutomationMode)) {
        return row.automationMode == schema::StepAutomationMode::Slide ? QStringLiteral("slide") : QStringLiteral("latch");
    }
    if (!row.extras.isEmpty()) return row.extras.value(u"automationMode").toString(QStringLiteral("latch"));
    return QStringLiteral("latch");
}

inline bool rowMute(const schema::StepRow& row) noexcept {
    return row.has(schema::StepRow::Field::Mute) ? row.mute : (!row.extras.isEmpty() && row.extras.value(u"mute").toBool(false));
}

inline bool rowSolo(const schema::StepRow& row) noexcept {
    return row.has(schema::StepRow::Field::Solo) ? row.solo : (!row.extras.isEmpty() && row.extras.value(u"solo").toBool(false));
}

inline int rowLoopStart(const schema::StepRow& row, int nSteps) noexcept {
    const int raw = row.has(schema::StepRow::Field::LoopStart)
                        ? static_cast<int>(row.loopStart)
                        : (row.extras.isEmpty() ? 0 : row.extras.value(u"loopStart").toInt(0));
    return std::max(0, std::min(nSteps, raw));
}

inline int rowLoopEnd(const schema::StepRow& row, int start, int nSteps) noexcept {
    const int raw = row.has(schema::StepRow::Field::LoopEnd)
                        ? static_cast<int>(row.loopEnd)
                        : (row.extras.isEmpty() ? nSteps : row.extras.value(u"loopEnd").toInt(nSteps));
    return std::max(start, std::min(nSteps, raw));
}

inline std::optional<double> rowMidiChannelMaybe(const schema::StepRow& row) noexcept {
    if (row.has(schema::StepRow::Field::MidiChannel)) return static_cast<double>(row.midiChannel);
    if (!row.extras.isEmpty()) {
        const auto v = row.extras.value(u"midiChannel");
        if (v.isDouble()) return v.toDouble();
    }
    return std::nullopt;
}

inline bool conditionPassesTyped(const schema::StepCell& step, std::int64_t cycle, std::int64_t lastCycle) {
    if (!step.condition) {
        if (step.extras.isEmpty()) return true;
        const auto ev = step.extras.value(u"condition");
        return ev.isObject() ? conditionPasses(ev.toObject(), cycle, lastCycle) : true;
    }
    return std::visit(
        Overloaded{
            [](const schema::StepConditionAlways&) { return true; },
            [cycle](const schema::StepConditionFirst&) { return cycle == 0; },
            [cycle, lastCycle](const schema::StepConditionLast&) { return cycle == lastCycle; },
            [cycle](const schema::StepConditionRecurrence& c) {
                const int cycles = std::max(
                    1, c.has(schema::StepConditionRecurrence::Field::Cycles)
                           ? static_cast<int>(c.cycles)
                           : (c.extras.isEmpty() ? 2 : c.extras.value(u"cycles").toInt(2)));
                const int iteration = c.has(schema::StepConditionRecurrence::Field::Iteration)
                                          ? static_cast<int>(c.iteration)
                                          : (c.extras.isEmpty() ? 1 : c.extras.value(u"iteration").toInt(1));
                return (cycle % cycles) == (iteration - 1);
            },
            [cycle, lastCycle](const QJsonValue& raw) { return conditionPasses(raw.toObject(), cycle, lastCycle); },
        },
        step.condition->get());
}

struct TypedScheduledOccurrence {
    int stepIndex = 0;
    const schema::StepCell* step = nullptr;
    std::int64_t rawStartTick = 0;
    int lengthTicks = 0;
    std::int64_t cycle = 0;
};

struct TypedRowOccurrencesResult {
    std::vector<std::vector<TypedScheduledOccurrence>> perSegment;
    std::int64_t lastCycle = -1;
    bool exceededBudget = false;
};

TypedRowOccurrencesResult rowSegmentOccurrencesTyped(const schema::StepRow& row,
                                                     const std::vector<const schema::StepCell*>& stepPtrs,
                                                     std::uint32_t seed, const std::vector<Segment>& segments,
                                                     const RowCycleState* rowState, std::size_t& budget) {
    const int nSteps = static_cast<int>(stepPtrs.size());
    const int start = rowLoopStart(row, nSteps);
    const int end = rowLoopEnd(row, start, nSteps);
    const int rowRateTicks = resolveRowRateTicks(row);
    const std::string playback = resolveRowPlayback(row);

    std::vector<int> active;
    active.reserve(static_cast<std::size_t>(std::max(0, end - start)));
    std::int64_t maxNegPull = 0;
    for (int i = start; i < end; ++i) {
        const auto& st = *stepPtrs[static_cast<std::size_t>(i)];
        if (stepBool(st.skip, st.extras, "skip"_L1, false)) continue;
        active.push_back(i);
        const double off = stepDouble(st.offset, st.extras, "offset"_L1, 0.0);
        if (off < 0.0) {
            const int len = stepRateTicksForCell(st, rowRateTicks);
            const std::int64_t pull = -jsRoundInt64((off / 100.0) * static_cast<double>(len));
            if (pull > maxNegPull) maxNegPull = pull;
        }
    }

    const bool hasExplicitLast = rowState && rowState->lastCycle.has_value();
    if (active.empty()) {
        return {std::vector<std::vector<TypedScheduledOccurrence>>(segments.size()),
                hasExplicitLast ? jsRoundInt64(*rowState->lastCycle) : -1, false};
    }

    const auto rowIdUtf8 = row.idOr().toUtf8();
    const std::uint32_t rk = rowKeyHash(std::string_view(rowIdUtf8.constData(), static_cast<std::size_t>(rowIdUtf8.size())));

    std::vector<std::vector<TypedScheduledOccurrence>> perSegment;
    perSegment.reserve(segments.size());
    std::int64_t cycle = rowState ? jsRoundInt64(rowState->cycleOffset) : 0;
    std::int64_t lastCycle = -1;
    std::optional<int> prevWanderPos;
    if (rowState && rowState->wanderPos.has_value()) {
        prevWanderPos = static_cast<int>(std::fmod(*rowState->wanderPos, static_cast<double>(active.size())));
    }

    for (const auto& seg : segments) {
        const std::int64_t limit = seg.phase + seg.segLen;
        const std::int64_t passLimit = (segments.size() == 1) ? (limit + maxNegPull) : limit;
        std::vector<TypedScheduledOccurrence> occs;
        std::int64_t passStart = 0;
        int safety = 0;
        while (passStart < passLimit && safety < 16384) {
            ++safety;
            const auto order = playOrder(static_cast<int>(active.size()), playback, seed, cycle, rk, prevWanderPos);
            if (order.empty()) break;
            prevWanderPos = order.back();
            std::int64_t cursor = 0;
            if (passStart < limit) {
                lastCycle = cycle;
            }
            for (int pos : order) {
                const int stepIndex = active[static_cast<std::size_t>(pos)];
                const auto* step = stepPtrs[static_cast<std::size_t>(stepIndex)];
                const int lengthTicks = stepRateTicksForCell(*step, rowRateTicks);
                if (budget == 0) return {{}, -1, true};
                --budget;
                occs.push_back(TypedScheduledOccurrence{stepIndex, step, passStart + cursor, lengthTicks, cycle});
                cursor += lengthTicks;
            }
            if (cursor <= 0) break;
            passStart += cursor;
            ++cycle;
        }
        perSegment.push_back(std::move(occs));
    }

    return {std::move(perSegment), hasExplicitLast ? jsRoundInt64(*rowState->lastCycle) : lastCycle, false};
}

double resolveDocBpmTyped(const schema::Document* doc, std::optional<double> overrideBpm = std::nullopt) noexcept {
    if (overrideBpm.has_value()) {
        return (std::isfinite(*overrideBpm) && *overrideBpm > 0.0) ? *overrideBpm : 120.0;
    }
    if (!doc) return 120.0;
    double bpm = 120.0;
    if (doc->tempo()) {
        const auto& t = doc->tempo()->get();
        bpm = t.has(schema::TimelineTempo::Field::Bpm) ? t.bpm : t.extras.value(u"bpm").toDouble(120.0);
    } else if (!doc->extras.isEmpty()) {
        bpm = doc->extras.value(u"tempo").toObject().value(u"bpm").toDouble(120.0);
    }
    return (std::isfinite(bpm) && bpm > 0.0) ? bpm : 120.0;
}

double resolveDocOffsetMsTyped(const schema::Document* doc) noexcept {
    if (!doc) return 0.0;
    double off = 0.0;
    if (doc->tempo()) {
        const auto& t = doc->tempo()->get();
        off = t.has(schema::TimelineTempo::Field::OffsetMs) ? t.offsetMs : t.extras.value(u"offsetMs").toDouble(0.0);
    } else if (!doc->extras.isEmpty()) {
        off = doc->extras.value(u"tempo").toObject().value(u"offsetMs").toDouble(0.0);
    }
    return std::isfinite(off) ? off : 0.0;
}

std::optional<StepKey> resolveDocKeyTyped(const schema::Document* doc) {
    if (!doc) return std::nullopt;
    if (doc->tempo()) {
        const auto& t = doc->tempo()->get();
        if (t.key) return resolveStepKey(t.key->get());
        if (!t.extras.isEmpty() && t.extras.value(u"key").isObject()) {
            return resolveStepKey(t.extras.value(u"key"));
        }
    } else if (!doc->extras.isEmpty()) {
        const auto k = doc->extras.value(u"tempo").toObject().value(u"key");
        if (k.isObject()) return resolveStepKey(k);
    }
    return std::nullopt;
}

std::optional<double> activeLoopMsOfTyped(const schema::TimelineClip& clip) noexcept {
    std::optional<double> lenOpt;
    if (clip.loopLengthMs().has_value()) {
        lenOpt = *clip.loopLengthMs();
    } else if (!clip.extras.isEmpty() && clip.extras.value(u"loopLengthMs").isDouble()) {
        lenOpt = clip.extras.value(u"loopLengthMs").toDouble();
    }
    if (!lenOpt.has_value()) return std::nullopt;
    const double len = *lenOpt;
    const double dur = clip.durationMsOr(0.0);
    if (!std::isfinite(len) || len <= 0.0 || len >= dur) return std::nullopt;
    return len;
}

double clipPatternPhaseTicks(const schema::TimelineClip& clip) noexcept {
    if (clip.patternPhaseTicks().has_value()) return static_cast<double>(*clip.patternPhaseTicks());
    if (!clip.extras.isEmpty()) return clip.extras.value(u"patternPhaseTicks").toDouble(0.0);
    return 0.0;
}

double clipInPointMs(const schema::TimelineClip& clip) noexcept {
    if (clip.inPointMs.has_value()) return *clip.inPointMs;
    if (!clip.extras.isEmpty()) return clip.extras.value(u"inPointMs").toDouble(0.0);
    return 0.0;
}

const schema::TimelineChord* chordAtTickTyped(const schema::List<schema::TimelineChord>& chords, double tick) {
    for (const auto& c : chords) {
        const double st = c.has(schema::TimelineChord::Field::StartTick)
                              ? static_cast<double>(c.startTick)
                              : c.extras.value(u"startTick").toDouble(0.0);
        const double dur = c.has(schema::TimelineChord::Field::DurationTick)
                               ? static_cast<double>(c.durationTick)
                               : c.extras.value(u"durationTick").toDouble(0.0);
        if (tick >= st && tick < st + dur) return &c;
    }
    return nullptr;
}

const ChordQualityDef* chordQualityDefOf(const schema::TimelineChord& chord) noexcept {
    if (chord.has(schema::TimelineChord::Field::Quality)) {
        const auto idx = static_cast<std::size_t>(chord.quality);
        if (idx < kChordQualities.size()) return &kChordQualities[idx];
    }
    if (!chord.extras.isEmpty()) {
        const auto qStr = chord.extras.value(u"quality").toString().toStdString();
        return findChordQuality(qStr);
    }
    return nullptr;
}

struct TargetInfo {
    QString kind;
    int cc = -1;
    QString deviceId;
    QString param;
};

TargetInfo inspectStepAutoTarget(const schema::StepAutomationTarget& target) {
    TargetInfo out;
    std::visit(
        Overloaded{
            [&](const schema::StepAutomationTargetCc& t) {
                out.kind = t.kindOr();
                out.cc = t.has(schema::StepAutomationTargetCc::Field::Cc)
                             ? static_cast<int>(t.cc)
                             : (t.extras.isEmpty() ? -1 : t.extras.value(u"cc").toInt(-1));
            },
            [&](const schema::StepAutomationTargetPitchBend& t) { out.kind = t.kindOr(); },
            [&](const schema::StepAutomationTargetChannelPressure& t) { out.kind = t.kindOr(); },
            [&](const schema::StepAutomationTargetDevice& t) {
                out.kind = t.kindOr();
                out.deviceId = t.deviceIdOr();
                out.param = t.paramOr();
            },
            [&](const QJsonValue& raw) {
                const auto obj = raw.toObject();
                out.kind = obj.value(u"kind").toString();
                out.cc = obj.value(u"cc").toInt(-1);
                out.deviceId = obj.value(u"deviceId").toString();
                out.param = obj.value(u"param").toString();
            },
        },
        target);
    return out;
}

schema::AutomationTarget toTrackAutomationTarget(const schema::StepAutomationTarget& t) {
    if (const auto* dev = std::get_if<schema::StepAutomationTargetDevice>(&t)) {
        schema::AutomationTargetDevice out;
        out.omittedFields_.set();
        if (dev->has(schema::StepAutomationTargetDevice::Field::Kind)) {
            out.kind = dev->kind;
            out.setOmitted(schema::AutomationTargetDevice::Field::Kind, false);
        }
        if (dev->has(schema::StepAutomationTargetDevice::Field::DeviceId)) {
            out.deviceId = dev->deviceId;
            out.setOmitted(schema::AutomationTargetDevice::Field::DeviceId, false);
        }
        if (dev->has(schema::StepAutomationTargetDevice::Field::Param)) {
            out.param = dev->param;
            out.setOmitted(schema::AutomationTargetDevice::Field::Param, false);
        }
        out.extras = dev->extras;
        return out;
    }
    if (const auto* raw = std::get_if<QJsonValue>(&t)) {
        return *raw;
    }
    schema::AutomationTargetDevice fallback;
    fallback.kind = QStringLiteral("device");
    return fallback;
}

void sortTypedNotes(std::vector<schema::MidiNote>& vec) {
    std::optional<QCollator> collator;
    std::stable_sort(vec.begin(), vec.end(), [&collator](const schema::MidiNote& a, const schema::MidiNote& b) {
        if (a.startTick != b.startTick) return a.startTick < b.startTick;
        if (a.pitch != b.pitch) return a.pitch < b.pitch;
        if (!collator) collator.emplace(QLocale(QLocale::English, QLocale::UnitedStates));
        return collator->compare(a.id, b.id) < 0;
    });
}

double expressionValueAtTyped(const schema::List<schema::MidiExpressionPoint>& points, double tick, double neutral) {
    if (points.empty()) return neutral;
    const auto ptTick = [](const schema::MidiExpressionPoint& p) {
        return p.has(schema::MidiExpressionPoint::Field::Tick) ? static_cast<double>(p.tick)
                                                               : p.extras.value(u"tick").toDouble(0.0);
    };
    const auto ptVal = [](const schema::MidiExpressionPoint& p) {
        return p.has(schema::MidiExpressionPoint::Field::Value) ? p.value : p.extras.value(u"value").toDouble(0.0);
    };
    if (tick < ptTick(points[0])) return neutral;
    const auto& last = points[points.size() - 1];
    if (tick >= ptTick(last)) return ptVal(last);
    for (std::size_t i = 1; i < points.size(); ++i) {
        const auto& b = points[i];
        const double bt = ptTick(b);
        if (tick < bt) {
            const auto& a = points[i - 1];
            const double at = ptTick(a);
            const double span = bt - at;
            const double av = ptVal(a);
            const double bv = ptVal(b);
            return span <= 0.0 ? bv : av + ((bv - av) * (tick - at)) / span;
        }
    }
    return ptVal(last);
}

void fitExpressionToDurationTyped(schema::MidiNote& note) {
    if (!note.expression().has_value()) return;
    const auto& expr = note.expression()->get();
    const double dur = static_cast<double>(note.durationTick);
    const auto trimChannel = [&](const std::optional<schema::List<schema::MidiExpressionPoint>>& chOpt,
                                 double neutral, bool& changed) -> std::optional<schema::List<schema::MidiExpressionPoint>> {
        if (!chOpt.has_value()) return std::nullopt;
        const auto& pts = *chOpt;
        bool allInside = true;
        for (const auto& p : pts) {
            if (static_cast<double>(p.tickOr()) > dur) {
                allInside = false;
                break;
            }
        }
        if (allInside) return chOpt;
        changed = true;
        std::vector<schema::MidiExpressionPoint> kept;
        kept.reserve(pts.size() + 1);
        for (const auto& p : pts) {
            if (static_cast<double>(p.tickOr()) <= dur) kept.push_back(p);
        }
        const double endVal = expressionValueAtTyped(pts, dur, neutral);
        if (kept.empty() || static_cast<double>(kept.back().tickOr()) < dur) {
            schema::MidiExpressionPoint endPt;
            endPt.tick = static_cast<int64_t>(dur);
            endPt.value = endVal;
            kept.push_back(std::move(endPt));
        }
        return schema::List<schema::MidiExpressionPoint>(kept.begin(), kept.end());
    };

    bool changed = false;
    auto nextPitch = trimChannel(expr.pitch, 0.0, changed);
    auto nextVol = trimChannel(expr.volume, 1.0, changed);
    auto nextPan = trimChannel(expr.pan, 0.0, changed);
    auto nextBright = trimChannel(expr.brightness, 0.5, changed);
    if (!changed) return;

    schema::MidiNoteExpression nextExpr = expr;
    nextExpr.pitch = std::move(nextPitch);
    nextExpr.volume = std::move(nextVol);
    nextExpr.pan = std::move(nextPan);
    nextExpr.brightness = std::move(nextBright);
    note.editCold([&](schema::MidiNoteCold& cold) {
        cold.expression = schema::Box<schema::MidiNoteExpression>(std::move(nextExpr));
    });
}

bool notesOverlapTyped(const schema::MidiNote& a, const schema::MidiNote& b) noexcept {
    const std::int64_t a0 = a.startTick;
    const std::int64_t a1 = a0 + a.durationTick;
    const std::int64_t b0 = b.startTick;
    const std::int64_t b1 = b0 + b.durationTick;
    return a0 < b1 && b0 < a1;
}

std::optional<double> quantizeGridTicksOfClip(const schema::TimelineClip& clip, double& outStrength) noexcept {
    if (clip.quantize().has_value()) {
        const auto& q = clip.quantize()->get();
        outStrength = q.has(schema::TimelineClipQuantize::Field::Strength)
                          ? q.strength
                          : q.extras.value(u"strength").toDouble(0.0);
        if (!std::isfinite(outStrength) || outStrength <= 0.0) return std::nullopt;
        if (q.has(schema::TimelineClipQuantize::Field::Grid)) {
            switch (q.grid) {
                case schema::TimelineClipQuantizeGrid::V_14: return static_cast<double>(kMidiPpq);
                case schema::TimelineClipQuantizeGrid::V_18: return static_cast<double>(kMidiPpq) / 2.0;
                case schema::TimelineClipQuantizeGrid::V_116: return static_cast<double>(kMidiPpq) / 4.0;
                case schema::TimelineClipQuantizeGrid::V_132: return static_cast<double>(kMidiPpq) / 8.0;
                case schema::TimelineClipQuantizeGrid::V_18T: return (static_cast<double>(kMidiPpq) / 2.0) * (2.0 / 3.0);
                case schema::TimelineClipQuantizeGrid::V_116T: return (static_cast<double>(kMidiPpq) / 4.0) * (2.0 / 3.0);
            }
        }
        return quantizeDivisionTicks(q.extras.value(u"grid").toString());
    }
    if (!clip.extras.isEmpty() && clip.extras.value(u"quantize").isObject()) {
        const auto q = clip.extras.value(u"quantize").toObject();
        outStrength = q.value(u"strength").toDouble(0.0);
        if (!std::isfinite(outStrength) || outStrength <= 0.0) return std::nullopt;
        return quantizeDivisionTicks(q.value(u"grid").toString());
    }
    outStrength = 0.0;
    return std::nullopt;
}

double clipTransposeDouble(const schema::TimelineClip& clip) noexcept {
    if (clip.transpose().has_value()) return static_cast<double>(*clip.transpose());
    if (!clip.extras.isEmpty()) return clip.extras.value(u"transpose").toDouble(0.0);
    return 0.0;
}

double clipVelocityOffsetDouble(const schema::TimelineClip& clip) noexcept {
    if (clip.velocityOffset().has_value()) return static_cast<double>(*clip.velocityOffset());
    if (!clip.extras.isEmpty()) return clip.extras.value(u"velocityOffset").toDouble(0.0);
    return 0.0;
}

schema::List<schema::MidiNote> applyMidiRegionParamsToExpandedNotesTyped(const schema::List<schema::MidiNote>& rawNotes,
                                                                         const schema::TimelineClip& clip, double bpm,
                                                                         double gridOffsetMs) {
    std::vector<schema::MidiNote> out(rawNotes.begin(), rawNotes.end());

    double qStrength = 0.0;
    if (const auto gridOpt = quantizeGridTicksOfClip(clip, qStrength)) {
        const double grid = *gridOpt;
        const double strength = std::clamp(qStrength / 100.0, 0.0, 1.0);
        const double phase = msToTicks(gridOffsetMs - clip.startMsOr(0.0), bpm);
        const std::int64_t from = 0;
        const std::int64_t to = jsRoundInt64(msToTicks(clip.durationMsOr(0.0), bpm));

        std::vector<schema::MidiNote> raw = out;
        for (std::size_t i = 0; i < out.size(); ++i) {
            const double rawStart = static_cast<double>(raw[i].startTick);
            const double k = jsRound((rawStart - phase) / grid);
            const double startTarget = phase + k * grid;
            const std::int64_t qStart =
                std::max<std::int64_t>(0, jsRoundInt64(rawStart + (startTarget - rawStart) * strength));
            const bool wasShown = raw[i].startTick >= from && raw[i].startTick < to;
            const bool isShown = qStart >= from && qStart < to;
            out[i].startTick = (wasShown && !isShown) ? raw[i].startTick : qStart;
        }

        std::unordered_map<std::int64_t, std::vector<std::size_t>> groups;
        for (std::size_t i = 0; i < out.size(); ++i) {
            if (out[i].mutedOr(false)) continue;
            const int ch = static_cast<int>(out[i].channelOr(0));
            const int pitch = static_cast<int>(out[i].pitch);
            groups[(static_cast<std::int64_t>(ch) << 8) | pitch].push_back(i);
        }
        std::vector<bool> dropped(out.size(), false);
        for (auto& [_, idxs] : groups) {
            if (idxs.size() < 2) continue;
            std::stable_sort(idxs.begin(), idxs.end(),
                             [&](std::size_t x, std::size_t y) { return out[x].startTick < out[y].startTick; });
            for (std::size_t k = 0; k + 1 < idxs.size(); ++k) {
                const std::size_t a = idxs[k];
                const std::size_t b = idxs[k + 1];
                if (!notesOverlapTyped(out[a], out[b]) || notesOverlapTyped(raw[a], raw[b])) continue;
                const std::int64_t gap = out[b].startTick - out[a].startTick;
                if (gap <= 0) {
                    dropped[a] = true;
                } else {
                    out[a].durationTick = gap;
                    fitExpressionToDurationTyped(out[a]);
                }
            }
        }
        std::vector<schema::MidiNote> filtered;
        filtered.reserve(out.size());
        for (std::size_t i = 0; i < out.size(); ++i) {
            if (!dropped[i]) filtered.push_back(std::move(out[i]));
        }
        out = std::move(filtered);
    }

    const int transpose = clampInt(clipTransposeDouble(clip), -127, 127);
    if (transpose != 0) {
        for (auto& n : out) {
            n.pitch = std::clamp(static_cast<int>(n.pitch) + transpose, 0, 127);
        }
    }
    const double velOffset = clipVelocityOffsetDouble(clip);
    if (std::isfinite(velOffset) && velOffset != 0.0) {
        for (auto& n : out) {
            n.velocity = clampInt(static_cast<double>(n.velocity) + velOffset, 1, 127);
        }
    }

    return schema::List<schema::MidiNote>(out.begin(), out.end());
}

std::optional<double> controllerValueAtTyped(const schema::MidiControllerLane& lane, double tick) {
    const auto& points = lane.points;
    if (points.empty()) return std::nullopt;
    const auto ptTick = [](const schema::MidiControllerPoint& p) {
        return p.has(schema::MidiControllerPoint::Field::Tick) ? static_cast<double>(p.tick)
                                                               : p.extras.value(u"tick").toDouble(0.0);
    };
    const auto ptVal = [](const schema::MidiControllerPoint& p) {
        return p.has(schema::MidiControllerPoint::Field::Value) ? static_cast<double>(p.value)
                                                                : p.extras.value(u"value").toDouble(0.0);
    };
    if (tick < ptTick(points[0])) return std::nullopt;
    const bool linear = lane.interpolationOr() != u"step";
    std::size_t lo = 0;
    std::size_t hi = points.size() - 1;
    while (lo < hi) {
        const std::size_t mid = (lo + hi + 1) >> 1;
        if (ptTick(points[mid]) <= tick) lo = mid;
        else hi = mid - 1;
    }
    const auto& a = points[lo];
    const double aTick = ptTick(a);
    const double aVal = ptVal(a);
    if (!linear || lo + 1 >= points.size()) return aVal;
    const auto& b = points[lo + 1];
    const double bTick = ptTick(b);
    const double bVal = ptVal(b);
    if (bTick == aTick) return aVal;
    return jsRound(aVal + ((bVal - aVal) * (tick - aTick)) / (bTick - aTick));
}

schema::List<schema::AutomationLane> deriveTrackAutomationImpl(const schema::TimelineTrack& track,
                                                               const std::vector<const schema::TimelineClip*>& allClips,
                                                               const schema::Document* doc) {
    constexpr double kBoundaryEpsMs = 1e-3;
    const double bpm = resolveDocBpmTyped(doc);
    const QString trackId = track.idOr();

    std::vector<const schema::TimelineClip*> patternClips;
    for (const auto* c : allClips) {
        if (c->trackIdOr() == trackId && c->pattern().has_value() && !c->mutedOr(false) && !c->hiddenOr(false)) {
            patternClips.push_back(c);
        }
    }
    std::stable_sort(patternClips.begin(), patternClips.end(),
                     [](const schema::TimelineClip* a, const schema::TimelineClip* b) {
                         return a->startMsOr(0.0) < b->startMsOr(0.0);
                     });

    std::vector<schema::AutomationLane> base;
    if (track.automation.has_value()) {
        base.assign(track.automation->begin(), track.automation->end());
    }
    if (patternClips.empty()) {
        return schema::List<schema::AutomationLane>(base.begin(), base.end());
    }

    QHash<QString, std::size_t> byKey;
    QHash<QString, schema::List<schema::AutomationLanePointsItem>> originalStored;
    for (std::size_t i = 0; i < base.size(); ++i) {
        QString kind;
        QString deviceId;
        QString param;
        std::visit(
            Overloaded{
                [&](const schema::AutomationTargetDevice& d) {
                    kind = d.kindOr();
                    deviceId = d.deviceIdOr();
                    param = d.paramOr();
                },
                [&](const QJsonValue& raw) {
                    const auto obj = raw.toObject();
                    kind = obj.value(u"kind").toString();
                    deviceId = obj.value(u"deviceId").toString();
                    param = obj.value(u"param").toString();
                },
                [](const auto&) {},
            },
            base[i].target);
        if (kind == u"device") {
            const QString key = deviceId + u':' + param;
            byKey.insert(key, i);
            if (!base[i].points.empty()) originalStored.insert(key, base[i].points);
        }
    }

    // Build a fallback doc with `track` if `doc` has no tracks (matches JSON engine line 2093).
    std::optional<schema::Document> fallbackDoc;
    const schema::Document* expandDoc = doc;
    if (!doc || doc->tracks.empty()) {
        fallbackDoc = doc ? *doc : schema::Document{};
        fallbackDoc->tracks = fallbackDoc->tracks.push_back(schema::Box<schema::TimelineTrack>(track));
        expandDoc = &(*fallbackDoc);
    }

    for (const auto* clipPtr : patternClips) {
        const auto& clip = *clipPtr;
        const auto expandedOpt = expandPatternClip(clip, expandDoc);
        if (!expandedOpt || expandedOpt->deviceAutomation.empty()) continue;
        const double clipStart = clip.startMsOr(0.0);
        const double clipEnd = clipStart + clip.durationMsOr(0.0);

        for (const auto& derived : expandedOpt->deviceAutomation) {
            if (derived.points.empty()) continue;
            const auto tInfo = inspectStepAutoTarget(derived.target);
            const QString key = tInfo.deviceId + u':' + tInfo.param;
            const bool isLatch = (derived.automationMode == u"latch");

            std::vector<schema::AutomationLanePointsItem> clipPoints;
            clipPoints.reserve(derived.points.size());
            for (std::size_t idx = 0; idx < derived.points.size(); ++idx) {
                const auto& p = derived.points[idx];
                schema::AutomationLanePointsItem pt;
                pt.timeMs = clipStart + ticksToMs(static_cast<double>(p.tick), bpm);
                pt.value = p.value;
                if (idx > 0 && isLatch) pt.easing = QStringLiteral("hold");
                clipPoints.push_back(std::move(pt));
            }

            if (const auto it = byKey.constFind(key); it == byKey.constEnd()) {
                schema::AutomationLane created;
                created.id = QStringLiteral("pattern-auto:%1:%2").arg(clip.idOr(), derived.rowId);
                created.target = toTrackAutomationTarget(derived.target);
                created.points = schema::List<schema::AutomationLanePointsItem>(clipPoints.begin(), clipPoints.end());
                created.enabled = true;
                byKey.insert(key, base.size());
                base.push_back(std::move(created));
            } else {
                auto& existing = base[it.value()];
                const auto& existingPts = existing.points;
                const double entryTime = clipPoints.front().timeMs;

                std::vector<schema::AutomationLanePointsItem> combined;
                combined.reserve(existingPts.size() + clipPoints.size() + 2);
                double lastBeforeTime = 0.0;
                bool hasLastBefore = false;
                for (const auto& p : existingPts) {
                    const double t = p.timeMsOr(0.0);
                    if (t < entryTime) {
                        combined.push_back(p);
                        lastBeforeTime = t;
                        hasLastBefore = true;
                    }
                }
                if (!existingPts.empty() && entryTime > 0.0) {
                    const double preTime = std::max(0.0, entryTime - kBoundaryEpsMs);
                    if (!hasLastBefore || lastBeforeTime < preTime - 1e-6) {
                        schema::AutomationLanePointsItem prePt;
                        prePt.timeMs = preTime;
                        prePt.value = nt::automation::automationValueAt(existingPts, preTime);
                        combined.push_back(std::move(prePt));
                    }
                    clipPoints.front().easing = QStringLiteral("hold");
                }
                for (const auto& pt : clipPoints) combined.push_back(pt);

                if (const auto origIt = originalStored.constFind(key);
                    origIt != originalStored.constEnd() && !origIt->empty()) {
                    const double lastClipTime = clipPoints.back().timeMs;
                    if (clipEnd > lastClipTime) {
                        schema::AutomationLanePointsItem endPt;
                        endPt.timeMs = clipEnd;
                        endPt.value = nt::automation::automationValueAt(*origIt, clipEnd);
                        endPt.easing = QStringLiteral("hold");
                        combined.push_back(std::move(endPt));
                    }
                }
                for (const auto& p : existingPts) {
                    if (p.timeMsOr(0.0) > clipEnd) combined.push_back(p);
                }

                std::stable_sort(combined.begin(), combined.end(),
                                 [](const schema::AutomationLanePointsItem& a, const schema::AutomationLanePointsItem& b) {
                                     return a.timeMsOr(0.0) < b.timeMsOr(0.0);
                                 });
                existing = existing.withPoints(
                    schema::List<schema::AutomationLanePointsItem>(combined.begin(), combined.end()));
            }
        }
    }

    return schema::List<schema::AutomationLane>(base.begin(), base.end());
}

}  // namespace

std::vector<RowScheduleEntry> rowSchedule(const schema::StepRow& row, std::uint32_t seed, std::uint32_t cycle) {
    const int nSteps = static_cast<int>(row.steps.size());
    std::vector<const schema::StepCell*> stepPtrs;
    stepPtrs.reserve(static_cast<std::size_t>(nSteps));
    for (const auto& st : row.steps) stepPtrs.push_back(&st);

    const int start = rowLoopStart(row, nSteps);
    const int end = rowLoopEnd(row, start, nSteps);
    std::vector<int> active;
    active.reserve(static_cast<std::size_t>(std::max(0, end - start)));
    for (int i = start; i < end; ++i) {
        const auto& st = *stepPtrs[static_cast<std::size_t>(i)];
        if (!stepBool(st.skip, st.extras, "skip"_L1, false)) active.push_back(i);
    }
    if (active.empty()) return {};
    const auto rowIdUtf8 = row.idOr().toUtf8();
    const std::string playback = resolveRowPlayback(row);
    const int rowRateTicks = resolveRowRateTicks(row);
    const auto order =
        playOrder(static_cast<int>(active.size()), playback, seed, cycle,
                  rowKeyHash(std::string_view(rowIdUtf8.constData(), static_cast<std::size_t>(rowIdUtf8.size()))));
    std::vector<RowScheduleEntry> out;
    out.reserve(order.size());
    std::int64_t cursor = 0;
    for (int pos : order) {
        const int stepIndex = active[static_cast<std::size_t>(pos)];
        const int len = stepRateTicksForCell(*stepPtrs[static_cast<std::size_t>(stepIndex)], rowRateTicks);
        out.push_back(RowScheduleEntry{stepIndex, cursor, len});
        cursor += len;
    }
    return out;
}

std::int64_t patternMusicalLengthTicks(const schema::StepPattern& pattern, std::int64_t barTicks) {
    const auto cap =
        static_cast<std::uint64_t>(std::max<std::int64_t>(1, jsRoundInt64(64.0 * static_cast<double>(barTicks))));
    const std::uint32_t seed = readPatternSeed(pattern);
    std::uint64_t acc = 0;
    for (const auto& row : pattern.rows) {
        if (resolveRowPlayback(row) == "random") continue;
        const auto sched = rowSchedule(row, seed, 0u);
        std::uint64_t cycleLen = 0;
        for (const auto& e : sched) cycleLen += static_cast<std::uint64_t>(std::max(0, e.lengthTicks));
        if (cycleLen == 0) continue;
        if (acc == 0) {
            acc = cycleLen;
        } else {
            const std::uint64_t g = std::gcd(acc, cycleLen);
            const std::uint64_t q = acc / g;
            if (q >= cap || cycleLen >= cap || q > cap / cycleLen) return static_cast<std::int64_t>(cap);
            acc = q * cycleLen;
        }
        if (acc >= cap) return static_cast<std::int64_t>(cap);
    }
    if (acc == 0) {
        const int rawLen = pattern.has(schema::StepPattern::Field::LengthSteps)
                               ? static_cast<int>(pattern.lengthSteps)
                               : pattern.extras.value(u"lengthSteps").toInt(16);
        const std::uint64_t lenSteps = static_cast<std::uint64_t>(std::max(1, rawLen));
        const int rateTicks = pattern.has(schema::StepPattern::Field::StepRate)
                                  ? stepRateTicksEnum(pattern.stepRate)
                                  : stepRateTicksOrDefault(pattern.extras.value(u"stepRate").toString(QStringLiteral("1/16")));
        return static_cast<std::int64_t>(std::min(cap, lenSteps * static_cast<std::uint64_t>(rateTicks)));
    }
    return static_cast<std::int64_t>(acc);
}

StepKey resolveStepKey(const schema::StepKey& key) {
    const std::string mode = key.has(schema::StepKey::Field::Mode)
                                 ? (key.mode == schema::StepKeyMode::Minor ? "minor" : "major")
                                 : key.extras.value(u"mode").toString(QStringLiteral("major")).toStdString();
    if (key.has(schema::StepKey::Field::Tonic)) {
        return StepKey{floorMod(static_cast<int>(std::fmod(jsRound(static_cast<double>(key.tonic)), 12.0)), 12), mode};
    }
    if (!key.extras.isEmpty()) {
        const auto tv = key.extras.value(u"tonic");
        if (tv.isDouble()) {
            return StepKey{floorMod(static_cast<int>(std::fmod(jsRound(tv.toDouble()), 12.0)), 12), mode};
        }
        if (tv.isString()) {
            return StepKey{tonicToPc(tv.toString()).value_or(0), mode};
        }
    }
    return StepKey{0, mode};
}

StepKey resolveStepKey(const schema::MusicKey& key) {
    const std::string mode = key.has(schema::MusicKey::Field::Mode)
                                 ? (key.mode == schema::MusicKeyMode::Minor ? "minor" : "major")
                                 : key.extras.value(u"mode").toString(QStringLiteral("major")).toStdString();
    if (key.has(schema::MusicKey::Field::Tonic)) {
        return StepKey{tonicToPc(schema::toJsonString(key.tonic)).value_or(0), mode};
    }
    if (!key.extras.isEmpty()) {
        const auto tv = key.extras.value(u"tonic");
        if (tv.isDouble()) {
            return StepKey{floorMod(static_cast<int>(std::fmod(jsRound(tv.toDouble()), 12.0)), 12), mode};
        }
        if (tv.isString()) {
            return StepKey{tonicToPc(tv.toString()).value_or(0), mode};
        }
    }
    return StepKey{0, mode};
}

int kitPadPitch(int pad, const schema::MidiInstrument* instrument, const QJsonObject* rawInstrument) {
    if (instrument) {
        return std::visit(
            Overloaded{
                [pad](const schema::MidiInstrumentDrum& drum) {
                    const double base = drum.has(schema::MidiInstrumentDrum::Field::BaseNote)
                                            ? static_cast<double>(drum.baseNote)
                                            : drum.extras.value(u"baseNote").toDouble(36.0);
                    return clampInt(base + static_cast<double>(pad), 0, 127);
                },
                [pad](const schema::SamplerMidiInstrument& sampler) {
                    if (pad >= 0 && static_cast<std::size_t>(pad) < sampler.zones.size()) {
                        const auto& z = sampler.zones[static_cast<std::size_t>(pad)];
                        const int root = z.has(schema::SamplerZone::Field::RootNote)
                                             ? static_cast<int>(z.rootNote)
                                             : z.extras.value(u"rootNote").toInt(60);
                        return std::clamp(root, 0, 127);
                    }
                    return clampInt(36.0 + static_cast<double>(pad), 0, 127);
                },
                [pad](const QJsonValue& raw) { return kitPadPitchRaw(pad, raw.toObject()); },
                [pad](const auto&) { return clampInt(36.0 + static_cast<double>(pad), 0, 127); },
            },
            *instrument);
    }
    if (rawInstrument && !rawInstrument->isEmpty()) {
        return kitPadPitchRaw(pad, *rawInstrument);
    }
    return clampInt(36.0 + static_cast<double>(pad), 0, 127);
}

int kitStepPitchBend(int padPitch, const schema::StepCell& step) noexcept {
    const int baseOctave = static_cast<int>(std::floor(static_cast<double>(padPitch) / 12.0)) - 2;
    const auto oct = stepDoubleMaybe(step.octave, step.extras, "octave"_L1);
    const double octShift = oct.has_value() ? (*oct - baseOctave) * 12.0 : 0.0;
    const double note = stepDouble(step.note, step.extras, "note"_L1, 0.0);
    return clampInt(note + octShift, -48, 48);
}

std::optional<int> stepPitch(const schema::StepRow& row, const schema::StepCell& step, const StepPitchContext& ctx) {
    // Fast classification of assignment.
    enum class Kind { Note, Kit, Degree, Automation };
    Kind kind = Kind::Note;
    int kitPad = 0;
    double assignPitch = 60.0;
    double assignOctave = 3.0;
    std::string assignDegree;

    std::visit(
        Overloaded{
            [&](const schema::StepRowAssignmentAutomation&) { kind = Kind::Automation; },
            [&](const schema::StepRowAssignmentKit& k) {
                kind = Kind::Kit;
                kitPad = k.has(schema::StepRowAssignmentKit::Field::Pad)
                             ? static_cast<int>(k.pad)
                             : k.extras.value(u"pad").toInt(0);
            },
            [&](const schema::StepRowAssignmentDegree& d) {
                kind = Kind::Degree;
                assignDegree = d.has(schema::StepRowAssignmentDegree::Field::Degree)
                                   ? std::string(degreeView(d.degree))
                                   : d.extras.value(u"degree").toString().toStdString();
                assignOctave = d.has(schema::StepRowAssignmentDegree::Field::Octave)
                                   ? static_cast<double>(d.octave)
                                   : d.extras.value(u"octave").toDouble(3.0);
            },
            [&](const schema::StepRowAssignmentNote& n) {
                kind = Kind::Note;
                assignPitch = n.has(schema::StepRowAssignmentNote::Field::Pitch)
                                  ? static_cast<double>(n.pitch)
                                  : n.extras.value(u"pitch").toDouble(60.0);
            },
            [&](const schema::StepRowAssignmentMelodic& m) {
                kind = Kind::Note;
                assignPitch = m.has(schema::StepRowAssignmentMelodic::Field::Pitch)
                                  ? static_cast<double>(m.pitch)
                                  : m.extras.value(u"pitch").toDouble(60.0);
            },
            [&](const QJsonValue& raw) {
                const auto obj = raw.toObject();
                const auto t = obj.value(u"type").toString();
                if (t == u"automation") {
                    kind = Kind::Automation;
                } else if (t == u"kit") {
                    kind = Kind::Kit;
                    kitPad = obj.value(u"pad").toInt(0);
                } else if (t == u"degree") {
                    kind = Kind::Degree;
                    assignDegree = obj.value(u"degree").toString().toStdString();
                    assignOctave = obj.value(u"octave").toDouble(3.0);
                } else {
                    kind = Kind::Note;
                    assignPitch = obj.value(u"pitch").toDouble(60.0);
                }
            },
        },
        row.assignment);

    if (kind == Kind::Automation) return std::nullopt;
    if (kind == Kind::Kit) return kitPadPitch(kitPad, ctx.instrument, ctx.rawInstrument);

    const bool hasPattern = (ctx.pattern != nullptr);
    QString pitchSource;
    StepKey patternKey{0, "major"};
    if (hasPattern) {
        const auto& pat = *ctx.pattern;
        pitchSource = pat.has(schema::StepPattern::Field::PitchSource)
                          ? schema::toJsonString(pat.pitchSource)
                          : pat.extras.value(u"pitchSource").toString();
        if (pat.key) {
            patternKey = resolveStepKey(pat.key->get());
        } else if (!pat.extras.isEmpty() && pat.extras.contains(u"key")) {
            patternKey = resolveStepKey(pat.extras.value(u"key"));
        }
    }
    const StepKey projectKey = ctx.key.value_or(patternKey);
    const StepKey& activeKey = (pitchSource == u"key") ? projectKey : patternKey;

    const auto stepOctave = stepDoubleMaybe(step.octave, step.extras, "octave"_L1);
    const double stepNote = stepDouble(step.note, step.extras, "note"_L1, 0.0);

    double pitch = 0.0;
    if (kind == Kind::Degree) {
        if (hasPattern && pitchSource != u"chords") return std::nullopt;
        if (!ctx.chords) return std::nullopt;
        const auto* chord = chordAtTickTyped(*ctx.chords, ctx.docTick);
        if (!chord) return std::nullopt;
        const auto* qDef = chordQualityDefOf(*chord);
        if (!qDef) return std::nullopt;
        const int root = chord->has(schema::TimelineChord::Field::Root)
                             ? static_cast<int>(chord->root)
                             : chord->extras.value(u"root").toInt(0);
        const int keyMask = scaleMask(activeKey.tonic, activeKey.mode);
        const int semi = degreeSemitones(assignDegree, root, *qDef, keyMask);
        const double octave = stepOctave.value_or(assignOctave);
        pitch = static_cast<double>((octave + 2.0) * 12.0 + root + semi) + stepNote;
    } else {
        const double pc = std::fmod(std::fmod(assignPitch, 12.0) + 12.0, 12.0);
        const double base = stepOctave.has_value() ? (*stepOctave + 2.0) * 12.0 + pc : assignPitch;
        pitch = base + stepNote;
        if (hasPattern) {
            const auto& pat = *ctx.pattern;
            const bool noTranspose = pat.has(schema::StepPattern::Field::NoTranspose)
                                         ? pat.noTranspose
                                         : (!pat.extras.isEmpty() && pat.extras.value(u"noTranspose").toBool(false));
            if (pitchSource == u"key" && !noTranspose) {
                pitch += static_cast<double>(shortestTonicDelta(patternKey.tonic, projectKey.tonic));
            }
            const bool scaleQuant = pat.has(schema::StepPattern::Field::ScaleQuantize)
                                        ? pat.scaleQuantize
                                        : (!pat.extras.isEmpty() && pat.extras.value(u"scaleQuantize").toBool(false));
            if (scaleQuant) {
                const std::string patScale =
                    pat.has(schema::StepPattern::Field::Scale)
                        ? std::string(scaleIdView(pat.scale))
                        : pat.extras.value(u"scale").toString(QStringLiteral("chromatic")).toStdString();
                const std::string scaleId =
                    (patScale != "chromatic") ? patScale : (pitchSource == u"key" ? activeKey.mode : std::string("chromatic"));
                if (scaleId != "chromatic") {
                    const auto table = scaleRemap(scaleMask(activeKey.tonic, scaleId), 0);
                    pitch = static_cast<double>(remapNote(table, clampInt(pitch, 0, 127)));
                }
            }
        }
    }

    return clampInt(pitch, 0, 127);
}

QHash<QString, RowCycleState> parsePatternRowCycles(const QJsonValue& value) {
    QHash<QString, RowCycleState> out;
    if (!value.isObject()) return out;
    const auto obj = value.toObject();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        if (!it.value().isObject()) continue;
        const auto s = it.value().toObject();
        RowCycleState st;
        st.cycleOffset = s.value(u"cycleOffset").toDouble(0.0);
        if (s.value(u"lastCycle").isDouble()) st.lastCycle = s.value(u"lastCycle").toDouble();
        if (s.value(u"wanderPos").isDouble()) st.wanderPos = s.value(u"wanderPos").toDouble();
        out.insert(it.key(), st);
    }
    return out;
}

ExpandPatternResult expandPattern(const schema::StepPattern& pattern, const ExpandPatternContext& ctx) {
    const auto resourceError = [](const QString& message) {
        ExpandPatternResult err;
        err.error = message;
        return err;
    };
    if (ctx.loopLengthTicks && *ctx.loopLengthTicks > 0 &&
        std::ceil(std::max(0.0, ctx.clipLengthTicks) / std::max(1.0, jsRound(*ctx.loopLengthTicks))) > 16384) {
        return resourceError(QStringLiteral("Pattern expansion exceeds 16384 loop segments."));
    }
    for (const auto& row : pattern.rows) {
        if (row.steps.size() > 1 && resolveRowPlayback(row) == "wander") {
            const auto it = ctx.rowCycles.constFind(row.idOr());
            if (it != ctx.rowCycles.constEnd() && it->cycleOffset > 16384.0 && !it->wanderPos.has_value()) {
                return resourceError(QStringLiteral("Wander replay exceeds the work budget. Supply wanderPos."));
            }
        }
    }

    std::size_t occurrenceBudget = 262144;
    const auto segments = buildSegments(ctx.clipLengthTicks, ctx.loopLengthTicks, ctx.patternPhaseTicks);
    if (segments.empty() || pattern.rows.empty()) {
        return {};
    }

    bool hasSolo = false;
    for (const auto& row : pattern.rows) {
        if (rowSolo(row)) {
            hasSolo = true;
            break;
        }
    }

    const std::uint32_t seed = readPatternSeed(pattern);
    const double patMidiChannel = pattern.has(schema::StepPattern::Field::MidiChannel)
                                      ? static_cast<double>(pattern.midiChannel)
                                      : pattern.extras.value(u"midiChannel").toDouble(1.0);
    const double patSwing = pattern.has(schema::StepPattern::Field::Swing)
                                ? static_cast<double>(pattern.swing)
                                : pattern.extras.value(u"swing").toDouble(0.0);
    const std::string patSwingDiv =
        pattern.has(schema::StepPattern::Field::SwingDivision)
            ? (pattern.swingDivision == schema::StepSwingDivision::V_18 ? "1/8" : "1/16")
            : pattern.extras.value(u"swingDivision").toString(QStringLiteral("1/16")).toStdString();
    const bool patLegato = pattern.has(schema::StepPattern::Field::Legato)
                               ? pattern.legato
                               : (!pattern.extras.isEmpty() && pattern.extras.value(u"legato").toBool(false));

    std::vector<schema::MidiNote> notesVec;
    struct PendingLane {
        schema::MidiControllerLane lane;
        std::vector<schema::MidiControllerPoint> points;
    };
    std::vector<PendingLane> controllerLanes;
    QHash<QString, std::size_t> controllerIndex;
    std::vector<DerivedDeviceAutomation> deviceAutomation;

    StepPitchContext pitchCtx;
    pitchCtx.pattern = &pattern;
    pitchCtx.chords = ctx.chords;
    pitchCtx.key = ctx.key;
    pitchCtx.instrument = ctx.instrument;
    pitchCtx.rawInstrument = ctx.rawInstrument;

    std::vector<const schema::StepCell*> stepPtrs;
    std::vector<const TypedScheduledOccurrence*> chain;

    for (const auto& row : pattern.rows) {
        if (rowMute(row) || (hasSolo && !rowSolo(row))) continue;

        stepPtrs.clear();
        stepPtrs.reserve(row.steps.size());
        for (const auto& st : row.steps) stepPtrs.push_back(&st);

        const QString rowId = row.idOr();
        const auto rowIdUtf8 = rowId.toUtf8();
        const std::uint32_t rowKey =
            rowKeyHash(std::string_view(rowIdUtf8.constData(), static_cast<std::size_t>(rowIdUtf8.size())));
        const auto rowStateIt = ctx.rowCycles.constFind(rowId);
        const RowCycleState* rowState = (rowStateIt != ctx.rowCycles.constEnd()) ? &(*rowStateIt) : nullptr;

        const auto occurrences = rowSegmentOccurrencesTyped(row, stepPtrs, seed, segments, rowState, occurrenceBudget);
        if (occurrences.exceededBudget) {
            return resourceError(QStringLiteral("Pattern expansion exceeds 262144 scheduled steps."));
        }
        const auto& perSegment = occurrences.perSegment;
        const auto lastCycle = occurrences.lastCycle;

        // Check if automation row.
        const schema::StepAutomationTarget* autoTarget = nullptr;
        schema::StepAutomationTarget fallbackTarget;
        bool isAutomation = false;
        bool isKit = false;
        if (const auto* au = std::get_if<schema::StepRowAssignmentAutomation>(&row.assignment)) {
            isAutomation = true;
            if (au->has(schema::StepRowAssignmentAutomation::Field::Target)) {
                autoTarget = &au->target;
            } else {
                fallbackTarget = schema::fromJson_StepAutomationTarget(au->extras.value(u"target"));
                autoTarget = &fallbackTarget;
            }
        } else if (std::holds_alternative<schema::StepRowAssignmentKit>(row.assignment)) {
            isKit = true;
        } else if (const auto* raw = std::get_if<QJsonValue>(&row.assignment)) {
            const auto obj = raw->toObject();
            const auto t = obj.value(u"type").toString();
            if (t == u"automation") {
                isAutomation = true;
                fallbackTarget = schema::fromJson_StepAutomationTarget(obj.value(u"target"));
                autoTarget = &fallbackTarget;
            } else if (t == u"kit") {
                isKit = true;
            }
        }

        if (isAutomation) {
            const auto tInfo = inspectStepAutoTarget(*autoTarget);
            const double defaultVal = (tInfo.kind == u"cc" && tInfo.cc == 10) ? 64.0 : 0.0;
            const double rCh = rowMidiChannelMaybe(row).value_or(0.0);
            const double effectiveCh = (rCh != 0.0) ? rCh : (patMidiChannel != 0.0 ? patMidiChannel : 1.0);
            const double rowChannel = std::clamp(effectiveCh - 1.0, 0.0, 15.0);
            const QString autoMode = resolveRowAutomationMode(row);

            struct AutoPt {
                QString id;
                std::int64_t tick = 0;
                double value = 0.0;
            };
            std::vector<AutoPt> pts;
            for (std::size_t sIdx = 0; sIdx < segments.size(); ++sIdx) {
                const auto& seg = segments[sIdx];
                for (const auto& occ : perSegment[sIdx]) {
                    const auto& step = *occ.step;
                    if (!stepBool(step.on, step.extras, "on"_L1, false)) continue;
                    if (!conditionPassesTyped(step, occ.cycle, lastCycle)) continue;
                    const double chance = stepDouble(step.chance, step.extras, "chance"_L1, 100.0);
                    if (chance <= 0.0) continue;
                    if (chance < 100.0 &&
                        stepHash(seed, rowKey, static_cast<std::uint32_t>(occ.stepIndex),
                                 static_cast<std::uint32_t>(occ.cycle)) *
                                100.0 >=
                            chance) {
                        continue;
                    }
                    const std::int64_t swung = occ.rawStartTick + swingDelay(occ.rawStartTick, patSwingDiv, patSwing);
                    const std::int64_t offsetTicks = jsRoundInt64(
                        (stepDouble(step.offset, step.extras, "offset"_L1, 0.0) / 100.0) * static_cast<double>(occ.lengthTicks));
                    std::int64_t rawTick = swung + offsetTicks;
                    if (seg.phase == 0 && rawTick < 0) rawTick = 0;
                    if (rawTick < seg.phase || rawTick >= seg.phase + seg.segLen) continue;
                    const std::int64_t tick = seg.segStart + (rawTick - seg.phase);
                    const double val = stepValueMaybe(step).value_or(defaultVal);
                    pts.push_back(AutoPt{
                        QStringLiteral("pa:%1:%2:%3:%4").arg(rowId).arg(seg.segIdx).arg(occ.cycle).arg(occ.stepIndex),
                        tick, val == 0.0 ? 0.0 : val});
                }
            }
            if (pts.empty()) continue;
            std::stable_sort(pts.begin(), pts.end(), [](const AutoPt& a, const AutoPt& b) { return a.tick < b.tick; });
            std::vector<AutoPt> deduped;
            deduped.reserve(pts.size());
            for (const auto& pt : pts) {
                if (!deduped.empty() && deduped.back().tick == pt.tick) deduped.back() = pt;
                else deduped.push_back(pt);
            }

            if (tInfo.kind == u"device") {
                DerivedDeviceAutomation da;
                da.rowId = rowId;
                da.target = *autoTarget;
                da.automationMode = autoMode;
                da.points.reserve(deduped.size());
                for (const auto& pt : deduped) {
                    da.points.push_back(DeviceAutomationPoint{pt.tick, pt.value});
                }
                deviceAutomation.push_back(std::move(da));
            } else {
                const auto [lo, hi] = controllerValueRange(tInfo.kind);
                const int ccNum = (tInfo.kind == u"cc" && tInfo.cc >= 0) ? tInfo.cc : 0;
                const QString key = QStringLiteral("%1|%2|%3")
                                        .arg(tInfo.kind,
                                             tInfo.kind == u"cc" ? QString::number(ccNum) : QString{},
                                             QString::number(rowChannel));
                if (const auto it = controllerIndex.constFind(key); it != controllerIndex.constEnd()) {
                    auto& pl = controllerLanes[it.value()];
                    pl.points.reserve(pl.points.size() + deduped.size());
                    for (const auto& pt : deduped) {
                        schema::MidiControllerPoint cp;
                        cp.id = pt.id;
                        cp.tick = pt.tick;
                        cp.value = clampInt(pt.value, lo, hi);
                        pl.points.push_back(std::move(cp));
                    }
                    std::stable_sort(pl.points.begin(), pl.points.end(),
                                     [](const schema::MidiControllerPoint& a, const schema::MidiControllerPoint& b) {
                                         return a.tick < b.tick;
                                     });
                } else {
                    PendingLane pl;
                    pl.lane.id = QStringLiteral("p:%1").arg(rowId);
                    if (const auto kEnum = schema::fromJsonString_MidiControllerKind(tInfo.kind)) {
                        pl.lane.kind = *kEnum;
                    } else {
                        pl.lane.setOmitted(schema::MidiControllerLane::Field::Kind, true);
                        pl.lane.extras.insert(QStringLiteral("kind"), tInfo.kind);
                    }
                    if (rowChannel == std::floor(rowChannel)) {
                        pl.lane.channel = static_cast<int64_t>(rowChannel);
                    } else {
                        pl.lane.extras.insert(QStringLiteral("channel"), rowChannel);
                    }
                    pl.lane.interpolation = (autoMode == u"slide") ? schema::MidiControllerLaneInterpolation::Linear
                                                                   : schema::MidiControllerLaneInterpolation::Step;
                    if (tInfo.kind == u"cc") pl.lane.cc = ccNum;
                    pl.points.reserve(deduped.size());
                    for (const auto& pt : deduped) {
                        schema::MidiControllerPoint cp;
                        cp.id = pt.id;
                        cp.tick = pt.tick;
                        cp.value = clampInt(pt.value, lo, hi);
                        pl.points.push_back(std::move(cp));
                    }
                    controllerIndex.insert(key, controllerLanes.size());
                    controllerLanes.push_back(std::move(pl));
                }
            }
            continue;
        }

        const auto rowChOpt = rowMidiChannelMaybe(row);

        // Note, melodic, kit or degree row.
        for (std::size_t sIdx = 0; sIdx < segments.size(); ++sIdx) {
            const auto& seg = segments[sIdx];
            const auto& occs = perSegment[sIdx];
            for (std::size_t i = 0; i < occs.size(); ++i) {
                const auto& occ = occs[i];
                const auto& step = *occ.step;
                if (stepBool(step.tie, step.extras, "tie"_L1, false)) continue;
                if (!stepBool(step.on, step.extras, "on"_L1, false)) continue;
                if (!conditionPassesTyped(step, occ.cycle, lastCycle)) continue;
                const double chance = stepDouble(step.chance, step.extras, "chance"_L1, 100.0);
                if (chance <= 0.0) continue;
                if (chance < 100.0 &&
                    stepHash(seed, rowKey, static_cast<std::uint32_t>(occ.stepIndex),
                             static_cast<std::uint32_t>(occ.cycle)) *
                            100.0 >=
                        chance) {
                    continue;
                }

                // Tie chain (SQ12).
                chain.clear();
                chain.push_back(&occ);
                for (std::size_t j = i + 1; j < occs.size(); ++j) {
                    const auto& next = occs[j];
                    const auto& nStep = *next.step;
                    if (!stepBool(nStep.tie, nStep.extras, "tie"_L1, false)) break;
                    if (!conditionPassesTyped(nStep, next.cycle, lastCycle)) break;
                    const double nextChance = stepDouble(nStep.chance, nStep.extras, "chance"_L1, 100.0);
                    if (nextChance <= 0.0) break;
                    if (nextChance < 100.0 &&
                        stepHash(seed, rowKey, static_cast<std::uint32_t>(next.stepIndex),
                                 static_cast<std::uint32_t>(next.cycle)) *
                                100.0 >=
                            nextChance) {
                        break;
                    }
                    chain.push_back(&next);
                }

                const std::int64_t swung = occ.rawStartTick + swingDelay(occ.rawStartTick, patSwingDiv, patSwing);
                const std::int64_t offsetTicks = jsRoundInt64(
                    (stepDouble(step.offset, step.extras, "offset"_L1, 0.0) / 100.0) * static_cast<double>(occ.lengthTicks));
                std::int64_t rawTick = swung + offsetTicks;
                if (seg.phase == 0 && rawTick < 0) rawTick = 0;
                if (rawTick < seg.phase || rawTick >= seg.phase + seg.segLen) continue;

                const std::int64_t contentStart = seg.segStart + (rawTick - seg.phase);
                pitchCtx.docTick = ctx.clipStartDocTick + static_cast<double>(contentStart);
                const auto pitchOpt = stepPitch(row, step, pitchCtx);
                if (!pitchOpt) continue;
                const int pitch = *pitchOpt;

                const auto& lastOcc = *chain.back();
                const double lastGate = stepDouble(lastOcc.step->gate, lastOcc.step->extras, "gate"_L1, 100.0);
                const int repeat = clampInt(stepDouble(step.repeat, step.extras, "repeat"_L1, 1.0), 1, 16);
                const int velocity = clampInt(stepDouble(step.velocity, step.extras, "velocity"_L1, 100.0), 1, 127);
                const auto stepChOpt = stepDoubleMaybe(step.midiChannel, step.extras, "midiChannel"_L1);
                const double ch1 = stepChOpt.value_or(rowChOpt.value_or(patMidiChannel));
                const int channel = clampInt(ch1 - 1.0, 0, 15);
                const int kitBend = isKit ? kitStepPitchBend(pitch, step) : 0;

                auto makeNote = [&](QString id, int vel, std::int64_t st, std::int64_t dur) {
                    schema::MidiNote note;
                    note.id = std::move(id);
                    note.pitch = pitch;
                    note.velocity = vel;
                    note.startTick = st;
                    note.durationTick = dur;
                    note.editCold([&](schema::MidiNoteCold& cold) {
                        cold.channel = channel;
                        if (kitBend != 0) {
                            schema::MidiExpressionPoint ep;
                            ep.tick = 0;
                            ep.value = static_cast<double>(kitBend);
                            schema::MidiNoteExpression expr;
                            expr.pitch = schema::List<schema::MidiExpressionPoint>{ep};
                            cold.expression = schema::Box<schema::MidiNoteExpression>(std::move(expr));
                        }
                    });
                    return note;
                };

                if (repeat == 1) {
                    std::int64_t prefixTicks = 0;
                    for (std::size_t c = 0; c + 1 < chain.size(); ++c) prefixTicks += chain[c]->lengthTicks;
                    std::int64_t durationTick = std::max<std::int64_t>(
                        1, prefixTicks + jsRoundInt64((static_cast<double>(lastOcc.lengthTicks) * lastGate) / 100.0));
                    if (patLegato && lastGate == 100.0) durationTick += 1;
                    const std::int64_t maxDur = seg.segEnd - contentStart;
                    if (maxDur <= 0) continue;
                    if (durationTick > maxDur) durationTick = maxDur;
                    notesVec.push_back(makeNote(
                        QStringLiteral("p:%1:%2:%3:%4:0").arg(rowId).arg(seg.segIdx).arg(occ.cycle).arg(occ.stepIndex),
                        velocity, contentStart, durationTick));
                } else {
                    std::int64_t chainLen = 0;
                    for (const auto* c : chain) chainLen += c->lengthTicks;
                    const auto positions =
                        repeatPositions(chainLen, repeat, stepDouble(step.distribution, step.extras, "distribution"_L1, 0.0));
                    const auto velocities =
                        repeatVelocities(velocity, repeat, stepDouble(step.velocityRamp, step.extras, "velocityRamp"_L1, 0.0),
                                         stepDouble(step.velocityCurve, step.extras, "velocityCurve"_L1, 0.0));
                    for (int k = 0; k < repeat; ++k) {
                        const std::int64_t subStart = contentStart + positions[static_cast<std::size_t>(k)];
                        if (subStart >= seg.segEnd) break;
                        const std::int64_t nextPos =
                            (k + 1 < repeat) ? positions[static_cast<std::size_t>(k) + 1] : chainLen;
                        const std::int64_t subSpan =
                            std::max<std::int64_t>(1, nextPos - positions[static_cast<std::size_t>(k)]);
                        std::int64_t subDur =
                            std::max<std::int64_t>(1, jsRoundInt64((static_cast<double>(subSpan) * lastGate) / 100.0));
                        if (patLegato && lastGate == 100.0) subDur += 1;
                        const std::int64_t maxDur = seg.segEnd - subStart;
                        if (maxDur <= 0) continue;
                        if (subDur > maxDur) subDur = maxDur;
                        notesVec.push_back(makeNote(
                            QStringLiteral("p:%1:%2:%3:%4:%5")
                                .arg(rowId)
                                .arg(seg.segIdx)
                                .arg(occ.cycle)
                                .arg(occ.stepIndex)
                                .arg(k),
                            velocities[static_cast<std::size_t>(k)], subStart, subDur));
                    }
                }
            }
        }
    }

    sortTypedNotes(notesVec);

    std::vector<schema::MidiControllerLane> lanesOut;
    lanesOut.reserve(controllerLanes.size());
    for (auto& pl : controllerLanes) {
        pl.lane.points = schema::List<schema::MidiControllerPoint>(pl.points.begin(), pl.points.end());
        lanesOut.push_back(std::move(pl.lane));
    }

    ExpandPatternResult out;
    out.notes = schema::List<schema::MidiNote>(notesVec.begin(), notesVec.end());
    out.controllers = schema::List<schema::MidiControllerLane>(lanesOut.begin(), lanesOut.end());
    out.deviceAutomation = std::move(deviceAutomation);
    return out;
}

std::optional<ExpandPatternResult> expandPatternClip(const schema::TimelineClip& clip, const schema::Document* doc,
                                                     std::optional<double> overrideBpm) {
    if (!clip.pattern().has_value()) return std::nullopt;
    const double bpm = resolveDocBpmTyped(doc, overrideBpm);
    const double offsetMs = resolveDocOffsetMsTyped(doc);
    const std::int64_t clipLengthTicks =
        std::max<std::int64_t>(0, jsRoundInt64(msToTicks(clip.durationMsOr(0.0), bpm)));
    const auto loopMs = activeLoopMsOfTyped(clip);
    const std::int64_t inPointTicks = std::max<std::int64_t>(0, jsRoundInt64(msToTicks(clipInPointMs(clip), bpm)));
    const std::int64_t patternPhaseTicks = jsRoundInt64(clipPatternPhaseTicks(clip)) + inPointTicks;
    const std::int64_t clipStartDocTick = jsRoundInt64(msToTicks(clip.startMsOr(0.0) - offsetMs, bpm));

    ExpandPatternContext ctx;
    ctx.clipLengthTicks = static_cast<double>(clipLengthTicks);
    ctx.patternPhaseTicks = static_cast<double>(patternPhaseTicks);
    ctx.clipStartDocTick = static_cast<double>(clipStartDocTick);
    if (loopMs.has_value()) {
        ctx.loopLengthTicks = static_cast<double>(std::max<std::int64_t>(1, jsRoundInt64(msToTicks(*loopMs, bpm))));
    }
    if (clip.patternRowCycles().has_value()) {
        ctx.rowCycles = parsePatternRowCycles(*clip.patternRowCycles());
    } else if (!clip.extras.isEmpty() && clip.extras.value(u"patternRowCycles").isObject()) {
        ctx.rowCycles = parsePatternRowCycles(clip.extras.value(u"patternRowCycles"));
    }
    ctx.key = resolveDocKeyTyped(doc);

    const schema::List<schema::TimelineChord> emptyChords;
    QJsonObject rawInstHolder;
    if (doc) {
        const QString trackId = clip.trackIdOr();
        bool foundChordTrack = false;
        for (const auto& box : doc->tracks) {
            const auto& t = box.get();
            if (t.idOr() == trackId) {
                if (t.instrument) {
                    ctx.instrument = &t.instrument->get();
                } else if (!t.extras.isEmpty() && t.extras.value(u"instrument").isObject()) {
                    rawInstHolder = t.extras.value(u"instrument").toObject();
                    ctx.rawInstrument = &rawInstHolder;
                }
            }
            if (t.typeOr() == u"chord" && !foundChordTrack) {
                foundChordTrack = true;
                ctx.chords = t.chords ? &(*t.chords) : &emptyChords;
            }
        }
    }

    return expandPattern(clip.pattern()->get(), ctx);
}

std::optional<ExpandPatternResult> expandPatternClipForPlayback(const schema::TimelineClip& clip,
                                                                const schema::Document* doc,
                                                                std::optional<double> overrideBpm) {
    if (!clip.pattern().has_value()) return std::nullopt;
    auto expanded = expandPatternClip(clip, doc, overrideBpm);
    if (!expanded) return std::nullopt;
    const double bpm = resolveDocBpmTyped(doc, overrideBpm);
    const double offsetMs = resolveDocOffsetMsTyped(doc);

    double qStrength = 0.0;
    const bool hasQuantize = quantizeGridTicksOfClip(clip, qStrength).has_value();
    const bool hasRegionParams =
        (clipTransposeDouble(clip) != 0.0) || (clipVelocityOffsetDouble(clip) != 0.0) || hasQuantize;
    if (!hasRegionParams) return expanded;

    expanded->notes = applyMidiRegionParamsToExpandedNotesTyped(expanded->notes, clip, bpm, offsetMs);
    const int transpose = clampInt(clipTransposeDouble(clip), -127, 127);
    if (transpose != 0 && !expanded->controllers.empty()) {
        std::vector<schema::MidiControllerLane> nextCtrl;
        nextCtrl.reserve(expanded->controllers.size());
        for (auto lane : expanded->controllers) {
            if (lane.kindOr() == u"polyPressure" && lane.pitch.has_value()) {
                lane.pitch = std::clamp(static_cast<int>(*lane.pitch) + transpose, 0, 127);
            }
            nextCtrl.push_back(std::move(lane));
        }
        expanded->controllers = schema::List<schema::MidiControllerLane>(nextCtrl.begin(), nextCtrl.end());
    }
    return expanded;
}

schema::List<schema::AutomationLane> deriveTrackAutomationFromPatterns(const schema::TimelineTrack& track,
                                                                       std::span<const schema::TimelineClip> clips,
                                                                       const schema::Document* doc) {
    std::vector<const schema::TimelineClip*> ptrs;
    ptrs.reserve(clips.size());
    for (const auto& c : clips) ptrs.push_back(&c);
    return deriveTrackAutomationImpl(track, ptrs, doc);
}

schema::List<schema::AutomationLane> deriveTrackAutomationFromPatterns(const schema::TimelineTrack& track,
                                                                       const schema::Rows<schema::TimelineClip>& clips,
                                                                       const schema::Document* doc) {
    std::vector<const schema::TimelineClip*> ptrs;
    ptrs.reserve(clips.size());
    for (const auto& box : clips) ptrs.push_back(&box.get());
    return deriveTrackAutomationImpl(track, ptrs, doc);
}

MidiToPatternResult midiToPattern(const schema::List<schema::MidiNote>& notes,
                                  const schema::List<schema::MidiControllerLane>& controllers,
                                  const MidiToPatternOptions& options) {
    if (options.invalidStepRate) {
        return {std::nullopt, 0, 0, QStringLiteral("Invalid stepRate.")};
    }
    QString stepRateStr = QStringLiteral("1/16");
    schema::StepRate stepRateEnum = schema::StepRate::V_116;
    if (options.stepRate.has_value()) {
        const auto parsedRate = schema::fromJsonString_StepRate(*options.stepRate);
        if (!parsedRate) {
            return {std::nullopt, 0, 0, QStringLiteral("Invalid stepRate.")};
        }
        stepRateStr = *options.stepRate;
        stepRateEnum = *parsedRate;
    }
    const int stepTicks = stepRateTicksEnum(stepRateEnum);
    const double windowStart = options.windowStartTick;
    const double clipLengthTicks = options.clipLengthTicks;
    const int rawSteps =
        clampInt(std::ceil(std::max(1.0, clipLengthTicks) / static_cast<double>(stepTicks)), 1, kStepPatternMaxSteps);
    const int lengthSteps = std::clamp(rawSteps, 1, kStepPatternMaxSteps);
    const double windowEnd = windowStart + clipLengthTicks;

    std::unordered_map<int, std::vector<const schema::MidiNote*>> byPitch;
    for (const auto& n : notes) {
        if (n.mutedOr(false)) continue;
        const double st = n.has(schema::MidiNote::Field::StartTick) ? static_cast<double>(n.startTick)
                                                                    : n.extras.value(u"startTick").toDouble(-1.0);
        if (st >= windowStart && st < windowEnd) {
            const int pitch = n.has(schema::MidiNote::Field::Pitch) ? static_cast<int>(n.pitch)
                                                                    : n.extras.value(u"pitch").toInt(60);
            byPitch[pitch].push_back(&n);
        }
    }
    std::vector<int> pitches;
    pitches.reserve(byPitch.size());
    for (const auto& [p, _] : byPitch) pitches.push_back(p);
    std::sort(pitches.begin(), pitches.end(), std::greater<int>{});

    const auto noteStart = [](const schema::MidiNote& n) {
        return n.has(schema::MidiNote::Field::StartTick) ? static_cast<double>(n.startTick)
                                                         : n.extras.value(u"startTick").toDouble(0.0);
    };
    const auto noteVel = [](const schema::MidiNote& n) {
        return n.has(schema::MidiNote::Field::Velocity) ? static_cast<int>(n.velocity)
                                                        : n.extras.value(u"velocity").toInt(100);
    };
    const auto noteDur = [stepTicks](const schema::MidiNote& n) {
        return n.has(schema::MidiNote::Field::DurationTick)
                   ? static_cast<double>(n.durationTick)
                   : n.extras.value(u"durationTick").toDouble(static_cast<double>(stepTicks));
    };
    const auto noteChan = [](const schema::MidiNote& n) {
        return n.channel().has_value() ? static_cast<int>(*n.channel()) : n.extras.value(u"channel").toInt(0);
    };

    // Pre-extract drum/sampler info once outside the pitch loop.
    enum class InstKind { None, Drum, Sampler };
    InstKind instKind = InstKind::None;
    int drumBaseNote = 36;
    int drumPadCount = 0;
    std::vector<int> samplerRootNotes;
    auto inspectRawInst = [&](const QJsonObject& raw) {
        const auto t = raw.value(u"type").toString();
        if (t == u"drum") {
            instKind = InstKind::Drum;
            drumBaseNote = raw.value(u"baseNote").toInt(36);
            drumPadCount = static_cast<int>(raw.value(u"pads").toArray().size());
        } else if (t == u"sampler") {
            instKind = InstKind::Sampler;
            const auto zones = raw.value(u"zones").toArray();
            for (qsizetype z = 0; z < zones.size() && z < 16; ++z) {
                samplerRootNotes.push_back(zones.at(z).toObject().value(u"rootNote").toInt(-1));
            }
        }
    };
    if (options.instrument) {
        std::visit(
            Overloaded{
                [&](const schema::MidiInstrumentDrum& drum) {
                    instKind = InstKind::Drum;
                    drumBaseNote = drum.has(schema::MidiInstrumentDrum::Field::BaseNote)
                                       ? static_cast<int>(drum.baseNote)
                                       : drum.extras.value(u"baseNote").toInt(36);
                    drumPadCount = static_cast<int>(drum.pads.size());
                },
                [&](const schema::SamplerMidiInstrument& sampler) {
                    instKind = InstKind::Sampler;
                    const std::size_t n = std::min<std::size_t>(sampler.zones.size(), 16);
                    samplerRootNotes.reserve(n);
                    for (std::size_t z = 0; z < n; ++z) {
                        const auto& zone = sampler.zones[z];
                        samplerRootNotes.push_back(zone.has(schema::SamplerZone::Field::RootNote)
                                                       ? static_cast<int>(zone.rootNote)
                                                       : zone.extras.value(u"rootNote").toInt(-1));
                    }
                },
                [&](const QJsonValue& raw) { inspectRawInst(raw.toObject()); },
                [](const auto&) {},
            },
            *options.instrument);
    } else if (options.rawInstrument && !options.rawInstrument->isEmpty()) {
        inspectRawInst(*options.rawInstrument);
    }

    int droppedNotes = 0;
    int mergedCollisions = 0;
    std::vector<schema::StepRow> rowsVec;
    int rowCounter = 0;
    auto nextRowId = [&rowCounter]() { return QStringLiteral("row_%1").arg(++rowCounter); };

    const std::vector<schema::StepEditMode> noteSubrows{schema::StepEditMode::Velocity, schema::StepEditMode::Gate};
    const std::vector<schema::StepEditMode> autoSubrows{schema::StepEditMode::Value};

    for (int pitch : pitches) {
        auto& pitchNotes = byPitch[pitch];
        if (static_cast<int>(rowsVec.size()) >= kStepPatternMaxRows) {
            droppedNotes += static_cast<int>(pitchNotes.size());
            continue;
        }
        std::stable_sort(pitchNotes.begin(), pitchNotes.end(),
                         [&](const schema::MidiNote* a, const schema::MidiNote* b) { return noteStart(*a) < noteStart(*b); });

        struct Placed {
            int idx = 0;
            const schema::MidiNote* note = nullptr;
            int offset = 0;
        };
        std::vector<Placed> placed;
        std::unordered_map<int, std::size_t> byStep;
        for (const auto* note : pitchNotes) {
            const double rel = noteStart(*note) - windowStart;
            if (rel < 0.0 || rel >= static_cast<double>(lengthSteps * stepTicks)) {
                ++droppedNotes;
                continue;
            }
            const int idx = std::min(lengthSteps - 1, clampInt(rel / static_cast<double>(stepTicks), 0, lengthSteps));
            const double rem = rel - static_cast<double>(idx * stepTicks);
            const int offset = clampInt((rem / static_cast<double>(stepTicks)) * 100.0, -50, 50);
            if (const auto it = byStep.find(idx); it != byStep.end()) {
                ++mergedCollisions;
                if (noteVel(*note) > noteVel(*placed[it->second].note)) {
                    placed[it->second].note = note;
                    placed[it->second].offset = offset;
                }
            } else {
                byStep.emplace(idx, placed.size());
                placed.push_back(Placed{idx, note, offset});
            }
        }
        if (placed.empty()) continue;
        std::sort(placed.begin(), placed.end(), [](const Placed& a, const Placed& b) { return a.idx < b.idx; });

        std::vector<schema::StepCell> stepsVec(static_cast<std::size_t>(lengthSteps));
        for (std::size_t p = 0; p < placed.size(); ++p) {
            const auto& entry = placed[p];
            const int nextNoteIdx = (p + 1 < placed.size()) ? placed[p + 1].idx : lengthSteps;
            const int maxSpan = std::max(1, nextNoteIdx - entry.idx);
            const double durTick = noteDur(*entry.note);
            const int desiredSpan = clampInt(std::ceil(durTick / static_cast<double>(stepTicks)), 1, maxSpan);
            const int span = std::min(maxSpan, desiredSpan);
            const int rawCh1 = noteChan(*entry.note) + 1;
            const int vel = clampInt(static_cast<double>(noteVel(*entry.note)), 1, 127);

            schema::StepCell st;
            st.on = true;
            if (vel != 100) st.velocity = vel;
            if (entry.offset != 0) st.offset = entry.offset;
            if (rawCh1 != 1) st.midiChannel = clampInt(static_cast<double>(rawCh1), 1, 16);

            if (span == 1) {
                const int gate = clampInt((durTick / static_cast<double>(stepTicks)) * 100.0, 1, 100);
                if (gate != 100) st.gate = gate;
                stepsVec[static_cast<std::size_t>(entry.idx)] = std::move(st);
            } else {
                stepsVec[static_cast<std::size_t>(entry.idx)] = std::move(st);
                for (int k = 1; k < span; ++k) {
                    const bool isLast = (k == span - 1);
                    const double tailTicks = durTick - static_cast<double>((span - 1) * stepTicks);
                    const int gate = isLast ? clampInt((tailTicks / static_cast<double>(stepTicks)) * 100.0, 1, 100) : 100;
                    schema::StepCell tieCell;
                    tieCell.tie = true;
                    if (gate != 100) tieCell.gate = gate;
                    stepsVec[static_cast<std::size_t>(entry.idx) + static_cast<std::size_t>(k)] = std::move(tieCell);
                }
            }
        }

        schema::StepRowAssignment assignment;
        bool matchedKit = false;
        if (instKind == InstKind::Drum) {
            const int pad = pitch - drumBaseNote;
            if (pad >= 0 && pad < drumPadCount) {
                schema::StepRowAssignmentKit k;
                k.type = QStringLiteral("kit");
                k.pad = pad;
                assignment = std::move(k);
                matchedKit = true;
            }
        } else if (instKind == InstKind::Sampler) {
            for (std::size_t z = 0; z < samplerRootNotes.size(); ++z) {
                if (samplerRootNotes[z] == pitch) {
                    schema::StepRowAssignmentKit k;
                    k.type = QStringLiteral("kit");
                    k.pad = static_cast<int64_t>(z);
                    assignment = std::move(k);
                    matchedKit = true;
                    break;
                }
            }
        }
        if (!matchedKit) {
            schema::StepRowAssignmentNote n;
            n.type = QStringLiteral("note");
            n.pitch = pitch;
            assignment = std::move(n);
        }

        schema::StepRow row;
        row.id = nextRowId();
        row.assignment = std::move(assignment);
        row.mute = false;
        row.solo = false;
        row.lengthSteps = lengthSteps;
        row.loopStart = 0;
        row.loopEnd = lengthSteps;
        row.stepRate = stepRateEnum;
        row.playback = schema::StepPlaybackMode::Forward;
        row.midiChannel = 1;
        row.automationMode = schema::StepAutomationMode::Latch;
        row.subrows = noteSubrows;
        row.steps = schema::List<schema::StepCell>(stepsVec.begin(), stepsVec.end());
        rowsVec.push_back(std::move(row));
    }

    for (const auto& lane : controllers) {
        if (static_cast<int>(rowsVec.size()) >= kStepPatternMaxRows) break;
        const QString kind = lane.kindOr();
        schema::StepAutomationTarget target;
        if (kind == u"cc" && (lane.cc.has_value() || lane.extras.value(u"cc").isDouble())) {
            schema::StepAutomationTargetCc t;
            t.kind = QStringLiteral("cc");
            t.cc = lane.cc.has_value() ? *lane.cc : lane.extras.value(u"cc").toInt();
            target = std::move(t);
        } else if (kind == u"pitchBend") {
            schema::StepAutomationTargetPitchBend t;
            t.kind = QStringLiteral("pitchBend");
            target = std::move(t);
        } else if (kind == u"channelPressure") {
            schema::StepAutomationTargetChannelPressure t;
            t.kind = QStringLiteral("channelPressure");
            target = std::move(t);
        } else {
            continue;
        }

        std::vector<schema::StepCell> stepsVec;
        stepsVec.reserve(static_cast<std::size_t>(lengthSteps));
        bool anyOn = false;
        for (int i = 0; i < lengthSteps; ++i) {
            const double s0 = windowStart + static_cast<double>(i * stepTicks);
            const double s1 = s0 + static_cast<double>(stepTicks);
            std::optional<double> firstInStep;
            for (const auto& p : lane.points) {
                const double t = p.has(schema::MidiControllerPoint::Field::Tick)
                                     ? static_cast<double>(p.tick)
                                     : p.extras.value(u"tick").toDouble(0.0);
                if (t >= s0 && t < s1) {
                    firstInStep = p.has(schema::MidiControllerPoint::Field::Value)
                                      ? static_cast<double>(p.value)
                                      : p.extras.value(u"value").toDouble(0.0);
                    break;
                }
            }
            if (!firstInStep.has_value()) {
                stepsVec.emplace_back();
                continue;
            }
            const double val = controllerValueAtTyped(lane, s0).value_or(*firstInStep);
            const double rounded = static_cast<double>(jsRoundInt64(val));
            schema::StepCell cell;
            cell.on = true;
            cell.value = (rounded == 0.0) ? 0.0 : rounded;
            stepsVec.push_back(std::move(cell));
            anyOn = true;
        }
        if (!anyOn) continue;

        schema::StepRowAssignmentAutomation au;
        au.type = QStringLiteral("automation");
        au.target = std::move(target);

        const int laneChan =
            lane.channel.has_value() ? static_cast<int>(*lane.channel) : lane.extras.value(u"channel").toInt(0);

        schema::StepRow row;
        row.id = nextRowId();
        row.assignment = std::move(au);
        row.mute = false;
        row.solo = false;
        row.lengthSteps = lengthSteps;
        row.loopStart = 0;
        row.loopEnd = lengthSteps;
        row.stepRate = stepRateEnum;
        row.playback = schema::StepPlaybackMode::Forward;
        row.midiChannel = clampInt(static_cast<double>(laneChan + 1), 1, 16);
        row.automationMode =
            (lane.interpolationOr() == u"step") ? schema::StepAutomationMode::Latch : schema::StepAutomationMode::Slide;
        row.subrows = autoSubrows;
        row.steps = schema::List<schema::StepCell>(stepsVec.begin(), stepsVec.end());
        rowsVec.push_back(std::move(row));
    }

    const std::uint32_t seed = options.seed.has_value() ? readSeedDouble(*options.seed, 1u) : 1u;

    schema::StepPattern pat;
    pat.version = 1;
    pat.seed = seed;
    pat.lengthSteps = lengthSteps;
    pat.stepRate = stepRateEnum;
    pat.playback = schema::StepPlaybackMode::Forward;
    pat.legato = false;
    pat.swing = 0;
    pat.swingDivision = schema::StepSwingDivision::V_116;
    pat.pitchSource = schema::StepPitchSource::Off;
    pat.scale = schema::StepScaleId::Chromatic;
    pat.noTranspose = false;
    pat.scaleQuantize = false;
    pat.midiChannel = 1;
    pat.automationMode = schema::StepAutomationMode::Latch;
    pat.mono = false;
    pat.name = options.name.value_or(QStringLiteral("Pattern"));
    pat.rows = schema::List<schema::StepRow>(rowsVec.begin(), rowsVec.end());

    return {std::move(pat), droppedNotes, mergedCollisions, std::nullopt};
}

PatternStepSpans patternStepSpans(const schema::TimelineClip& clip, double bpm) {
    PatternStepSpans out;
    if (!clip.pattern().has_value()) return out;
    const double safeBpm = (std::isfinite(bpm) && bpm > 0.0) ? bpm : 120.0;
    out.ticksPerMs = msToTicks(1.0, safeBpm);
    out.clipLengthTicks = std::max<std::int64_t>(0, jsRoundInt64(msToTicks(clip.durationMsOr(0.0), safeBpm)));
    const auto loopMs = activeLoopMsOfTyped(clip);
    std::optional<double> loopTicks;
    if (loopMs) loopTicks = static_cast<double>(std::max<std::int64_t>(1, jsRoundInt64(msToTicks(*loopMs, safeBpm))));
    const std::int64_t inPointTicks = std::max<std::int64_t>(0, jsRoundInt64(msToTicks(clipInPointMs(clip), safeBpm)));
    const double phase = static_cast<double>(jsRoundInt64(clipPatternPhaseTicks(clip)) + inPointTicks);
    if (loopTicks && std::ceil(static_cast<double>(out.clipLengthTicks) / *loopTicks) > 16384) return out;
    const auto segments = buildSegments(static_cast<double>(out.clipLengthTicks), loopTicks, phase);
    const auto& pattern = clip.pattern()->get();
    const std::uint32_t seed = readPatternSeed(pattern);
    QHash<QString, RowCycleState> rowCycles;
    if (clip.patternRowCycles().has_value()) {
        rowCycles = parsePatternRowCycles(*clip.patternRowCycles());
    } else if (!clip.extras.isEmpty() && clip.extras.value(u"patternRowCycles").isObject()) {
        rowCycles = parsePatternRowCycles(clip.extras.value(u"patternRowCycles"));
    }
    std::size_t budget = 262144;
    std::vector<const schema::StepCell*> stepPtrs;
    for (const auto& row : pattern.rows) {
        const auto rowId = row.idOr();
        stepPtrs.clear();
        stepPtrs.reserve(row.steps.size());
        for (const auto& st : row.steps) stepPtrs.push_back(&st);
        const auto it = rowCycles.constFind(rowId);
        const RowCycleState* rowState = (it != rowCycles.constEnd()) ? &(*it) : nullptr;
        TypedRowOccurrencesResult occurrences;
        try {
            occurrences = rowSegmentOccurrencesTyped(row, stepPtrs, seed, segments, rowState, budget);
        } catch (const std::exception&) {
            continue;
        }
        if (occurrences.exceededBudget) break;
        std::vector<StepSpan> spans;
        for (std::size_t s = 0; s < segments.size() && s < occurrences.perSegment.size(); ++s) {
            const auto& seg = segments[s];
            for (const auto& occ : occurrences.perSegment[s]) {
                const std::int64_t lo = std::max(occ.rawStartTick, seg.phase);
                const std::int64_t hi = std::min(occ.rawStartTick + occ.lengthTicks, seg.phase + seg.segLen);
                if (hi <= lo) continue;
                spans.push_back(StepSpan{seg.segStart + lo - seg.phase, seg.segStart + hi - seg.phase, occ.stepIndex});
            }
        }
        out.rows.insert(rowId, std::move(spans));
    }
    return out;
}

PatternStepSpans patternStepSpans(const schema::TimelineClip& clip, const schema::Document* doc) {
    return patternStepSpans(clip, resolveDocBpmTyped(doc));
}

}  // namespace nt::midi
