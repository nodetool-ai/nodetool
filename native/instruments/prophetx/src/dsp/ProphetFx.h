#pragma once

#include "DspUtils.h"
#include <array>
#include <cmath>
#include <vector>

namespace prophetx::dsp
{

// Companion Vintage Studio Effects Strip for PROPHET-X 5:
//   1. Stereo BBD Ensemble / Chorus (warm bucket-brigade modulation)
//   2. Analog Tape Delay (stereo ping-pong with tape low-pass & subtle flutter)
//   3. Vintage Plate Reverb (4-channel Hadamard FDN with warm HF damping)
//
// Each stage is cleanly bypassable so the raw dry Prophet-5 signal remains 100% pure.
class ProphetFx
{
public:
    struct Settings
    {
        bool chorusOn = false;
        float chorusMix = 0.35f;

        bool delayOn = false;
        float delayTime = 0.38f;
        float delayFeedback = 0.35f;
        float delayMix = 0.25f;

        bool reverbOn = false;
        float reverbSize = 0.55f;
        float reverbMix = 0.24f;
    };

    void prepare(double sampleRate) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        invSr = 1.0 / sr;

        // Chorus buffer (~40 ms max)
        chorusLen = static_cast<int>(sr * 0.045) + 16;
        chorusBufL.assign(static_cast<size_t>(chorusLen), 0.0f);
        chorusBufR.assign(static_cast<size_t>(chorusLen), 0.0f);
        chorusWrite = 0;
        chorusPhase = 0.0;
        chorusLpL = chorusLpR = 0.0f;

        // Tape Delay buffer (~1.25 s max)
        delayLen = static_cast<int>(sr * 1.25) + 16;
        delayBufL.assign(static_cast<size_t>(delayLen), 0.0f);
        delayBufR.assign(static_cast<size_t>(delayLen), 0.0f);
        delayWrite = 0;
        delayLpL = delayLpR = 0.0f;
        delayTimeSmoothed.prepare(sr, 40.0);
        delayTimeSmoothed.reset(0.35f);
        tapeFlutterPhase = 0.0;

        // Vintage Plate Reverb (4-line Hadamard FDN + input diffusion allpasses)
        // Prime-ish delay lengths scaled from 48 kHz
        constexpr std::array<int, 4> kBaseFdn = { 1429, 1789, 2111, 2539 };
        constexpr std::array<int, 2> kBaseAp  = { 241, 389 };
        const double scale = sr / 48000.0;
        for (size_t i = 0; i < 4; ++i)
        {
            const int len = std::max(32, static_cast<int>(std::round(kBaseFdn[i] * scale)));
            fdnBuf[i].assign(static_cast<size_t>(len), 0.0f);
            fdnIdx[i] = 0;
            fdnLp[i] = 0.0f;
        }
        for (size_t i = 0; i < 2; ++i)
        {
            const int len = std::max(16, static_cast<int>(std::round(kBaseAp[i] * scale)));
            apBufL[i].assign(static_cast<size_t>(len), 0.0f);
            apBufR[i].assign(static_cast<size_t>(len), 0.0f);
            apIdxL[i] = apIdxR[i] = 0;
        }
    }

    void reset() noexcept
    {
        std::fill(chorusBufL.begin(), chorusBufL.end(), 0.0f);
        std::fill(chorusBufR.begin(), chorusBufR.end(), 0.0f);
        chorusLpL = chorusLpR = 0.0f;

        std::fill(delayBufL.begin(), delayBufL.end(), 0.0f);
        std::fill(delayBufR.begin(), delayBufR.end(), 0.0f);
        delayLpL = delayLpR = 0.0f;

        for (size_t i = 0; i < 4; ++i)
        {
            std::fill(fdnBuf[i].begin(), fdnBuf[i].end(), 0.0f);
            fdnLp[i] = 0.0f;
        }
        for (size_t i = 0; i < 2; ++i)
        {
            std::fill(apBufL[i].begin(), apBufL[i].end(), 0.0f);
            std::fill(apBufR[i].begin(), apBufR[i].end(), 0.0f);
        }
    }

    void processStereo(float& left, float& right, const Settings& s) noexcept
    {
        if (s.chorusOn && s.chorusMix > 0.001f)
            processChorus(left, right, clampf(s.chorusMix, 0.0f, 1.0f));

        if (s.delayOn && s.delayMix > 0.001f)
            processDelay(left, right, s.delayTime, s.delayFeedback, clampf(s.delayMix, 0.0f, 1.0f));

        if (s.reverbOn && s.reverbMix > 0.001f)
            processReverb(left, right, s.reverbSize, clampf(s.reverbMix, 0.0f, 1.0f));
    }

private:
    static float readFrac(const std::vector<float>& buf, int writePos, float delaySamples) noexcept
    {
        const int len = static_cast<int>(buf.size());
        float rPos = static_cast<float>(writePos) - delaySamples;
        while (rPos < 0.0f) rPos += static_cast<float>(len);
        while (rPos >= static_cast<float>(len)) rPos -= static_cast<float>(len);

        const int i0 = static_cast<int>(rPos);
        const int i1 = (i0 + 1 < len) ? (i0 + 1) : 0;
        const float frac = rPos - static_cast<float>(i0);
        return buf[static_cast<size_t>(i0)] + frac * (buf[static_cast<size_t>(i1)] - buf[static_cast<size_t>(i0)]);
    }

    void processChorus(float& left, float& right, float mix) noexcept
    {
        if (chorusLen <= 0) return;

        // Warm BBD input rolloff (~10 kHz)
        chorusLpL += 0.55f * (left - chorusLpL);
        chorusLpR += 0.55f * (right - chorusLpR);
        chorusBufL[static_cast<size_t>(chorusWrite)] = flushDenormal(chorusLpL);
        chorusBufR[static_cast<size_t>(chorusWrite)] = flushDenormal(chorusLpR);

        // Dual quadrature LFO (~0.48 Hz + subtle secondary 0.77 Hz shimmer)
        chorusPhase += 0.48 * invSr;
        if (chorusPhase >= 1.0) chorusPhase -= 1.0;

        const float lfoL = static_cast<float>(std::sin(kTwoPi * chorusPhase));
        const float lfoR = static_cast<float>(std::cos(kTwoPi * chorusPhase));

        const float centerMs = 7.2f;
        const float depthMs  = 3.4f;
        const float dL = (centerMs + depthMs * lfoL) * 0.001f * static_cast<float>(sr);
        const float dR = (centerMs + depthMs * lfoR) * 0.001f * static_cast<float>(sr);

        const float wetL = readFrac(chorusBufL, chorusWrite, dL);
        const float wetR = readFrac(chorusBufR, chorusWrite, dR);

        chorusWrite = (chorusWrite + 1) % chorusLen;

        // Classic stereo cross-blended ensemble spread
        const float outL = left  * (1.0f - 0.35f * mix) + (wetL * 0.78f + wetR * 0.22f) * mix;
        const float outR = right * (1.0f - 0.35f * mix) + (wetR * 0.78f + wetL * 0.22f) * mix;
        left = outL;
        right = outR;
    }

    void processDelay(float& left, float& right, float timeNorm, float fbNorm, float mix) noexcept
    {
        if (delayLen <= 0) return;

        // 70 ms .. 900 ms
        const float targetSec = 0.07f + clampf(timeNorm, 0.0f, 1.0f) * 0.83f;
        const float sec = delayTimeSmoothed.process(targetSec);

        // Subtle analog tape flutter
        tapeFlutterPhase += 1.35 * invSr;
        if (tapeFlutterPhase >= 1.0) tapeFlutterPhase -= 1.0;
        const float flutter = static_cast<float>(std::sin(kTwoPi * tapeFlutterPhase)) * 0.00045f;

        const float dSamplesL = clampf((sec + flutter) * static_cast<float>(sr), 32.0f, static_cast<float>(delayLen - 4));
        // Slight stereo ping-pong offset (0.75x right tap creates rich vintage stereo echo)
        const float dSamplesR = clampf((sec * 0.75f - flutter) * static_cast<float>(sr), 32.0f, static_cast<float>(delayLen - 4));

        const float tapL = readFrac(delayBufL, delayWrite, dSamplesL);
        const float tapR = readFrac(delayBufR, delayWrite, dSamplesR);

        // Tape head damping (~3.8 kHz lowpass) + soft magnetic saturation
        delayLpL += 0.32f * (tapL - delayLpL);
        delayLpR += 0.32f * (tapR - delayLpR);

        const float fb = clampf(fbNorm, 0.0f, 0.88f) * 0.86f;
        const float writeL = fastTanh(left  + delayLpR * fb);
        const float writeR = fastTanh(right + delayLpL * fb);

        delayBufL[static_cast<size_t>(delayWrite)] = flushDenormal(writeL);
        delayBufR[static_cast<size_t>(delayWrite)] = flushDenormal(writeR);
        delayWrite = (delayWrite + 1) % delayLen;

        left  = left  + tapL * mix;
        right = right + tapR * mix;
    }

    static float processAllpass(std::vector<float>& buf, int& idx, float in, float g) noexcept
    {
        const float d = buf[static_cast<size_t>(idx)];
        const float v = in + g * d;
        buf[static_cast<size_t>(idx)] = flushDenormal(v);
        idx = (idx + 1) % static_cast<int>(buf.size());
        return d - g * v;
    }

    void processReverb(float& left, float& right, float sizeNorm, float mix) noexcept
    {
        // Input diffusion
        float diffL = processAllpass(apBufL[0], apIdxL[0], left * 0.55f, 0.52f);
        diffL = processAllpass(apBufL[1], apIdxL[1], diffL, 0.48f);

        float diffR = processAllpass(apBufR[0], apIdxR[0], right * 0.55f, 0.52f);
        diffR = processAllpass(apBufR[1], apIdxR[1], diffR, 0.48f);

        // Read 4 FDN delay lines
        std::array<float, 4> d{};
        for (size_t i = 0; i < 4; ++i)
            d[i] = fdnBuf[i][static_cast<size_t>(fdnIdx[i])];

        // Orthogonal 4x4 Hadamard feedback matrix (energy-preserving)
        const float m0 = 0.5f * ( d[0] + d[1] + d[2] + d[3]);
        const float m1 = 0.5f * ( d[0] - d[1] + d[2] - d[3]);
        const float m2 = 0.5f * ( d[0] + d[1] - d[2] - d[3]);
        const float m3 = 0.5f * ( d[0] - d[1] - d[2] + d[3]);

        const float decay = 0.45f + clampf(sizeNorm, 0.0f, 1.0f) * 0.47f; // 0.45 .. 0.92
        const float damp  = 0.36f; // warm vintage plate rolloff

        const std::array<float, 4> mixed = { m0, m1, m2, m3 };
        const std::array<float, 4> inTap = { diffL, diffR, diffL * 0.7f - diffR * 0.3f, diffR * 0.7f - diffL * 0.3f };

        for (size_t i = 0; i < 4; ++i)
        {
            fdnLp[i] += damp * (mixed[i] - fdnLp[i]);
            fdnBuf[i][static_cast<size_t>(fdnIdx[i])] = flushDenormal(inTap[i] + fdnLp[i] * decay);
            fdnIdx[i] = (fdnIdx[i] + 1) % static_cast<int>(fdnBuf[i].size());
        }

        const float wetL = 0.55f * (d[0] + d[2] - 0.4f * d[1]);
        const float wetR = 0.55f * (d[1] + d[3] - 0.4f * d[2]);

        left  = left  * (1.0f - 0.25f * mix) + wetL * mix;
        right = right * (1.0f - 0.25f * mix) + wetR * mix;
    }

    double sr = 48000.0;
    double invSr = 1.0 / 48000.0;

    // Chorus state
    int chorusLen = 0;
    std::vector<float> chorusBufL, chorusBufR;
    int chorusWrite = 0;
    double chorusPhase = 0.0;
    float chorusLpL = 0.0f, chorusLpR = 0.0f;

    // Delay state
    int delayLen = 0;
    std::vector<float> delayBufL, delayBufR;
    int delayWrite = 0;
    float delayLpL = 0.0f, delayLpR = 0.0f;
    OnePoleSmoother delayTimeSmoothed;
    double tapeFlutterPhase = 0.0;

    // Plate Reverb state
    std::array<std::vector<float>, 4> fdnBuf;
    std::array<int, 4> fdnIdx{};
    std::array<float, 4> fdnLp{};
    std::array<std::vector<float>, 2> apBufL, apBufR;
    std::array<int, 2> apIdxL{}, apIdxR{};
};

} // namespace prophetx::dsp
