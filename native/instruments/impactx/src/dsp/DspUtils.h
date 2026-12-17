#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace impactx::dsp
{

constexpr float kPi = 3.14159265358979323846f;
constexpr float kTwoPi = 6.28318530717958647692f;
constexpr double kPiD = 3.14159265358979323846;

inline float flushDenormal(float x) noexcept
{
    return (std::fabs(x) < 1.0e-20f || !std::isfinite(x)) ? 0.0f : x;
}

inline double flushDenormalD(double x) noexcept
{
    return (std::abs(x) < 1.0e-24 || !std::isfinite(x)) ? 0.0 : x;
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

// Overflow-proof first-order antiderivative of tanh(x): ln(cosh(x)) = |x| + ln(1 + exp(-2|x|)) - ln(2)
inline double adaaTanhF1(double x) noexcept
{
    const double ax = std::abs(x);
    return ax + std::log1p(std::exp(-2.0 * ax)) - 0.693147180559945309417;
}

// Stateful first-order antiderivative anti-aliased (ADAA1) tanh(x)
struct AdaaTanh
{
    double xPrev = 0.0;

    void reset() noexcept { xPrev = 0.0; }

    inline float process(float xf) noexcept
    {
        const double x = static_cast<double>(xf);
        const double dx = x - xPrev;
        double y = 0.0;
        if (std::abs(dx) > 1.0e-6)
            y = (adaaTanhF1(x) - adaaTanhF1(xPrev)) / dx;
        else
            y = std::tanh(0.5 * (x + xPrev));
        xPrev = x;
        return static_cast<float>(y);
    }
};

// Stateful ADAA1 soft tape saturator (exact unity small-signal gain, zero silence glitch)
struct AdaaTapeSaturator
{
    double uPrev = 0.0;

    void reset() noexcept { uPrev = 0.0; }

    inline float process(float x, float drive) noexcept
    {
        const double d = static_cast<double>(clampf(drive, 0.0f, 1.0f));
        if (d <= 0.005)
        {
            uPrev = static_cast<double>(x);
            return x;
        }
        const double g = 1.0 + d * 1.45;
        const double u = static_cast<double>(x) * g;
        const double du = u - uPrev;
        double sat = 0.0;
        if (std::abs(du) > 1.0e-6)
            sat = (adaaTanhF1(u) - adaaTanhF1(uPrev)) / du;
        else
            sat = std::tanh(0.5 * (u + uPrev));
        uPrev = u;
        const float out = static_cast<float>((sat / g) * (1.0 + 0.12 * d));
        return lerpf(x, out, static_cast<float>(d * 0.85));
    }
};

// Stateful ADAA1 asymmetric analog transformer punch (pair with DcBlocker immediately downstream)
struct AdaaTransformerPunch
{
    double uPrev = 0.0;

    void reset() noexcept { uPrev = 0.0; }

    inline float process(float x, float amount) noexcept
    {
        const double a = static_cast<double>(clampf(amount, 0.0f, 1.0f));
        if (a <= 0.005)
        {
            uPrev = static_cast<double>(x);
            return x;
        }
        const double xd = static_cast<double>(x);
        const double d = 1.0 + a * 1.15;
        const double tx = std::tanh(xd * 0.85);
        const double asym = 0.05 * a * (tx * tx - 0.15 * tx * tx * tx);
        const double u = xd * d + asym;
        const double du = u - uPrev;
        double sat = 0.0;
        if (std::abs(du) > 1.0e-6)
            sat = (adaaTanhF1(u) - adaaTanhF1(uPrev)) / du;
        else
            sat = std::tanh(0.5 * (u + uPrev));
        uPrev = u;
        const float y = static_cast<float>(sat / d);
        return lerpf(x, y, static_cast<float>(a * 0.65));
    }
};

// Stateless helpers retained for backwards compatibility
inline float softClipTanh(float x) noexcept
{
    return std::tanh(x);
}

inline float tapeSaturate(float x, float drive) noexcept
{
    const float d = clampf(drive, 0.0f, 1.0f);
    if (d <= 0.005f)
        return x;
    const float g = 1.0f + d * 1.45f;
    const float sat = std::tanh(x * g) / g;
    return lerpf(x, sat * (1.0f + 0.12f * d), d * 0.85f);
}

inline float transformerPunch(float x, float amount) noexcept
{
    const float a = clampf(amount, 0.0f, 1.0f);
    if (a <= 0.005f)
        return x;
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

// Cytomic / Andrew Simper TPT State Variable Filter (double-precision state, unconditionally stable under fast sweeps)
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
        ic1eq_ = 0.0;
        ic2eq_ = 0.0;
    }

    void setParams(float sampleRate, float cutoffHz, float q) noexcept
    {
        const double sr = std::max(static_cast<double>(sampleRate), 8000.0);
        const double fc = std::clamp(static_cast<double>(cutoffHz), 12.0, sr * 0.45);
        const double safeQ = std::clamp(static_cast<double>(q), 0.35, 24.0);

        g_ = std::tan(kPiD * fc / sr);
        k_ = 1.0 / safeQ;
        a1_ = 1.0 / (1.0 + g_ * (g_ + k_));
        a2_ = g_ * a1_;
        a3_ = g_ * a2_;
    }

    float process(float v0f, Type type) noexcept
    {
        const double v0 = static_cast<double>(v0f);
        const double v3 = v0 - ic2eq_;
        const double v1 = a1_ * ic1eq_ + a2_ * v3;
        const double v2 = ic2eq_ + a2_ * ic1eq_ + a3_ * v3;
        ic1eq_ = flushDenormalD(2.0 * v1 - ic1eq_);
        ic2eq_ = flushDenormalD(2.0 * v2 - ic2eq_);

        switch (type)
        {
            case Type::LowPass:  return static_cast<float>(v2);
            case Type::BandPass: return static_cast<float>(v1);
            case Type::HighPass: return static_cast<float>(v0 - k_ * v1 - v2);
            case Type::Notch:    return static_cast<float>(v0 - k_ * v1);
            case Type::Peak:     return static_cast<float>(v0 - k_ * v1 - 2.0 * v2);
        }
        return static_cast<float>(v2);
    }

    // Single-step BandPass + HighPass extraction (prevents double-stepping filter state)
    void processBandAndHigh(float v0f, float& bpOut, float& hpOut) noexcept
    {
        const double v0 = static_cast<double>(v0f);
        const double v3 = v0 - ic2eq_;
        const double v1 = a1_ * ic1eq_ + a2_ * v3;
        const double v2 = ic2eq_ + a2_ * ic1eq_ + a3_ * v3;
        ic1eq_ = flushDenormalD(2.0 * v1 - ic1eq_);
        ic2eq_ = flushDenormalD(2.0 * v2 - ic2eq_);
        bpOut = static_cast<float>(v1);
        hpOut = static_cast<float>(v0 - k_ * v1 - v2);
    }

private:
    double g_ = 0.1;
    double k_ = 1.0;
    double a1_ = 1.0;
    double a2_ = 0.0;
    double a3_ = 0.0;
    double ic1eq_ = 0.0;
    double ic2eq_ = 0.0;
};

// Simple 1-pole SR-invariant DC blocker
class DcBlocker
{
public:
    void prepare(float sampleRate, float cutoffHz = 16.0f) noexcept
    {
        const float sr = std::max(sampleRate, 8000.0f);
        r_ = clampf(std::exp(-kTwoPi * cutoffHz / sr), 0.90f, 0.9999f);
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

// Double-precision Cytomic ZDF-SVF Low-Shelf filter (unconditionally stable under live modulation!)
class LowShelfFilter
{
public:
    void reset() noexcept
    {
        ic1eq_ = 0.0;
        ic2eq_ = 0.0;
    }

    void setParams(float sampleRate, float freqHz, float gainDb, float slope = 0.75f) noexcept
    {
        const double sr = std::max(static_cast<double>(sampleRate), 8000.0);
        const double fc = std::clamp(static_cast<double>(freqHz), 16.0, sr * 0.44);
        const double q = std::clamp(static_cast<double>(slope), 0.35, 4.0);
        const double A = std::pow(10.0, static_cast<double>(gainDb) * 0.025);
        const double g = std::tan(kPiD * fc / sr) / std::sqrt(A);
        const double k = 1.0 / q;

        a1_ = 1.0 / (1.0 + g * (g + k));
        a2_ = g * a1_;
        a3_ = g * a2_;
        m0_ = 1.0;
        m1_ = k * (A - 1.0);
        m2_ = (A * A - 1.0);
    }

    float process(float v0f) noexcept
    {
        const double v0 = static_cast<double>(v0f);
        const double v3 = v0 - ic2eq_;
        const double v1 = a1_ * ic1eq_ + a2_ * v3;
        const double v2 = ic2eq_ + a2_ * ic1eq_ + a3_ * v3;
        ic1eq_ = flushDenormalD(2.0 * v1 - ic1eq_);
        ic2eq_ = flushDenormalD(2.0 * v2 - ic2eq_);
        return static_cast<float>(m0_ * v0 + m1_ * v1 + m2_ * v2);
    }

private:
    double a1_ = 1.0, a2_ = 0.0, a3_ = 0.0;
    double m0_ = 1.0, m1_ = 0.0, m2_ = 0.0;
    double ic1eq_ = 0.0, ic2eq_ = 0.0;
};

} // namespace impactx::dsp
