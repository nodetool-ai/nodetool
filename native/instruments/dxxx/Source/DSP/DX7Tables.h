#pragma once

#include <array>
#include <atomic>
#include <cstdint>
#include <cmath>

namespace dxxx {

/**
 * Hardware-faithful Yamaha DX7 (YM21280 OPS / EGS) lookup tables and scaling functions.
 *
 * The original DX7 computes phase modulation in log-domain using a 14-bit log-sine table
 * and exponential table, and uses specific non-linear level scaling for output levels 0..19,
 * keyboard level scaling curves, and velocity sensitivity.
 */
class DX7Tables {
public:
    static constexpr int kSinTableBits = 12;
    static constexpr int kSinTableSize = 1 << kSinTableBits; // 4096 entries (high precision)
    static constexpr int kSinTableMask = kSinTableSize - 1;

    // 14-bit DX7 internal level representation (0..4095 in Q8-like log2 domain: 512 = 6 dB / 2x)
    static constexpr int kLog2OneOctave = 512;

    static void initialize();

    // High-accuracy sine table (normalized -1..1, optionally quantized to 14-bit YM21280 precision)
    static float fastSin(uint32_t phase24, bool quantize14Bit = false);

    // Convert DX7 operator output level (0..99) to internal log-amplitude (0..4095)
    // Authentic DX7 curve: levels 0..19 drop faster than 0.75 dB/step.
    static int outputLevelToInternal(int level0to99);

    // Convert internal log-amplitude (0..4095, where 4095 = 0 dB max, -512 = -6 dB) to linear gain.
    // Note: in DX7, max operator output level 99 corresponds to ~4.0 * 2*pi modulation index
    // (peak phase deviation of ~4*pi radians when modulating another operator!).
    static float internalLevelToLinear(float internalLevel);

    // Keyboard level scaling (DX7 EGS authentic curve)
    // breakPoint: 0..99 (39 = C3 = MIDI 60; note offset = midiNote - 21)
    // depth: 0..99, curve: 0=-LIN, 1=-EXP, 2=+EXP, 3=+LIN
    static float keyboardLevelScale(int midiNote, int breakPoint,
                                    int leftDepth, int rightDepth,
                                    int leftCurve, int rightCurve);

    // DX7 velocity scaling (velocity 1..127, sensitivity 0..7)
    // Returns offset in internal DX7 level units (can be negative for soft notes, slight boost at 127).
    static float velocityScale(int velocity, int sensitivity);

    // DX7 coarse/fine/detune frequency ratio or fixed frequency (Hz)
    static double computeOperatorFrequency(double baseFreqHz, bool fixedMode,
                                           int coarse, int fine, int detuneMinus7to7);

    // DX7 EG rate (0..99) + keyboard rate scaling -> internal increment per sample
    static float egRateToIncrement(int rate0to99, int midiNote, int rateScaling0to7,
                                   double sampleRate, bool isRising);

    // DX7 Pitch EG level (0..99, 50 = 0 semitones) -> semitones (-48..+48, authentic non-linear curve)
    static float pitchEgLevelToSemitones(int level0to99);

    // DX7 LFO speed (0..99) -> Hz (authentic 0.06 Hz .. 49 Hz curve)
    static float lfoSpeedToHz(int speed0to99);

    // Authentic DX7 12-bit floating-point DAC (YM3012) quantization
    static float quantizeYM3012(float x);

private:
    static std::atomic<bool> sInitialized;
    static std::array<float, kSinTableSize> sSinTable;
    static std::array<float, kSinTableSize> sSinTable14Bit;
    static std::array<int, 100> sOutLevelTable;
    static std::array<float, 100> sExpCurveTable;
};

} // namespace dxxx
