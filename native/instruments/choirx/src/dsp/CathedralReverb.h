#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

namespace choirx
{

namespace reverb_detail
{
inline uint32_t nextPowerOfTwo(uint32_t v) noexcept
{
    if (v <= 2u) return 2u;
    --v;
    v |= v >> 1u;
    v |= v >> 2u;
    v |= v >> 4u;
    v |= v >> 8u;
    v |= v >> 16u;
    return v + 1u;
}

inline float readHermitePow2(const float* buf, uint32_t mask, uint32_t writePos, float delaySamples) noexcept
{
    const float clamped = std::clamp(delaySamples, 2.0f, static_cast<float>(mask - 3u));
    const uint32_t dInt = static_cast<uint32_t>(clamped);
    const float frac = clamped - static_cast<float>(dInt);

    const uint32_t i0 = (writePos - dInt) & mask;
    const uint32_t im1 = (i0 + 1u) & mask;
    const uint32_t i1 = (i0 - 1u) & mask;
    const uint32_t i2 = (i0 - 2u) & mask;

    const float ym1 = buf[im1];
    const float y0 = buf[i0];
    const float y1 = buf[i1];
    const float y2 = buf[i2];

    const float c0 = y0;
    const float c1 = 0.5f * (y1 - ym1);
    const float c2 = ym1 - 2.5f * y0 + 2.0f * y1 - 0.5f * y2;
    const float c3 = 0.5f * (y2 - ym1) + 1.5f * (y0 - y1);
    return ((c3 * frac + c2) * frac + c1) * frac + c0;
}

inline float flushDenorm(float x) noexcept
{
    return (std::abs(x) < 1.0e-20f || !std::isfinite(x)) ? 0.0f : x;
}
} // namespace reverb_detail

enum class SpaceMode : int
{
    Chamber = 0,
    ScoringStage = 1,
    Cathedral = 2,
    Abyss = 3
};

// Smooth dual-window granular +1 octave pitch shifter for Celestial Shimmer
// Power-of-two unsigned bitmask buffer + Cubic Hermite interpolation
class OctaveShimmer
{
public:
    void prepare(double sampleRate)
    {
        sr = std::max(8000.0, sampleRate);
        // ~68 ms grain window for silky, artifact-free choral shimmer
        grainSize = std::max(1024, static_cast<int>(sr * 0.068));
        const uint32_t pow2Size = reverb_detail::nextPowerOfTwo(static_cast<uint32_t>(grainSize * 2 + 16));
        mask = pow2Size - 1u;
        buf.assign(static_cast<size_t>(pow2Size), 0.0f);
        lpAlpha = 1.0f - static_cast<float>(std::exp(-6.283185307179586 * 5500.0 / sr));
        reset();
    }

    void reset() noexcept
    {
        std::fill(buf.begin(), buf.end(), 0.0f);
        writePos = 0u;
        readPhaseA = 0.0f;
        readPhaseB = 0.5f;
        lpState = 0.0f;
    }

    inline float process(float x) noexcept
    {
        buf[static_cast<size_t>(writePos)] = x;

        const float grainF = static_cast<float>(grainSize);
        const float step = 1.0f / grainF;
        readPhaseA += step;
        if (readPhaseA >= 1.0f) readPhaseA -= 1.0f;
        readPhaseB += step;
        if (readPhaseB >= 1.0f) readPhaseB -= 1.0f;

        auto readGrain = [&](float ph) noexcept -> float {
            const float delay = (1.0f - ph) * grainF + 8.0f;
            const float s = reverb_detail::readHermitePow2(buf.data(), mask, writePos, delay);
            const float w = 0.5f * (1.0f - std::cos(6.2831853f * ph));
            return s * w;
        };

        const float pitched = readGrain(readPhaseA) + readGrain(readPhaseB);

        writePos = (writePos + 1u) & mask;

        // Warm 5.5 kHz air filter (SR-invariant precomputed alpha)
        lpState = reverb_detail::flushDenorm(lpState + lpAlpha * (pitched - lpState));
        return lpState;
    }

private:
    double sr = 48000.0;
    int grainSize = 3264;
    uint32_t mask = 8191u;
    std::vector<float> buf;
    uint32_t writePos = 0u;
    float readPhaseA = 0.0f;
    float readPhaseB = 0.5f;
    float lpState = 0.0f;
    float lpAlpha = 0.51f;
};

// Scoring Stage & Cathedral Space:
//  - 6-tap Stereo Early Reflections (power-of-two bitmasked)
//  - Modulated 8x8 Householder FDN with Cubic Hermite interpolation & power-of-two bitmasks
//  - SR-invariant ms-based modulation depth & exact exponential HF damping / LF HPF
//  - Optional Celestial Octave-Up Shimmer
class CathedralReverb
{
public:
    void prepare(double sampleRate)
    {
        sr = std::max(8000.0, sampleRate);
        const double srScale = sr / 48000.0;

        // Early reflection buffer (~140 ms, power-of-two)
        const uint32_t erPow2 = reverb_detail::nextPowerOfTwo(
            static_cast<uint32_t>(std::max(2048, static_cast<int>(sr * 0.14))));
        erMask = erPow2 - 1u;
        erBufL.assign(static_cast<size_t>(erPow2), 0.0f);
        erBufR.assign(static_cast<size_t>(erPow2), 0.0f);

        // 8 mutually prime base delay lengths at 48 kHz (ranging ~29 ms to ~73 ms)
        static constexpr std::array<int, 8> kBaseDelays48k {
            1399, 1657, 1949, 2237, 2557, 2861, 3187, 3517
        };

        for (size_t i = 0; i < 8; ++i)
        {
            baseDelays[i] = static_cast<float>(kBaseDelays48k[i] * srScale);
            const uint32_t minLen = static_cast<uint32_t>(baseDelays[i] * 1.95f) + 64u;
            const uint32_t pow2Len = reverb_detail::nextPowerOfTwo(minLen);
            fdnMask[i] = pow2Len - 1u;
            fdnBuf[i].assign(static_cast<size_t>(pow2Len), 0.0f);
            fdnWrite[i] = 0u;
        }

        hpAlpha = 1.0f - static_cast<float>(std::exp(-6.283185307179586 * 75.0 / sr));
        twoPiInvSr = static_cast<float>(6.283185307179586 / sr);
        msToSampBase = static_cast<float>(sr * 0.001);

        shimmerL.prepare(sr);
        shimmerR.prepare(sr);
        reset();
    }

    void reset() noexcept
    {
        std::fill(erBufL.begin(), erBufL.end(), 0.0f);
        std::fill(erBufR.begin(), erBufR.end(), 0.0f);
        erWrite = 0u;
        for (size_t i = 0; i < 8; ++i)
        {
            std::fill(fdnBuf[i].begin(), fdnBuf[i].end(), 0.0f);
            fdnWrite[i] = 0u;
            dampState[i] = 0.0f;
            hpState[i] = 0.0f;
            lfoPhase[i] = static_cast<float>(i) * 0.785398f;
        }
        shimmerL.reset();
        shimmerR.reset();
        cachedDamp = -1.0f;
        cachedDampAlpha = 0.5f;
        cachedMix = -1.0f;
        cachedDryG = 1.0f;
        cachedWetG = 0.0f;
        cachedMode = -1;
        cachedSize = -1.0f;
        cachedFb = 0.8f;
    }

    inline void processSample(float inL,
                              float inR,
                              SpaceMode mode,
                              float size,
                              float damping,
                              float shimmerAmt,
                              float mix,
                              float& outL,
                              float& outR) noexcept
    {
        // Space-mode room geometry presets
        float modeDelayScale = 1.0f;
        float modeFeedbackMax = 0.87f;
        float modeErScale = 1.0f;
        float modeErMix = 0.30f;

        switch (mode)
        {
            case SpaceMode::Chamber:
                modeDelayScale = 0.58f;
                modeFeedbackMax = 0.74f;
                modeErScale = 0.55f;
                modeErMix = 0.42f;
                break;
            case SpaceMode::ScoringStage:
                modeDelayScale = 0.86f;
                modeFeedbackMax = 0.84f;
                modeErScale = 0.88f;
                modeErMix = 0.34f;
                break;
            case SpaceMode::Cathedral:
                modeDelayScale = 1.24f;
                modeFeedbackMax = 0.915f;
                modeErScale = 1.25f;
                modeErMix = 0.24f;
                break;
            case SpaceMode::Abyss:
                modeDelayScale = 1.56f;
                modeFeedbackMax = 0.955f;
                modeErScale = 1.50f;
                modeErMix = 0.18f;
                break;
        }

        const float sizeClamped = std::clamp(size, 0.15f, 1.0f);
        const float delayScale = modeDelayScale * (0.68f + 0.42f * sizeClamped);

        const int modeInt = static_cast<int>(mode);
        if (modeInt != cachedMode || std::abs(sizeClamped - cachedSize) > 1.0e-5f)
        {
            cachedMode = modeInt;
            cachedSize = sizeClamped;
            cachedFb = std::clamp(0.46f + (modeFeedbackMax - 0.46f) * std::pow(sizeClamped, 0.72f), 0.35f, 0.965f);
        }
        const float fb = cachedFb;

        // Cached HF damping coefficient (exact exponential)
        const float dampClamped = std::clamp(damping, 0.0f, 1.0f);
        if (std::abs(dampClamped - cachedDamp) > 1.0e-5f)
        {
            cachedDamp = dampClamped;
            const float dampHz = 1250.0f + (1.0f - dampClamped) * 9800.0f;
            cachedDampAlpha = 1.0f - std::exp(-6.2831853f * dampHz / static_cast<float>(sr));
        }
        const float dampAlpha = cachedDampAlpha;

        // 1. Stereo Early Reflections (unsigned bitmask)
        erBufL[static_cast<size_t>(erWrite)] = inL;
        erBufR[static_cast<size_t>(erWrite)] = inR;

        static constexpr std::array<float, 6> kErMsL { 11.3f, 19.7f, 28.9f, 41.2f, 54.6f, 68.1f };
        static constexpr std::array<float, 6> kErMsR { 13.1f, 22.4f, 33.5f, 45.8f, 58.3f, 73.7f };
        static constexpr std::array<float, 6> kErGain { 0.42f, -0.34f, 0.28f, -0.22f, 0.17f, -0.13f };

        float erL = 0.0f;
        float erR = 0.0f;
        const float msToSamp = msToSampBase * modeErScale;
        const uint32_t maxErDelay = erMask - 2u;
        for (size_t t = 0; t < 6; ++t)
        {
            const uint32_t dL = std::clamp(static_cast<uint32_t>(kErMsL[t] * msToSamp), 1u, maxErDelay);
            const uint32_t dR = std::clamp(static_cast<uint32_t>(kErMsR[t] * msToSamp), 1u, maxErDelay);
            erL += erBufL[static_cast<size_t>((erWrite - dL) & erMask)] * kErGain[t];
            erR += erBufR[static_cast<size_t>((erWrite - dR) & erMask)] * kErGain[t];
        }
        erWrite = (erWrite + 1u) & erMask;

        // 2. Read 8 Modulated FDN Delay Lines (Cubic Hermite + power-of-two bitmask + ms-based mod depth)
        static constexpr std::array<float, 8> kModRates {
            0.17f, 0.23f, 0.29f, 0.34f, 0.19f, 0.27f, 0.37f, 0.43f
        };
        // SR-invariant modulation depth in milliseconds (~0.085 ms Chamber, ~0.20 ms Hall/Cathedral)
        const float modDepthSamples = ((mode == SpaceMode::Chamber) ? 0.085f : 0.20f) * msToSampBase;

        std::array<float, 8> tap {};
        float tapSum = 0.0f;

        for (size_t i = 0; i < 8; ++i)
        {
            lfoPhase[i] += kModRates[i] * twoPiInvSr;
            if (lfoPhase[i] >= 6.2831853f) lfoPhase[i] -= 6.2831853f;

            const float maxDelay = static_cast<float>(fdnMask[i] - 4u);
            const float d = std::clamp(baseDelays[i] * delayScale + std::sin(lfoPhase[i]) * modDepthSamples,
                                       16.0f,
                                       maxDelay);

            const float y = reverb_detail::readHermitePow2(fdnBuf[i].data(), fdnMask[i], fdnWrite[i], d);

            // Warm HF air absorption + gentle LF rumble removal with denormal flushing
            dampState[i] = reverb_detail::flushDenorm(dampState[i] + dampAlpha * (y - dampState[i]));
            hpState[i] = reverb_detail::flushDenorm(hpState[i] + hpAlpha * (dampState[i] - hpState[i]));
            const float filtered = dampState[i] - hpState[i];

            tap[i] = filtered;
            tapSum += filtered;
        }

        // 3. Celestial Octave-Up Shimmer
        float shimL = 0.0f;
        float shimR = 0.0f;
        const float shimClamped = std::clamp(shimmerAmt, 0.0f, 1.0f);
        if (shimClamped > 0.002f)
        {
            const float tankL = (tap[0] + tap[2] + tap[4] + tap[6]) * 0.25f;
            const float tankR = (tap[1] + tap[3] + tap[5] + tap[7]) * 0.25f;
            shimL = shimmerL.process(tankL) * (shimClamped * 0.42f);
            shimR = shimmerR.process(tankR) * (shimClamped * 0.42f);
        }

        // 4. 8x8 Householder Orthogonal Mixing Matrix: y_i = tap_i - (2/8)*sum(tap)
        const float hTerm = 0.25f * tapSum;
        const float feedL = (inL + erL * 0.45f) * 0.34f + shimL;
        const float feedR = (inR + erR * 0.45f) * 0.34f + shimR;

        for (size_t i = 0; i < 8; ++i)
        {
            const float mixed = (tap[i] - hTerm) * fb;
            const float inject = (i % 2 == 0) ? feedL : feedR;
            const float signIn = ((i & 2u) == 0u) ? 1.0f : -1.0f;
            const float nextVal = reverb_detail::flushDenorm(mixed + inject * signIn);
            fdnBuf[i][static_cast<size_t>(fdnWrite[i])] = nextVal;
            fdnWrite[i] = (fdnWrite[i] + 1u) & fdnMask[i];
        }

        // 5. Stereo Decorrelated Wet Output + Early Reflections
        const float tailL = (tap[0] + tap[2] - tap[4] + tap[6]) * 0.44f + shimL * 0.55f;
        const float tailR = (tap[1] - tap[3] + tap[5] + tap[7]) * 0.44f + shimR * 0.55f;

        const float wetL = tailL + erL * modeErMix;
        const float wetR = tailR + erR * modeErMix;

        const float m = std::clamp(mix, 0.0f, 1.0f);
        if (std::abs(m - cachedMix) > 1.0e-5f)
        {
            cachedMix = m;
            cachedDryG = std::cos(m * 1.57079633f * 0.65f);
            cachedWetG = std::sin(m * 1.57079633f) * 1.15f;
        }

        outL = inL * cachedDryG + wetL * cachedWetG;
        outR = inR * cachedDryG + wetR * cachedWetG;
    }

private:
    double sr = 48000.0;
    float hpAlpha = 0.0098f;
    float twoPiInvSr = 6.2831853f / 48000.0f;
    float msToSampBase = 48.0f;

    uint32_t erMask = 8191u;
    uint32_t erWrite = 0u;
    std::vector<float> erBufL;
    std::vector<float> erBufR;

    std::array<std::vector<float>, 8> fdnBuf;
    std::array<uint32_t, 8> fdnMask {};
    std::array<float, 8> baseDelays {};
    std::array<uint32_t, 8> fdnWrite {};
    std::array<float, 8> dampState {};
    std::array<float, 8> hpState {};
    std::array<float, 8> lfoPhase {};

    float cachedDamp = -1.0f;
    float cachedDampAlpha = 0.5f;
    float cachedMix = -1.0f;
    float cachedDryG = 1.0f;
    float cachedWetG = 0.0f;
    int cachedMode = -1;
    float cachedSize = -1.0f;
    float cachedFb = 0.8f;

    OctaveShimmer shimmerL;
    OctaveShimmer shimmerR;
};

} // namespace choirx
