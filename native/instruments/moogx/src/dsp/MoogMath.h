#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace moogx::dsp {

constexpr double kPi = 3.1415926535897932384626433832795;
constexpr double kTwoPi = 6.2831853071795864769252867665590;

inline float flushDenormal(float x) noexcept
{
    return (std::fabs(x) < 1.0e-20f) ? 0.0f : x;
}

inline double flushDenormal(double x) noexcept
{
    return (std::fabs(x) < 1.0e-25) ? 0.0 : x;
}

inline float clampf(float v, float lo, float hi) noexcept
{
    return std::clamp(v, lo, hi);
}

inline double clampd(double v, double lo, double hi) noexcept
{
    return std::clamp(v, lo, hi);
}

// Accurate C1-smooth monotonic Padé approximation of tanh(x), clamped at ±3.0
// (zero overshoot, zero discontinuity, fast inside 4x oversampled Newton-Raphson loops).
inline float fastTanh(float x) noexcept
{
    if (x <= -3.0f) return -1.0f;
    if (x >= 3.0f)  return 1.0f;
    const float x2 = x * x;
    return std::clamp(x * (27.0f + x2) / (27.0f + 9.0f * x2), -1.0f, 1.0f);
}

inline double fastTanh(double x) noexcept
{
    if (x <= -3.0) return -1.0;
    if (x >= 3.0)  return 1.0;
    const double x2 = x * x;
    return std::clamp(x * (27.0 + x2) / (27.0 + 9.0 * x2), -1.0, 1.0);
}

// Evaluates both Padé fastTanh(x) and its exact derivative f'(x) = ((27 - 3x^2)/(27 + 9x^2))^2
inline void fastTanhAndDeriv(double x, double& outTanh, double& outDeriv) noexcept
{
    if (x <= -3.0)
    {
        outTanh = -1.0;
        outDeriv = 1.0e-6;
        return;
    }
    if (x >= 3.0)
    {
        outTanh = 1.0;
        outDeriv = 1.0e-6;
        return;
    }
    const double x2 = x * x;
    const double invDenom = 1.0 / (27.0 + 9.0 * x2);
    outTanh = std::clamp(x * (27.0 + x2) * invDenom, -1.0, 1.0);
    const double d = (27.0 - 3.0 * x2) * invDenom;
    outDeriv = std::max(1.0e-6, d * d);
}

// Fast Xorshift32 PRNG for white/pink noise and thermal drift
class FastRng
{
public:
    explicit FastRng(uint32_t seed = 0x19700915u) noexcept : state_(seed ? seed : 0x19700915u) {}

    void seed(uint32_t s) noexcept
    {
        state_ = (s == 0u) ? 0x19700915u : s;
    }

    inline uint32_t nextU32() noexcept
    {
        uint32_t x = state_;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        state_ = x;
        return x;
    }

    // Uniform in [-1, 1]
    inline float nextBipolar() noexcept
    {
        return static_cast<float>(static_cast<int32_t>(nextU32())) * 4.6566128730773926e-10f;
    }

private:
    uint32_t state_;
};

// One-pole exponential smoother (analog RC slew)
class OnePoleSmoother
{
public:
    void prepare(double sampleRate, double timeConstSec) noexcept
    {
        sampleRate_ = std::max(1.0, sampleRate);
        setTimeConstant(timeConstSec);
    }

    void setTimeConstant(double timeConstSec) noexcept
    {
        if (timeConstSec <= 1.0e-6)
            coeff_ = 1.0;
        else
            coeff_ = 1.0 - std::exp(-1.0 / (timeConstSec * sampleRate_));
    }

    void reset(double value) noexcept { state_ = value; }

    inline double process(double target) noexcept
    {
        state_ += coeff_ * (target - state_);
        state_ = flushDenormal(state_);
        return state_;
    }

    double current() const noexcept { return state_; }

private:
    double sampleRate_ = 48000.0;
    double coeff_ = 1.0;
    double state_ = 0.0;
};

// Slow analog thermal pitch drift generator (filtered random walk, ~0.08 - 0.35 Hz)
class ThermalDrift
{
public:
    void prepare(double sampleRate, uint32_t seedVal) noexcept
    {
        initialSeed_ = seedVal;
        sampleRate_ = std::max(1.0, sampleRate);
        // Very slow dual one-pole filter for smooth organic thermal wandering
        coeff1_ = 1.0 - std::exp(-kTwoPi * 0.28 / sampleRate_);
        coeff2_ = 1.0 - std::exp(-kTwoPi * 0.11 / sampleRate_);
        reset();
    }

    void reset() noexcept
    {
        rng_.seed(initialSeed_);
        s1_ = 0.0;
        s2_ = 0.0;
        // Static per-oscillator warm-up offset (very small, +/- 0.25)
        staticOffset_ = static_cast<double>(rng_.nextBipolar()) * 0.22;
    }

    // Returns smooth drift in roughly [-1, 1]
    inline double process() noexcept
    {
        const double white = static_cast<double>(rng_.nextBipolar()) * 14.0;
        s1_ = flushDenormal(s1_ + coeff1_ * (white - s1_));
        s2_ = flushDenormal(s2_ + coeff2_ * (s1_ - s2_));
        return clampd(s2_ + staticOffset_, -1.0, 1.0);
    }

private:
    FastRng rng_;
    uint32_t initialSeed_ = 0x19700915u;
    double sampleRate_ = 48000.0;
    double coeff1_ = 0.00004;
    double coeff2_ = 0.000015;
    double s1_ = 0.0;
    double s2_ = 0.0;
    double staticOffset_ = 0.0;
};

// Simple first-order DC blocker
class DcBlocker
{
public:
    void prepare(double sampleRate, double cutoffHz = 12.0) noexcept
    {
        r_ = std::exp(-kTwoPi * cutoffHz / std::max(1.0, sampleRate));
        reset();
    }

    void reset() noexcept
    {
        x1_ = 0.0f;
        y1_ = 0.0f;
    }

    inline float process(float x) noexcept
    {
        const float y = x - x1_ + static_cast<float>(r_) * y1_;
        x1_ = x;
        y1_ = flushDenormal(y);
        return y1_;
    }

private:
    double r_ = 0.998;
    float x1_ = 0.0f;
    float y1_ = 0.0f;
};

} // namespace moogx::dsp
