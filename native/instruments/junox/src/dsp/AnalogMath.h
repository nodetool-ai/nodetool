#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace junox::dsp
{

constexpr double kPi = 3.14159265358979323846;
constexpr double kTwoPi = 6.28318530717958647692;

// High-quality fast xoshiro256** PRNG for authentic analog transistor/BBD noise
struct FastNoiseRng
{
    uint64_t s[4]{ 0x9E3779B97F4A7C15ULL, 0xBF58476D1CE4E5B9ULL,
                   0x94D049BB133111EBULL, 0xD6E8FEB86659FD93ULL };

    void seed(uint64_t seedVal) noexcept
    {
        auto splitmix = [](uint64_t& x) noexcept -> uint64_t {
            uint64_t z = (x += 0x9E3779B97F4A7C15ULL);
            z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
            z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
            return z ^ (z >> 31);
        };
        uint64_t x = seedVal ? seedVal : 0x1982060ULL;
        for (int i = 0; i < 4; ++i)
            s[i] = splitmix(x);
    }

    static inline uint64_t rotl(uint64_t x, int k) noexcept
    {
        return (x << k) | (x >> (64 - k));
    }

    inline uint64_t nextU64() noexcept
    {
        const uint64_t result = rotl(s[1] * 5, 7) * 9;
        const uint64_t t = s[1] << 17;
        s[2] ^= s[0];
        s[3] ^= s[1];
        s[1] ^= s[2];
        s[0] ^= s[3];
        s[2] ^= t;
        s[3] = rotl(s[3], 45);
        return result;
    }

    // Returns uniform float in [-1.0, 1.0]
    inline float nextBipolar() noexcept
    {
        // Convert top 24 bits to [0, 1), then map to [-1, 1]
        const float u = static_cast<float>(nextU64() >> 40) * (1.0f / 16777216.0f);
        return 2.0f * u - 1.0f;
    }
};

inline double flushDenormal(double x) noexcept
{
    return (std::abs(x) < 1.0e-20) ? 0.0 : x;
}

inline float flushDenormal(float x) noexcept
{
    return (std::abs(x) < 1.0e-20f) ? 0.0f : x;
}

// Accurate C1-smooth monotonic Padé approximation of tanh(x) for OTA differential-pair saturation.
// Clamped at ±3.0 where f(±3) = ±1.0 and f'(±3) = 0.0 (zero overshoot, zero discontinuity).
inline double fastTanh(double x) noexcept
{
    if (x <= -3.0) return -1.0;
    if (x >= 3.0)  return 1.0;
    const double x2 = x * x;
    return std::clamp(x * (27.0 + x2) / (27.0 + 9.0 * x2), -1.0, 1.0);
}

inline float fastTanh(float x) noexcept
{
    if (x <= -3.0f) return -1.0f;
    if (x >= 3.0f)  return 1.0f;
    const float x2 = x * x;
    return std::clamp(x * (27.0f + x2) / (27.0f + 9.0f * x2), -1.0f, 1.0f);
}

// Derivative sech^2(x) consistent with tanh
inline double fastSech2(double x) noexcept
{
    const double t = fastTanh(x);
    return std::max(1.0e-6, 1.0 - t * t);
}

// C2-smooth transparent soft-knee limiter / analog rail saturator:
// - Strictly linear (0.000% THD/IMD) for |x| <= threshold
// - C2-continuous smooth knee above threshold, strictly bounded to (-ceiling, +ceiling)
// - Odd-symmetric: introduces ZERO DC offset
inline float softKneeLimit(float x, float threshold, float ceiling) noexcept
{
    const float ax = std::abs(x);
    if (ax <= threshold)
        return x;
    const float headroom = std::max(1.0e-4f, ceiling - threshold);
    const float excess = (ax - threshold) / headroom;
    const float limited = threshold + headroom * fastTanh(excess);
    return (x >= 0.0f) ? limited : -limited;
}

inline double softKneeLimit(double x, double threshold, double ceiling) noexcept
{
    const double ax = std::abs(x);
    if (ax <= threshold)
        return x;
    const double headroom = std::max(1.0e-6, ceiling - threshold);
    const double excess = (ax - threshold) / headroom;
    const double limited = threshold + headroom * fastTanh(excess);
    return (x >= 0.0) ? limited : -limited;
}

// Subtle BA662 / op-amp headroom rounding (clean in linear range, warm only when pushed hard)
inline float warmAnalogClip(float x) noexcept
{
    return softKneeLimit(x, 1.35f, 2.15f);
}

// 2-point Polynomial Band-Limited Step (PolyBLEP) residual
// t: phase in [0, 1), dt: phase increment per sample (freq / sampleRate)
inline double polyBlep(double t, double dt) noexcept
{
    if (dt <= 0.0)
        return 0.0;
    if (t < dt)
    {
        const double x = t / dt;
        return x + x - x * x - 1.0;
    }
    if (t > 1.0 - dt)
    {
        const double x = (t - 1.0) / dt;
        return x * x + x + x + 1.0;
    }
    return 0.0;
}

// Smooth one-pole parameter smoother to eliminate zipper noise
struct OnePoleSmoother
{
    double current = 0.0;
    double target = 0.0;
    double coeff = 0.01;

    void prepare(double sampleRate, double timeSeconds) noexcept
    {
        if (timeSeconds <= 1.0e-6 || sampleRate <= 0.0)
            coeff = 1.0;
        else
            coeff = 1.0 - std::exp(-1.0 / (timeSeconds * sampleRate));
    }

    void reset(double value) noexcept
    {
        current = value;
        target = value;
    }

    inline void setTarget(double newTarget) noexcept
    {
        target = newTarget;
    }

    inline double process() noexcept
    {
        current = flushDenormal(current + coeff * (target - current));
        return current;
    }
};

// Authentic per-voice analog component calibration spread for the 6 voice cards
// Real Juno-60 voice boards have tiny resistor/capacitor tolerances in the IR3109 VCF,
// IR3R01 envelope RC networks, and BA662 VCA gain trimmers.
struct VoiceCalibration
{
    double cutoffSemitoneOffset = 0.0; // ±0.22 semitones (~±22 cents)
    double resonanceOffset = 0.0;      // ±0.015
    double envTimeScale = 1.0;         // ±5% RC tolerance
    double vcaGainScale = 1.0;         // ±0.4 dB
    double pitchCentsOffset = 0.0;     // Tiny ±1.5 cent micro-spread (scaled by Analog Age)
    double pwOffset = 0.0;             // ±0.008 comparator threshold offset
};

inline VoiceCalibration getVoiceCalibration(int voiceIndex) noexcept
{
    static constexpr std::array<VoiceCalibration, 6> kTable{{
        { +0.16, +0.010, 0.965, 1.022, +1.1, +0.005 },
        { -0.19, -0.012, 1.042, 0.980, -1.4, -0.006 },
        { +0.08, +0.006, 0.988, 1.011, +0.6, +0.003 },
        { -0.11, +0.014, 1.028, 0.992, -0.8, -0.004 },
        { +0.22, -0.008, 0.954, 1.030, +1.6, +0.007 },
        { -0.15, -0.009, 1.031, 0.974, -1.0, -0.005 }
    }};
    return kTable[static_cast<size_t>(std::clamp(voiceIndex, 0, 5))];
}

inline double midiNoteToHz(double note) noexcept
{
    return 440.0 * std::pow(2.0, (note - 69.0) / 12.0);
}

} // namespace junox::dsp
