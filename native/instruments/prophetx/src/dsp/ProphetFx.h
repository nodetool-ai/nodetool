#pragma once

#include "DspUtils.h"
#include <array>
#include <cmath>
#include <cstddef>
#include <vector>

namespace prophetx::dsp
{

// Companion Vintage Studio Effects Strip for PROPHET-X 5:
//   1. Stereo BBD Ensemble / Chorus (power-of-two bitmask + Cubic Hermite + SR-invariant LP)
//   2. Analog Tape Delay (power-of-two bitmask + Cubic Hermite + SR-invariant tape LP + flutter)
//   3. Vintage Plate Reverb (4-channel Hadamard FDN with SR-invariant HF damping)
//
// Each stage uses smoothed mix/bypass crossfading so enabling/disabling is click-free.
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

        // SR-invariant 1-pole lowpass filter coefficients (1 - exp(-2*pi*fc/sr))
        chorusLpCoeff = static_cast<float>(1.0 - std::exp(-kTwoPi * std::min(10000.0, 0.42 * sr) * invSr));
        delayLpCoeff  = static_cast<float>(1.0 - std::exp(-kTwoPi * std::min(3800.0,  0.40 * sr) * invSr));
        fdnDampCoeff  = static_cast<float>(1.0 - std::exp(-kTwoPi * std::min(3600.0,  0.40 * sr) * invSr));

        // Power-of-two Chorus buffer (~45 ms max)
        const size_t minChorus = static_cast<size_t>(std::ceil(sr * 0.045)) + 16;
        size_t chorusPow2 = 64;
        while (chorusPow2 < minChorus) chorusPow2 <<= 1;
        chorusMask = chorusPow2 - 1;
        chorusBufL.assign(chorusPow2, 0.0f);
        chorusBufR.assign(chorusPow2, 0.0f);

        // Power-of-two Tape Delay buffer (~1.25 s max)
        const size_t minDelay = static_cast<size_t>(std::ceil(sr * 1.25)) + 16;
        size_t delayPow2 = 256;
        while (delayPow2 < minDelay) delayPow2 <<= 1;
        delayMask = delayPow2 - 1;
        delayBufL.assign(delayPow2, 0.0f);
        delayBufR.assign(delayPow2, 0.0f);

        delayTimeSmoothed.prepare(sr, 40.0);
        chorusMixSmooth.prepare(sr, 15.0);
        delayMixSmooth.prepare(sr, 15.0);
        reverbMixSmooth.prepare(sr, 15.0);

        // Vintage Plate Reverb (4-line Hadamard FDN + input diffusion allpasses)
        constexpr std::array<int, 4> kBaseFdn = { 1429, 1789, 2111, 2539 };
        constexpr std::array<int, 2> kBaseAp  = { 241, 389 };
        const double scale = sr / 48000.0;
        for (size_t i = 0; i < 4; ++i)
        {
            const int len = std::max(32, static_cast<int>(std::round(kBaseFdn[i] * scale)));
            fdnBuf[i].assign(static_cast<size_t>(len), 0.0f);
        }
        for (size_t i = 0; i < 2; ++i)
        {
            const int len = std::max(16, static_cast<int>(std::round(kBaseAp[i] * scale)));
            apBufL[i].assign(static_cast<size_t>(len), 0.0f);
            apBufR[i].assign(static_cast<size_t>(len), 0.0f);
        }

        reset();
    }

    void reset(const Settings* initialSettings = nullptr) noexcept
    {
        std::fill(chorusBufL.begin(), chorusBufL.end(), 0.0f);
        std::fill(chorusBufR.begin(), chorusBufR.end(), 0.0f);
        chorusWrite = 0;
        chorusPhase = 0.0;
        chorusLpL = chorusLpR = 0.0f;

        std::fill(delayBufL.begin(), delayBufL.end(), 0.0f);
        std::fill(delayBufR.begin(), delayBufR.end(), 0.0f);
        delayWrite = 0;
        delayLpL = delayLpR = 0.0f;
        tapeFlutterPhase = 0.0;

        for (size_t i = 0; i < 4; ++i)
        {
            std::fill(fdnBuf[i].begin(), fdnBuf[i].end(), 0.0f);
            fdnIdx[i] = 0;
            fdnLp[i] = 0.0f;
        }
        for (size_t i = 0; i < 2; ++i)
        {
            std::fill(apBufL[i].begin(), apBufL[i].end(), 0.0f);
            std::fill(apBufR[i].begin(), apBufR[i].end(), 0.0f);
            apIdxL[i] = apIdxR[i] = 0;
        }

        if (initialSettings != nullptr)
        {
            const float targetSec = 0.07f + clampf(initialSettings->delayTime, 0.0f, 1.0f) * 0.83f;
            delayTimeSmoothed.reset(targetSec);
            chorusMixSmooth.reset(initialSettings->chorusOn ? clampf(initialSettings->chorusMix, 0.0f, 1.0f) : 0.0f);
            delayMixSmooth.reset(initialSettings->delayOn ? clampf(initialSettings->delayMix, 0.0f, 1.0f) : 0.0f);
            reverbMixSmooth.reset(initialSettings->reverbOn ? clampf(initialSettings->reverbMix, 0.0f, 1.0f) : 0.0f);
        }
        else
        {
            delayTimeSmoothed.reset(0.35f);
            chorusMixSmooth.reset(0.0f);
            delayMixSmooth.reset(0.0f);
            reverbMixSmooth.reset(0.0f);
        }
    }

    void processStereo(float& left, float& right, const Settings& s) noexcept
    {
        const float targetChorus = s.chorusOn ? clampf(s.chorusMix, 0.0f, 1.0f) : 0.0f;
        const float targetDelay  = s.delayOn  ? clampf(s.delayMix,  0.0f, 1.0f) : 0.0f;
        const float targetReverb = s.reverbOn ? clampf(s.reverbMix, 0.0f, 1.0f) : 0.0f;

        const float smoothChorus = chorusMixSmooth.process(targetChorus);
        const float smoothDelay  = delayMixSmooth.process(targetDelay);
        const float smoothReverb = reverbMixSmooth.process(targetReverb);

        if (smoothChorus > 1.0e-5f)
            processChorus(left, right, smoothChorus);

        if (smoothDelay > 1.0e-5f)
            processDelay(left, right, s.delayTime, s.delayFeedback, smoothDelay);

        if (smoothReverb > 1.0e-5f)
            processReverb(left, right, s.reverbSize, smoothReverb);
    }

private:
    static inline float readHermite(const std::vector<float>& buf,
                                    size_t writePos,
                                    size_t mask,
                                    double delaySamples) noexcept
    {
        const double readPos = static_cast<double>(writePos) - delaySamples;
        const auto idxInt = static_cast<int64_t>(std::floor(readPos));
        const double frac = readPos - static_cast<double>(idxInt);

        const size_t i0 = static_cast<size_t>(idxInt - 1) & mask;
        const size_t i1 = static_cast<size_t>(idxInt) & mask;
        const size_t i2 = static_cast<size_t>(idxInt + 1) & mask;
        const size_t i3 = static_cast<size_t>(idxInt + 2) & mask;

        const double y0 = static_cast<double>(buf[i0]);
        const double y1 = static_cast<double>(buf[i1]);
        const double y2 = static_cast<double>(buf[i2]);
        const double y3 = static_cast<double>(buf[i3]);

        const double c0 = y1;
        const double c1 = 0.5 * (y2 - y0);
        const double c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
        const double c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);

        return static_cast<float>(((c3 * frac + c2) * frac + c1) * frac + c0);
    }

    void processChorus(float& left, float& right, float mix) noexcept
    {
        if (chorusBufL.empty()) return;

        // Warm SR-invariant BBD input rolloff (~10 kHz)
        chorusLpL = flushDenormal(chorusLpL + chorusLpCoeff * (left - chorusLpL));
        chorusLpR = flushDenormal(chorusLpR + chorusLpCoeff * (right - chorusLpR));
        chorusBufL[chorusWrite] = chorusLpL;
        chorusBufR[chorusWrite] = chorusLpR;

        // Dual quadrature LFO (~0.48 Hz)
        chorusPhase += 0.48 * invSr;
        if (chorusPhase >= 1.0) chorusPhase -= 1.0;

        const double lfoL = std::sin(kTwoPi * chorusPhase);
        const double lfoR = std::cos(kTwoPi * chorusPhase);

        const double maxDelay = static_cast<double>(chorusMask - 4);
        const double dL = clampd((7.2 + 3.4 * lfoL) * 0.001 * sr, 2.0, maxDelay);
        const double dR = clampd((7.2 + 3.4 * lfoR) * 0.001 * sr, 2.0, maxDelay);

        const float wetL = readHermite(chorusBufL, chorusWrite, chorusMask, dL);
        const float wetR = readHermite(chorusBufR, chorusWrite, chorusMask, dR);

        chorusWrite = (chorusWrite + 1) & chorusMask;

        // Classic stereo cross-blended ensemble spread
        const float outL = left  * (1.0f - 0.35f * mix) + (wetL * 0.78f + wetR * 0.22f) * mix;
        const float outR = right * (1.0f - 0.35f * mix) + (wetR * 0.78f + wetL * 0.22f) * mix;
        left = outL;
        right = outR;
    }

    void processDelay(float& left, float& right, float timeNorm, float fbNorm, float mix) noexcept
    {
        if (delayBufL.empty()) return;

        // 70 ms .. 900 ms
        const float targetSec = 0.07f + clampf(timeNorm, 0.0f, 1.0f) * 0.83f;
        const double sec = static_cast<double>(delayTimeSmoothed.process(targetSec));

        // Subtle analog tape flutter
        tapeFlutterPhase += 1.35 * invSr;
        if (tapeFlutterPhase >= 1.0) tapeFlutterPhase -= 1.0;
        const double flutter = std::sin(kTwoPi * tapeFlutterPhase) * 0.00045;

        const double maxDelay = static_cast<double>(delayMask - 4);
        const double dSamplesL = clampd((sec + flutter) * sr, 4.0, maxDelay);
        const double dSamplesR = clampd((sec * 0.75 - flutter) * sr, 4.0, maxDelay);

        const float tapL = readHermite(delayBufL, delayWrite, delayMask, dSamplesL);
        const float tapR = readHermite(delayBufR, delayWrite, delayMask, dSamplesR);

        // SR-invariant tape head damping (~3.8 kHz lowpass) + soft magnetic saturation
        delayLpL = flushDenormal(delayLpL + delayLpCoeff * (tapL - delayLpL));
        delayLpR = flushDenormal(delayLpR + delayLpCoeff * (tapR - delayLpR));

        const float fb = clampf(fbNorm, 0.0f, 0.88f) * 0.86f;
        const float writeL = fastTanh(left  + delayLpR * fb);
        const float writeR = fastTanh(right + delayLpL * fb);

        delayBufL[delayWrite] = flushDenormal(writeL);
        delayBufR[delayWrite] = flushDenormal(writeR);
        delayWrite = (delayWrite + 1) & delayMask;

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
        if (fdnBuf[0].empty()) return;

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

        const std::array<float, 4> mixed = { m0, m1, m2, m3 };
        const std::array<float, 4> inTap = { diffL, diffR, diffL * 0.7f - diffR * 0.3f, diffR * 0.7f - diffL * 0.3f };

        for (size_t i = 0; i < 4; ++i)
        {
            fdnLp[i] = flushDenormal(fdnLp[i] + fdnDampCoeff * (mixed[i] - fdnLp[i]));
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

    float chorusLpCoeff = 0.55f;
    float delayLpCoeff = 0.32f;
    float fdnDampCoeff = 0.36f;

    // Chorus state
    std::vector<float> chorusBufL, chorusBufR;
    size_t chorusMask = 0;
    size_t chorusWrite = 0;
    double chorusPhase = 0.0;
    float chorusLpL = 0.0f, chorusLpR = 0.0f;

    // Delay state
    std::vector<float> delayBufL, delayBufR;
    size_t delayMask = 0;
    size_t delayWrite = 0;
    float delayLpL = 0.0f, delayLpR = 0.0f;
    OnePoleSmoother delayTimeSmoothed;
    double tapeFlutterPhase = 0.0;

    // Smoothed FX mix/bypass crossfades
    OnePoleSmoother chorusMixSmooth;
    OnePoleSmoother delayMixSmooth;
    OnePoleSmoother reverbMixSmooth;

    // Plate Reverb state
    std::array<std::vector<float>, 4> fdnBuf;
    std::array<int, 4> fdnIdx{};
    std::array<float, 4> fdnLp{};
    std::array<std::vector<float>, 2> apBufL, apBufR;
    std::array<int, 2> apIdxL{}, apIdxR{};
};

} // namespace prophetx::dsp
