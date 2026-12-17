#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <complex>
#include <cstdint>
#include <vector>

namespace guitarx
{

constexpr double kPi = 3.14159265358979323846;
constexpr double kTwoPi = 6.28318530717958647692;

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
    return std::max(lo, std::min(hi, x));
}

inline double clampd(double x, double lo, double hi) noexcept
{
    return std::max(lo, std::min(hi, x));
}

inline float lerpf(float a, float b, float t) noexcept
{
    return a + (b - a) * t;
}

inline double midiToHz(double midiNote) noexcept
{
    return 440.0 * std::pow(2.0, (midiNote - 69.0) / 12.0);
}

inline float dbToGain(float db) noexcept
{
    return std::pow(10.0f, db * 0.05f);
}

inline float softClip(float x) noexcept
{
    return std::tanh(x);
}

inline float fastTanh(float x) noexcept
{
    if (x <= -3.0f) return -1.0f;
    if (x >= 3.0f) return 1.0f;
    const float x2 = x * x;
    return clampf(x * (27.0f + x2) / (27.0f + 9.0f * x2), -1.0f, 1.0f);
}

inline double fastTanh(double x) noexcept
{
    if (x <= -3.0) return -1.0;
    if (x >= 3.0) return 1.0;
    const double x2 = x * x;
    return clampd(x * (27.0 + x2) / (27.0 + 9.0 * x2), -1.0, 1.0);
}

inline double adaaTanhF1(double x) noexcept
{
    const double ax = std::abs(x);
    return ax + std::log1p(std::exp(-2.0 * ax)) - 0.693147180559945309417;
}

// Fast deterministic PRNG (xorshift32) for noise/pick transients
class FastRng
{
public:
    explicit FastRng(uint32_t seed = 0x13579BDFu) noexcept
        : initialSeed(seed ? seed : 0x13579BDFu), state(seed ? seed : 0x13579BDFu) {}

    void setSeed(uint32_t seed) noexcept
    {
        initialSeed = seed ? seed : 0x13579BDFu;
        state = initialSeed;
    }

    void reset() noexcept { state = initialSeed; }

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
        return static_cast<float>(static_cast<int32_t>(nextU32())) * 4.656612875e-10f;
    }

    // Uniform in [0, 1]
    float nextUnipolar() noexcept
    {
        return static_cast<float>(nextU32()) * 2.3283064365e-10f;
    }

private:
    uint32_t initialSeed;
    uint32_t state;
};

class ParamSmoother
{
public:
    void prepare(double sampleRate, double timeMs = 12.0) noexcept
    {
        coeff = 1.0 - std::exp(-1.0 / std::max(1.0, sampleRate * timeMs * 0.001));
    }

    void reset(double v = 0.0) noexcept { current = v; target = v; }
    void setTarget(double v) noexcept { target = v; }

    inline double next() noexcept
    {
        current = flushDenormal(current + coeff * (target - current));
        return current;
    }

    double value() const noexcept { return current; }

private:
    double current = 0.0;
    double target = 0.0;
    double coeff = 0.002;
};

// One-pole lowpass / highpass utility
class OnePole
{
public:
    void reset() noexcept { z1 = 0.0; }

    void setLowpass(double cutoffHz, double sampleRate) noexcept
    {
        const double w = clampd(cutoffHz, 5.0, sampleRate * 0.48) / sampleRate;
        a = std::exp(-kTwoPi * w);
        b = 1.0 - a;
    }

    void setPole(double pole) noexcept
    {
        a = clampd(pole, 0.0, 0.9999);
        b = 1.0 - a;
    }

    double getPole() const noexcept { return a; }

    double processLP(double x) noexcept
    {
        z1 = flushDenormal(b * x + a * z1);
        return z1;
    }

    double processHP(double x) noexcept
    {
        const double lp = processLP(x);
        return x - lp;
    }

    // Exact phase delay in samples at angular frequency omega (rad/sample)
    double phaseDelaySamples(double omega) const noexcept
    {
        if (omega < 1.0e-7) return a / std::max(1.0e-9, 1.0 - a);
        const double num = -a * std::sin(omega);
        const double den = 1.0 - a * std::cos(omega);
        const double phase = std::atan2(num, den); // H(e^jw) = (1-a)/(1 - a e^-jw), arg = -atan2(a sin w, 1 - a cos w)
        return -phase / omega;
    }

private:
    double a = 0.0;
    double b = 1.0;
    double z1 = 0.0;
};

// First-order DC blocker: H(z) = (1 - z^-1) / (1 - R z^-1)
class DcBlocker
{
public:
    void reset() noexcept { x1 = 0.0; y1 = 0.0; }

    void setRadius(double radius) noexcept { R = clampd(radius, 0.9, 0.99999); }

    void setCutoff(double cutoffHz, double sampleRate) noexcept
    {
        R = clampd(std::exp(-kTwoPi * cutoffHz / std::max(1.0, sampleRate)), 0.9, 0.99999);
    }

    double process(double x) noexcept
    {
        const double y = flushDenormal(x - x1 + R * y1);
        x1 = x;
        y1 = y;
        return y;
    }

    double phaseDelaySamples(double omega) const noexcept
    {
        if (omega < 1.0e-7) return 0.0;
        const double cosw = std::cos(omega);
        const double sinw = std::sin(omega);
        const double argNum = std::atan2(sinw, 1.0 - cosw);
        const double argDen = std::atan2(R * sinw, 1.0 - R * cosw);
        double phase = argNum - argDen;
        while (phase > kPi) phase -= kTwoPi;
        while (phase < -kPi) phase += kTwoPi;
        return -phase / omega;
    }

private:
    double R = 0.9992;
    double x1 = 0.0;
    double y1 = 0.0;
};

// First-order allpass filter: H(z) = (c + z^-1) / (1 + c z^-1)
class FirstOrderAllpass
{
public:
    void reset() noexcept { x1 = 0.0; y1 = 0.0; }

    void setCoefficient(double coeff) noexcept
    {
        c = clampd(coeff, -0.98, 0.98);
    }

    double getCoefficient() const noexcept { return c; }

    double process(double x) noexcept
    {
        const double y = flushDenormal(c * x + x1 - c * y1);
        x1 = x;
        y1 = y;
        return y;
    }

    // Exact phase delay in samples at angular frequency omega (rad/sample)
    double phaseDelaySamples(double omega) const noexcept
    {
        if (omega < 1.0e-7) return (1.0 - c) / (1.0 + c);
        const double cosw = std::cos(omega);
        const double sinw = std::sin(omega);
        // Numerator: c + cosw - j sinw
        // Denominator: 1 + c cosw - j c sinw
        const double argNum = std::atan2(-sinw, c + cosw);
        const double argDen = std::atan2(-c * sinw, 1.0 + c * cosw);
        double phase = argNum - argDen;
        while (phase > 0.0) phase -= kTwoPi;
        while (phase <= -kTwoPi) phase += kTwoPi;
        return -phase / omega;
    }

private:
    double c = 0.0;
    double x1 = 0.0;
    double y1 = 0.0;
};

// Standard RBJ Biquad Filter (double precision internal state)
class Biquad
{
public:
    void reset() noexcept { z1 = 0.0; z2 = 0.0; }

    void setBypass() noexcept
    {
        b0 = 1.0; b1 = 0.0; b2 = 0.0;
        a1 = 0.0; a2 = 0.0;
    }

    void setLowpass(double freq, double Q, double sr) noexcept
    {
        const double f = clampd(freq, 15.0, sr * 0.47);
        const double w0 = kTwoPi * f / sr;
        const double cosw = std::cos(w0);
        const double alpha = std::sin(w0) / (2.0 * std::max(0.1, Q));
        const double invA0 = 1.0 / (1.0 + alpha);
        b0 = ((1.0 - cosw) * 0.5) * invA0;
        b1 = (1.0 - cosw) * invA0;
        b2 = b0;
        a1 = (-2.0 * cosw) * invA0;
        a2 = (1.0 - alpha) * invA0;
    }

    void setHighpass(double freq, double Q, double sr) noexcept
    {
        const double f = clampd(freq, 10.0, sr * 0.47);
        const double w0 = kTwoPi * f / sr;
        const double cosw = std::cos(w0);
        const double alpha = std::sin(w0) / (2.0 * std::max(0.1, Q));
        const double invA0 = 1.0 / (1.0 + alpha);
        b0 = ((1.0 + cosw) * 0.5) * invA0;
        b1 = -(1.0 + cosw) * invA0;
        b2 = b0;
        a1 = (-2.0 * cosw) * invA0;
        a2 = (1.0 - alpha) * invA0;
    }

    void setBandpass(double freq, double Q, double sr) noexcept
    {
        const double f = clampd(freq, 20.0, sr * 0.47);
        const double w0 = kTwoPi * f / sr;
        const double cosw = std::cos(w0);
        const double alpha = std::sin(w0) / (2.0 * std::max(0.1, Q));
        const double invA0 = 1.0 / (1.0 + alpha);
        b0 = alpha * invA0;
        b1 = 0.0;
        b2 = -alpha * invA0;
        a1 = (-2.0 * cosw) * invA0;
        a2 = (1.0 - alpha) * invA0;
    }

    void setPeak(double freq, double Q, double gainDb, double sr) noexcept
    {
        const double f = clampd(freq, 20.0, sr * 0.47);
        const double A = std::pow(10.0, gainDb / 40.0);
        const double w0 = kTwoPi * f / sr;
        const double cosw = std::cos(w0);
        const double alpha = std::sin(w0) / (2.0 * std::max(0.1, Q));
        const double invA0 = 1.0 / (1.0 + alpha / A);
        b0 = (1.0 + alpha * A) * invA0;
        b1 = (-2.0 * cosw) * invA0;
        b2 = (1.0 - alpha * A) * invA0;
        a1 = (-2.0 * cosw) * invA0;
        a2 = (1.0 - alpha / A) * invA0;
    }

    void setLowShelf(double freq, double slope, double gainDb, double sr) noexcept
    {
        const double f = clampd(freq, 20.0, sr * 0.45);
        const double A = std::pow(10.0, gainDb / 40.0);
        const double w0 = kTwoPi * f / sr;
        const double cosw = std::cos(w0);
        const double sinw = std::sin(w0);
        const double alpha = sinw * 0.5 * std::sqrt(std::max(0.01, (A + 1.0 / A) * (1.0 / std::max(0.1, slope) - 1.0) + 2.0));
        const double twoSqrtAAlpha = 2.0 * std::sqrt(A) * alpha;
        const double a0 = (A + 1.0) + (A - 1.0) * cosw + twoSqrtAAlpha;
        const double invA0 = 1.0 / a0;
        b0 = (A * ((A + 1.0) - (A - 1.0) * cosw + twoSqrtAAlpha)) * invA0;
        b1 = (2.0 * A * ((A - 1.0) - (A + 1.0) * cosw)) * invA0;
        b2 = (A * ((A + 1.0) - (A - 1.0) * cosw - twoSqrtAAlpha)) * invA0;
        a1 = (-2.0 * ((A - 1.0) + (A + 1.0) * cosw)) * invA0;
        a2 = ((A + 1.0) + (A - 1.0) * cosw - twoSqrtAAlpha) * invA0;
    }

    void setHighShelf(double freq, double slope, double gainDb, double sr) noexcept
    {
        const double f = clampd(freq, 40.0, sr * 0.45);
        const double A = std::pow(10.0, gainDb / 40.0);
        const double w0 = kTwoPi * f / sr;
        const double cosw = std::cos(w0);
        const double sinw = std::sin(w0);
        const double alpha = sinw * 0.5 * std::sqrt(std::max(0.01, (A + 1.0 / A) * (1.0 / std::max(0.1, slope) - 1.0) + 2.0));
        const double twoSqrtAAlpha = 2.0 * std::sqrt(A) * alpha;
        const double a0 = (A + 1.0) - (A - 1.0) * cosw + twoSqrtAAlpha;
        const double invA0 = 1.0 / a0;
        b0 = (A * ((A + 1.0) + (A - 1.0) * cosw + twoSqrtAAlpha)) * invA0;
        b1 = (-2.0 * A * ((A - 1.0) + (A + 1.0) * cosw)) * invA0;
        b2 = (A * ((A + 1.0) + (A - 1.0) * cosw - twoSqrtAAlpha)) * invA0;
        a1 = (2.0 * ((A - 1.0) - (A + 1.0) * cosw)) * invA0;
        a2 = ((A + 1.0) - (A - 1.0) * cosw - twoSqrtAAlpha) * invA0;
    }

    double process(double x) noexcept
    {
        const double y = flushDenormal(b0 * x + z1);
        z1 = flushDenormal(b1 * x - a1 * y + z2);
        z2 = flushDenormal(b2 * x - a2 * y);
        return y;
    }

    float process(float x) noexcept
    {
        return static_cast<float>(process(static_cast<double>(x)));
    }

    // Linear magnitude response at freqHz (used offline, e.g. to design FIR cabinet curves)
    double magnitudeAt(double freqHz, double sr) const noexcept
    {
        const double w = kTwoPi * freqHz / sr;
        const std::complex<double> zInv1 = std::polar(1.0, -w);
        const std::complex<double> zInv2 = zInv1 * zInv1;
        const std::complex<double> num = b0 + b1 * zInv1 + b2 * zInv2;
        const std::complex<double> den = 1.0 + a1 * zInv1 + a2 * zInv2;
        return std::abs(num / den);
    }

private:
    double b0 = 1.0, b1 = 0.0, b2 = 0.0;
    double a1 = 0.0, a2 = 0.0;
    double z1 = 0.0, z2 = 0.0;
};

// Power-of-two circular delay line supporting linear & 3rd-order Lagrange interpolation
template <typename T = double>
class FracDelayLine
{
public:
    void prepare(size_t maxDelaySamples)
    {
        size_t sz = 64;
        while (sz < maxDelaySamples + 8)
            sz <<= 1;
        buffer.assign(sz, static_cast<T>(0));
        mask = sz - 1;
        writeIdx = 0;
    }

    void clear() noexcept
    {
        std::fill(buffer.begin(), buffer.end(), static_cast<T>(0));
        writeIdx = 0;
    }

    void scale(T factor) noexcept
    {
        for (auto& s : buffer)
            s *= factor;
    }

    void push(T x) noexcept
    {
        buffer[writeIdx] = x;
        writeIdx = (writeIdx + 1) & mask;
    }

    // Read sample delayed by `delay` samples (>= 1) using linear interpolation
    T readLinear(double delay) const noexcept
    {
        const double d = clampd(delay, 1.0, static_cast<double>(mask - 4));
        const size_t i0 = static_cast<size_t>(d);
        const double frac = d - static_cast<double>(i0);
        const size_t idx0 = (writeIdx - i0) & mask;
        const size_t idx1 = (idx0 - 1) & mask;
        return static_cast<T>(buffer[idx0] + (buffer[idx1] - buffer[idx0]) * frac);
    }

    // 4-point Cubic Hermite (Catmull-Rom) interpolation for modulated delay lines (chorus, tape, shimmer)
    T readHermite(double delay) const noexcept
    {
        const double d = clampd(delay, 2.0, static_cast<double>(mask - 4));
        const size_t n = static_cast<size_t>(std::floor(d));
        const double mu = d - static_cast<double>(n);

        const double ym1 = static_cast<double>(buffer[(writeIdx - (n - 1)) & mask]);
        const double y0  = static_cast<double>(buffer[(writeIdx - n) & mask]);
        const double y1  = static_cast<double>(buffer[(writeIdx - (n + 1)) & mask]);
        const double y2  = static_cast<double>(buffer[(writeIdx - (n + 2)) & mask]);

        const double c0 = y0;
        const double c1 = 0.5 * (y1 - ym1);
        const double c2 = ym1 - 2.5 * y0 + 2.0 * y1 - 0.5 * y2;
        const double c3 = 0.5 * (y2 - ym1) + 1.5 * (y0 - y1);

        return static_cast<T>(((c3 * mu + c2) * mu + c1) * mu + c0);
    }

    // 4-point 3rd-order Lagrange interpolation (exact delay = `delay` samples, optimal for delay >= 2.0)
    T readLagrange3(double delay) const noexcept
    {
        const double d = clampd(delay, 2.0, static_cast<double>(mask - 4));
        const size_t n = static_cast<size_t>(std::floor(d));
        const double mu = d - static_cast<double>(n); // in [0, 1)

        // Points at delays: n-1, n, n+1, n+2 -> local x = -1, 0, 1, 2
        const T y_m1 = buffer[(writeIdx - (n - 1)) & mask];
        const T y_0  = buffer[(writeIdx - n) & mask];
        const T y_p1 = buffer[(writeIdx - (n + 1)) & mask];
        const T y_p2 = buffer[(writeIdx - (n + 2)) & mask];

        const double c_m1 = -mu * (mu - 1.0) * (mu - 2.0) / 6.0;
        const double c_0  = (mu + 1.0) * (mu - 1.0) * (mu - 2.0) / 2.0;
        const double c_p1 = -(mu + 1.0) * mu * (mu - 2.0) / 2.0;
        const double c_p2 = (mu + 1.0) * mu * (mu - 1.0) / 6.0;

        return static_cast<T>(c_m1 * y_m1 + c_0 * y_0 + c_p1 * y_p1 + c_p2 * y_p2);
    }

    // Read sample at integer offset ago (1 = most recently written)
    T readInt(size_t delaySamples) const noexcept
    {
        return buffer[(writeIdx - delaySamples) & mask];
    }

private:
    std::vector<T> buffer;
    size_t mask = 63;
    size_t writeIdx = 0;
};

// Lock-free telemetry snapshot for live fretboard, oscilloscope, and meters
struct GuitarTelemetry
{
    static constexpr int kNumStrings = 6;
    static constexpr int kScopeSize = 256;

    std::array<std::atomic<int>, kNumStrings> activeFret;
    std::array<std::atomic<int>, kNumStrings> activeMidi;
    std::array<std::atomic<float>, kNumStrings> stringEnergy;
    std::array<std::atomic<float>, kNumStrings> stringPhase;
    std::array<std::atomic<bool>, kNumStrings> stringGate;

    std::array<std::atomic<float>, kScopeSize> scopeSamples;
    std::atomic<int> scopeWritePos{0};

    std::atomic<float> peakL{0.0f};
    std::atomic<float> peakR{0.0f};
    std::atomic<float> rmsL{0.0f};
    std::atomic<float> rmsR{0.0f};

    GuitarTelemetry()
    {
        for (size_t i = 0; i < static_cast<size_t>(kNumStrings); ++i)
        {
            activeFret[i].store(-1, std::memory_order_relaxed);
            activeMidi[i].store(-1, std::memory_order_relaxed);
            stringEnergy[i].store(0.0f, std::memory_order_relaxed);
            stringPhase[i].store(0.0f, std::memory_order_relaxed);
            stringGate[i].store(false, std::memory_order_relaxed);
        }
        for (size_t i = 0; i < static_cast<size_t>(kScopeSize); ++i)
            scopeSamples[i].store(0.0f, std::memory_order_relaxed);
    }
};

} // namespace guitarx
