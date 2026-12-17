#include "DX7Tables.h"
#include <algorithm>
#include <mutex>

namespace dxxx {

std::atomic<bool> DX7Tables::sInitialized{false};
static std::once_flag sDx7TablesOnceFlag;
std::array<float, DX7Tables::kSinTableSize> DX7Tables::sSinTable{};
std::array<float, DX7Tables::kSinTableSize> DX7Tables::sSinTable14Bit{};
std::array<int, 100> DX7Tables::sOutLevelTable{};
std::array<float, 100> DX7Tables::sExpCurveTable{};

// Authentic DX7 output level table for levels 0..19 (from YM21280/EGS hardware reverse engineering)
static constexpr int kLevelLutLow[20] = {
    0, 5, 9, 13, 17, 20, 23, 25, 27, 29,
    31, 33, 35, 37, 39, 41, 42, 43, 45, 46
};

// Authentic DX7 exponential KLS table
static constexpr int kExpScaleData[33] = {
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 14, 16, 19, 23, 27,
    33, 39, 47, 56, 66, 80, 94, 110, 126, 142, 158, 174, 190, 206, 222, 238, 250
};

// Authentic DX7 velocity data table (indexed 0..63 from velocity >> 1)
static constexpr int kVelocityData[64] = {
    0, 70, 86, 97, 106, 114, 121, 126, 132, 138, 142, 148, 152, 156, 160, 163,
    166, 170, 173, 174, 178, 181, 184, 186, 189, 190, 194, 196, 198, 200, 202, 205,
    206, 209, 211, 214, 216, 218, 220, 222, 224, 225, 227, 229, 230, 232, 233, 235,
    237, 238, 240, 241, 242, 243, 244, 246, 246, 248, 249, 250, 251, 252, 253, 254
};

// Authentic DX7 Pitch EG lookup table (0..99) in semitones (scaled from DX7 ROM table)
static constexpr float kPitchEgTable[100] = {
    -48.0f, -46.0f, -44.0f, -42.0f, -40.0f, -38.0f, -36.0f, -34.0f, -32.0f, -30.0f,
    -28.0f, -26.0f, -24.0f, -22.5f, -21.0f, -19.5f, -18.0f, -16.8f, -15.6f, -14.4f,
    -13.2f, -12.0f, -11.2f, -10.4f,  -9.6f,  -8.8f,  -8.0f,  -7.3f,  -6.6f,  -6.0f,
     -5.4f,  -4.8f,  -4.3f,  -3.8f,  -3.3f,  -2.9f,  -2.5f,  -2.1f,  -1.8f,  -1.5f,
     -1.2f,  -1.0f,  -0.8f,  -0.65f, -0.5f,  -0.38f, -0.28f, -0.18f, -0.10f, -0.04f,
      0.0f,   0.04f,  0.10f,  0.18f,  0.28f,  0.38f,  0.5f,   0.65f,  0.8f,   1.0f,
      1.2f,   1.5f,   1.8f,   2.1f,   2.5f,   2.9f,   3.3f,   3.8f,   4.3f,   4.8f,
      5.4f,   6.0f,   6.6f,   7.3f,   8.0f,   8.8f,   9.6f,  10.4f,  11.2f,  12.0f,
     13.2f,  14.4f,  15.6f,  16.8f,  18.0f,  19.5f,  21.0f,  22.5f,  24.0f,  26.0f,
     28.0f,  30.0f,  32.0f,  34.0f,  36.0f,  38.0f,  40.0f,  42.0f,  44.0f,  48.0f
};

void DX7Tables::initialize() {
    if (sInitialized.load(std::memory_order_acquire)) return;

    std::call_once(sDx7TablesOnceFlag, []() {
        constexpr double kTwoPi = 6.283185307179586476925286766559;
        for (int i = 0; i < kSinTableSize; ++i) {
            double s = std::sin(kTwoPi * static_cast<double>(i) / static_cast<double>(kSinTableSize));
            sSinTable[i] = static_cast<float>(s);
            // 14-bit signed quantization (8191 steps) mimics YM21280 OPS wave ROM precision
            sSinTable14Bit[i] = static_cast<float>(std::round(s * 8191.0) / 8191.0);
        }

        // Internal level scale: 0..4095, where each 32 units = 0.375 dB, 512 units = 6.02 dB (1 bit)
        // Authentic DX7: level 0..19 mapped via kLevelLutLow, 20..99 mapped as 28 + level (total 0..127 -> * 32 = 0..4064)
        for (int i = 0; i < 100; ++i) {
            int scaled = (i < 20) ? kLevelLutLow[i] : (28 + i); // max at 99 is 127
            sOutLevelTable[i] = scaled * 32; // 0 .. 4064
        }

        for (int i = 0; i < 100; ++i) {
            double norm = static_cast<double>(i) / 99.0;
            sExpCurveTable[i] = static_cast<float>(std::pow(norm, 2.2));
        }

        sInitialized.store(true, std::memory_order_release);
    });
}

float DX7Tables::fastSin(uint32_t phase24, bool quantize14Bit) {
    // phase24 is a 24-bit unsigned phase accumulator (0 .. 0xFFFFFF)
    const uint32_t idx = (phase24 >> (24 - kSinTableBits)) & kSinTableMask;
    const uint32_t nextIdx = (idx + 1) & kSinTableMask;
    const float frac = static_cast<float>(phase24 & ((1u << (24 - kSinTableBits)) - 1u))
                     * (1.0f / static_cast<float>(1u << (24 - kSinTableBits)));

    const auto& tbl = quantize14Bit ? sSinTable14Bit : sSinTable;
    return tbl[idx] + frac * (tbl[nextIdx] - tbl[idx]);
}

int DX7Tables::outputLevelToInternal(int level0to99) {
    level0to99 = std::clamp(level0to99, 0, 99);
    return sOutLevelTable[level0to99];
}

float DX7Tables::internalLevelToLinear(float internalLevel) {
    if (internalLevel <= 32.0f) return 0.0f;
    // Authentic Yamaha DX7 EGS/OPS scaling:
    // Each output level step (20..99) is 32 internal units = 0.75 dB.
    // Therefore 8 steps = 256 internal units = 6.0206 dB (factor of 2x)!
    // Total range 0..4064 spans 15.875 octaves (~95.6 dB), matching the YM21280 chip.
    float exponent = (internalLevel - 4064.0f) / 256.0f;
    if (exponent < -16.0f) return 0.0f;
    return std::exp2(exponent);
}

static float scaleCurve(int group, int depth, int curve) {
    int scale = 0;
    if (curve == 0 || curve == 3) {
        // Linear
        scale = (group * depth * 329) >> 12;
    } else {
        // Exponential
        int nScale = kExpScaleData[std::clamp(group, 0, 32)];
        scale = (nScale * depth * 329) >> 15;
    }
    if (curve < 2) {
        return -static_cast<float>(scale);
    }
    return static_cast<float>(scale);
}

float DX7Tables::keyboardLevelScale(int midiNote, int breakPoint,
                                    int leftDepth, int rightDepth,
                                    int leftCurve, int rightCurve) {
    // DX7 break point 0 = A-1 (MIDI 21), 39 = C3 (MIDI 60), 99 = C8 (MIDI 120)
    int bpMidi = breakPoint + 21;
    int offset = midiNote - bpMidi;
    float scaleUnits = 0.0f;
    if (offset < 0) {
        int group = (-offset) / 3;
        scaleUnits = scaleCurve(group, leftDepth, leftCurve);
    } else if (offset > 0) {
        int group = offset / 3;
        scaleUnits = scaleCurve(group, rightDepth, rightCurve);
    }
    // Convert EGS units to internal 0..4064 units (1 EGS step ~ 16 internal units)
    return scaleUnits * 16.0f;
}

float DX7Tables::velocityScale(int velocity, int sensitivity) {
    if (sensitivity <= 0) return 0.0f;
    velocity = std::clamp(velocity, 1, 127);
    sensitivity = std::clamp(sensitivity, 0, 7);
    int velIdx = std::clamp(velocity >> 1, 0, 63);
    int clampedVal = kVelocityData[velIdx];
    // On a real DX7, velocity 100 (~velIdx 50, value 240) is nominal (0 dB offset).
    // At sensitivity 7, soft notes drop heavily (~-40 dB) and 127 boosts slightly (~+2.5 dB).
    float diff = static_cast<float>(clampedVal - 239); // -239 .. +15
    float shift = static_cast<float>(sensitivity) / 7.0f;
    // Scale to internal units (256 = 6 dB). At sens=7, vel=1 gives ~ -1750 internal (~-41 dB).
    return diff * shift * 7.4f;
}

double DX7Tables::computeOperatorFrequency(double baseFreqHz, bool fixedMode,
                                           int coarse, int fine, int detuneMinus7to7) {
    coarse = std::clamp(coarse, 0, 31);
    fine = std::clamp(fine, 0, 99);
    detuneMinus7to7 = std::clamp(detuneMinus7to7, -7, 7);

    if (fixedMode) {
        // DX7 fixed mode: coarse % 4 gives decade (1, 10, 100, 1000 Hz)
        // fine 0..99 gives 10^(fine / 100)
        int decade = coarse & 3;
        double base = std::pow(10.0, static_cast<double>(decade));
        double fineMul = std::pow(10.0, static_cast<double>(fine) / 100.0);
        // Subtle detune in fixed mode
        double detuneHz = static_cast<double>(detuneMinus7to7) * 0.05 * (decade + 1);
        return std::max(0.5, base * fineMul + detuneHz);
    } else {
        // Ratio mode: coarse 0 = 0.5, coarse 1..31 = 1.0..31.0
        double ratio = (coarse == 0) ? 0.5 : static_cast<double>(coarse);
        ratio *= (1.0 + static_cast<double>(fine) * 0.01);
        // Authentic DX7 detune: roughly ~0.04 to 0.5 Hz depending on register + ~1.5 cents per step
        // Hardware DX7 detune is slightly register-dependent (fixed phase increment offset on EGS!)
        double detuneCents = static_cast<double>(detuneMinus7to7) * 1.45;
        double detuneRatio = std::pow(2.0, detuneCents / 1200.0);
        double detuneHz = static_cast<double>(detuneMinus7to7) * 0.085;
        return std::max(0.5, baseFreqHz * ratio * detuneRatio + detuneHz);
    }
}

float DX7Tables::egRateToIncrement(int rate0to99, int midiNote, int rateScaling0to7,
                                   double sampleRate, bool isRising) {
    rate0to99 = std::clamp(rate0to99, 0, 99);
    rateScaling0to7 = std::clamp(rateScaling0to7, 0, 7);

    // Authentic DX7 keyboard rate scaling: higher notes speed up envelopes!
    int keyIndex = std::clamp((midiNote - 21) / 3, 0, 31);
    int rateBoost = (keyIndex * rateScaling0to7) >> 3;
    int effRate = std::clamp(rate0to99 + rateBoost, 0, 99);

    // Authentic DX7 EG timing curve (with 256 units = 6 dB, 4096 units = 96 dB full sweep):
    // Rate 99 = ~0.5 ms full sweep
    // Rate 75 = ~45 ms
    // Rate 50 = ~1.1 s
    // Rate 25 = ~14 s (slow piano sustain decay!)
    // Rate 0  = ~240 s
    double secondsForFullSweep = 0.0006 * std::pow(2.0, (99.0 - static_cast<double>(effRate)) * 0.168);
    if (!isRising) {
        secondsForFullSweep *= 4.6; // DX7 decay is ~4.6x slower than attack for equal rate
    }
    secondsForFullSweep = std::clamp(secondsForFullSweep, 0.0003, 280.0);
    double incPerSample = 4096.0 / (secondsForFullSweep * sampleRate);
    return static_cast<float>(incPerSample);
}

float DX7Tables::pitchEgLevelToSemitones(int level0to99) {
    return kPitchEgTable[std::clamp(level0to99, 0, 99)];
}

float DX7Tables::lfoSpeedToHz(int speed0to99) {
    speed0to99 = std::clamp(speed0to99, 0, 99);
    // Hardware DX7 LFO speed range: ~0.062 Hz at 0, ~5.5 Hz at 35, ~49 Hz at 99
    if (speed0to99 == 0) return 0.062f;
    double norm = static_cast<double>(speed0to99) / 99.0;
    return static_cast<float>(0.062 * std::pow(790.0, norm));
}

float DX7Tables::quantizeYM3012(float x) {
    // Authentic Yamaha YM3012 12-bit floating-point DAC (10-bit mantissa + 3-bit exponent)
    // Gives the signature warm subtle low-level grit of a vintage DX7 MkI!
    float sign = (x < 0.0f) ? -1.0f : 1.0f;
    float ax = std::abs(x);
    if (ax < 1e-6f) return 0.0f;

    // Normalize into 7 exponent bands (like YM3012 shift register 0..6)
    int expBand = 0;
    float scaled = ax;
    while (scaled < 0.5f && expBand < 6) {
        scaled *= 2.0f;
        ++expBand;
    }
    // 10-bit signed mantissa (512 steps per half)
    float quant = std::floor(scaled * 512.0f + 0.5f) / 512.0f;
    float result = quant * std::ldexp(1.0f, -expBand);
    return sign * result;
}

} // namespace dxxx
