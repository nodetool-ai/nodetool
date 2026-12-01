#pragma once

#include "DspUtils.h"
#include <array>
#include <vector>

namespace drumx {

// True-Stereo Acoustic Drum Room Engine
// Combines a multi-tap studio Early Reflection matrix (simulating drum booth / live wood room walls)
// with an 8-channel Hadamard Feedback Delay Network (FDN) featuring air-absorption damping,
// warm low-cut cleanup, and lush natural stereo spread.
class RoomReverb {
public:
    struct Params {
        float mix = 0.28f;     // Master room return level (0..1)
        float size = 0.45f;    // Room size (0 = tight wood booth, 1 = huge Bonham live hall)
        float damping = 0.45f; // High-frequency wall/air absorption (0 = bright stone, 1 = warm wood)
    };

    void prepare(float sampleRate) {
        sr = std::max(sampleRate, 8000.0f);
        float srScale = sr / 44100.0f;

        // Early reflection buffer (~60ms max)
        erBufferSize = std::max(512, static_cast<int>(0.065f * sr));
        erBufL.assign(erBufferSize, 0.0f);
        erBufR.assign(erBufferSize, 0.0f);

        // 8 mutually prime FDN delay line lengths (scaled from 44.1kHz)
        static constexpr int kBaseDelays[kNumLines] = {
            613, 739, 881, 1031, 1217, 1423, 1657, 1907
        };

        for (int i = 0; i < kNumLines; ++i) {
            maxDelays[i] = std::max(64, static_cast<int>(kBaseDelays[i] * srScale * 2.2f)) + 8;
            fdnBuf[i].assign(maxDelays[i], 0.0f);
            baseDelaySamples[i] = static_cast<float>(kBaseDelays[i]) * srScale;
            writePos[i] = 0;
            dampState[i] = 0.0f;
        }

        erWritePos = 0;
        inputHpL.setParams(SvfFilter::Type::HighPass, 105.0f, 0.707f, sr);
        inputHpR.setParams(SvfFilter::Type::HighPass, 105.0f, 0.707f, sr);
        inputLpL.setParams(SvfFilter::Type::LowPass, 9500.0f, 0.707f, sr);
        inputLpR.setParams(SvfFilter::Type::LowPass, 9500.0f, 0.707f, sr);
        reset();
    }

    void reset() {
        std::fill(erBufL.begin(), erBufL.end(), 0.0f);
        std::fill(erBufR.begin(), erBufR.end(), 0.0f);
        for (int i = 0; i < kNumLines; ++i) {
            std::fill(fdnBuf[i].begin(), fdnBuf[i].end(), 0.0f);
            dampState[i] = 0.0f;
        }
        inputHpL.reset();
        inputHpR.reset();
        inputLpL.reset();
        inputLpR.reset();
    }

    inline void processSample(float sendL, float sendR, const Params& p, float& outL, float& outR) noexcept {
        if (p.mix <= 0.0005f) {
            outL = outR = 0.0f;
            return;
        }

        // Clean mud & harsh fizz before entering room mics
        float inL = inputLpL.process(inputHpL.process(sendL));
        float inR = inputLpR.process(inputHpR.process(sendR));

        // 1. Early Reflections (6 studio room wall taps per channel)
        erBufL[erWritePos] = inL;
        erBufR[erWritePos] = inR;

        static constexpr float kErTapsMsL[6] = { 4.3f, 8.9f, 13.7f, 19.4f, 26.2f, 34.1f };
        static constexpr float kErTapsMsR[6] = { 5.1f, 9.8f, 15.1f, 21.3f, 28.5f, 36.8f };
        static constexpr float kErGains[6]   = { 0.42f, -0.36f, 0.31f, -0.26f, 0.22f, -0.18f };

        float sizeScale = lerpf(0.42f, 1.45f, p.size);
        float erL = 0.0f, erR = 0.0f;
        for (int t = 0; t < 6; ++t) {
            int dL = clampi(static_cast<int>(kErTapsMsL[t] * 0.001f * sr * sizeScale), 1, erBufferSize - 2);
            int dR = clampi(static_cast<int>(kErTapsMsR[t] * 0.001f * sr * sizeScale), 1, erBufferSize - 2);
            int idxL = erWritePos - dL;
            if (idxL < 0) idxL += erBufferSize;
            int idxR = erWritePos - dR;
            if (idxR < 0) idxR += erBufferSize;
            // Cross-feed slightly for realistic stereo room bleed
            erL += (erBufL[idxL] * 0.82f + erBufR[idxR] * 0.18f) * kErGains[t];
            erR += (erBufR[idxR] * 0.82f + erBufL[idxL] * 0.18f) * kErGains[t];
        }
        if (++erWritePos >= erBufferSize) erWritePos = 0;

        // 2. 8-channel Hadamard FDN Late Room Tail
        float fdnInL = inL * 0.55f + erL * 0.45f;
        float fdnInR = inR * 0.55f + erR * 0.45f;

        // RT60 feedback gain controlled smoothly by room size
        float fbGain = lerpf(0.48f, 0.875f, p.size);
        float dampCoeff = lerpf(0.18f, 0.72f, p.damping);
        float oneMinusDamp = 1.0f - dampCoeff;

        float x[kNumLines];
        for (int i = 0; i < kNumLines; ++i) {
            int delaySamp = clampi(static_cast<int>(baseDelaySamples[i] * lerpf(0.55f, 1.85f, p.size)), 8, maxDelays[i] - 2);
            int rPos = writePos[i] - delaySamp;
            if (rPos < 0) rPos += maxDelays[i];
            float y = fdnBuf[i][rPos];
            // One-pole lowpass air absorption damping in feedback path
            dampState[i] = flushDenormal(y * oneMinusDamp + dampState[i] * dampCoeff);
            x[i] = dampState[i];
        }

        // Fast 8x8 Walsh-Hadamard orthogonal mixing matrix (energy-preserving: scale by 1/sqrt(8) = 0.353553)
        // Stage 1
        float a0 = x[0] + x[1], a1 = x[0] - x[1];
        float a2 = x[2] + x[3], a3 = x[2] - x[3];
        float a4 = x[4] + x[5], a5 = x[4] - x[5];
        float a6 = x[6] + x[7], a7 = x[6] - x[7];
        // Stage 2
        float b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
        float b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;
        // Stage 3
        float h[kNumLines] = {
            (b0 + b4) * 0.35355339f, (b1 + b5) * 0.35355339f,
            (b2 + b6) * 0.35355339f, (b3 + b7) * 0.35355339f,
            (b0 - b4) * 0.35355339f, (b1 - b5) * 0.35355339f,
            (b2 - b6) * 0.35355339f, (b3 - b7) * 0.35355339f
        };

        // Inject stereo signal with alternating polarities for maximally diffuse stereo field
        static constexpr float kInSign[kNumLines] = { 1.0f, -1.0f, 1.0f, -1.0f, 1.0f, -1.0f, 1.0f, -1.0f };
        for (int i = 0; i < kNumLines; ++i) {
            float src = (i & 1) ? fdnInR : fdnInL;
            fdnBuf[i][writePos[i]] = flushDenormal(h[i] * fbGain + src * 0.38f * kInSign[i]);
            if (++writePos[i] >= maxDelays[i]) writePos[i] = 0;
        }

        // Stereo overhead room mic output taps
        float lateL = (x[0] - x[2] + x[4] - x[6]) * 0.42f;
        float lateR = (x[1] - x[3] + x[5] - x[7]) * 0.42f;

        outL = (erL * 0.62f + lateL * 0.78f) * p.mix;
        outR = (erR * 0.62f + lateR * 0.78f) * p.mix;
    }

private:
    static inline int clampi(int v, int lo, int hi) noexcept {
        return v < lo ? lo : (v > hi ? hi : v);
    }

    static constexpr int kNumLines = 8;
    float sr = 44100.0f;

    int erBufferSize = 2048;
    int erWritePos = 0;
    std::vector<float> erBufL, erBufR;

    std::array<std::vector<float>, kNumLines> fdnBuf;
    std::array<int, kNumLines> maxDelays{};
    std::array<int, kNumLines> writePos{};
    std::array<float, kNumLines> baseDelaySamples{};
    std::array<float, kNumLines> dampState{};

    SvfFilter inputHpL, inputHpR, inputLpL, inputLpR;
};

} // namespace drumx
