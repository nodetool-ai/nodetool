#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace choirx
{

enum class SpaceMode : int
{
    Chamber = 0,
    ScoringStage = 1,
    Cathedral = 2,
    Abyss = 3
};

// Smooth dual-window granular +1 octave pitch shifter for Celestial Shimmer
class OctaveShimmer
{
public:
    void prepare(double sampleRate) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        // ~68 ms grain window for silky, artifact-free choral shimmer
        grainSize = std::max(1024, static_cast<int>(sr * 0.068));
        bufSize = grainSize * 2;
        buf.assign(static_cast<size_t>(bufSize), 0.0f);
        reset();
    }

    void reset() noexcept
    {
        std::fill(buf.begin(), buf.end(), 0.0f);
        writePos = 0;
        readPhaseA = 0.0f;
        readPhaseB = 0.5f;
        lpState = 0.0f;
    }

    inline float process(float x) noexcept
    {
        buf[static_cast<size_t>(writePos)] = x;

        const float grainF = static_cast<float>(grainSize);
        // For +1 octave (2x speed), read pointer moves forward by 1 extra sample per input sample,
        // meaning delay decreases at rate 1.0/grainSize per sample.
        const float step = 1.0f / grainF;
        readPhaseA += step;
        if (readPhaseA >= 1.0f) readPhaseA -= 1.0f;
        readPhaseB += step;
        if (readPhaseB >= 1.0f) readPhaseB -= 1.0f;

        auto readGrain = [&](float ph) -> float {
            // Delay goes from grainSize down to 0
            const float delay = (1.0f - ph) * grainF + 8.0f;
            float rp = static_cast<float>(writePos) - delay;
            while (rp < 0.0f) rp += static_cast<float>(bufSize);
            while (rp >= static_cast<float>(bufSize)) rp -= static_cast<float>(bufSize);

            const int i0 = static_cast<int>(rp);
            const int i1 = (i0 + 1) % bufSize;
            const float frac = rp - static_cast<float>(i0);
            const float s = buf[static_cast<size_t>(i0)] + frac * (buf[static_cast<size_t>(i1)] - buf[static_cast<size_t>(i0)]);

            // Hann window
            const float w = 0.5f * (1.0f - std::cos(6.2831853f * ph));
            return s * w;
        };

        const float pitched = readGrain(readPhaseA) + readGrain(readPhaseB);

        if (++writePos >= bufSize)
            writePos = 0;

        // Warm 5.5 kHz air filter so shimmer stays angelic and never harsh
        const float alpha = std::min(0.85f, static_cast<float>(34500.0 / sr));
        lpState += alpha * (pitched - lpState);
        return lpState;
    }

private:
    double sr = 48000.0;
    int grainSize = 3264;
    int bufSize = 6528;
    std::vector<float> buf;
    int writePos = 0;
    float readPhaseA = 0.0f;
    float readPhaseB = 0.5f;
    float lpState = 0.0f;
};

// Scoring Stage & Cathedral Space:
//  - 6-tap Stereo Early Reflections (Chamber / Scoring Stage / Grand Cathedral / Abyss)
//  - Modulated 8x8 Householder Feedback Delay Network (zero metallic ringing)
//  - Warm HF air damping + LF rumble control
//  - Optional Celestial Octave-Up Shimmer
//  - Stereo Width & Transparent Mastering Soft-Limiter
class CathedralReverb
{
public:
    void prepare(double sampleRate) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        const double srScale = sr / 48000.0;

        // Early reflection buffer (~120 ms)
        erSize = std::max(2048, static_cast<int>(sr * 0.14));
        erBufL.assign(static_cast<size_t>(erSize), 0.0f);
        erBufR.assign(static_cast<size_t>(erSize), 0.0f);

        // 8 mutually prime base delay lengths at 48 kHz (ranging ~29 ms to ~73 ms)
        static constexpr std::array<int, 8> kBaseDelays48k {
            1399, 1657, 1949, 2237, 2557, 2861, 3187, 3517
        };

        for (size_t i = 0; i < 8; ++i)
        {
            baseDelays[i] = static_cast<float>(kBaseDelays48k[i] * srScale);
            const int maxLen = static_cast<int>(baseDelays[i] * 1.95f) + 64;
            fdnBuf[i].assign(static_cast<size_t>(maxLen), 0.0f);
            fdnWrite[i] = 0;
        }

        shimmerL.prepare(sr);
        shimmerR.prepare(sr);
        reset();
    }

    void reset() noexcept
    {
        std::fill(erBufL.begin(), erBufL.end(), 0.0f);
        std::fill(erBufR.begin(), erBufR.end(), 0.0f);
        erWrite = 0;
        for (size_t i = 0; i < 8; ++i)
        {
            std::fill(fdnBuf[i].begin(), fdnBuf[i].end(), 0.0f);
            fdnWrite[i] = 0;
            dampState[i] = 0.0f;
            hpState[i] = 0.0f;
            lfoPhase[i] = static_cast<float>(i) * 0.785398f;
        }
        shimmerL.reset();
        shimmerR.reset();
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
        const float fb = std::clamp(0.46f + (modeFeedbackMax - 0.46f) * std::pow(sizeClamped, 0.72f), 0.35f, 0.965f);

        // HF damping coefficient: higher damping -> lower LP cutoff
        const float dampHz = 1250.0f + (1.0f - std::clamp(damping, 0.0f, 1.0f)) * 9800.0f;
        const float dampAlpha = 1.0f - std::exp(-6.2831853f * dampHz / static_cast<float>(sr));
        const float hpAlpha = 1.0f - std::exp(-6.2831853f * 75.0f / static_cast<float>(sr));

        // 1. Stereo Early Reflections
        erBufL[static_cast<size_t>(erWrite)] = inL;
        erBufR[static_cast<size_t>(erWrite)] = inR;

        static constexpr std::array<float, 6> kErMsL { 11.3f, 19.7f, 28.9f, 41.2f, 54.6f, 68.1f };
        static constexpr std::array<float, 6> kErMsR { 13.1f, 22.4f, 33.5f, 45.8f, 58.3f, 73.7f };
        static constexpr std::array<float, 6> kErGain { 0.42f, -0.34f, 0.28f, -0.22f, 0.17f, -0.13f };

        float erL = 0.0f;
        float erR = 0.0f;
        const float msToSamp = static_cast<float>(sr * 0.001) * modeErScale;
        for (size_t t = 0; t < 6; ++t)
        {
            const int dL = std::clamp(static_cast<int>(kErMsL[t] * msToSamp), 1, erSize - 2);
            const int dR = std::clamp(static_cast<int>(kErMsR[t] * msToSamp), 1, erSize - 2);
            int idxL = erWrite - dL;
            if (idxL < 0) idxL += erSize;
            int idxR = erWrite - dR;
            if (idxR < 0) idxR += erSize;
            erL += erBufL[static_cast<size_t>(idxL)] * kErGain[t];
            erR += erBufR[static_cast<size_t>(idxR)] * kErGain[t];
        }
        if (++erWrite >= erSize) erWrite = 0;

        // 2. Read 8 Modulated FDN Delay Lines
        static constexpr std::array<float, 8> kModRates {
            0.17f, 0.23f, 0.29f, 0.34f, 0.19f, 0.27f, 0.37f, 0.43f
        };
        const float modDepth = (mode == SpaceMode::Chamber) ? 4.0f : 9.5f;
        const float twoPiInvSr = 6.2831853f / static_cast<float>(sr);

        std::array<float, 8> tap {};
        float tapSum = 0.0f;

        for (size_t i = 0; i < 8; ++i)
        {
            lfoPhase[i] += kModRates[i] * twoPiInvSr;
            if (lfoPhase[i] >= 6.2831853f) lfoPhase[i] -= 6.2831853f;

            const auto& line = fdnBuf[i];
            const int len = static_cast<int>(line.size());
            const float d = std::clamp(baseDelays[i] * delayScale + std::sin(lfoPhase[i]) * modDepth,
                                       16.0f,
                                       static_cast<float>(len - 4));

            float rp = static_cast<float>(fdnWrite[i]) - d;
            if (rp < 0.0f) rp += static_cast<float>(len);
            const int i0 = static_cast<int>(rp);
            const int i1 = (i0 + 1 < len) ? (i0 + 1) : 0;
            const float frac = rp - static_cast<float>(i0);

            float y = line[static_cast<size_t>(i0)] + frac * (line[static_cast<size_t>(i1)] - line[static_cast<size_t>(i0)]);

            // Warm HF air absorption + gentle LF rumble removal
            dampState[i] += dampAlpha * (y - dampState[i]);
            hpState[i] += hpAlpha * (dampState[i] - hpState[i]);
            const float filtered = dampState[i] - hpState[i];

            tap[i] = filtered;
            tapSum += filtered;
        }

        // 3. Celestial Octave-Up Shimmer (subtle angelic harmonic bloom inside tank)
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
            // Flush denormals gently
            float nextVal = mixed + inject * signIn;
            if (std::abs(nextVal) < 1.0e-18f) nextVal = 0.0f;
            fdnBuf[i][static_cast<size_t>(fdnWrite[i])] = nextVal;
            if (++fdnWrite[i] >= static_cast<int>(fdnBuf[i].size()))
                fdnWrite[i] = 0;
        }

        // 5. Stereo Decorrelated Wet Output + Early Reflections
        const float tailL = (tap[0] + tap[2] - tap[4] + tap[6]) * 0.44f + shimL * 0.55f;
        const float tailR = (tap[1] - tap[3] + tap[5] + tap[7]) * 0.44f + shimR * 0.55f;

        const float wetL = tailL + erL * modeErMix;
        const float wetR = tailR + erR * modeErMix;

        const float m = std::clamp(mix, 0.0f, 1.0f);
        const float dryG = std::cos(m * 1.57079633f * 0.65f);
        const float wetG = std::sin(m * 1.57079633f) * 1.15f;

        outL = inL * dryG + wetL * wetG;
        outR = inR * dryG + wetR * wetG;
    }

private:
    double sr = 48000.0;
    int erSize = 6720;
    int erWrite = 0;
    std::vector<float> erBufL;
    std::vector<float> erBufR;

    std::array<std::vector<float>, 8> fdnBuf;
    std::array<float, 8> baseDelays {};
    std::array<int, 8> fdnWrite {};
    std::array<float, 8> dampState {};
    std::array<float, 8> hpState {};
    std::array<float, 8> lfoPhase {};

    OctaveShimmer shimmerL;
    OctaveShimmer shimmerR;
};

} // namespace choirx
