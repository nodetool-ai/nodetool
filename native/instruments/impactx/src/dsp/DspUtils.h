#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace impactx::dsp
{

constexpr float kPi = 3.14159265358979323846f;
constexpr float kTwoPi = 6.28318530717958647692f;

inline float flushDenormal(float x) noexcept
{
    return (std::fabs(x) < 1.0e-20f || !std::isfinite(x)) ? 0.0f : x;
}

inline float clampf(float x, float lo, float hi) noexcept
{
    return std::max(lo, std::min(hi, x));
}

inline float lerpf(float a, float b, float t) noexcept
{
    return a + (b - a) * t;
}

inline float dbToGain(float db) noexcept
{
    return std::pow(10.0f, db * 0.05f);
}

inline float gainToDb(float gain) noexcept
{
    return 20.0f * std::log10(std::max(gain, 1.0e-6f));
}

inline float semitonesToRatio(float st) noexcept
{
    return std::pow(2.0f, st / 12.0f);
}

inline float midiToFreq(int note) noexcept
{
    return 440.0f * std::pow(2.0f, (static_cast<float>(note) - 69.0f) / 12.0f);
}

// Fast smooth saturation & analog waveshapers
inline float softClipTanh(float x) noexcept
{
    return std::tanh(x);
}

inline float tapeSaturate(float x, float drive) noexcept
{
    const float d = clampf(drive, 0.0f, 1.0f);
    if (d <= 0.005f)
        return x;
    // Smooth, DC-free soft saturation with exact unity small-signal gain
    const float g = 1.0f + d * 1.45f;
    const float sat = std::tanh(x * g) / g;
    return lerpf(x, sat * (1.0f + 0.12f * d), d * 0.85f);
}

inline float transformerPunch(float x, float amount) noexcept
{
    const float a = clampf(amount, 0.0f, 1.0f);
    if (a <= 0.005f)
        return x;
    // Bounded asymmetric analog warmth (unity small-signal gain, never explodes on loud peaks)
    const float d = 1.0f + a * 1.15f;
    const float tx = std::tanh(x * 0.85f);
    const float asym = 0.05f * a * (tx * tx - 0.15f * tx * tx * tx);
    const float y = std::tanh(x * d + asym) / d;
    return lerpf(x, y, a * 0.65f);
}

inline void constantPowerPan(float pan, float& gainL, float& gainR) noexcept
{
    const float p = clampf(pan, -1.0f, 1.0f);
    const float angle = (p + 1.0f) * 0.25f * kPi;
    gainL = std::cos(angle);
    gainR = std::sin(angle);
}

// Fast deterministic PRNG (zero allocation, real-time safe)
class FastRng
{
public:
    explicit FastRng(uint32_t seed = 0x9E3779B9u) noexcept : state_(seed ? seed : 0x9E3779B9u) {}

    void seed(uint32_t s) noexcept { state_ = s ? s : 0x9E3779B9u; }

    uint32_t nextU32() noexcept
    {
        uint32_t x = state_;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        state_ = x;
        return x;
    }

    // Uniform [0, 1)
    float nextUniform() noexcept
    {
        return static_cast<float>(nextU32() >> 8) * (1.0f / 16777216.0f);
    }

    // Bipolar [-1, 1]
    float nextBipolar() noexcept
    {
        return nextUniform() * 2.0f - 1.0f;
    }

private:
    uint32_t state_;
};

// PolyBLEP residual for alias-free sawtooth/pulse oscillators
inline float polyBlep(float t, float dt) noexcept
{
    if (dt <= 0.0f)
        return 0.0f;
    if (t < dt)
    {
        const float x = t / dt;
        return x + x - x * x - 1.0f;
    }
    if (t > 1.0f - dt)
    {
        const float x = (t - 1.0f) / dt;
        return x * x + x + x + 1.0f;
    }
    return 0.0f;
}

// Cytomic / Andrew Simper TPT State Variable Filter (unconditionally stable under fast sweeps)
class SvfFilter
{
public:
    enum class Type
    {
        LowPass,
        HighPass,
        BandPass,
        Notch,
        Peak
    };

    void reset() noexcept
    {
        ic1eq_ = 0.0f;
        ic2eq_ = 0.0f;
    }

    void setParams(float sampleRate, float cutoffHz, float q) noexcept
    {
        const float sr = std::max(sampleRate, 8000.0f);
        const float fc = clampf(cutoffHz, 12.0f, sr * 0.45f);
        const float safeQ = clampf(q, 0.35f, 24.0f);

        g_ = std::tan(kPi * fc / sr);
        k_ = 1.0f / safeQ;
        a1_ = 1.0f / (1.0f + g_ * (g_ + k_));
        a2_ = g_ * a1_;
        a3_ = g_ * a2_;
    }

    float process(float v0, Type type) noexcept
    {
        const float v3 = v0 - ic2eq_;
        const float v1 = a1_ * ic1eq_ + a2_ * v3;
        const float v2 = ic2eq_ + a2_ * ic1eq_ + a3_ * v3;
        ic1eq_ = flushDenormal(2.0f * v1 - ic1eq_);
        ic2eq_ = flushDenormal(2.0f * v2 - ic2eq_);

        switch (type)
        {
            case Type::LowPass:  return v2;
            case Type::BandPass: return v1;
            case Type::HighPass: return v0 - k_ * v1 - v2;
            case Type::Notch:    return v0 - k_ * v1;
            case Type::Peak:     return v0 - k_ * v1 - 2.0f * v2;
        }
        return v2;
    }

    // Single-step BandPass + HighPass extraction (prevents double-stepping filter state)
    void processBandAndHigh(float v0, float& bpOut, float& hpOut) noexcept
    {
        const float v3 = v0 - ic2eq_;
        const float v1 = a1_ * ic1eq_ + a2_ * v3;
        const float v2 = ic2eq_ + a2_ * ic1eq_ + a3_ * v3;
        ic1eq_ = flushDenormal(2.0f * v1 - ic1eq_);
        ic2eq_ = flushDenormal(2.0f * v2 - ic2eq_);
        bpOut = v1;
        hpOut = v0 - k_ * v1 - v2;
    }

private:
    float g_ = 0.1f;
    float k_ = 1.0f;
    float a1_ = 1.0f;
    float a2_ = 0.0f;
    float a3_ = 0.0f;
    float ic1eq_ = 0.0f;
    float ic2eq_ = 0.0f;
};

// Simple 1-pole DC blocker
class DcBlocker
{
public:
    void prepare(float sampleRate, float cutoffHz = 16.0f) noexcept
    {
        const float sr = std::max(sampleRate, 8000.0f);
        r_ = std::exp(-kTwoPi * cutoffHz / sr);
        reset();
    }

    void reset() noexcept
    {
        x1_ = 0.0f;
        y1_ = 0.0f;
    }

    float process(float x) noexcept
    {
        const float y = x - x1_ + r_ * y1_;
        x1_ = x;
        y1_ = flushDenormal(y);
        return y1_;
    }

private:
    float r_ = 0.997f;
    float x1_ = 0.0f;
    float y1_ = 0.0f;
};

// Simple 1-pole low-pass smoother / damping filter
class OnePoleLP
{
public:
    void setCutoff(float sampleRate, float cutoffHz) noexcept
    {
        const float sr = std::max(sampleRate, 8000.0f);
        const float fc = clampf(cutoffHz, 20.0f, sr * 0.45f);
        coeff_ = 1.0f - std::exp(-kTwoPi * fc / sr);
    }

    void reset(float v = 0.0f) noexcept { z_ = v; }

    float process(float x) noexcept
    {
        z_ = flushDenormal(z_ + coeff_ * (x - z_));
        return z_;
    }

private:
    float coeff_ = 0.5f;
    float z_ = 0.0f;
};

// Lightweight RBJ Low-Shelf biquad for Sub Weight sculpting
class LowShelfFilter
{
public:
    void reset() noexcept
    {
        x1_ = x2_ = y1_ = y2_ = 0.0f;
    }

    void setParams(float sampleRate, float freqHz, float gainDb, float slope = 0.75f) noexcept
    {
        const float sr = std::max(sampleRate, 8000.0f);
        const float f = clampf(freqHz, 20.0f, sr * 0.4f);
        const float A = std::pow(10.0f, gainDb / 40.0f);
        const float w0 = kTwoPi * f / sr;
        const float cosW = std::cos(w0);
        const float sinW = std::sin(w0);
        const float alpha = sinW * 0.5f * std::sqrt(std::max(0.01f, (A + 1.0f / A) * (1.0f / slope - 1.0f) + 2.0f));
        const float twoSqrtAAlpha = 2.0f * std::sqrt(A) * alpha;

        const float b0 = A * ((A + 1.0f) - (A - 1.0f) * cosW + twoSqrtAAlpha);
        const float b1 = 2.0f * A * ((A - 1.0f) - (A + 1.0f) * cosW);
        const float b2 = A * ((A + 1.0f) - (A - 1.0f) * cosW - twoSqrtAAlpha);
        const float a0 = (A + 1.0f) + (A - 1.0f) * cosW + twoSqrtAAlpha;
        const float a1 = -2.0f * ((A - 1.0f) + (A + 1.0f) * cosW);
        const float a2 = (A + 1.0f) + (A - 1.0f) * cosW - twoSqrtAAlpha;

        const float invA0 = 1.0f / a0;
        b0_ = b0 * invA0;
        b1_ = b1 * invA0;
        b2_ = b2 * invA0;
        a1_ = a1 * invA0;
        a2_ = a2 * invA0;
    }

    float process(float x) noexcept
    {
        const float y = b0_ * x + b1_ * x1_ + b2_ * x2_ - a1_ * y1_ - a2_ * y2_;
        x2_ = x1_;
        x1_ = x;
        y2_ = y1_;
        y1_ = flushDenormal(y);
        return y1_;
    }

private:
    float b0_ = 1.0f, b1_ = 0.0f, b2_ = 0.0f, a1_ = 0.0f, a2_ = 0.0f;
    float x1_ = 0.0f, x2_ = 0.0f, y1_ = 0.0f, y2_ = 0.0f;
};

} // namespace impactx::dsp
