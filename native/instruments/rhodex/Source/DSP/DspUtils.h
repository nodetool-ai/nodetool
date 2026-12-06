#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <complex>
#include <cstdint>

namespace rhodex::dsp {

constexpr double kPi = 3.14159265358979323846;
constexpr double kTwoPi = 6.28318530717958647692;

inline float clampf(float x, float lo, float hi) noexcept {
    return x < lo ? lo : (x > hi ? hi : x);
}

inline double clampd(double x, double lo, double hi) noexcept {
    return x < lo ? lo : (x > hi ? hi : x);
}

inline float lerpf(float a, float b, float t) noexcept {
    return a + (b - a) * t;
}

inline float flushDenormal(float x) noexcept {
    return (std::abs(x) < 1.0e-20f) ? 0.0f : x;
}

inline double flushDenormalD(double x) noexcept {
    return (std::abs(x) < 1.0e-30) ? 0.0 : x;
}

inline uint32_t nextPowerOfTwo(uint32_t n) noexcept {
    uint32_t p = 64;
    while (p < n && p < (1u << 24u)) p <<= 1u;
    return p;
}

inline float dbToGain(float db) noexcept {
    return std::pow(10.0f, db * 0.05f);
}

inline float midiToFreq(float midiNote) noexcept {
    return 440.0f * std::pow(2.0f, (midiNote - 69.0f) / 12.0f);
}

// Fast deterministic hash for per-key analog character in [-1, 1]
inline float keyHash(int key, int salt) noexcept {
    uint32_t x = (static_cast<uint32_t>(key) * 73856093u)
               ^ (static_cast<uint32_t>(salt) * 19349663u)
               ^ 0x9e3779b9u;
    x ^= x >> 16;
    x *= 0x85ebca6bu;
    x ^= x >> 13;
    x *= 0xc2b2ae35u;
    x ^= x >> 16;
    return (static_cast<float>(x & 0x00FFFFFFu) / 8388607.5f) - 1.0f;
}

// Fast xorshift32 PRNG for mechanical noise / subtle analog dithering
struct FastNoise {
    uint32_t state = 0x12345678u;

    void seed(uint32_t s) noexcept { state = s ? s : 0x12345678u; }

    // Uniform in [-1, 1]
    float next() noexcept {
        uint32_t x = state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        state = x;
        return (static_cast<float>(x & 0x00FFFFFFu) / 8388607.5f) - 1.0f;
    }
};

// Smooth parameter / signal one-pole lowpass
struct OnePole {
    float z = 0.0f;
    float a = 0.1f;

    void setCutoff(float freqHz, float sampleRate) noexcept {
        float w = static_cast<float>(kTwoPi) * clampf(freqHz, 0.5f, 0.45f * sampleRate) / sampleRate;
        a = 1.0f - std::exp(-w);
    }

    void setTimeMs(float ms, float sampleRate) noexcept {
        float samples = std::max(1.0f, ms * 0.001f * sampleRate);
        a = 1.0f - std::exp(-1.0f / samples);
    }

    void reset(float v = 0.0f) noexcept { z = v; }

    float process(float x) noexcept {
        z = flushDenormal(z + a * (x - z));
        return z;
    }
};

// High-precision DC blocker (highpass ~8-12 Hz)
struct DcBlocker {
    double x1 = 0.0;
    double y1 = 0.0;
    double r = 0.9985;

    void prepare(double sampleRate, double cutoffHz = 10.0) noexcept {
        r = std::exp(-kTwoPi * cutoffHz / std::max(1.0, sampleRate));
        reset();
    }

    void reset() noexcept {
        x1 = 0.0;
        y1 = 0.0;
    }

    float process(float x) noexcept {
        double xd = static_cast<double>(x);
        double y = flushDenormalD(xd - x1 + r * y1);
        x1 = xd;
        y1 = y;
        return static_cast<float>(y);
    }
};

// Direct Form II Transposed Biquad (double precision state for clean bass EQ & resonant filters)
struct Biquad {
    double b0 = 1.0, b1 = 0.0, b2 = 0.0;
    double a1 = 0.0, a2 = 0.0;
    double s1 = 0.0, s2 = 0.0;

    void reset() noexcept { s1 = 0.0; s2 = 0.0; }

    void copyCoeffsFrom(const Biquad& o) noexcept {
        b0 = o.b0; b1 = o.b1; b2 = o.b2;
        a1 = o.a1; a2 = o.a2;
    }

    // Linear magnitude response at freqHz (used offline in prepare() to design procedural FIR cabinet IRs)
    double magnitudeAt(double freqHz, double sr) const noexcept {
        const double w = kTwoPi * freqHz / sr;
        const std::complex<double> z1(std::cos(w), -std::sin(w));
        const std::complex<double> z2 = z1 * z1;
        const std::complex<double> num = b0 + b1 * z1 + b2 * z2;
        const std::complex<double> den = 1.0 + a1 * z1 + a2 * z2;
        return std::abs(num / den);
    }

    float process(float x) noexcept {
        double in = static_cast<double>(x);
        double out = b0 * in + s1;
        s1 = flushDenormalD(b1 * in - a1 * out + s2);
        s2 = flushDenormalD(b2 * in - a2 * out);
        return static_cast<float>(out);
    }

    void setLowpass(double sr, double freq, double q) noexcept {
        freq = clampd(freq, 15.0, 0.45 * sr);
        q = std::max(0.1, q);
        double w0 = kTwoPi * freq / sr;
        double c = std::cos(w0);
        double alpha = std::sin(w0) / (2.0 * q);
        double a0 = 1.0 + alpha;
        b0 = ((1.0 - c) * 0.5) / a0;
        b1 = (1.0 - c) / a0;
        b2 = ((1.0 - c) * 0.5) / a0;
        a1 = (-2.0 * c) / a0;
        a2 = (1.0 - alpha) / a0;
    }

    void setHighpass(double sr, double freq, double q) noexcept {
        freq = clampd(freq, 10.0, 0.45 * sr);
        q = std::max(0.1, q);
        double w0 = kTwoPi * freq / sr;
        double c = std::cos(w0);
        double alpha = std::sin(w0) / (2.0 * q);
        double a0 = 1.0 + alpha;
        b0 = ((1.0 + c) * 0.5) / a0;
        b1 = -(1.0 + c) / a0;
        b2 = ((1.0 + c) * 0.5) / a0;
        a1 = (-2.0 * c) / a0;
        a2 = (1.0 - alpha) / a0;
    }

    void setBandpass(double sr, double freq, double q) noexcept {
        freq = clampd(freq, 20.0, 0.45 * sr);
        q = std::max(0.1, q);
        double w0 = kTwoPi * freq / sr;
        double c = std::cos(w0);
        double alpha = std::sin(w0) / (2.0 * q);
        double a0 = 1.0 + alpha;
        b0 = alpha / a0;
        b1 = 0.0;
        b2 = -alpha / a0;
        a1 = (-2.0 * c) / a0;
        a2 = (1.0 - alpha) / a0;
    }

    void setPeak(double sr, double freq, double q, double gainDb) noexcept {
        freq = clampd(freq, 20.0, 0.45 * sr);
        q = std::max(0.1, q);
        double A = std::pow(10.0, gainDb / 40.0);
        double w0 = kTwoPi * freq / sr;
        double c = std::cos(w0);
        double alpha = std::sin(w0) / (2.0 * q);
        double a0 = 1.0 + alpha / A;
        b0 = (1.0 + alpha * A) / a0;
        b1 = (-2.0 * c) / a0;
        b2 = (1.0 - alpha * A) / a0;
        a1 = (-2.0 * c) / a0;
        a2 = (1.0 - alpha / A) / a0;
    }

    void setLowShelf(double sr, double freq, double slope, double gainDb) noexcept {
        freq = clampd(freq, 20.0, 0.45 * sr);
        double A = std::pow(10.0, gainDb / 40.0);
        double w0 = kTwoPi * freq / sr;
        double c = std::cos(w0);
        double s = std::sin(w0);
        double alpha = (s * 0.5) * std::sqrt(std::max(0.01, (A + 1.0 / A) * (1.0 / slope - 1.0) + 2.0));
        double twoSqrtAAlpha = 2.0 * std::sqrt(A) * alpha;
        double a0 = (A + 1.0) + (A - 1.0) * c + twoSqrtAAlpha;
        b0 = (A * ((A + 1.0) - (A - 1.0) * c + twoSqrtAAlpha)) / a0;
        b1 = (2.0 * A * ((A - 1.0) - (A + 1.0) * c)) / a0;
        b2 = (A * ((A + 1.0) - (A - 1.0) * c - twoSqrtAAlpha)) / a0;
        a1 = (-2.0 * ((A - 1.0) + (A + 1.0) * c)) / a0;
        a2 = ((A + 1.0) + (A - 1.0) * c - twoSqrtAAlpha) / a0;
    }

    void setHighShelf(double sr, double freq, double slope, double gainDb) noexcept {
        freq = clampd(freq, 20.0, 0.45 * sr);
        double A = std::pow(10.0, gainDb / 40.0);
        double w0 = kTwoPi * freq / sr;
        double c = std::cos(w0);
        double s = std::sin(w0);
        double alpha = (s * 0.5) * std::sqrt(std::max(0.01, (A + 1.0 / A) * (1.0 / slope - 1.0) + 2.0));
        double twoSqrtAAlpha = 2.0 * std::sqrt(A) * alpha;
        double a0 = (A + 1.0) - (A - 1.0) * c + twoSqrtAAlpha;
        b0 = (A * ((A + 1.0) + (A - 1.0) * c + twoSqrtAAlpha)) / a0;
        b1 = (-2.0 * A * ((A - 1.0) + (A + 1.0) * c)) / a0;
        b2 = (A * ((A + 1.0) + (A - 1.0) * c - twoSqrtAAlpha)) / a0;
        a1 = (2.0 * ((A - 1.0) - (A + 1.0) * c)) / a0;
        a2 = ((A + 1.0) - (A - 1.0) * c - twoSqrtAAlpha) / a0;
    }
};

// ==============================================================================
// High-quality HIIR-style Polyphase Allpass Halfband Upsampler / Downsampler (2x & 4x)
// Steep stopband (>75 dB), ultra-low CPU, zero ringing artifacts!
// ==============================================================================
struct Halfband2x {
    static constexpr double cA0 = 0.07711507983241622;
    static constexpr double cA1 = 0.4820706250610472;
    static constexpr double cB0 = 0.2659685265210946;
    static constexpr double cB1 = 0.8087641684217791;

    struct Allpass {
        double x1 = 0.0, y1 = 0.0;
        double process(double x, double c) noexcept {
            double y = flushDenormalD(c * (x - y1) + x1);
            x1 = x;
            y1 = y;
            return y;
        }
        void reset() noexcept { x1 = 0.0; y1 = 0.0; }
    };

    Allpass a0, a1, b0, b1;

    void reset() noexcept {
        a0.reset(); a1.reset();
        b0.reset(); b1.reset();
    }

    void upsample(double x, double& y0, double& y1) noexcept {
        y0 = a1.process(a0.process(x, cA0), cA1);
        y1 = b1.process(b0.process(x, cB0), cB1);
    }

    double downsample(double x0, double x1) noexcept {
        double pb = b1.process(b0.process(x0, cB0), cB1);
        double pa = a1.process(a0.process(x1, cA0), cA1);
        return 0.5 * (pa + pb);
    }
};

struct Oversampler4x {
    static constexpr int getLatencySamples() noexcept { return 4; }

    Halfband2x up1, up2;
    Halfband2x dn1, dn2;

    void reset() noexcept {
        up1.reset(); up2.reset();
        dn1.reset(); dn2.reset();
    }

    template <typename Fn>
    float process(float x, Fn&& fn) noexcept {
        double m0, m1;
        up1.upsample(static_cast<double>(x), m0, m1);

        double s0, s1, s2, s3;
        up2.upsample(m0, s0, s1);
        up2.upsample(m1, s2, s3);

        s0 = fn(s0);
        s1 = fn(s1);
        s2 = fn(s2);
        s3 = fn(s3);

        double d0 = dn2.downsample(s0, s1);
        double d1 = dn2.downsample(s2, s3);
        return static_cast<float>(dn1.downsample(d0, d1));
    }
};

// 2D-input, scalar-output 4x polyphase halfband oversampler (for 2-axis magnetic pickup field)
struct Oversampler4x2D {
    static constexpr int getLatencySamples() noexcept { return Oversampler4x::getLatencySamples(); }

    Halfband2x upY1, upY2;
    Halfband2x upZ1, upZ2;
    Halfband2x dn1, dn2;

    void reset() noexcept {
        upY1.reset(); upY2.reset();
        upZ1.reset(); upZ2.reset();
        dn1.reset();  dn2.reset();
    }

    template <typename Fn>
    float process(double y, double z, Fn&& fn) noexcept {
        double ym0, ym1, zm0, zm1;
        upY1.upsample(y, ym0, ym1);
        upZ1.upsample(z, zm0, zm1);

        double y0, y1, y2, y3;
        double z0, z1, z2, z3;
        upY2.upsample(ym0, y0, y1);
        upY2.upsample(ym1, y2, y3);
        upZ2.upsample(zm0, z0, z1);
        upZ2.upsample(zm1, z2, z3);

        const double s0 = fn(y0, z0);
        const double s1 = fn(y1, z1);
        const double s2 = fn(y2, z2);
        const double s3 = fn(y3, z3);

        const double d0 = dn2.downsample(s0, s1);
        const double d1 = dn2.downsample(s2, s3);
        return static_cast<float>(dn1.downsample(d0, d1));
    }
};

} // namespace rhodex::dsp
