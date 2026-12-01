#pragma once

#include <cmath>
#include <cstdint>
#include <algorithm>
#include <array>

namespace drumx {

constexpr float kPi = 3.14159265358979323846f;
constexpr float kTwoPi = 6.28318530717958647692f;

inline float clampf(float x, float lo, float hi) noexcept {
    return x < lo ? lo : (x > hi ? hi : x);
}

inline float lerpf(float a, float b, float t) noexcept {
    return a + (b - a) * t;
}

inline float dbToGain(float db) noexcept {
    return std::pow(10.0f, db * 0.05f);
}

inline float gainToDb(float gain) noexcept {
    return 20.0f * std::log10(std::max(gain, 1.0e-6f));
}

inline float semitonesToRatio(float st) noexcept {
    return std::pow(2.0f, st / 12.0f);
}

inline float flushDenormal(float x) noexcept {
    return (std::fabs(x) < 1.0e-20f) ? 0.0f : x;
}

// Fast high-quality xoshiro128++ PRNG
struct FastRandom {
    uint32_t s[4]{ 0x12345678u, 0x9abcdef0u, 0x0fedcba9u, 0x87654321u };

    void seed(uint32_t seedVal) noexcept {
        auto splitmix = [](uint32_t& x) -> uint32_t {
            uint32_t z = (x += 0x9e3779b9u);
            z = (z ^ (z >> 16)) * 0x85ebca6bu;
            z = (z ^ (z >> 13)) * 0xc2b2ae35u;
            return z ^ (z >> 16);
        };
        uint32_t st = seedVal ? seedVal : 0x5eed1234u;
        for (int i = 0; i < 4; ++i) s[i] = splitmix(st);
    }

    static inline uint32_t rotl(uint32_t x, int k) noexcept {
        return (x << k) | (x >> (32 - k));
    }

    inline uint32_t nextU32() noexcept {
        const uint32_t result = rotl(s[0] + s[3], 7) + s[0];
        const uint32_t t = s[1] << 9;
        s[2] ^= s[0];
        s[3] ^= s[1];
        s[1] ^= s[2];
        s[0] ^= s[3];
        s[2] ^= t;
        s[3] = rotl(s[3], 11);
        return result;
    }

    inline float nextBipolar() noexcept {
        return (static_cast<float>(nextU32() >> 8) * (1.0f / 8388608.0f)) - 1.0f;
    }

    inline float nextUnipolar() noexcept {
        return static_cast<float>(nextU32() >> 8) * (1.0f / 16777216.0f);
    }

    // Smooth Gaussian approximation (mean 0, unit variance) for silky analog air/wire noise
    inline float nextGaussian() noexcept {
        return (nextBipolar() + nextBipolar() + nextBipolar()) * 0.57735f;
    }
};

// Simple DC blocker (~10 Hz high-pass)
struct DcBlocker {
    float x1 = 0.0f;
    float y1 = 0.0f;
    float r = 0.9985f;

    void setSampleRate(float sr) noexcept {
        r = 1.0f - (kTwoPi * 10.0f / std::max(sr, 8000.0f));
        r = clampf(r, 0.95f, 0.9997f);
    }

    void reset() noexcept { x1 = y1 = 0.0f; }

    inline float process(float x) noexcept {
        float y = x - x1 + r * y1;
        x1 = x;
        y1 = flushDenormal(y);
        return y;
    }
};

// Cytomic / TPT Zero-Delay Feedback State-Variable Filter
// Exact 0 dB center gain for BandPass (m1 = k) so Q never causes gain explosions!
struct SvfFilter {
    enum class Type { LowPass, HighPass, BandPass, Notch, Peak, LowShelf, HighShelf };

    float ic1eq = 0.0f;
    float ic2eq = 0.0f;
    float a1 = 0.0f, a2 = 0.0f, a3 = 0.0f;
    float m0 = 0.0f, m1 = 0.0f, m2 = 0.0f;

    void reset() noexcept { ic1eq = ic2eq = 0.0f; }

    void setParams(Type type, float freqHz, float q, float sampleRate, float gainDb = 0.0f) noexcept {
        float fc = clampf(freqHz, 12.0f, sampleRate * 0.46f);
        float g = std::tan(kPi * fc / sampleRate);
        float k = 1.0f / std::max(q, 0.05f);

        if (type == Type::LowShelf || type == Type::HighShelf || type == Type::Peak) {
            float A = std::pow(10.0f, gainDb * 0.025f);
            if (type == Type::LowShelf) {
                g /= std::sqrt(A);
                a1 = 1.0f / (1.0f + g * (g + k));
                a2 = g * a1;
                a3 = g * a2;
                m0 = 1.0f;
                m1 = k * (A - 1.0f);
                m2 = (A * A - 1.0f);
            } else if (type == Type::HighShelf) {
                g *= std::sqrt(A);
                a1 = 1.0f / (1.0f + g * (g + k));
                a2 = g * a1;
                a3 = g * a2;
                m0 = A * A;
                m1 = k * (1.0f - A) * A;
                m2 = (1.0f - A * A);
            } else { // Peak (Bell EQ)
                k /= A;
                a1 = 1.0f / (1.0f + g * (g + k));
                a2 = g * a1;
                a3 = g * a2;
                m0 = 1.0f;
                m1 = k * (A * A - 1.0f);
                m2 = 0.0f;
            }
            return;
        }

        a1 = 1.0f / (1.0f + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;

        switch (type) {
            case Type::LowPass:   m0 = 0.0f; m1 = 0.0f; m2 = 1.0f; break;
            case Type::HighPass:  m0 = 1.0f; m1 = -k;   m2 = -1.0f; break;
            case Type::BandPass:  m0 = 0.0f; m1 = k;    m2 = 0.0f; break; // Normalized 0 dB center gain!
            case Type::Notch:     m0 = 1.0f; m1 = -k;   m2 = 0.0f; break;
            case Type::Peak:
            case Type::LowShelf:
            case Type::HighShelf: m0 = 0.0f; m1 = 0.0f; m2 = 1.0f; break;
        }
    }

    inline float process(float v0) noexcept {
        float v3 = v0 - ic2eq;
        float v1 = a1 * ic1eq + a2 * v3;
        float v2 = ic2eq + a2 * ic1eq + a3 * v3;
        ic1eq = flushDenormal(2.0f * v1 - ic1eq);
        ic2eq = flushDenormal(2.0f * v2 - ic2eq);
        return m0 * v0 + m1 * v1 + m2 * v2;
    }
};

// Coupled-form complex damped modal resonator
// Unconditionally stable under fast audio-rate frequency modulation (nonlinear tension bending!)
struct ModalResonator {
    float re = 0.0f;
    float im = 0.0f;
    float c = 1.0f;
    float s = 0.0f;
    float r = 0.999f;
    float gain = 1.0f;

    void reset() noexcept { re = im = 0.0f; }

    void setFreqAndDecay(float freqHz, float decaySeconds, float sampleRate, float ampGain = 1.0f) noexcept {
        float clampedHz = clampf(freqHz, 15.0f, sampleRate * 0.46f);
        float w = kTwoPi * clampedHz / sampleRate;
        c = std::cos(w);
        s = std::sin(w);
        float tau = std::max(decaySeconds, 0.002f);
        r = std::exp(-6.907755f / (tau * sampleRate));
        gain = ampGain;
    }

    inline void updateFrequencyFast(float freqHz, float sampleRate) noexcept {
        float clampedHz = clampf(freqHz, 15.0f, sampleRate * 0.46f);
        float w = kTwoPi * clampedHz / sampleRate;
        c = std::cos(w);
        s = std::sin(w);
    }

    inline float process(float input = 0.0f) noexcept {
        float nextRe = r * (c * re - s * im) + input * gain;
        float nextIm = r * (s * re + c * im);
        re = flushDenormal(nextRe);
        im = flushDenormal(nextIm);
        return im;
    }

    inline float energy() const noexcept {
        return re * re + im * im;
    }
};

// First-order allpass dispersion cell
struct Allpass1 {
    float z1 = 0.0f;
    float a = 0.5f;

    void reset() noexcept { z1 = 0.0f; }
    void setCoeff(float coeff) noexcept { a = clampf(coeff, -0.98f, 0.98f); }

    inline float process(float x) noexcept {
        float y = -a * x + z1;
        z1 = flushDenormal(x + a * y);
        return y;
    }
};

// Clean, musical console/tape harmonic saturator
// Transparent at low drive (0..0.3), warm rounded saturation at medium (0.4..0.7),
// rich analog overdrive only when deliberately pushed (0.75..1.0).
struct AnalogSaturator {
    DcBlocker dc;

    void setSampleRate(float sr) noexcept { dc.setSampleRate(sr); }
    void reset() noexcept { dc.reset(); }

    inline float process(float x, float drive) noexcept {
        if (drive <= 0.002f) return x;
        float d2 = drive * drive;
        float preGain = 1.0f + d2 * 2.6f + drive * 0.45f;
        float bias = d2 * 0.06f; // Gentle even-harmonic console warmth
        float driven = x * preGain + bias;
        float shaped = (std::tanh(driven) - std::tanh(bias)) / preGain;
        float wet = dc.process(shaped * (1.0f + drive * 0.22f));
        return lerpf(x, wet, clampf(drive * 1.15f, 0.0f, 1.0f));
    }
};

// Momentum-normalized Hertzian contact mallet/beater/stick pulse generator
// - impulseOut: integral across the contact pulse == velocity (safe, sample-rate-invariant modal excitation!)
// - peakOut:    peak-normalized [0..velocity] transient pulse for crisp beater/stick attack shaping
struct HertzianExciter {
    float phase = 1.0f;
    float phaseInc = 0.01f;
    float velocityAmp = 0.0f;
    float impulseScale = 1.0f;
    float hardness = 1.5f;

    void trigger(float velocity, float durationMs, float sampleRate, float contactHardness = 1.5f) noexcept {
        float velScale = std::pow(clampf(velocity, 0.08f, 1.0f), -0.20f);
        float durSamples = std::max(2.0f, (durationMs * 0.001f) * velScale * sampleRate);
        phase = 0.0f;
        phaseInc = 1.0f / durSamples;
        velocityAmp = velocity;
        hardness = clampf(contactHardness, 0.8f, 3.0f);

        // Compute exact discrete sum of sin(pi*t)^hardness over durSamples so total momentum == velocity!
        // Approximate analytic integral: integral_0^1 sin(pi*x)^h dx ~ 0.6366 / sqrt(h * 0.68 + 0.32)
        float meanPulse = 0.63662f / std::sqrt(0.68f * hardness + 0.32f);
        impulseScale = 1.0f / std::max(1.0f, durSamples * meanPulse);
    }

    inline bool isActive() const noexcept { return phase < 1.0f; }

    inline void process(float& impulseOut, float& peakOut) noexcept {
        if (phase >= 1.0f) {
            impulseOut = 0.0f;
            peakOut = 0.0f;
            return;
        }
        float s = std::sin(kPi * phase);
        float shape = std::pow(std::max(0.0f, s), hardness);
        peakOut = velocityAmp * shape;
        impulseOut = peakOut * impulseScale;
        phase += phaseInc;
    }
};

} // namespace drumx
