#pragma once

#include <array>
#include <cmath>
#include <cstdint>

namespace hammondx {

constexpr double kPi = 3.14159265358979323846;
constexpr double kTwoPi = 6.28318530717958647692;

// Real Hammond B-3 has 91 physical tonewheels:
// Wheel index 0 = Wheel #1 (C1, ~32.703 Hz)
// Wheel index 90 = Wheel #91 (F#8, ~5919.91 Hz)
constexpr int kNumTonewheels = 91;
constexpr int kNumDrawbars = 9;
constexpr int kNumPedalDrawbars = 2;

// Standard Hammond manual ranges:
// Upper & Lower manuals: 61 keys, MIDI C2 (36) .. C7 (96)
// Pedals: 25 keys, MIDI C1 (24) .. C3 (48)
constexpr int kManualMinNote = 36;
constexpr int kManualMaxNote = 96;
constexpr int kNumManualKeys = 61;

constexpr int kPedalMinNote = 24;
constexpr int kPedalMaxNote = 48;
constexpr int kNumPedalKeys = 25;

// Drawbar semitone offsets relative to fundamental (8' = 0 semitones)
// 16' (-12), 5-1/3' (+7), 8' (0), 4' (+12), 2-2/3' (+19), 2' (+24),
// 1-3/5' (+28), 1-1/3' (+31), 1' (+36)
constexpr std::array<int, kNumDrawbars> kDrawbarSemitones = {
    -12, 7, 0, 12, 19, 24, 28, 31, 36
};

// Harmonic number labels for UI and documentation
constexpr std::array<const char*, kNumDrawbars> kDrawbarLabels = {
    "16'", "5 1/3'", "8'", "4'", "2 2/3'", "2'", "1 3/5'", "1 1/3'", "1'"
};

// Authentic B-3 drawbar colors: 0 = Brown, 1 = White, 2 = Black
constexpr std::array<int, kNumDrawbars> kDrawbarColorType = {
    0, 0, 1, 1, 2, 1, 2, 2, 1
};

// Exact vintage 60Hz Hammond B-3 synchronous motor gear ratios!
// The synchronous motor runs at 1200 RPM = 20 revolutions/sec.
// Driving gear / Driven gear for each pitch class (C..B) in base octave,
// scaled so A4 = 440.000 Hz exact (88/64 * 20 * 16 = 440.000 Hz!).
// These subtle 0.1 - 0.7 cent deviations from 12-TET produce the authentic
// organic interval beating of a real mechanical Hammond tone generator.
constexpr std::array<double, 12> kHammondGearNumerator = {
    85.0,  // C
    71.0,  // C#
    67.0,  // D
    105.0, // D#
    103.0, // E
    84.0,  // F
    74.0,  // F#
    98.0,  // G
    96.0,  // G#
    88.0,  // A  (exact 440 Hz at A4)
    67.0,  // A#
    108.0  // B
};

constexpr std::array<double, 12> kHammondGearDenominator = {
    104.0, // C
    82.0,  // C#
    73.0,  // D
    108.0, // D#
    100.0, // E
    77.0,  // F
    64.0,  // F#
    80.0,  // G
    74.0,  // G#
    64.0,  // A
    46.0,  // A#
    70.0   // B
};

// Compute exact physical frequency of tonewheel `idx` (0..90, where 0 = C1, 45 = A4)
inline double getTonewheelFrequency(int wheelIndex, double tuningRefHz = 440.0) noexcept {
    const int pitchClass = wheelIndex % 12;
    const int octave = wheelIndex / 12; // 0 for C1..B1, 3 for C4..B4
    // Base motor shaft freq = 20 Hz. Octave 0 has 2x base ratio -> C1 = 20 * 2 * (85/104) = 32.6923 Hz
    // A4 is wheelIndex 45 -> pitchClass 9, octave 3 -> 20 * 2 * 8 * (88/64) = 440.000 Hz exact!
    const double octaveMult = static_cast<double>(1 << octave);
    const double freq = 40.0 * octaveMult * (kHammondGearNumerator[pitchClass] / kHammondGearDenominator[pitchClass]);
    return freq * (tuningRefHz / 440.0);
}

// Compute physical tonewheel index (0..90) for a given manual MIDI note (36..96)
// and drawbar index (0..8), applying authentic B-3 lower and upper foldback!
inline int getFoldedTonewheelIndex(int midiNote, int drawbarIndex, bool lowerFoldback = true) noexcept {
    // Wheel 0 = MIDI 24 (C1). So raw wheel = (midiNote - 24) + semitoneOffset
    int wheel = (midiNote - 24) + kDrawbarSemitones[drawbarIndex];

    // Authentic B-3 Lower Foldback:
    // On Upper/Lower manuals, 16' drawbar below C2 (MIDI 36) folds up an octave
    // into wheels 12..23 (C2..B2). Actually on a real B-3, manuals start at C2 (MIDI 36),
    // so 16' on C2..B2 would be wheels 0..11, which on a B-3 are RESERVED for pedals
    // and fold UP to wheels 12..23! (Some jazz players love this tight C2-B2 punch;
    // disabling lowerFoldback gives full deep C1..B1 16' sub-bass!)
    if (lowerFoldback) {
        while (wheel < 12) {
            wheel += 12;
        }
    } else {
        while (wheel < 0) {
            wheel += 12;
        }
    }

    // Authentic B-3 Upper Foldback:
    // Tone generator physically ends at Wheel 91 (index 90, F#8).
    // Any harmonic above wheel 90 folds down by octaves into 79..90.
    while (wheel >= kNumTonewheels) {
        wheel -= 12;
    }

    return wheel;
}

// Drawbar gain curve: 0 = silent, 1..8 = ~3dB steps (authentic B-3 resistance taper)
// Real B-3 drawbars have 8 active taps roughly 3dB apart:
// 1=-21dB, 2=-18dB, 3=-15dB, 4=-12dB, 5=-9dB, 6=-6dB, 7=-3dB, 8=0dB
inline float getDrawbarGain(float setting) noexcept {
    if (setting <= 0.001f) {
        return 0.0f;
    }
    const float clamped = setting > 8.0f ? 8.0f : setting;
    // Smooth interpolation between 0 and 1, then authentic ~3.0 dB/step taper up to 8
    if (clamped < 1.0f) {
        const float step1Gain = std::pow(10.0f, -21.0f / 20.0f);
        return clamped * step1Gain;
    }
    const float dB = -21.0f + (clamped - 1.0f) * 3.0f;
    return std::pow(10.0f, dB / 20.0f);
}

enum class VibratoMode : int {
    Off = 0,
    V1 = 1,
    C1 = 2,
    V2 = 3,
    C2 = 4,
    V3 = 5,
    C3 = 6
};

enum class LeslieSpeed : int {
    Stop = 0,
    Slow = 1,
    Fast = 2
};

} // namespace hammondx
