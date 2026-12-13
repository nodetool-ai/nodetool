#pragma once
// Scale and chord tables (mirrors packages/timeline/src/harmony/{scales,chords}.ts).
// Shared by step pattern expansion and clip harmony.

#include <algorithm>
#include <array>
#include <cstddef>
#include <limits>
#include <string_view>

namespace nt::midi::harmony {

inline int pitchClass(int a, int m) noexcept { return ((a % m) + m) % m; }


struct ScaleDef {
    std::string_view id;
    std::array<int, 8> iv;
    std::size_t count;
};

inline constexpr std::array<ScaleDef, 19> kScales{{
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
inline constexpr std::size_t kChordCandidateCount = 16;

inline const ScaleDef* findScale(std::string_view id) noexcept {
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

inline constexpr std::array<ChordQualityDef, 28> kChordQualities{{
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

inline const ChordQualityDef* findChordQuality(std::string_view id) noexcept {
    for (const auto& q : kChordQualities) {
        if (q.id == id) return &q;
    }
    return nullptr;
}

inline int popcount12(int m) noexcept {
    int n = 0;
    for (int b = m & 0xfff; b != 0; b &= b - 1) ++n;
    return n;
}

inline int scaleMask(int root, std::string_view scaleId) noexcept {
    const auto* def = findScale(scaleId);
    if (!def) def = &kScales[0];
    int m = 0;
    for (std::size_t i = 0; i < def->count; ++i) {
        m |= (1 << pitchClass(root + def->iv[i], 12));
    }
    return m;
}

inline int chordMask(int root, const ChordQualityDef& q) noexcept {
    int m = 0;
    for (std::size_t i = 0; i < q.count; ++i) {
        m |= (1 << pitchClass(root + q.iv[i], 12));
    }
    return m;
}

inline const ScaleDef& chordScale(int root, const ChordQualityDef& q, int keyMask) noexcept {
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

inline std::array<int, 12> scaleRemap(int mask, int prefer = 0) noexcept {
    auto has = [](int pc, int m) noexcept -> bool { return ((m >> pitchClass(pc, 12)) & 1) == 1; };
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

inline int remapNote(const std::array<int, 12>& table, int note) noexcept {
    return std::clamp(note + table[static_cast<std::size_t>(pitchClass(note, 12))], 0, 127);
}

// The key scale on `key` that holds the most tick-weighted chord tones
// (scales.ts keyScale). `maskOf(c)` is a chord's tone mask, `ticksOf(c)` its length.
template <typename Range, typename MaskOf, typename TicksOf>
std::string_view keyScale(const Range& chords, int key, MaskOf maskOf, TicksOf ticksOf) {
    static constexpr std::array<std::string_view, 7> candidates{"minor", "major", "dorian", "mixolydian",
                                                                "phrygian", "lydian", "harmMinor"};
    std::string_view best = candidates[0];
    double bestMiss = std::numeric_limits<double>::infinity();
    for (const auto id : candidates) {
        const int k = scaleMask(key, id);
        double miss = 0;
        for (const auto& c : chords) miss += static_cast<double>(ticksOf(c)) * popcount12(maskOf(c) & ~k);
        if (miss < bestMiss) {
            best = id;
            bestMiss = miss;
        }
    }
    return best;
}

}  // namespace nt::midi::harmony
