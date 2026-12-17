#pragma once

#include "DspUtils.h"
#include <array>
#include <vector>

namespace drumx {

// True-Stereo Acoustic Drum Room Engine
// Combines a multi-tap studio Early Reflection matrix (simulating drum booth / live wood room walls)
// with an 8-channel Hadamard Feedback Delay Network (FDN) featuring SR-invariant air-absorption damping,
// Cubic Hermite fractional delay interpolation with power-of-two bitmasking, and smooth parameter transitions.
class RoomReverb {
public:
    struct Params {
        float mix = 0.28f;     // Master room return level (0..1)
        float size = 0.45f;    // Room size (0 = tight wood booth, 1 = huge Bonham live hall)
        float damping = 0.45f; // High-frequency wall/air absorption (0 = bright stone, 1 = warm wood)
    };

    void prepare(float sampleRate) {
        sr = std::max(sampleRate, 8000.0f);
        const float srScale = sr / 44100.0f;
        paramSmoothCoeff = std::exp(-1.0f / (0.015f * sr));

        // Early reflection buffer (~65ms max, power-of-two for bitmask wrap)
        const uint32_t erNeeded = static_cast<uint32_t>(std::max(512.0f, 0.065f * sr)) + 16u;
        erBufferSize = nextPowerOfTwo(erNeeded);
        erMask = erBufferSize - 1u;
        erBufL.assign(erBufferSize, 0.0f);
        erBufR.assign(erBufferSize, 0.0f);

        // 8 mutually prime FDN delay line lengths (scaled from 44.1kHz, power-of-two buffers)
        static constexpr int kBaseDelays[kNumLines] = {
            613, 739, 881, 1031, 1217, 1423, 1657, 1907
        };

        for (int i = 0; i < kNumLines; ++i) {
            const uint32_t needed = static_cast<uint32_t>(std::max(64.0f, kBaseDelays[i] * srScale * 2.2f)) + 16u;
            const uint32_t cap = nextPowerOfTwo(needed);
            maxDelays[i] = cap;
            fdnMasks[i] = cap - 1u;
            fdnBuf[i].assign(cap, 0.0f);
            baseDelaySamples[i] = static_cast<float>(kBaseDelays[i]) * srScale;
            writePos[i] = 0u;
            dampState[i] = 0.0f;
        }

        erWritePos = 0u;
        inputHpL.setParams(SvfFilter::Type::HighPass, 105.0f, 0.707f, sr);
        inputHpR.setParams(SvfFilter::Type::HighPass, 105.0f, 0.707f, sr);
        inputLpL.setParams(SvfFilter::Type::LowPass, 9500.0f, 0.707f, sr);
        inputLpR.setParams(SvfFilter::Type::LowPass, 9500.0f, 0.707f, sr);
        reset();
    }

    void reset() {
        std::fill(erBufL.begin(), erBufL.end(), 0.0f);
        std::fill(erBufR.begin(), erBufR.end(), 0.0f);
        erWritePos = 0u;
        for (int i = 0; i < kNumLines; ++i) {
            std::fill(fdnBuf[i].begin(), fdnBuf[i].end(), 0.0f);
            writePos[i] = 0u;
            dampState[i] = 0.0f;
        }
        inputHpL.reset();
        inputHpR.reset();
        inputLpL.reset();
        inputLpR.reset();
        smoothInit = false;
        cachedDamping = -1.0f;
    }

    inline void processSample(float sendL, float sendR, const Params& p, float& outL, float& outR) noexcept {
        if (!smoothInit) {
            smMix = clampf(p.mix, 0.0f, 1.0f);
            smSize = clampf(p.size, 0.0f, 1.0f);
            smDamping = clampf(p.damping, 0.0f, 1.0f);
            smoothInit = true;
        } else {
            const float oneMinus = 1.0f - paramSmoothCoeff;
            smMix     += oneMinus * (clampf(p.mix, 0.0f, 1.0f) - smMix);
            smSize    += oneMinus * (clampf(p.size, 0.0f, 1.0f) - smSize);
            smDamping += oneMinus * (clampf(p.damping, 0.0f, 1.0f) - smDamping);
        }

        if (smMix <= 1.0e-5f && p.mix <= 1.0e-5f) {
            outL = outR = 0.0f;
            return;
        }

        // Update SR-invariant wall/air absorption one-pole LP coefficient when damping changes
        if (std::fabs(smDamping - cachedDamping) > 1.0e-4f) {
            cachedDamping = smDamping;
            // Maps damping 0..1 logarithmically from 12 kHz (bright stone) down to 2.2 kHz (warm wood)
            const float dampHz = 12000.0f * std::exp(smDamping * -1.69644929f);
            const float fc = std::min(dampHz, sr * 0.45f);
            cachedDampCoeff = clampf(std::exp(-kTwoPi * fc / sr), 0.01f, 0.995f);
        }

        // Clean mud & harsh fizz before entering room mics
        float inL = inputLpL.process(inputHpL.process(sendL));
        float inR = inputLpR.process(inputHpR.process(sendR));

        // 1. Early Reflections (6 studio room wall taps per channel, Cubic Hermite + bitmask)
        erBufL[erWritePos] = inL;
        erBufR[erWritePos] = inR;

        static constexpr float kErTapsMsL[6] = { 4.3f, 8.9f, 13.7f, 19.4f, 26.2f, 34.1f };
        static constexpr float kErTapsMsR[6] = { 5.1f, 9.8f, 15.1f, 21.3f, 28.5f, 36.8f };
        static constexpr float kErGains[6]   = { 0.42f, -0.36f, 0.31f, -0.26f, 0.22f, -0.18f };

        const float sizeScale = lerpf(0.42f, 1.45f, smSize);
        const float maxErDelay = static_cast<float>(erBufferSize - 4u);
        float erL = 0.0f, erR = 0.0f;
        for (int t = 0; t < 6; ++t) {
            const float dL = clampf(kErTapsMsL[t] * 0.001f * sr * sizeScale, 2.0f, maxErDelay);
            const float dR = clampf(kErTapsMsR[t] * 0.001f * sr * sizeScale, 2.0f, maxErDelay);
            const float tapL = readHermite(erBufL.data(), erMask, erWritePos, dL);
            const float tapR = readHermite(erBufR.data(), erMask, erWritePos, dR);
            // Cross-feed slightly for realistic stereo room bleed
            erL += (tapL * 0.82f + tapR * 0.18f) * kErGains[t];
            erR += (tapR * 0.82f + tapL * 0.18f) * kErGains[t];
        }
        erWritePos = (erWritePos + 1u) & erMask;

        // 2. 8-channel Hadamard FDN Late Room Tail
        const float fdnInL = inL * 0.55f + erL * 0.45f;
        const float fdnInR = inR * 0.55f + erR * 0.45f;

        // RT60 feedback gain controlled smoothly by room size
        const float fbGain = lerpf(0.48f, 0.875f, smSize);
        const float dampCoeff = cachedDampCoeff;
        const float oneMinusDamp = 1.0f - dampCoeff;
        const float fdnSizeScale = lerpf(0.55f, 1.85f, smSize);

        float x[kNumLines];
        for (int i = 0; i < kNumLines; ++i) {
            const float maxD = static_cast<float>(maxDelays[i] - 4u);
            const float delaySamp = clampf(baseDelaySamples[i] * fdnSizeScale, 4.0f, maxD);
            const float y = readHermite(fdnBuf[i].data(), fdnMasks[i], writePos[i], delaySamp);
            // SR-invariant one-pole lowpass air absorption damping in feedback path
            dampState[i] = flushDenormal(y * oneMinusDamp + dampState[i] * dampCoeff);
            x[i] = dampState[i];
        }

        // Fast 8x8 Walsh-Hadamard orthogonal mixing matrix (energy-preserving: scale by 1/sqrt(8) = 0.353553)
        float a0 = x[0] + x[1], a1 = x[0] - x[1];
        float a2 = x[2] + x[3], a3 = x[2] - x[3];
        float a4 = x[4] + x[5], a5 = x[4] - x[5];
        float a6 = x[6] + x[7], a7 = x[6] - x[7];

        float b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
        float b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;

        float h[kNumLines] = {
            (b0 + b4) * 0.35355339f, (b1 + b5) * 0.35355339f,
            (b2 + b6) * 0.35355339f, (b3 + b7) * 0.35355339f,
            (b0 - b4) * 0.35355339f, (b1 - b5) * 0.35355339f,
            (b2 - b6) * 0.35355339f, (b3 - b7) * 0.35355339f
        };

        // Inject stereo signal with alternating polarities for maximally diffuse stereo field
        static constexpr float kInSign[kNumLines] = { 1.0f, -1.0f, 1.0f, -1.0f, 1.0f, -1.0f, 1.0f, -1.0f };
        for (int i = 0; i < kNumLines; ++i) {
            const float src = (i % 2 != 0) ? fdnInR : fdnInL;
            fdnBuf[i][writePos[i]] = flushDenormal(h[i] * fbGain + src * 0.38f * kInSign[i]);
            writePos[i] = (writePos[i] + 1u) & fdnMasks[i];
        }

        // Stereo overhead room mic output taps
        const float lateL = (x[0] - x[2] + x[4] - x[6]) * 0.42f;
        const float lateR = (x[1] - x[3] + x[5] - x[7]) * 0.42f;

        outL = (erL * 0.62f + lateL * 0.78f) * smMix;
        outR = (erR * 0.62f + lateR * 0.78f) * smMix;
    }

private:
    static inline uint32_t nextPowerOfTwo(uint32_t n) noexcept {
        uint32_t p = 64u;
        while (p < n && p < (1u << 20u)) p <<= 1u;
        return p;
    }

    static inline float readHermite(const float* buf, uint32_t mask, uint32_t wPos, float delaySamp) noexcept {
        const float rPos = static_cast<float>(wPos) - delaySamp;
        const int idx0 = static_cast<int>(std::floor(rPos));
        const float frac = rPos - static_cast<float>(idx0);
        const uint32_t i0 = static_cast<uint32_t>(idx0);
        const float xm1 = buf[(i0 - 1u) & mask];
        const float x0  = buf[i0 & mask];
        const float x1  = buf[(i0 + 1u) & mask];
        const float x2  = buf[(i0 + 2u) & mask];
        const float c0 = x0;
        const float c1 = 0.5f * (x1 - xm1);
        const float c2 = xm1 - 2.5f * x0 + 2.0f * x1 - 0.5f * x2;
        const float c3 = 0.5f * (x2 - xm1) + 1.5f * (x0 - x1);
        return ((c3 * frac + c2) * frac + c1) * frac + c0;
    }

    static constexpr int kNumLines = 8;
    float sr = 44100.0f;
    float paramSmoothCoeff = 0.998f;
    bool smoothInit = false;
    float smMix = 0.28f;
    float smSize = 0.45f;
    float smDamping = 0.45f;
    float cachedDamping = -1.0f;
    float cachedDampCoeff = 0.5f;

    uint32_t erBufferSize = 4096u;
    uint32_t erMask = 4095u;
    uint32_t erWritePos = 0u;
    std::vector<float> erBufL, erBufR;

    std::array<std::vector<float>, kNumLines> fdnBuf;
    std::array<uint32_t, kNumLines> maxDelays{};
    std::array<uint32_t, kNumLines> fdnMasks{};
    std::array<uint32_t, kNumLines> writePos{};
    std::array<float, kNumLines> baseDelaySamples{};
    std::array<float, kNumLines> dampState{};

    SvfFilter inputHpL, inputHpR, inputLpL, inputLpR;
};

} // namespace drumx
