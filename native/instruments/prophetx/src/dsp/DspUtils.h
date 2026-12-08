#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace prophetx::dsp
{

inline constexpr double kPi = 3.14159265358979323846;
inline constexpr double kTwoPi = 6.28318530717958647692;
inline constexpr float kPiF = 3.14159265358979323846f;
inline constexpr float kTwoPiF = 6.28318530717958647692f;

inline float flushDenormal(float x) noexcept
{
    return (std::abs(x) < 1.0e-20f) ? 0.0f : x;
}

inline double flushDenormal(double x) noexcept
{
    return (std::abs(x) < 1.0e-30) ? 0.0 : x;
}

inline float clampf(float x, float lo, float hi) noexcept
{
    return std::max(lo, std::min(x, hi));
}

inline double clampd(double x, double lo, double hi) noexcept
{
    return std::max(lo, std::min(x, hi));
}

inline float midiToHz(float midiNote) noexcept
{
    return 440.0f * std::pow(2.0f, (midiNote - 69.0f) / 12.0f);
}

inline double midiToHzD(double midiNote) noexcept
{
    return 440.0 * std::pow(2.0, (midiNote - 69.0) / 12.0);
}

inline float semitonesToRatio(float semis) noexcept
{
    return std::pow(2.0f, semis / 12.0f);
}

inline double semitonesToRatioD(double semis) noexcept
{
    return std::pow(2.0, semis / 12.0);
}

// C1-smooth monotonic Padé tanh approximation clamped at ±3.0 (zero overshoot, zero discontinuity)
inline float fastTanh(float x) noexcept
{
    if (x <= -3.0f) return -1.0f;
    if (x >= 3.0f)  return 1.0f;
    const float x2 = x * x;
    return clampf(x * (27.0f + x2) / (27.0f + 9.0f * x2), -1.0f, 1.0f);
}

inline double fastTanhD(double x) noexcept
{
    if (x <= -3.0) return -1.0;
    if (x >= 3.0)  return 1.0;
    const double x2 = x * x;
    return clampd(x * (27.0 + x2) / (27.0 + 9.0 * x2), -1.0, 1.0);
}

// Lightweight deterministic xorshift32 PRNG for analog noise and thermal floor
class FastRng
{
public:
    explicit FastRng(uint32_t seed = 0x5EED1978u) noexcept : state(seed ? seed : 0x5EED1978u) {}

    void seed(uint32_t s) noexcept { state = s ? s : 0x5EED1978u; }

    uint32_t nextU32() noexcept
    {
        uint32_t x = state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        state = x;
        return x;
    }

    // Uniform in [-1, 1]
    float nextBipolar() noexcept
    {
        return static_cast<float>(static_cast<int32_t>(nextU32())) * 4.6566128730773926e-10f;
    }

    // Uniform in [0, 1)
    float nextUnipolar() noexcept
    {
        return static_cast<float>(nextU32() >> 8) * (1.0f / 16777216.0f);
    }

private:
    uint32_t state;
};

// One-pole exponential parameter smoother
class OnePoleSmoother
{
public:
    void prepare(double sampleRate, double timeMs) noexcept
    {
        const double tau = std::max(1.0e-5, timeMs * 0.001);
        coeff = static_cast<float>(1.0 - std::exp(-1.0 / (tau * std::max(1.0, sampleRate))));
    }

    void reset(float v) noexcept { value = v; }

    float process(float target) noexcept
    {
        value += coeff * (target - value);
        value = flushDenormal(value);
        return value;
    }

    float current() const noexcept { return value; }

private:
    float coeff = 0.01f;
    float value = 0.0f;
};

// 1-pole DC blocker (~12 Hz)
class DcBlocker
{
public:
    void prepare(double sampleRate) noexcept
    {
        r = static_cast<float>(std::exp(-kTwoPi * 12.0 / std::max(1.0, sampleRate)));
        reset();
    }

    void reset() noexcept
    {
        x1 = 0.0f;
        y1 = 0.0f;
    }

    float process(float x) noexcept
    {
        const float y = x - x1 + r * y1;
        x1 = x;
        y1 = flushDenormal(y);
        return y1;
    }

private:
    float r = 0.9985f;
    float x1 = 0.0f;
    float y1 = 0.0f;
};

} // namespace prophetx::dsp
