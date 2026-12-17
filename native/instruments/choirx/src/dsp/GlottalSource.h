#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace choirx
{

inline float flushDenormal(float x) noexcept
{
    return (std::abs(x) < 1.0e-20f || !std::isfinite(x)) ? 0.0f : x;
}

// Fast deterministic PRNG + SR-invariant 3-stage pink noise filter for organic vocal jitter,
// amplitude shimmer, and breath turbulence.
class VocalNoise
{
public:
    void prepare(double sampleRate, uint32_t s) noexcept
    {
        const double sr = std::max(8000.0, sampleRate);
        // Match Kellet 44.1 kHz pink poles (16.5 Hz, 265 Hz, 3945 Hz) across all sample rates
        p0 = static_cast<float>(std::exp(-6.283185307179586 * 16.5 / sr));
        p1 = static_cast<float>(std::exp(-6.283185307179586 * 265.0 / sr));
        p2 = static_cast<float>(std::exp(-6.283185307179586 * 3945.0 / sr));
        // Scale input gains to preserve filter DC/band energy relative to 44.1 kHz
        g0 = 0.0990460f * (1.0f - p0) / (1.0f - 0.99765f);
        g1 = 0.2965164f * (1.0f - p1) / (1.0f - 0.96300f);
        g2 = 1.0526913f * (1.0f - p2) / (1.0f - 0.57000f);
        seed(s);
    }

    void seed(uint32_t s) noexcept
    {
        state = (s == 0u) ? 0x12345678u : s;
        b0 = b1 = b2 = 0.0f;
    }

    inline float nextWhite() noexcept
    {
        // Xorshift32 -> [-1, 1]
        uint32_t x = state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        state = x;
        return static_cast<float>(static_cast<int32_t>(x)) * 4.656612875e-10f;
    }

    inline float nextPink() noexcept
    {
        const float w = nextWhite();
        b0 = flushDenormal(p0 * b0 + w * g0);
        b1 = flushDenormal(p1 * b1 + w * g1);
        b2 = flushDenormal(p2 * b2 + w * g2);
        return (b0 + b1 + b2 + w * 0.1848f) * 0.18f;
    }

private:
    uint32_t state = 0x9E3779B9u;
    float p0 = 0.99765f;
    float p1 = 0.96300f;
    float p2 = 0.57000f;
    float g0 = 0.0990460f;
    float g1 = 0.2965164f;
    float g2 = 1.0526913f;
    float b0 = 0.0f;
    float b1 = 0.0f;
    float b2 = 0.0f;
};

// Physically-motivated Rosenberg / LF-style Glottal Excitation Source
// Features:
//  - Smooth C0-continuous glottal flow derivative with controllable Open Quotient (softness)
//  - Dynamic spectral tilt (effort + velocity/CC1 dynamics -> pp is warm/breathy, ff rings)
//  - SR-invariant pink-filtered pitch jitter (~0.1-0.25%) & amplitude shimmer
//  - Cycle-modulated aspiration turbulence + onset "H" breath puff
//  - Smooth Whisper mode crossfade (voiced glottal -> unvoiced turbulent airflow)
class GlottalSource
{
public:
    void prepare(double sampleRate, uint32_t seedVal) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        invSr = 1.0 / sr;
        initialSeed = seedVal;
        // SR-invariant coefficients (exact exponential discretization)
        dcPole = static_cast<float>(std::exp(-6.283185307179586 * 26.0 / sr));
        jitterAlpha = 1.0f - static_cast<float>(std::exp(-134.4 / sr));
        shimmerAlpha = 1.0f - static_cast<float>(std::exp(-86.4 / sr));
        aspLpAlpha = 1.0f - static_cast<float>(std::exp(-6.283185307179586 * 5700.0 / sr));
        aspHpAlpha = 1.0f - static_cast<float>(std::exp(-6.283185307179586 * 450.0 / sr));
        onsetDecay = static_cast<float>(std::exp(-12.0 / sr));

        noise.prepare(sr, initialSeed);
        reset();
    }

    void reset() noexcept
    {
        noise.seed(initialSeed);
        phase = 0.0;
        prevFlow = 0.0f;
        jitterLp = 0.0f;
        shimmerLp = 0.0f;
        tiltState = 0.0f;
        tiltState2 = 0.0f;
        dcPrevX = 0.0f;
        dcPrevY = 0.0f;
        aspLp = 0.0f;
        aspHp = 0.0f;
        onsetBreathEnv = 0.0f;
        cachedTiltHz = -1.0f;
        cachedTiltG = 0.1f;
        cachedSilkHz = -1.0f;
        cachedSilkG = 0.5f;
        cachedWhisper = -1.0f;
        cachedVGain = 1.0f;
        cachedWGain = 0.0f;
    }

    void setInitialPhase(double p) noexcept
    {
        phase = p - std::floor(p);
    }

    // Trigger gentle consonant "H" breath puff at note-on
    void triggerOnsetBreath(float strength) noexcept
    {
        onsetBreathEnv = std::clamp(strength, 0.0f, 1.5f);
    }

    // Process one sample of glottal + breath excitation
    inline float process(double freqHz,
                         float softness,
                         float effort,
                         float breathAmt,
                         float whisperAmt) noexcept
    {
        const double clampedFreq = std::clamp(freqHz, 28.0, sr * 0.35);

        // 1. Slow pink pitch jitter (~0.12% to 0.25%) & amplitude shimmer
        const float rawPink = noise.nextPink();
        jitterLp = flushDenormal(jitterLp + jitterAlpha * (rawPink - jitterLp));
        shimmerLp = flushDenormal(shimmerLp + shimmerAlpha * (noise.nextPink() - shimmerLp));

        const float jitterDepth = 0.0014f + 0.0012f * softness;
        const double instFreq = clampedFreq * (1.0 + static_cast<double>(jitterLp * jitterDepth));
        const double inc = instFreq * invSr;

        phase += inc;
        if (phase >= 1.0)
            phase -= 1.0;

        // 2. Rosenberg-C / LF-inspired smooth glottal pulse flow u(p)
        // Open quotient Oq: softer/breathier = wider open phase (0.50 .. 0.78)
        const float oq = std::clamp(0.48f + 0.28f * softness - 0.10f * effort, 0.38f, 0.82f);
        // Closing skew (speed quotient): higher effort = brisker closure
        const float tpFrac = std::clamp(0.68f + 0.12f * effort - 0.08f * softness, 0.56f, 0.84f);
        const float tp = oq * tpFrac;
        // Return-phase smoothing width prevents aliasing on high soprano notes
        const float minReturn = static_cast<float>(inc * 2.2);
        const float returnWidth = std::min(1.0f - oq, std::max(minReturn, 0.035f + 0.09f * softness - 0.025f * effort));

        const float p = static_cast<float>(phase);
        float flow = 0.0f;
        float openGate = 0.0f;

        if (p < tp)
        {
            // Smooth opening phase: 0.5 * (1 - cos(pi * p / tp))
            const float x = p / std::max(1.0e-4f, tp);
            flow = 0.5f * (1.0f - std::cos(3.14159265f * x));
            openGate = flow;
        }
        else if (p < oq)
        {
            // Closing phase: cos(0.5 * pi * (p - tp) / (oq - tp))
            const float x = (p - tp) / std::max(1.0e-4f, oq - tp);
            flow = std::cos(1.57079633f * x);
            openGate = flow;
        }
        else if (p < oq + returnWidth && returnWidth > 1.0e-4f)
        {
            // C0-continuous return dip: 0 at p == oq and 0 at p == oq + returnWidth (zero step discontinuity!)
            const float x = (p - oq) / returnWidth;
            const float oneMinusX = 1.0f - x;
            const float smooth = 6.75f * x * oneMinusX * oneMinusX;
            flow = -0.06f * smooth * (1.0f - softness * 0.5f);
            openGate = 0.12f * smooth;
        }
        else
        {
            flow = 0.0f;
            openGate = 0.0f;
        }

        // Glottal flow derivative du/dt normalized by pitch so amplitude stays uniform across registers and sample rates
        const float normScale = static_cast<float>(0.34 / std::max(1.0e-5, inc));
        float deriv = (flow - prevFlow) * normScale;
        prevFlow = flow;

        // Soft saturation on closure spike for organic vocal fold warmth
        deriv = std::tanh(deriv * (0.75f + 0.55f * effort));

        // 3. Dynamic Spectral Tilt (cached exp coefficients when cutoff is steady)
        const float tiltHz = std::clamp(
            static_cast<float>(clampedFreq) * (2.5f + 7.5f * effort * (1.0f - 0.45f * softness))
                + 550.0f + 3400.0f * effort * (1.0f - 0.55f * softness),
            380.0f,
            static_cast<float>(sr * 0.42));
        if (std::abs(tiltHz - cachedTiltHz) > 0.5f)
        {
            cachedTiltHz = tiltHz;
            cachedTiltG = 1.0f - std::exp(-6.2831853f * tiltHz * static_cast<float>(invSr));
        }
        tiltState = flushDenormal(tiltState + cachedTiltG * (deriv - tiltState));

        // Gentle ultrasonic air-smoothing pole (5.5 - 9.5 kHz)
        const float silkHz = std::clamp(5200.0f + 4200.0f * effort * (1.0f - 0.35f * softness),
                                        3200.0f,
                                        std::min(9800.0f, static_cast<float>(sr * 0.44)));
        if (std::abs(silkHz - cachedSilkHz) > 0.5f)
        {
            cachedSilkHz = silkHz;
            cachedSilkG = 1.0f - std::exp(-6.2831853f * silkHz * static_cast<float>(invSr));
        }
        tiltState2 = flushDenormal(tiltState2 + cachedSilkG * (tiltState - tiltState2));

        // Subtle fundamental chest-body blend
        float voiced = (tiltState2 * 1.65f + (flow - 0.35f) * (0.08f + 0.14f * softness));

        // SR-invariant DC blocker
        const float dcOut = flushDenormal(voiced - dcPrevX + dcPole * dcPrevY);
        dcPrevX = voiced;
        dcPrevY = dcOut;
        voiced = dcOut * (1.0f + shimmerLp * 0.06f);

        // 4. Cycle-Modulated Aspiration & Onset "H" Breath Noise
        const float wNoise = noise.nextWhite();
        aspLp = flushDenormal(aspLp + aspLpAlpha * (wNoise - aspLp));
        aspHp = flushDenormal(aspHp + aspHpAlpha * (aspLp - aspHp));
        const float shapedBreath = (aspLp - aspHp) * 2.45f;

        // Decay onset "H" puff over ~85 ms (SR-invariant precomputed decay)
        onsetBreathEnv = flushDenormal(onsetBreathEnv * onsetDecay);

        // Real breathiness pulses with the glottal open phase; whisper is continuous airflow
        const float cycleMod = 0.38f + 0.62f * openGate;
        const float voicedBreath = shapedBreath * cycleMod * (0.05f + 0.36f * breathAmt + 0.16f * softness);
        const float onsetPuff = shapedBreath * onsetBreathEnv * (0.30f + 0.58f * breathAmt);
        const float whisperSignal = shapedBreath * (1.15f + 0.45f * effort);

        // Equal-power crossfade between voiced (+breath) and pure unvoiced whisper
        const float wClamped = std::clamp(whisperAmt, 0.0f, 1.0f);
        if (std::abs(wClamped - cachedWhisper) > 1.0e-6f)
        {
            cachedWhisper = wClamped;
            cachedVGain = std::cos(wClamped * 1.57079633f);
            cachedWGain = std::sin(wClamped * 1.57079633f);
        }

        return (voiced + voicedBreath + onsetPuff) * cachedVGain + (whisperSignal + onsetPuff * 0.4f) * cachedWGain;
    }

private:
    double sr = 48000.0;
    double invSr = 1.0 / 48000.0;
    double phase = 0.0;
    uint32_t initialSeed = 0x9E3779B9u;

    float dcPole = 0.9966f;
    float jitterAlpha = 0.0028f;
    float shimmerAlpha = 0.0018f;
    float aspLpAlpha = 0.525f;
    float aspHpAlpha = 0.057f;
    float onsetDecay = 0.99975f;

    float prevFlow = 0.0f;
    float jitterLp = 0.0f;
    float shimmerLp = 0.0f;
    float tiltState = 0.0f;
    float tiltState2 = 0.0f;
    float dcPrevX = 0.0f;
    float dcPrevY = 0.0f;
    float aspLp = 0.0f;
    float aspHp = 0.0f;
    float onsetBreathEnv = 0.0f;

    float cachedTiltHz = -1.0f;
    float cachedTiltG = 0.1f;
    float cachedSilkHz = -1.0f;
    float cachedSilkG = 0.5f;
    float cachedWhisper = -1.0f;
    float cachedVGain = 1.0f;
    float cachedWGain = 0.0f;

    VocalNoise noise;
};

} // namespace choirx
