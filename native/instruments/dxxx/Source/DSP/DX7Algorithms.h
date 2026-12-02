#pragma once

#include <array>
#include <cstdint>

namespace dxxx {

/**
 * Exact specification of all 32 Yamaha DX7 FM Algorithms.
 *
 * Operator indices are 0..5 corresponding to DX7 Operators OP1..OP6.
 * In DX7 diagrams, OP6 is at the top/right and OP1 is at the bottom/left.
 * Operators are ALWAYS evaluated in reverse order (OP6 -> OP5 -> OP4 -> OP3 -> OP2 -> OP1),
 * matching the hardware YM21280 OPS pipeline!
 *
 * For each operator op in 0..5:
 *   modMask[op]: bitmask of which higher operators modulate `op` (bit k = OP(k+1)).
 *   isCarrier:   bitmask of which operators sum to the audio output.
 *   fbOp:        which operator (0..5) receives the feedback signal.
 *   fbSrc:       which operator (0..5) sources the feedback signal (usually == fbOp;
 *                for Algorithms 4 and 6, feedback spans a multi-op loop: Alg 4: OP4->OP6, Alg 6: OP5->OP6).
 */
struct DX7AlgorithmSpec {
    uint8_t carrierMask;             // bit i = OP(i+1) is a carrier
    uint8_t fbDestOp;                // 0..5 (destination of feedback)
    uint8_t fbSourceOp;              // 0..5 (source of feedback)
    std::array<uint8_t, 6> modMask;  // modMask[op]: bitmask of modulators feeding op
};

// Bit helpers for readability (OP1=bit0 .. OP6=bit5)
namespace opbit {
    constexpr uint8_t OP1 = 1 << 0;
    constexpr uint8_t OP2 = 1 << 1;
    constexpr uint8_t OP3 = 1 << 2;
    constexpr uint8_t OP4 = 1 << 3;
    constexpr uint8_t OP5 = 1 << 4;
    constexpr uint8_t OP6 = 1 << 5;
}

// Verified against the official Yamaha DX7 Owner's Manual & Dexed/MSFA hardware tables!
inline constexpr std::array<DX7AlgorithmSpec, 32> kDX7Algorithms = {{
    // Alg 1: [6(fb)->5->4->3] + [2->1]
    { opbit::OP1 | opbit::OP3, 5, 5, { opbit::OP2, 0, opbit::OP4, opbit::OP5, opbit::OP6, 0 } },
    // Alg 2: [6->5->4->3] + [2(fb)->1]
    { opbit::OP1 | opbit::OP3, 1, 1, { opbit::OP2, 0, opbit::OP4, opbit::OP5, opbit::OP6, 0 } },
    // Alg 3: [6(fb)->5->4] + [3->2->1]
    { opbit::OP1 | opbit::OP4, 5, 5, { opbit::OP2, opbit::OP3, 0, opbit::OP5, opbit::OP6, 0 } },
    // Alg 4: [6->5->4 (fb from 4 to 6)] + [3->2->1]
    { opbit::OP1 | opbit::OP4, 5, 3, { opbit::OP2, opbit::OP3, 0, opbit::OP5, opbit::OP6, 0 } },
    // Alg 5 (THE FAMOUS DX7 E.PIANO 1!): [6(fb)->5] + [4->3] + [2->1]
    { opbit::OP1 | opbit::OP3 | opbit::OP5, 5, 5, { opbit::OP2, 0, opbit::OP4, 0, opbit::OP6, 0 } },
    // Alg 6: [6->5 (fb from 5 to 6)] + [4->3] + [2->1]
    { opbit::OP1 | opbit::OP3 | opbit::OP5, 5, 4, { opbit::OP2, 0, opbit::OP4, 0, opbit::OP6, 0 } },
    // Alg 7: [6(fb)->5 + 4 -> 3] + [2->1]
    { opbit::OP1 | opbit::OP3, 5, 5, { opbit::OP2, 0, opbit::OP4 | opbit::OP5, 0, opbit::OP6, 0 } },
    // Alg 8: [6->5 + 4(fb) -> 3] + [2->1]
    { opbit::OP1 | opbit::OP3, 3, 3, { opbit::OP2, 0, opbit::OP4 | opbit::OP5, 0, opbit::OP6, 0 } },
    // Alg 9: [6->5 + 4 -> 3] + [2(fb)->1]
    { opbit::OP1 | opbit::OP3, 1, 1, { opbit::OP2, 0, opbit::OP4 | opbit::OP5, 0, opbit::OP6, 0 } },
    // Alg 10: [6 + 5 -> 4] + [3(fb)->2->1]
    { opbit::OP1 | opbit::OP4, 2, 2, { opbit::OP2, opbit::OP3, 0, opbit::OP5 | opbit::OP6, 0, 0 } },
    // Alg 11: [6(fb) + 5 -> 4] + [3->2->1]
    { opbit::OP1 | opbit::OP4, 5, 5, { opbit::OP2, opbit::OP3, 0, opbit::OP5 | opbit::OP6, 0, 0 } },
    // Alg 12: [6 + 5 + 4 -> 3] + [2(fb)->1]
    { opbit::OP1 | opbit::OP3, 1, 1, { opbit::OP2, 0, opbit::OP4 | opbit::OP5 | opbit::OP6, 0, 0, 0 } },
    // Alg 13: [6(fb) + 5 + 4 -> 3] + [2->1]
    { opbit::OP1 | opbit::OP3, 5, 5, { opbit::OP2, 0, opbit::OP4 | opbit::OP5 | opbit::OP6, 0, 0, 0 } },
    // Alg 14: [(6(fb) + 5) -> 4 -> 3] + [2->1]
    { opbit::OP1 | opbit::OP3, 5, 5, { opbit::OP2, 0, opbit::OP4, opbit::OP5 | opbit::OP6, 0, 0 } },
    // Alg 15: [(6 + 5) -> 4 -> 3] + [2(fb)->1]
    { opbit::OP1 | opbit::OP3, 1, 1, { opbit::OP2, 0, opbit::OP4, opbit::OP5 | opbit::OP6, 0, 0 } },
    // Alg 16: [6(fb)->5 + 4->3 + 2] -> 1
    { opbit::OP1, 5, 5, { opbit::OP2 | opbit::OP3 | opbit::OP5, 0, opbit::OP4, 0, opbit::OP6, 0 } },
    // Alg 17: [6->5 + 4->3 + 2(fb)] -> 1
    { opbit::OP1, 1, 1, { opbit::OP2 | opbit::OP3 | opbit::OP5, 0, opbit::OP4, 0, opbit::OP6, 0 } },
    // Alg 18: [6->5->4 + 3(fb) + 2] -> 1
    { opbit::OP1, 2, 2, { opbit::OP2 | opbit::OP3 | opbit::OP4, 0, 0, opbit::OP5, opbit::OP6, 0 } },
    // Alg 19: [6(fb) -> 5, 6(fb) -> 4] + [3->2->1]
    { opbit::OP1 | opbit::OP4 | opbit::OP5, 5, 5, { opbit::OP2, opbit::OP3, 0, opbit::OP6, opbit::OP6, 0 } },
    // Alg 20: [6 + 5 -> 4] + [3(fb) -> 2, 3(fb) -> 1]
    { opbit::OP1 | opbit::OP2 | opbit::OP4, 2, 2, { opbit::OP3, opbit::OP3, 0, opbit::OP5 | opbit::OP6, 0, 0 } },
    // Alg 21: [6 -> 5, 6 -> 4] + [3(fb) -> 2, 3(fb) -> 1]
    { opbit::OP1 | opbit::OP2 | opbit::OP4 | opbit::OP5, 2, 2, { opbit::OP3, opbit::OP3, 0, opbit::OP6, opbit::OP6, 0 } },
    // Alg 22: [6(fb) -> 5, 4, 3] + [2->1]
    { opbit::OP1 | opbit::OP3 | opbit::OP4 | opbit::OP5, 5, 5, { opbit::OP2, 0, opbit::OP6, opbit::OP6, opbit::OP6, 0 } },
    // Alg 23: [6(fb) -> 5, 4] + [3->2] + [1]
    { opbit::OP1 | opbit::OP2 | opbit::OP4 | opbit::OP5, 5, 5, { 0, opbit::OP3, 0, opbit::OP6, opbit::OP6, 0 } },
    // Alg 24: [6(fb) -> 5, 4, 3] + [2] + [1]
    { opbit::OP1 | opbit::OP2 | opbit::OP3 | opbit::OP4 | opbit::OP5, 5, 5, { 0, 0, opbit::OP6, opbit::OP6, opbit::OP6, 0 } },
    // Alg 25: [6(fb) -> 5, 4] + [3] + [2] + [1]
    { opbit::OP1 | opbit::OP2 | opbit::OP3 | opbit::OP4 | opbit::OP5, 5, 5, { 0, 0, 0, opbit::OP6, opbit::OP6, 0 } },
    // Alg 26: [6(fb) + 5 -> 4] + [3->2] + [1]
    { opbit::OP1 | opbit::OP2 | opbit::OP4, 5, 5, { 0, opbit::OP3, 0, opbit::OP5 | opbit::OP6, 0, 0 } },
    // Alg 27: [6 + 5 -> 4] + [3(fb)->2] + [1]
    { opbit::OP1 | opbit::OP2 | opbit::OP4, 2, 2, { 0, opbit::OP3, 0, opbit::OP5 | opbit::OP6, 0, 0 } },
    // Alg 28: [6] + [5(fb)->4->3] + [2->1]
    { opbit::OP1 | opbit::OP3 | opbit::OP6, 4, 4, { opbit::OP2, 0, opbit::OP4, opbit::OP5, 0, 0 } },
    // Alg 29: [6(fb)->5] + [4->3] + [2] + [1]
    { opbit::OP1 | opbit::OP2 | opbit::OP3 | opbit::OP5, 5, 5, { 0, 0, opbit::OP4, 0, opbit::OP6, 0 } },
    // Alg 30: [6] + [5(fb)->4->3] + [2] + [1]
    { opbit::OP1 | opbit::OP2 | opbit::OP3 | opbit::OP6, 4, 4, { 0, 0, opbit::OP4, opbit::OP5, 0, 0 } },
    // Alg 31: [6(fb)->5] + [4] + [3] + [2] + [1]
    { opbit::OP1 | opbit::OP2 | opbit::OP3 | opbit::OP4 | opbit::OP5, 5, 5, { 0, 0, 0, 0, opbit::OP6, 0 } },
    // Alg 32: [6(fb)] + [5] + [4] + [3] + [2] + [1] (All 6 carriers - additive organ!)
    { opbit::OP1 | opbit::OP2 | opbit::OP3 | opbit::OP4 | opbit::OP5 | opbit::OP6, 5, 5, { 0, 0, 0, 0, 0, 0 } }
}};

inline int countCarriers(int algIndex) {
    uint8_t mask = kDX7Algorithms[algIndex & 31].carrierMask;
    int count = 0;
    for (int i = 0; i < 6; ++i) {
        if (mask & (1 << i)) ++count;
    }
    return count;
}

} // namespace dxxx
