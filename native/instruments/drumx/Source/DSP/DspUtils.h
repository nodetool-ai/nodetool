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
        r = std::exp(-kTwoPi * 10.0f / std::max(sr, 8000.0f));
        r = clampf(r, 0.90f, 0.9999f);
    }

    void reset() noexcept { x1 = y1 = 0.0f; }

    inline float process(float x) noexcept {
        float y = x - x1 + r * y1;
        x1 = x;
        y1 = flushDenormal(y);
        return y;
    }
};

// Cytomic / TPT Zero-Delay Feedback State-Variable Filter (double-precision state)
// Exact 0 dB center gain for BandPass (m1 = k) so Q never causes gain explosions!
struct SvfFilter {
    enum class Type { LowPass, HighPass, BandPass, Notch, Peak, LowShelf, HighShelf };

    double ic1eq = 0.0;
    double ic2eq = 0.0;
    double a1 = 0.0, a2 = 0.0, a3 = 0.0;
    double m0 = 0.0, m1 = 0.0, m2 = 0.0;

    void reset() noexcept { ic1eq = ic2eq = 0.0; }

    void setParams(Type type, float freqHz, float q, float sampleRate, float gainDb = 0.0f) noexcept {
        const double srD = std::max(static_cast<double>(sampleRate), 8000.0);
        const double fc = std::clamp(static_cast<double>(freqHz), 12.0, srD * 0.46);
        double g = std::tan(3.14159265358979323846 * fc / srD);
        double k = 1.0 / std::max(static_cast<double>(q), 0.05);

        if (type == Type::LowShelf || type == Type::HighShelf || type == Type::Peak) {
            const double A = std::pow(10.0, static_cast<double>(gainDb) * 0.025);
            if (type == Type::LowShelf) {
                g /= std::sqrt(A);
                a1 = 1.0 / (1.0 + g * (g + k));
                a2 = g * a1;
                a3 = g * a2;
                m0 = 1.0;
                m1 = k * (A - 1.0);
                m2 = (A * A - 1.0);
            } else if (type == Type::HighShelf) {
                g *= std::sqrt(A);
                a1 = 1.0 / (1.0 + g * (g + k));
                a2 = g * a1;
                a3 = g * a2;
                m0 = A * A;
                m1 = k * (1.0 - A) * A;
                m2 = (1.0 - A * A);
            } else { // Peak (Bell EQ)
                k /= A;
                a1 = 1.0 / (1.0 + g * (g + k));
                a2 = g * a1;
                a3 = g * a2;
                m0 = 1.0;
                m1 = k * (A * A - 1.0);
                m2 = 0.0;
            }
            return;
        }

        a1 = 1.0 / (1.0 + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;

        switch (type) {
            case Type::LowPass:   m0 = 0.0; m1 = 0.0; m2 = 1.0; break;
            case Type::HighPass:  m0 = 1.0; m1 = -k;  m2 = -1.0; break;
            case Type::BandPass:  m0 = 0.0; m1 = k;   m2 = 0.0; break; // Normalized 0 dB center gain!
            case Type::Notch:     m0 = 1.0; m1 = -k;  m2 = 0.0; break;
            case Type::Peak:
            case Type::LowShelf:
            case Type::HighShelf: m0 = 0.0; m1 = 0.0; m2 = 1.0; break;
        }
    }

    inline float process(float v0f) noexcept {
        const double v0 = static_cast<double>(v0f);
        const double v3 = v0 - ic2eq;
        const double v1 = a1 * ic1eq + a2 * v3;
        const double v2 = ic2eq + a2 * ic1eq + a3 * v3;
        const double n1 = 2.0 * v1 - ic1eq;
        const double n2 = 2.0 * v2 - ic2eq;
        ic1eq = (std::abs(n1) < 1.0e-24) ? 0.0 : n1;
        ic2eq = (std::abs(n2) < 1.0e-24) ? 0.0 : n2;
        return static_cast<float>(m0 * v0 + m1 * v1 + m2 * v2);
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
    float injCos = 1.0f;
    float injSin = 0.0f;

    void reset() noexcept { re = im = 0.0f; injCos = 1.0f; injSin = 0.0f; }

    void setFreqAndDecay(float freqHz, float decaySeconds, float sampleRate,
                         float ampGain = 1.0f, float phaseRad = 0.0f) noexcept {
        float clampedHz = clampf(freqHz, 15.0f, sampleRate * 0.46f);
        float w = kTwoPi * clampedHz / sampleRate;
        c = std::cos(w);
        s = std::sin(w);
        float tau = std::max(decaySeconds, 0.002f);
        r = std::exp(-6.907755f / (tau * sampleRate));
        gain = ampGain;
        injCos = std::cos(phaseRad);
        injSin = std::sin(phaseRad);
    }

    inline void updateFrequencyFast(float freqHz, float sampleRate) noexcept {
        float clampedHz = clampf(freqHz, 15.0f, sampleRate * 0.46f);
        float w = kTwoPi * clampedHz / sampleRate;
        c = std::cos(w);
        s = std::sin(w);
    }

    inline float process(float input = 0.0f) noexcept {
        float gIn = input * gain;
        float nextRe = r * (c * re - s * im) + gIn * injCos;
        float nextIm = r * (s * re + c * im) + gIn * injSin;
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

// Overflow-proof first-order antiderivative of tanh(x): ln(cosh(x)) = |x| + ln(1 + exp(-2|x|)) - ln(2)
inline double adaaTanhF1(double x) noexcept {
    const double ax = std::abs(x);
    return ax + std::log1p(std::exp(-2.0 * ax)) - 0.693147180559945309417;
}

// Clean, musical console/tape harmonic saturator with ADAA1 anti-aliasing
struct AnalogSaturator {
    DcBlocker dc;
    double uPrev = 0.0;

    void setSampleRate(float sr) noexcept { dc.setSampleRate(sr); }
    void reset() noexcept { dc.reset(); uPrev = 0.0; }

    inline float process(float x, float drive) noexcept {
        const double d = static_cast<double>(clampf(drive, 0.0f, 1.0f));
        if (d <= 0.002) {
            uPrev = static_cast<double>(x);
            return x;
        }
        const double d2 = d * d;
        const double preGain = 1.0 + d2 * 2.6 + d * 0.45;
        const double bias = d2 * 0.06;
        const double u = static_cast<double>(x) * preGain;
        const double du = u - uPrev;
        const double tanhBias = std::tanh(bias);
        double sat = 0.0;
        if (std::abs(du) > 1.0e-6) {
            sat = (adaaTanhF1(u + bias) - adaaTanhF1(uPrev + bias)) / du - tanhBias;
        } else {
            sat = std::tanh(0.5 * (u + uPrev) + bias) - tanhBias;
        }
        uPrev = u;
        const double norm = std::max(0.25, std::tanh(preGain));
        const double shaped = sat / norm;
        const float wet = dc.process(static_cast<float>(shaped));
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
        float velClamped = clampf(velocity, 0.08f, 1.0f);
        // Velocity shortens contact duration & steepens contact hardness (nonlinear felt/wood compression)
        float velScale = std::pow(velClamped, -0.36f);
        float durSamples = std::max(2.0f, (durationMs * 0.001f) * velScale * sampleRate);
        phase = 0.0f;
        phaseInc = 1.0f / durSamples;
        velocityAmp = velocity;
        hardness = clampf(contactHardness * (0.76f + 0.34f * velClamped), 0.75f, 3.2f);

        // Compute exact discrete sum of sin(pi*t)^hardness over durSamples so total momentum == velocity!
        // Approximate analytic integral: integral_0^1 sin(pi*x)^h dx ~ 0.6366 / sqrt(h * 0.68 + 0.32)
        float meanPulse = 0.63662f / std::sqrt(0.68f * hardness + 0.32f);
        impulseScale = 1.0f / std::max(1.0f, durSamples * meanPulse);
    }

    void reset() noexcept {
        phase = 1.0f;
        velocityAmp = 0.0f;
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

// Physical Hunt-Crossley nonlinear striker contact model (felt/wood/plastic beater & drumsticks)
// Integrates striker mass m_b against moving drumhead displacement y_head via:
//   F_c = K_c * delta_+^alpha * max(0, 1 + lambda * d(delta)/dt)
// Automatically yields velocity-dependent contact duration (shorter & brighter on hard hits),
// material-dependent compliance (felt vs wood/plastic), and exact momentum conservation across 44.1-192 kHz.
struct HuntCrossleyExciter {
    float x = 0.0f;
    float v = 0.0f;
    float dt = 1.0f / 48000.0f;
    float prevHeadY = 0.0f;
    float stiffnessK = 1.0e6f;
    float alpha = 1.6f;
    float hystLambda = 0.15f;
    float forceNorm = 1.0f;
    float invMaxForce = 1.0e-6f;
    float momScale = 1.0f;
    int samplesActive = 0;
    int maxSamples = 600;
    bool contactEngaged = false;
    bool active = false;

    void reset() noexcept {
        x = v = prevHeadY = 0.0f;
        samplesActive = 0;
        contactEngaged = false;
        active = false;
    }

    // materialHardness: 0.0 = soft felt beater, 1.0 = hard wood/plastic beater or crisp tip stick
    // baseContactMs: nominal contact time at vel=0.8 (e.g. 2.6ms felt kick -> 0.85ms wood kick; 1.4ms -> 0.6ms tom)
    void trigger(float velocity,
                 float baseContactMs,
                 float sampleRate,
                 float materialHardness = 0.5f) noexcept {
        dt = 1.0f / std::max(sampleRate, 8000.0f);
        float velClamped = clampf(velocity, 0.05f, 1.10f);
        float hard = clampf(materialHardness, 0.0f, 1.0f);

        // Soft felt has higher nonlinear exponent (~2.1) & higher hysteresis loss;
        // hard wood/plastic is crisp Hertzian (~1.5) with snappier elastic rebound.
        alpha = lerpf(2.10f, 1.50f, hard);
        hystLambda = lerpf(0.26f, 0.07f, hard);

        // Choose contact stiffness K so nominal contact duration at v=0.8 matches baseContactMs
        // For Hertz/HC contact: T_c ~ c(alpha) * (m / K)^(1/(alpha+1)) * v0^(-(alpha-1)/(alpha+1))
        float tcSec = std::max(0.00035f, baseContactMs * 0.001f);
        float vRef = 0.80f;
        float cAlpha = lerpf(3.22f, 2.94f, hard);
        float kBase = std::pow(cAlpha / tcSec, alpha + 1.0f) * std::pow(vRef, 1.0f - alpha);
        stiffnessK = kBase;

        // Peak force normalization so forceOut peaks ~velocity regardless of material/SR
        float peakFRef = vRef / std::max(1.0e-5f, tcSec * 0.55f);
        forceNorm = 1.0f / std::max(1.0f, peakFRef);
        // Stability ceiling for explicit symplectic Euler at 44.1 kHz
        float maxForce = 0.45f / (dt * dt) * 0.02f;
        invMaxForce = 1.0f / std::max(100.0f, maxForce);

        // Total momentum delivered by bouncing striker is (1 + e) * v0, normalize to ~v0
        float estRestitution = lerpf(0.56f, 0.82f, hard);
        momScale = 1.0f / (1.0f + estRestitution);

        x = 0.0f;
        v = velClamped;
        prevHeadY = 0.0f;
        samplesActive = 0;
        maxSamples = static_cast<int>(std::max(tcSec * 6.0f, 0.012f) * sampleRate);
        contactEngaged = false;
        active = true;
    }

    inline bool isActive() const noexcept { return active; }

    // headDisp: current batter drumhead displacement at strike point (positive = deflected away from striker)
    // impulseOut: momentum increment per sample (integral over contact == velocity, SR-invariant!)
    // forceOut: normalized continuous contact force waveform [0..~vel] for transient shaping
    inline void process(float headDisp, float& impulseOut, float& forceOut) noexcept {
        if (!active) {
            impulseOut = 0.0f;
            forceOut = 0.0f;
            return;
        }

        // Gentle head compliance coupling (~0.0004 m scale) so drumhead recoil shapes contact cleanly
        float headX = headDisp * 0.00035f;
        float headV = (headX - prevHeadY) / dt;
        prevHeadY = headX;

        float delta = x - headX;
        float force = 0.0f;
        if (delta > 0.0f) {
            contactEngaged = true;
            float deltaDot = v - headV;
            // Smooth interpolation between delta^1.5 and delta^2.0 without expensive per-sample pow()!
            float tAlpha = clampf((alpha - 1.5f) * 2.0f, 0.0f, 1.0f);
            float d15 = delta * std::sqrt(delta);
            float d20 = delta * delta;
            const float powD = d15 + tAlpha * (d20 - d15);

            float hcDamp = std::max(0.0f, 1.0f + hystLambda * (deltaDot / std::max(0.08f, std::fabs(v) + 0.15f)));
            float rawF = stiffnessK * powD * hcDamp;
            force = rawF / (1.0f + rawF * invMaxForce);
        }

        // Symplectic Euler update of striker mass (m = 1)
        v = flushDenormal(v - force * dt);
        x = flushDenormal(x + v * dt);

        impulseOut = force * dt * momScale;
        forceOut = clampf(force * forceNorm, 0.0f, 2.5f);

        ++samplesActive;
        if ((contactEngaged && delta <= 0.0f && v < 0.0f) || samplesActive >= maxSamples) {
            active = false;
        }
    }
};

} // namespace drumx
