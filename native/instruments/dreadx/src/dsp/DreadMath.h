#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

namespace dreadx::dsp {

constexpr float kPi = 3.14159265358979323846f;
constexpr float kTwoPi = 6.28318530717958647692f;
constexpr float kDenormalThreshold = 1.0e-20f;

inline float flushDenormal(float x) noexcept {
    return (std::abs(x) < kDenormalThreshold) ? 0.0f : x;
}

inline float sanitize(float x) noexcept {
    if (!std::isfinite(x)) return 0.0f;
    return flushDenormal(x);
}

inline float clampf(float x, float lo, float hi) noexcept {
    return std::max(lo, std::min(hi, x));
}

inline float lerpf(float a, float b, float t) noexcept {
    return a + (b - a) * t;
}

inline float midiToHz(float midiNote) noexcept {
    return 440.0f * std::pow(2.0f, (midiNote - 69.0f) / 12.0f);
}

inline float fastTanh(float x) noexcept {
    // Padé [3/2] rational approximation: strictly C1-smooth & monotonic on [-3, +3], f(±3)=±1, f'(±3)=0
    if (x <= -3.0f) return -1.0f;
    if (x >= 3.0f) return 1.0f;
    const float x2 = x * x;
    return x * (27.0f + x2) / (27.0f + 9.0f * x2);
}

// Overflow-safe first antiderivative of tanh(x): F1(x) = ln(cosh(x))
inline double adaaTanhF1(double x) noexcept {
    const double ax = std::abs(x);
    return ax + std::log1p(std::exp(-2.0 * ax)) - 0.69314718055994530942;
}

// First-order Antiderivative Antialiasing (ADAA1) hyperbolic tangent saturator
class AdaaTanh {
public:
    void reset() noexcept {
        xPrev = 0.0;
        f1Prev = 0.0;
    }

    float process(float xIn) noexcept {
        const double x = static_cast<double>(xIn);
        const double f1 = adaaTanhF1(x);
        const double dx = x - xPrev;
        double y = 0.0;
        if (std::abs(dx) < 1.0e-5) {
            y = std::tanh(0.5 * (x + xPrev));
        } else {
            y = (f1 - f1Prev) / dx;
        }
        xPrev = x;
        f1Prev = f1;
        return flushDenormal(static_cast<float>(y));
    }

private:
    double xPrev = 0.0;
    double f1Prev = 0.0;
};

// PolyBLEP band-limiting residual for a discontinuity at phase wrap 0/1
inline float polyBlep(float phase, float dt) noexcept {
    if (dt <= 0.0f) return 0.0f;
    if (phase < dt) {
        const float t = phase / dt;
        return t + t - t * t - 1.0f;
    }
    if (phase > 1.0f - dt) {
        const float t = (phase - 1.0f) / dt;
        return t * t + t + t + 1.0f;
    }
    return 0.0f;
}

inline float polyBlepSaw(float phase, float dt) noexcept {
    return (2.0f * phase - 1.0f) - polyBlep(phase, dt);
}

inline float softLimit(float x) noexcept {
    // Smoothly transparent below 0.65, asymptotically approaches +/-0.98
    const float ax = std::abs(x);
    if (ax < 0.65f) return x;
    const float excess = (ax - 0.65f) / 0.33f;
    const float limited = 0.65f + 0.33f * fastTanh(excess);
    return (x >= 0.0f) ? limited : -limited;
}

// Fast deterministic xorshift32 PRNG (audio-thread safe, zero allocations)
class FastRng {
public:
    explicit FastRng(uint32_t seed = 0x6D2B79F5u) noexcept : state(seed ? seed : 0x6D2B79F5u) {}

    void seed(uint32_t s) noexcept { state = s ? s : 0x6D2B79F5u; }

    uint32_t nextU32() noexcept {
        uint32_t x = state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        state = x;
        return x;
    }

    float nextUnit() noexcept {
        return static_cast<float>(nextU32() & 0x00FFFFFFu) * (1.0f / 16777216.0f);
    }

    float nextBipolar() noexcept {
        return nextUnit() * 2.0f - 1.0f;
    }

private:
    uint32_t state;
};

// One-pole lowpass / smoother
class OnePoleLP {
public:
    void reset(float initial = 0.0f) noexcept { z = initial; }

    void setCutoff(float freqHz, float sampleRate) noexcept {
        const float clamped = clampf(freqHz, 1.0f, sampleRate * 0.45f);
        a = 1.0f - std::exp(-kTwoPi * clamped / sampleRate);
    }

    void setCoeff(float coeff) noexcept {
        a = clampf(coeff, 0.00001f, 1.0f);
    }

    float process(float x) noexcept {
        z += a * (x - z);
        z = flushDenormal(z);
        return z;
    }

    float value() const noexcept { return z; }

private:
    float z = 0.0f;
    float a = 0.1f;
};

// Exact SR-invariant 5 Hz DC blocker
class DCBlocker {
public:
    void prepare(float sampleRate) noexcept {
        const double sr = std::max(static_cast<double>(sampleRate), 8000.0);
        r = static_cast<float>(std::exp(-6.28318530717958647692 * 5.0 / sr));
        r = clampf(r, 0.985f, 0.99995f);
        reset();
    }

    void reset() noexcept {
        x1 = 0.0f;
        y1 = 0.0f;
    }

    float process(float x) noexcept {
        const float y = x - x1 + r * y1;
        x1 = x;
        y1 = flushDenormal(y);
        return y1;
    }

private:
    float r = 0.999345f;
    float x1 = 0.0f;
    float y1 = 0.0f;
};

// Double-precision Cytomic TPT State Variable Filter (unconditionally stable across 44.1-192 kHz)
class TptSvf {
public:
    void reset() noexcept {
        ic1eq = 0.0;
        ic2eq = 0.0;
    }

    void setParams(float cutoffHz, float q, float sampleRate) noexcept {
        const double sr = std::max(static_cast<double>(sampleRate), 8000.0);
        const double fc = std::clamp(static_cast<double>(cutoffHz), 16.0, sr * 0.44);
        const double safeQ = std::clamp(static_cast<double>(q), 0.5, 35.0);
        g = std::tan(3.14159265358979323846 * fc / sr);
        k = 1.0 / safeQ;
        a1 = 1.0 / (1.0 + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
    }

    void process(float v0In, float& lp, float& bp, float& hp) noexcept {
        const double v0 = static_cast<double>(v0In);
        const double v3 = v0 - ic2eq;
        const double v1 = a1 * ic1eq + a2 * v3;
        const double v2 = ic2eq + a2 * ic1eq + a3 * v3;
        ic1eq = 2.0 * v1 - ic1eq;
        ic2eq = 2.0 * v2 - ic2eq;
        if (std::abs(ic1eq) < 1.0e-24 || !std::isfinite(ic1eq)) ic1eq = 0.0;
        if (std::abs(ic2eq) < 1.0e-24 || !std::isfinite(ic2eq)) ic2eq = 0.0;
        lp = static_cast<float>(v2);
        bp = static_cast<float>(v1);
        hp = static_cast<float>(v0 - k * v1 - v2);
    }

    float processLP(float v0) noexcept {
        float lp, bp, hp;
        process(v0, lp, bp, hp);
        return lp;
    }

    float processBP(float v0) noexcept {
        float lp, bp, hp;
        process(v0, lp, bp, hp);
        return bp;
    }

    float processHP(float v0) noexcept {
        float lp, bp, hp;
        process(v0, lp, bp, hp);
        return hp;
    }

private:
    double g = 0.1, k = 1.0, a1 = 1.0, a2 = 0.0, a3 = 0.0;
    double ic1eq = 0.0, ic2eq = 0.0;
};

// Unconditionally-stable Coupled-Form Modal Resonator (ideal for rapidly pitch-warped Waterphone & plates)
class ModalResonator {
public:
    void reset() noexcept {
        x = 0.0f;
        y = 0.0f;
    }

    void setParams(float freqHz, float decaySeconds, float sampleRate) noexcept {
        const float maxFreq = sampleRate * 0.43f;
        if (freqHz >= maxFreq || freqHz < 16.0f) {
            active = false;
            freqHz = clampf(freqHz, 16.0f, maxFreq);
        } else {
            active = true;
            // Smooth high-frequency rolloff approaching Nyquist
            nyquistAtten = clampf((maxFreq - freqHz) / (sampleRate * 0.08f), 0.0f, 1.0f);
        }
        const float w = kTwoPi * freqHz / sampleRate;
        const float tau = std::max(decaySeconds, 0.015f);
        // -60 dB (ln(1000) ~= 6.907755) decay in tau seconds
        r = std::exp(-6.907755f / (tau * sampleRate));
        r = clampf(r, 0.5f, 0.99992f);
        c = std::cos(w) * r;
        s = std::sin(w) * r;
        // Energy-calibrated drive scale
        inGain = std::sqrt(std::max(1.0f - r * r, 1.0e-6f)) * (active ? nyquistAtten : 0.0f);
    }

    float process(float input) noexcept {
        const float nx = c * x - s * y + input * inGain;
        const float ny = s * x + c * y;
        // Soft mechanical amplitude limiting prevents blowup under extreme nonlinear bow feedback
        x = flushDenormal(fastTanh(nx * 0.45f) * 2.2222f);
        y = flushDenormal(fastTanh(ny * 0.45f) * 2.2222f);
        return y;
    }

    float displacement() const noexcept { return y; }
    float velocity() const noexcept { return x; }

private:
    float x = 0.0f;
    float y = 0.0f;
    float c = 0.99f;
    float s = 0.01f;
    float r = 0.99f;
    float inGain = 0.05f;
    float nyquistAtten = 1.0f;
    bool active = true;
};

// Bounded chaotic 3D oscillator (Rössler/Lorenz hybrid) with SR-invariant smoothing
class ChaosLFO {
public:
    void prepare(float sampleRate, float seedOffset = 0.0f) noexcept {
        sr = std::max(sampleRate, 8000.0f);
        initialSeedOffset = seedOffset;
        lpX.setCutoff(15.3f, sr); // Matches 0.002 coeff @ 48 kHz across all sample rates
        lpY.setCutoff(15.3f, sr);
        reset(seedOffset);
    }

    void reset(float seedOffset) noexcept {
        initialSeedOffset = seedOffset;
        reset();
    }

    void reset() noexcept {
        x = 0.35f + 0.17f * std::sin(initialSeedOffset * 1.7f);
        y = -0.22f + 0.19f * std::cos(initialSeedOffset * 2.3f);
        z = 0.51f + 0.13f * std::sin(initialSeedOffset * 3.1f);
        outX = 0.0f;
        outY = 0.0f;
        outZ = 0.0f;
        lpX.reset(0.0f);
        lpY.reset(0.0f);
        lpX.setCutoff(15.3f, sr);
        lpY.setCutoff(15.3f, sr);
    }

    void step(float rateHz, float sampleRate) noexcept {
        if (std::abs(sampleRate - sr) > 1.0f) {
            sr = std::max(sampleRate, 8000.0f);
            lpX.setCutoff(15.3f, sr);
            lpY.setCutoff(15.3f, sr);
        }
        // Stable Lorenz integration scaled for smooth sub-audio chaos
        const float dt = clampf(rateHz * 3.2f / sr, 1.0e-6f, 0.004f);
        constexpr float sigma = 10.0f;
        constexpr float rho = 28.0f;
        constexpr float beta = 8.0f / 3.0f;

        const float dx = sigma * (y - x);
        const float dy = x * (rho - z) - y;
        const float dz = x * y - beta * z;

        x = clampf(x + dx * dt, -30.0f, 30.0f);
        y = clampf(y + dy * dt, -35.0f, 35.0f);
        z = clampf(z + dz * dt, 0.0f, 55.0f);

        if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z)) {
            reset();
        }

        outX = lpX.process(clampf(x * 0.055f, -1.0f, 1.0f));
        outY = lpY.process(clampf(y * 0.045f, -1.0f, 1.0f));
        outZ = clampf((z - 24.0f) * 0.055f, -1.0f, 1.0f);
    }

    float getX() const noexcept { return outX; }
    float getY() const noexcept { return outY; }
    float getZ() const noexcept { return outZ; }

private:
    float sr = 48000.0f;
    float initialSeedOffset = 0.0f;
    float x = 0.35f, y = -0.22f, z = 0.51f;
    float outX = 0.0f, outY = 0.0f, outZ = 0.0f;
    OnePoleLP lpX, lpY;
};

// First-order dispersive allpass filter (used in spring tank physical dispersion chain)
class Allpass1 {
public:
    void reset() noexcept { z1 = 0.0f; }

    float process(float x, float coeff) noexcept {
        const float g = clampf(coeff, -0.95f, 0.95f);
        const float y = -g * x + z1;
        z1 = flushDenormal(x + g * y);
        return y;
    }

private:
    float z1 = 0.0f;
};

// Power-of-two fractional delay line with cubic Hermite interpolation
class FractionalDelay {
public:
    void prepare(int maxSamples) {
        int size = 64;
        while (size < maxSamples + 8) size <<= 1;
        buffer.assign(static_cast<size_t>(size), 0.0f);
        mask = size - 1;
        writeIdx = 0;
    }

    void reset() noexcept {
        std::fill(buffer.begin(), buffer.end(), 0.0f);
        writeIdx = 0;
    }

    void push(float sample) noexcept {
        buffer[static_cast<size_t>(writeIdx)] = flushDenormal(sample);
        writeIdx = (writeIdx + 1) & mask;
    }

    float readCubic(float delaySamples) const noexcept {
        const float maxD = static_cast<float>(mask - 3);
        const float d = clampf(delaySamples, 1.0f, maxD);
        const float readPos = static_cast<float>(writeIdx) - d;
        const int idx = static_cast<int>(std::floor(readPos));
        const float frac = readPos - static_cast<float>(idx);

        const float y0 = buffer[static_cast<size_t>((idx - 1) & mask)];
        const float y1 = buffer[static_cast<size_t>(idx & mask)];
        const float y2 = buffer[static_cast<size_t>((idx + 1) & mask)];
        const float y3 = buffer[static_cast<size_t>((idx + 2) & mask)];

        const float c0 = y1;
        const float c1 = 0.5f * (y2 - y0);
        const float c2 = y0 - 2.5f * y1 + 2.0f * y2 - 0.5f * y3;
        const float c3 = 0.5f * (y3 - y0) + 1.5f * (y1 - y2);
        return ((c3 * frac + c2) * frac + c1) * frac + c0;
    }

    float readLinear(float delaySamples) const noexcept {
        const float maxD = static_cast<float>(mask - 2);
        const float d = clampf(delaySamples, 1.0f, maxD);
        const float readPos = static_cast<float>(writeIdx) - d;
        const int idx = static_cast<int>(std::floor(readPos));
        const float frac = readPos - static_cast<float>(idx);
        const float a = buffer[static_cast<size_t>(idx & mask)];
        const float b = buffer[static_cast<size_t>((idx + 1) & mask)];
        return a + (b - a) * frac;
    }

private:
    std::vector<float> buffer;
    int mask = 0;
    int writeIdx = 0;
};

} // namespace dreadx::dsp
