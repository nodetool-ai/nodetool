#pragma once

#include "DspMath.h"
#include <array>
#include <cmath>

namespace worldx::dsp
{

enum class SpaceType : int
{
    Chamber = 0,
    Temple,
    Canyon,
    Count
};

// Lush 8-channel Feedback Delay Network (FDN) Reverb + Stereo Ping-Pong Echo
// Designed for film scoring acoustics: intimate wooden chamber, resonant stone temple, vast desert canyon.
class WorldSpaceProcessor
{
public:
    void prepare(float sr)
    {
        sampleRate = std::max(8000.0f, sr);
        const float scale = sampleRate / 48000.0f;

        // 8 mutually prime delay lengths (~25ms to 89ms at 48kHz, scaled for space size)
        const std::array<int, 8> baseLens = {1217, 1523, 1871, 2243, 2677, 3137, 3691, 4273};
        for (int i = 0; i < 8; ++i)
        {
            baseDelays[i] = static_cast<float>(baseLens[i]) * scale;
            fdnLines[i].prepare(static_cast<int>(baseDelays[i] * 2.2f) + 64);
            dampLp[i].setCutoff(5500.0f, sampleRate);
            dc[i].setSampleRate(sampleRate);
            lfoPhase[i] = static_cast<float>(i) * 0.125f;
        }

        // Stereo ping-pong echo up to 1.2s
        const int maxEcho = static_cast<int>(sampleRate * 1.25f) + 64;
        echoL.prepare(maxEcho);
        echoR.prepare(maxEcho);
        echoLpL.setCutoff(3600.0f, sampleRate);
        echoLpR.setCutoff(3600.0f, sampleRate);
        echoDcL.setSampleRate(sampleRate);
        echoDcR.setSampleRate(sampleRate);

        inHpL.setHighpass(90.0f, 0.707f, sampleRate);
        inHpR.setHighpass(90.0f, 0.707f, sampleRate);

        // SR-invariant FDN modulation depth (~0.08 ms = 3.84 samples @ 48k) and echo time smoother
        fdnModDepthSamples = 0.00008f * sampleRate;
        echoMinSamplesL = std::max(8.0f, 0.0085f * sampleRate);
        echoMinSamplesR = std::max(8.0f, 0.0063f * sampleRate);
        echoTimeSmoothCoeff = 1.0f - std::exp(-1.0f / (0.015f * sampleRate));

        reset();
    }

    void reset() noexcept
    {
        for (int i = 0; i < 8; ++i)
        {
            fdnLines[i].clear();
            dampLp[i].reset();
            dc[i].reset();
            lfoPhase[i] = static_cast<float>(i) * 0.125f;
        }
        echoL.clear();
        echoR.clear();
        echoLpL.reset();
        echoLpR.reset();
        echoDcL.reset();
        echoDcR.reset();
        inHpL.reset();
        inHpR.reset();
        lastSpaceType = SpaceType::Count;
        echoTimeSeeded = false;
        smoothedEchoSamplesL = 0.42f * sampleRate;
    }

    void process(float& ioL, float& ioR,
                 float reverbMix,
                 float reverbDecay,
                 SpaceType spaceType,
                 float echoMix,
                 float echoTimeSec,
                 float echoFeedback) noexcept
    {
        const float dryL = ioL;
        const float dryR = ioR;

        // 1. Stereo Ping-Pong Echo (Cubic Hermite + SR-invariant min samples & time smoothing)
        float echoOutL = 0.0f;
        float echoOutR = 0.0f;
        if (echoMix > 0.001f || echoFeedback > 0.01f)
        {
            const float targetSamplesL = clampf(echoTimeSec * sampleRate, echoMinSamplesL, sampleRate * 1.15f);
            if (!echoTimeSeeded)
            {
                smoothedEchoSamplesL = targetSamplesL;
                echoTimeSeeded = true;
            }
            else
            {
                smoothedEchoSamplesL += (targetSamplesL - smoothedEchoSamplesL) * echoTimeSmoothCoeff;
            }
            const float dSamplesL = clampf(smoothedEchoSamplesL, echoMinSamplesL, sampleRate * 1.15f);
            const float dSamplesR = clampf(dSamplesL * 0.75f, echoMinSamplesR, sampleRate * 1.15f);

            const float tapL = echoL.read(dSamplesL);
            const float tapR = echoR.read(dSamplesR);

            const float fb = clampf(echoFeedback, 0.0f, 0.78f);
            const float nextL = echoDcL.process(echoLpL.process(dryL * 0.65f + dryR * 0.25f + tapR * fb));
            const float nextR = echoDcR.process(echoLpR.process(dryR * 0.35f + tapL * fb));

            echoL.push(softClip(nextL));
            echoR.push(softClip(nextR));

            echoOutL = tapL * echoMix;
            echoOutR = tapR * echoMix;
        }

        const float toRevL = dryL + echoOutL * 0.55f;
        const float toRevR = dryR + echoOutR * 0.55f;

        // 2. 8-channel Hadamard FDN Reverb (Cubic Hermite + hoisted dampLp cutoffs!)
        float revL = 0.0f;
        float revR = 0.0f;

        if (reverbMix > 0.0005f)
        {
            float sizeMult = 1.0f;
            float dampHz = 5200.0f;
            float baseFb = 0.68f;
            switch (spaceType)
            {
                case SpaceType::Chamber:
                    sizeMult = 0.62f;
                    dampHz = 6200.0f;
                    baseFb = 0.62f;
                    break;
                case SpaceType::Temple:
                    sizeMult = 1.05f;
                    dampHz = 4400.0f;
                    baseFb = 0.76f;
                    break;
                case SpaceType::Canyon:
                default:
                    sizeMult = 1.65f;
                    dampHz = 3400.0f;
                    baseFb = 0.82f;
                    break;
            }

            // Hoist 8x std::exp dampLp.setCutoff() out of the per-sample hot loop!
            if (spaceType != lastSpaceType)
            {
                lastSpaceType = spaceType;
                for (int i = 0; i < 8; ++i)
                    dampLp[static_cast<size_t>(i)].setCutoff(dampHz - 220.0f * static_cast<float>(i), sampleRate);
            }

            const float fbGain = clampf(baseFb + reverbDecay * 0.165f, 0.35f, 0.945f);
            const float filtInL = inHpL.process(toRevL);
            const float filtInR = inHpR.process(toRevR);

            std::array<float, 8> x{};
            for (int i = 0; i < 8; ++i)
            {
                lfoPhase[static_cast<size_t>(i)] += (0.21f + 0.037f * static_cast<float>(i)) / sampleRate;
                if (lfoPhase[static_cast<size_t>(i)] >= 1.0f) lfoPhase[static_cast<size_t>(i)] -= 1.0f;
                const float mod = std::sin(lfoPhase[static_cast<size_t>(i)] * kTwoPi) * fdnModDepthSamples;
                x[static_cast<size_t>(i)] = fdnLines[static_cast<size_t>(i)].read(baseDelays[static_cast<size_t>(i)] * sizeMult + mod);
            }

            // Fast normalized 8x8 Walsh-Hadamard transform (orthogonal energy-preserving mixing)
            for (int i = 0; i < 8; i += 2)
            {
                const float a = x[static_cast<size_t>(i)], b = x[static_cast<size_t>(i) + 1];
                x[static_cast<size_t>(i)] = a + b;
                x[static_cast<size_t>(i) + 1] = a - b;
            }
            for (int i = 0; i < 8; i += 4)
            {
                for (int j = 0; j < 2; ++j)
                {
                    const float a = x[static_cast<size_t>(i) + static_cast<size_t>(j)], b = x[static_cast<size_t>(i) + static_cast<size_t>(j) + 2];
                    x[static_cast<size_t>(i) + static_cast<size_t>(j)] = a + b;
                    x[static_cast<size_t>(i) + static_cast<size_t>(j) + 2] = a - b;
                }
            }
            for (int j = 0; j < 4; ++j)
            {
                const float a = x[static_cast<size_t>(j)], b = x[static_cast<size_t>(j) + 4];
                x[static_cast<size_t>(j)] = (a + b) * 0.35355339f;
                x[static_cast<size_t>(j) + 4] = (a - b) * 0.35355339f;
            }

            for (int i = 0; i < 8; ++i)
            {
                const float inSig = ((i & 1) == 0 ? filtInL : filtInR) * 0.32f;
                const float next = dc[static_cast<size_t>(i)].process(dampLp[static_cast<size_t>(i)].process(x[static_cast<size_t>(i)] * fbGain + inSig));
                fdnLines[static_cast<size_t>(i)].push(flushDenormal(next));
            }

            // Decorrelated stereo tap out
            revL = (x[0] + x[2] - x[4] + x[6]) * 0.36f;
            revR = (x[1] - x[3] + x[5] + x[7]) * 0.36f;
        }

        const float wet = clampf(reverbMix, 0.0f, 1.0f);
        const float dryGain = 1.0f - 0.35f * wet;
        ioL = dryL * dryGain + echoOutL + revL * wet;
        ioR = dryR * dryGain + echoOutR + revR * wet;
    }

private:
    float sampleRate = 48000.0f;
    std::array<DelayLine, 8> fdnLines;
    std::array<float, 8> baseDelays{};
    std::array<OnePole, 8> dampLp;
    std::array<DcBlocker, 8> dc;
    std::array<float, 8> lfoPhase{};

    DelayLine echoL, echoR;
    OnePole echoLpL, echoLpR;
    DcBlocker echoDcL, echoDcR;
    Biquad inHpL, inHpR;
    SpaceType lastSpaceType = SpaceType::Count;
    float fdnModDepthSamples = 3.84f;
    float echoMinSamplesL = 408.0f;
    float echoMinSamplesR = 302.0f;
    float echoTimeSmoothCoeff = 0.0014f;
    float smoothedEchoSamplesL = 20160.0f;
    bool echoTimeSeeded = false;
};

} // namespace worldx::dsp
