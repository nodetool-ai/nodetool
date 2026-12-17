#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

namespace worldx::dsp
{

constexpr float kPi = 3.14159265358979323846f;
constexpr float kTwoPi = 6.28318530717959f;

inline float flushDenormal(float x) noexcept
{
    return (std::abs(x) < 1.0e-20f || !std::isfinite(x)) ? 0.0f : x;
}

inline float clampf(float x, float lo, float hi) noexcept
{
    return std::max(lo, std::min(hi, x));
}

inline float softClip(float x) noexcept
{
    // C1-smooth Padé soft-clipper: strictly monotonic and bounded in [-1, 1]
    if (x <= -3.0f) return -1.0f;
    if (x >= 3.0f)  return 1.0f;
    const float x2 = x * x;
    return clampf(x * (27.0f + x2) / (27.0f + 9.0f * x2), -1.0f, 1.0f);
}

inline float fastTanh(float x) noexcept
{
    if (x <= -3.0f) return -1.0f;
    if (x >= 3.0f)  return 1.0f;
    const float x2 = x * x;
    return clampf(x * (27.0f + x2) / (27.0f + 9.0f * x2), -1.0f, 1.0f);
}

inline double adaaTanhF1(double x) noexcept
{
    const double ax = std::abs(x);
    return ax + std::log1p(std::exp(-2.0 * ax)) - 0.693147180559945309417;
}

// Deterministic fast xorshift32 noise generator in [-1, 1]
class NoiseGen
{
public:
    explicit NoiseGen(uint32_t s = 0x12345678u) noexcept
        : initialSeed(s ? s : 0x9E3779B9u), state(s ? s : 0x9E3779B9u) {}

    void seed(uint32_t s) noexcept
    {
        initialSeed = s ? s : 0x9E3779B9u;
        state = initialSeed;
        b0 = b1 = b2 = 0.0f;
    }

    void reset() noexcept
    {
        state = initialSeed;
        b0 = b1 = b2 = 0.0f;
    }

    float next() noexcept
    {
        uint32_t x = state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        state = x;
        return static_cast<float>(static_cast<int32_t>(x)) * (1.0f / 2147483648.0f);
    }

    // Pinkish filtered noise for organic air/breath turbulence
    float nextPink() noexcept
    {
        const float w = next();
        b0 = 0.99765f * b0 + w * 0.0990460f;
        b1 = 0.96300f * b1 + w * 0.2965164f;
        b2 = 0.57000f * b2 + w * 1.0526913f;
        const float out = (b0 + b1 + b2 + w * 0.1848f) * 0.18f;
        return out;
    }

private:
    uint32_t initialSeed = 0x12345678u;
    uint32_t state = 0x12345678u;
    float b0 = 0.0f, b1 = 0.0f, b2 = 0.0f;
};

// One-pole lowpass / smoother
class OnePole
{
public:
    void reset(float v = 0.0f) noexcept { z = v; }

    void setCutoff(float freqHz, float sampleRate) noexcept
    {
        const float fc = clampf(freqHz, 1.0f, sampleRate * 0.45f);
        a = std::exp(-kTwoPi * fc / sampleRate);
    }

    void setCoeff(float coeff) noexcept { a = clampf(coeff, 0.0f, 0.9999f); }

    float getCoeff() const noexcept { return a; }

    // Exact phase delay in samples at a given frequency
    float phaseDelayAt(float freqHz, float sampleRate) const noexcept
    {
        const float w = kTwoPi * clampf(freqHz, 10.0f, sampleRate * 0.45f) / sampleRate;
        if (w < 1.0e-5f)
            return a / std::max(1.0e-4f, 1.0f - a);
        return std::atan2(a * std::sin(w), 1.0f - a * std::cos(w)) / w;
    }

    // Approximate DC / low-frequency phase delay in samples
    float phaseDelaySamples() const noexcept
    {
        return a / std::max(1.0e-4f, 1.0f - a);
    }

    float process(float x) noexcept
    {
        z = flushDenormal((1.0f - a) * x + a * z);
        return z;
    }

    float state() const noexcept { return z; }

private:
    float a = 0.5f;
    float z = 0.0f;
};

// DC blocker (~15-25 Hz highpass)
class DcBlocker
{
public:
    void setSampleRate(float sr) noexcept
    {
        r = std::exp(-kTwoPi * 18.0f / std::max(8000.0f, sr));
        r = clampf(r, 0.90f, 0.9999f);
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
    float r = 0.997f;
    float x1 = 0.0f;
    float y1 = 0.0f;
};

// First-order allpass filter for fractional phase tuning or metallic string dispersion
class Allpass1
{
public:
    void reset() noexcept { x1 = y1 = 0.0f; }

    void setCoeff(float coeff) noexcept { c = clampf(coeff, -0.95f, 0.95f); }

    // Exact Thiran 1st-order fractional delay in [0.1, 1.9] samples
    void setFractionalDelay(float d) noexcept
    {
        d = clampf(d, 0.05f, 1.95f);
        c = (1.0f - d) / (1.0f + d);
    }

    float process(float x) noexcept
    {
        const float y = c * x + x1 - c * y1;
        x1 = x;
        y1 = flushDenormal(y);
        return y1;
    }

private:
    float c = 0.0f;
    float x1 = 0.0f;
    float y1 = 0.0f;
};

// RBJ Biquad filter (Transposed Direct Form II)
class Biquad
{
public:
    void reset() noexcept { s1 = s2 = 0.0f; }

    void setLowpass(float freqHz, float q, float sr) noexcept
    {
        const float f = clampf(freqHz, 20.0f, sr * 0.45f);
        const float w0 = kTwoPi * f / sr;
        const float cosW = std::cos(w0);
        const float alpha = std::sin(w0) / (2.0f * std::max(0.2f, q));
        const float a0 = 1.0f + alpha;
        b0 = (1.0f - cosW) * 0.5f / a0;
        b1 = (1.0f - cosW) / a0;
        b2 = b0;
        a1 = (-2.0f * cosW) / a0;
        a2 = (1.0f - alpha) / a0;
    }

    void setHighpass(float freqHz, float q, float sr) noexcept
    {
        const float f = clampf(freqHz, 20.0f, sr * 0.45f);
        const float w0 = kTwoPi * f / sr;
        const float cosW = std::cos(w0);
        const float alpha = std::sin(w0) / (2.0f * std::max(0.2f, q));
        const float a0 = 1.0f + alpha;
        b0 = (1.0f + cosW) * 0.5f / a0;
        b1 = -(1.0f + cosW) / a0;
        b2 = b0;
        a1 = (-2.0f * cosW) / a0;
        a2 = (1.0f - alpha) / a0;
    }

    void setBandpass(float freqHz, float q, float sr) noexcept
    {
        const float f = clampf(freqHz, 20.0f, sr * 0.45f);
        const float w0 = kTwoPi * f / sr;
        const float cosW = std::cos(w0);
        const float alpha = std::sin(w0) / (2.0f * std::max(0.3f, q));
        const float a0 = 1.0f + alpha;
        // Constant 0 dB peak gain bandpass
        b0 = alpha / a0;
        b1 = 0.0f;
        b2 = -alpha / a0;
        a1 = (-2.0f * cosW) / a0;
        a2 = (1.0f - alpha) / a0;
    }

    void setPeak(float freqHz, float q, float gainDb, float sr) noexcept
    {
        const float f = clampf(freqHz, 20.0f, sr * 0.45f);
        const float w0 = kTwoPi * f / sr;
        const float cosW = std::cos(w0);
        const float A = std::pow(10.0f, gainDb / 40.0f);
        const float alpha = std::sin(w0) / (2.0f * std::max(0.3f, q));
        const float a0 = 1.0f + alpha / A;
        b0 = (1.0f + alpha * A) / a0;
        b1 = (-2.0f * cosW) / a0;
        b2 = (1.0f - alpha * A) / a0;
        a1 = (-2.0f * cosW) / a0;
        a2 = (1.0f - alpha / A) / a0;
    }

    float process(float x) noexcept
    {
        const float y = b0 * x + s1;
        s1 = flushDenormal(b1 * x - a1 * y + s2);
        s2 = flushDenormal(b2 * x - a2 * y);
        return y;
    }

private:
    float b0 = 1.0f, b1 = 0.0f, b2 = 0.0f;
    float a1 = 0.0f, a2 = 0.0f;
    float s1 = 0.0f, s2 = 0.0f;
};

// Double-precision Cytomic / TPT Zero-Delay Feedback SVF (modulation-safe)
class ZdfSvf
{
public:
    void reset() noexcept { ic1eq = 0.0; ic2eq = 0.0; }

    void setBandpass(float freqHz, float q, float sr) noexcept
    {
        const double srD = std::max(8000.0, static_cast<double>(sr));
        const double fc = std::clamp(static_cast<double>(freqHz), 20.0, 0.45 * srD);
        const double g = std::tan(3.14159265358979323846 * fc / srD);
        k = 1.0 / std::max(0.05, static_cast<double>(q));
        a1 = 1.0 / (1.0 + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
    }

    float processBandpass(float v0f) noexcept
    {
        const double v0 = static_cast<double>(v0f);
        const double v3 = v0 - ic2eq;
        const double v1 = a1 * ic1eq + a2 * v3;
        const double v2 = ic2eq + a2 * ic1eq + a3 * v3;
        const double n1 = 2.0 * v1 - ic1eq;
        const double n2 = 2.0 * v2 - ic2eq;
        ic1eq = (std::abs(n1) < 1.0e-24) ? 0.0 : n1;
        ic2eq = (std::abs(n2) < 1.0e-24) ? 0.0 : n2;
        return static_cast<float>(k * v1); // 0 dB center-normalized bandpass
    }

private:
    double ic1eq = 0.0, ic2eq = 0.0;
    double a1 = 0.0, a2 = 0.0, a3 = 0.0, k = 1.0;
};

// High-precision fractional delay line with cubic Lagrange interpolation
class DelayLine
{
public:
    void prepare(int maxSamples)
    {
        int size = 1;
        while (size < maxSamples + 16)
            size <<= 1;
        buffer.assign(static_cast<size_t>(size), 0.0f);
        mask = size - 1;
        writePos = 0;
    }

    void clear() noexcept
    {
        std::fill(buffer.begin(), buffer.end(), 0.0f);
        writePos = 0;
    }

    void push(float x) noexcept
    {
        buffer[static_cast<size_t>(writePos)] = flushDenormal(x);
        writePos = (writePos + 1) & mask;
    }

    // Read with cubic Hermite / Catmull-Rom interpolation (delay >= 2.0 so idx0 is always valid)
    float read(float delaySamples) const noexcept
    {
        const float maxD = static_cast<float>(mask - 4);
        const float d = clampf(delaySamples, 2.0f, maxD);
        const int i = static_cast<int>(std::floor(d));
        const float frac = d - static_cast<float>(i);

        // writePos points to next write slot, so most recent written sample is at writePos - 1
        const int idx1 = (writePos - i) & mask;
        const int idx0 = (idx1 + 1) & mask;
        const int idx2 = (idx1 - 1) & mask;
        const int idx3 = (idx1 - 2) & mask;

        const float y0 = buffer[static_cast<size_t>(idx0)];
        const float y1 = buffer[static_cast<size_t>(idx1)];
        const float y2 = buffer[static_cast<size_t>(idx2)];
        const float y3 = buffer[static_cast<size_t>(idx3)];

        const float c0 = y1;
        const float c1 = 0.5f * (y2 - y0);
        const float c2 = y0 - 2.5f * y1 + 2.0f * y2 - 0.5f * y3;
        const float c3 = 0.5f * (y3 - y0) + 1.5f * (y1 - y2);

        return ((c3 * frac + c2) * frac + c1) * frac + c0;
    }

    float readLinear(float delaySamples) const noexcept
    {
        const float maxD = static_cast<float>(mask - 2);
        const float d = clampf(delaySamples, 1.0f, maxD);
        const int i = static_cast<int>(std::floor(d));
        const float frac = d - static_cast<float>(i);
        const int idx1 = (writePos - i) & mask;
        const int idx2 = (idx1 - 1) & mask;
        return buffer[static_cast<size_t>(idx1)] * (1.0f - frac)
             + buffer[static_cast<size_t>(idx2)] * frac;
    }

private:
    std::vector<float> buffer;
    int mask = 0;
    int writePos = 0;
};

// Acoustic Body Modal Resonator Bank (N parallel resonant modes)
template <int NumModes>
class ModalBody
{
public:
    struct ModeSpec
    {
        float freqHz = 400.0f;
        float q = 8.0f;
        float gain = 1.0f;
    };

    void configure(const std::array<ModeSpec, NumModes>& specs, float sampleRate) noexcept
    {
        for (int i = 0; i < NumModes; ++i)
        {
            modes[i].setBandpass(specs[i].freqHz, specs[i].q, sampleRate);
            gains[i] = specs[i].gain;
        }
    }

    void reset() noexcept
    {
        for (auto& m : modes)
            m.reset();
    }

    float process(float x) noexcept
    {
        float sum = 0.0f;
        for (int i = 0; i < NumModes; ++i)
            sum += modes[i].process(x) * gains[i];
        return sum;
    }

private:
    std::array<Biquad, NumModes> modes;
    std::array<float, NumModes> gains{};
};

// Smooth ADSR envelope for acoustic breath / bow / pluck articulation
class Envelope
{
public:
    enum class Stage
    {
        Idle,
        Attack,
        Decay,
        Sustain,
        Release
    };

    void setSampleRate(float sr) noexcept
    {
        sampleRate = std::max(8000.0f, sr);
        sustainSmoothCoeff = 1.0f - std::exp(-1.0f / (0.010f * sampleRate));
    }

    void setADSR(float attackSec, float decaySec, float sustainLvl, float releaseSec) noexcept
    {
        attackRate = 1.0f / std::max(0.001f, attackSec * sampleRate);
        decayRate = 1.0f / std::max(0.002f, decaySec * sampleRate);
        sustain = clampf(sustainLvl, 0.0f, 1.0f);
        releaseRate = 1.0f / std::max(0.005f, releaseSec * sampleRate);
    }

    void noteOn(bool legato = false) noexcept
    {
        if (!legato || stage == Stage::Idle || stage == Stage::Release)
        {
            stage = Stage::Attack;
        }
    }

    void noteOff() noexcept
    {
        if (stage != Stage::Idle)
            stage = Stage::Release;
    }

    void reset() noexcept
    {
        stage = Stage::Idle;
        value = 0.0f;
    }

    float process() noexcept
    {
        switch (stage)
        {
            case Stage::Idle:
                value = 0.0f;
                break;
            case Stage::Attack:
                value += attackRate;
                if (value >= 1.0f)
                {
                    value = 1.0f;
                    stage = Stage::Decay;
                }
                break;
            case Stage::Decay:
                value -= (value - sustain) * std::min(1.0f, decayRate * 4.0f);
                if (std::abs(value - sustain) < 0.001f)
                {
                    value = sustain;
                    stage = Stage::Sustain;
                }
                break;
            case Stage::Sustain:
                value += (sustain - value) * sustainSmoothCoeff;
                break;
            case Stage::Release:
                value -= value * std::min(1.0f, releaseRate * 5.0f) + releaseRate * 0.02f;
                if (value <= 0.0002f)
                {
                    value = 0.0f;
                    stage = Stage::Idle;
                }
                break;
        }
        return value;
    }

    bool isActive() const noexcept { return stage != Stage::Idle; }
    float current() const noexcept { return value; }

private:
    float sampleRate = 48000.0f;
    float attackRate = 0.001f;
    float decayRate = 0.001f;
    float sustain = 0.8f;
    float releaseRate = 0.001f;
    float sustainSmoothCoeff = 0.002f;
    float value = 0.0f;
    Stage stage = Stage::Idle;
};

} // namespace worldx::dsp
