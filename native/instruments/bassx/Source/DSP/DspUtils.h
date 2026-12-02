#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <complex>
#include <cstdint>
#include <vector>

namespace bassx::dsp {

constexpr double kPi = 3.14159265358979323846;
constexpr double kTwoPi = 6.28318530717958647692;

inline float flushDenormal(float x) noexcept
{
    return (std::fabs(x) < 1.0e-20f) ? 0.0f : x;
}

inline double flushDenormal(double x) noexcept
{
    return (std::fabs(x) < 1.0e-25) ? 0.0 : x;
}

inline float clampf(float x, float lo, float hi) noexcept
{
    return std::max(lo, std::min(x, hi));
}

inline double clampd(double x, double lo, double hi) noexcept
{
    return std::max(lo, std::min(x, hi));
}

inline float dbToGain(float db) noexcept
{
    return std::pow(10.0f, db * 0.05f);
}

inline float gainToDb(float g) noexcept
{
    return 20.0f * std::log10(std::max(g, 1.0e-6f));
}

inline double midiToFreq(double midiNote) noexcept
{
    return 440.0 * std::pow(2.0, (midiNote - 69.0) / 12.0);
}

// Smooth rational tanh approximation (C1, exact slope 1 at 0, saturates cleanly to +-1)
inline float fastTanh(float x) noexcept
{
    if (x < -4.5f) return -1.0f;
    if (x > 4.5f)  return 1.0f;
    const float x2 = x * x;
    return x * (27.0f + x2) / (27.0f + 9.0f * x2);
}

inline double fastTanh(double x) noexcept
{
    if (x < -4.5) return -1.0;
    if (x > 4.5)  return 1.0;
    const double x2 = x * x;
    return x * (27.0 + x2) / (27.0 + 9.0 * x2);
}

// Fast deterministic PRNG (xorshift32) for zero-allocation real-time noise
class FastRng
{
public:
    explicit FastRng(uint32_t seed = 0x12345678u) noexcept : state(seed ? seed : 0x9E3779B9u) {}

    void seed(uint32_t s) noexcept { state = s ? s : 0x9E3779B9u; }

    inline uint32_t nextU32() noexcept
    {
        uint32_t x = state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        state = x;
        return x;
    }

    // Uniform in [-1, 1]
    inline float nextBipolar() noexcept
    {
        return static_cast<float>(static_cast<int32_t>(nextU32())) * 4.6566128752457969e-10f;
    }

    // Uniform in [0, 1]
    inline float nextUnipolar() noexcept
    {
        return static_cast<float>(nextU32()) * 2.3283064365386963e-10f;
    }

private:
    uint32_t state;
};

// One-pole lowpass filter with analytical phase delay query
class OnePoleLP
{
public:
    void reset(double value = 0.0) noexcept { z1 = value; }

    void setCutoff(double cutoffHz, double sampleRate) noexcept
    {
        const double fc = clampd(cutoffHz, 5.0, sampleRate * 0.48);
        const double x = std::exp(-kTwoPi * fc / sampleRate);
        b1 = x;
        a0 = 1.0 - x;
    }

    void setCoeff(double pole) noexcept
    {
        b1 = clampd(pole, 0.0, 0.99995);
        a0 = 1.0 - b1;
    }

    inline double process(double x) noexcept
    {
        z1 = flushDenormal(a0 * x + b1 * z1);
        return z1;
    }

    double magnitudeAt(double omega) const noexcept
    {
        const std::complex<double> ejw(std::cos(-omega), std::sin(-omega));
        const std::complex<double> H = a0 / (1.0 - b1 * ejw);
        return std::abs(H);
    }

    double phaseDelayAt(double omega) const noexcept
    {
        if (omega < 1.0e-7) return b1 / std::max(1.0e-7, 1.0 - b1);
        const std::complex<double> ejw(std::cos(-omega), std::sin(-omega));
        const std::complex<double> H = a0 / (1.0 - b1 * ejw);
        double phase = std::arg(H);
        if (phase > 0.0) phase -= kTwoPi;
        return -phase / omega;
    }

private:
    double a0 = 1.0;
    double b1 = 0.0;
    double z1 = 0.0;
};

// Two-band loss filter (high-shelf / lowpass) for realistic string damping
// Allows independent low-frequency sustain and high-frequency rolloff
class StringLossFilter
{
public:
    void reset() noexcept { z1 = 0.0; }

    // Set exact loop gain g0 at omega0, and brightness factor (0 = dark flatwound, 1 = bright steel)
    void configure(double targetGainAtF0, double hfPole, double omega0) noexcept
    {
        b1 = clampd(hfPole, 0.01, 0.92);
        a0 = 1.0 - b1;
        // Compensate gain so |H(omega0)| == targetGainAtF0 exactly
        const std::complex<double> ejw(std::cos(-omega0), std::sin(-omega0));
        const double magAtF0 = std::abs(a0 / (1.0 - b1 * ejw));
        gain = clampd(targetGainAtF0 / std::max(magAtF0, 1.0e-4), 0.0, 0.99992);
    }

    inline double process(double x) noexcept
    {
        z1 = flushDenormal(a0 * x + b1 * z1);
        return gain * z1;
    }

    double phaseDelayAt(double omega) const noexcept
    {
        if (omega < 1.0e-7) return b1 / std::max(1.0e-7, 1.0 - b1);
        const std::complex<double> ejw(std::cos(-omega), std::sin(-omega));
        const std::complex<double> H = a0 / (1.0 - b1 * ejw);
        double phase = std::arg(H);
        if (phase > 0.0) phase -= kTwoPi;
        return -phase / omega;
    }

private:
    double a0 = 0.5;
    double b1 = 0.5;
    double gain = 0.995;
    double z1 = 0.0;
};

// First-order allpass filter for string stiffness dispersion
// H(z) = (a + z^-1) / (1 + a z^-1), |a| < 1
class Allpass1
{
public:
    void reset() noexcept { x1 = 0.0; y1 = 0.0; }

    void setCoeff(double coeff) noexcept
    {
        a = clampd(coeff, -0.88, 0.88);
    }

    inline double process(double x) noexcept
    {
        const double y = flushDenormal(a * x + x1 - a * y1);
        x1 = x;
        y1 = y;
        return y;
    }

    double phaseDelayAt(double omega) const noexcept
    {
        if (omega < 1.0e-7) return (1.0 - a) / std::max(1.0e-7, 1.0 + a);
        const std::complex<double> zInv(std::cos(-omega), std::sin(-omega));
        const std::complex<double> H = (a + zInv) / (1.0 + a * zInv);
        double phase = std::arg(H);
        if (phase > 0.0) phase -= kTwoPi;
        return -phase / omega;
    }

private:
    double a = 0.0;
    double x1 = 0.0;
    double y1 = 0.0;
};

// DC Blocker with very low corner frequency (default 8 Hz so B0=30.87Hz is untouched)
class DCBlocker
{
public:
    void prepare(double sampleRate, double cutoffHz = 8.0) noexcept
    {
        r = std::exp(-kTwoPi * cutoffHz / sampleRate);
        reset();
    }

    void reset() noexcept { x1 = 0.0; y1 = 0.0; }

    inline double process(double x) noexcept
    {
        const double y = flushDenormal(x - x1 + r * y1);
        x1 = x;
        y1 = y;
        return y;
    }

    inline float processFloat(float x) noexcept
    {
        return static_cast<float>(process(static_cast<double>(x)));
    }

private:
    double r = 0.9985;
    double x1 = 0.0;
    double y1 = 0.0;
};

// Direct Form II Transposed Biquad (double precision for rock-solid sub-bass stability)
class Biquad
{
public:
    enum class Type { LowPass, HighPass, BandPass, Peak, LowShelf, HighShelf, Notch, AllPass };

    void reset() noexcept { s1 = 0.0; s2 = 0.0; }

    void setCoeffs(double b0_, double b1_, double b2_, double a1_, double a2_) noexcept
    {
        b0 = b0_; b1 = b1_; b2 = b2_;
        a1 = a1_; a2 = a2_;
    }

    void configure(Type type, double sampleRate, double freqHz, double q, double gainDb = 0.0) noexcept
    {
        const double fc = clampd(freqHz, 8.0, sampleRate * 0.47);
        const double Q = std::max(0.05, q);
        const double w0 = kTwoPi * fc / sampleRate;
        const double cw = std::cos(w0);
        const double sw = std::sin(w0);
        const double alpha = sw / (2.0 * Q);
        const double A = std::pow(10.0, gainDb / 40.0);

        double nb0 = 1.0, nb1 = 0.0, nb2 = 0.0;
        double na0 = 1.0, na1 = 0.0, na2 = 0.0;

        switch (type)
        {
            case Type::LowPass:
                nb0 = (1.0 - cw) * 0.5;
                nb1 = 1.0 - cw;
                nb2 = (1.0 - cw) * 0.5;
                na0 = 1.0 + alpha;
                na1 = -2.0 * cw;
                na2 = 1.0 - alpha;
                break;

            case Type::HighPass:
                nb0 = (1.0 + cw) * 0.5;
                nb1 = -(1.0 + cw);
                nb2 = (1.0 + cw) * 0.5;
                na0 = 1.0 + alpha;
                na1 = -2.0 * cw;
                na2 = 1.0 - alpha;
                break;

            case Type::BandPass:
                nb0 = alpha;
                nb1 = 0.0;
                nb2 = -alpha;
                na0 = 1.0 + alpha;
                na1 = -2.0 * cw;
                na2 = 1.0 - alpha;
                break;

            case Type::Peak:
                nb0 = 1.0 + alpha * A;
                nb1 = -2.0 * cw;
                nb2 = 1.0 - alpha * A;
                na0 = 1.0 + alpha / A;
                na1 = -2.0 * cw;
                na2 = 1.0 - alpha / A;
                break;

            case Type::LowShelf:
            {
                const double beta = 2.0 * std::sqrt(A) * alpha;
                nb0 = A * ((A + 1.0) - (A - 1.0) * cw + beta);
                nb1 = 2.0 * A * ((A - 1.0) - (A + 1.0) * cw);
                nb2 = A * ((A + 1.0) - (A - 1.0) * cw - beta);
                na0 = (A + 1.0) + (A - 1.0) * cw + beta;
                na1 = -2.0 * ((A - 1.0) + (A + 1.0) * cw);
                na2 = (A + 1.0) + (A - 1.0) * cw - beta;
                break;
            }

            case Type::HighShelf:
            {
                const double beta = 2.0 * std::sqrt(A) * alpha;
                nb0 = A * ((A + 1.0) + (A - 1.0) * cw + beta);
                nb1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cw);
                nb2 = A * ((A + 1.0) + (A - 1.0) * cw - beta);
                na0 = (A + 1.0) - (A - 1.0) * cw + beta;
                na1 = 2.0 * ((A - 1.0) - (A + 1.0) * cw);
                na2 = (A + 1.0) - (A - 1.0) * cw - beta;
                break;
            }

            case Type::Notch:
                nb0 = 1.0;
                nb1 = -2.0 * cw;
                nb2 = 1.0;
                na0 = 1.0 + alpha;
                na1 = -2.0 * cw;
                na2 = 1.0 - alpha;
                break;

            case Type::AllPass:
                nb0 = 1.0 - alpha;
                nb1 = -2.0 * cw;
                nb2 = 1.0 + alpha;
                na0 = 1.0 + alpha;
                na1 = -2.0 * cw;
                na2 = 1.0 - alpha;
                break;
        }

        const double invA0 = 1.0 / na0;
        b0 = nb0 * invA0;
        b1 = nb1 * invA0;
        b2 = nb2 * invA0;
        a1 = na1 * invA0;
        a2 = na2 * invA0;
    }

    inline double process(double x) noexcept
    {
        const double y = b0 * x + s1;
        s1 = flushDenormal(b1 * x - a1 * y + s2);
        s2 = flushDenormal(b2 * x - a2 * y);
        return y;
    }

    inline float processFloat(float x) noexcept
    {
        return static_cast<float>(process(static_cast<double>(x)));
    }

private:
    double b0 = 1.0, b1 = 0.0, b2 = 0.0;
    double a1 = 0.0, a2 = 0.0;
    double s1 = 0.0, s2 = 0.0;
};

// Zavalishin TPT State Variable Filter (unconditionally stable under fast modulation)
class TptSVF
{
public:
    void reset() noexcept { ic1eq = 0.0; ic2eq = 0.0; }

    void setParams(double cutoffHz, double q, double sampleRate) noexcept
    {
        const double fc = clampd(cutoffHz, 12.0, sampleRate * 0.46);
        g = std::tan(kPi * fc / sampleRate);
        k = 1.0 / std::max(0.1, q);
        a1 = 1.0 / (1.0 + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
    }

    struct Outputs { double lp, bp, hp; };

    inline Outputs process(double v0) noexcept
    {
        const double v3 = v0 - ic2eq;
        const double v1 = a1 * ic1eq + a2 * v3;
        const double v2 = ic2eq + a2 * ic1eq + a3 * v3;
        ic1eq = flushDenormal(2.0 * v1 - ic1eq);
        ic2eq = flushDenormal(2.0 * v2 - ic2eq);
        const double hp = v0 - k * v1 - v2;
        return { v2, v1, hp };
    }

private:
    double g = 0.1, k = 1.414;
    double a1 = 1.0, a2 = 0.0, a3 = 0.0;
    double ic1eq = 0.0, ic2eq = 0.0;
};

// High-precision circular delay line with cubic Lagrange fractional read and linear scatter write
class WaveguideDelay
{
public:
    void prepare(int maxSamples)
    {
        int size = 1;
        while (size < maxSamples + 16)
            size <<= 1;
        buffer.assign(static_cast<size_t>(size), 0.0);
        mask = size - 1;
        writePos = 0;
    }

    void clear() noexcept
    {
        std::fill(buffer.begin(), buffer.end(), 0.0);
        writePos = 0;
    }

    inline void push(double sample) noexcept
    {
        writePos = (writePos + 1) & mask;
        buffer[static_cast<size_t>(writePos)] = sample;
    }

    // Inject excitation energy at a fractional distance `delaySamples` behind writePos
    inline void addAt(double delaySamples, double value) noexcept
    {
        const double clamped = std::max(0.0, std::min(delaySamples, static_cast<double>(mask - 4)));
        const int idx0 = static_cast<int>(clamped);
        const double frac = clamped - static_cast<double>(idx0);
        const int p0 = (writePos - idx0) & mask;
        const int p1 = (writePos - idx0 - 1) & mask;
        buffer[static_cast<size_t>(p0)] += value * (1.0 - frac);
        buffer[static_cast<size_t>(p1)] += value * frac;
    }

    // 4-point cubic Lagrange interpolation centered around [1, 2] for minimal dispersion
    inline double readCubic(double delaySamples) const noexcept
    {
        const double d = std::max(1.0, std::min(delaySamples, static_cast<double>(mask - 4)));
        const int i = static_cast<int>(std::floor(d));
        const double f = d - static_cast<double>(i);

        const double xm1 = buffer[static_cast<size_t>((writePos - (i - 1)) & mask)];
        const double x0  = buffer[static_cast<size_t>((writePos - i) & mask)];
        const double x1  = buffer[static_cast<size_t>((writePos - (i + 1)) & mask)];
        const double x2  = buffer[static_cast<size_t>((writePos - (i + 2)) & mask)];

        // Cubic Lagrange polynomial evaluated at t = f on nodes {-1, 0, 1, 2}
        const double c0 = x0;
        const double c1 = x1 - (1.0 / 3.0) * xm1 - 0.5 * x0 - (1.0 / 6.0) * x2;
        const double c2 = 0.5 * (xm1 + x1) - x0;
        const double c3 = (1.0 / 6.0) * (x2 - xm1) + 0.5 * (x0 - x1);

        return ((c3 * f + c2) * f + c1) * f + c0;
    }

    // Linear read for fast multi-tap aperture pickups
    inline double readLinear(double delaySamples) const noexcept
    {
        const double d = std::max(0.0, std::min(delaySamples, static_cast<double>(mask - 2)));
        const int i = static_cast<int>(d);
        const double f = d - static_cast<double>(i);
        const double x0 = buffer[static_cast<size_t>((writePos - i) & mask)];
        const double x1 = buffer[static_cast<size_t>((writePos - i - 1) & mask)];
        return x0 + f * (x1 - x0);
    }

private:
    std::vector<double> buffer;
    int mask = 0;
    int writePos = 0;
};

// Simple linear parameter smoother to eliminate zipper noise
class ParamSmoother
{
public:
    void prepare(double sampleRate, double timeMs = 15.0) noexcept
    {
        coeff = 1.0 - std::exp(-1.0 / std::max(1.0, sampleRate * timeMs * 0.001));
    }

    void reset(double v) noexcept { current = v; target = v; }
    void setTarget(double v) noexcept { target = v; }

    inline double next() noexcept
    {
        current += coeff * (target - current);
        return current;
    }

    double value() const noexcept { return current; }

private:
    double current = 0.0;
    double target = 0.0;
    double coeff = 0.01;
};

} // namespace bassx::dsp
