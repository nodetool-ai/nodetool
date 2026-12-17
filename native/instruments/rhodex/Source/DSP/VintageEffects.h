#pragma once

#include "DspUtils.h"
#include "PreampAndCab.h"
#include "RhodesParameters.h"
#include "RhodesSynth.h"

#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

namespace rhodex::dsp {

// ==============================================================================
// 1. Authentic Suitcase Opto-LDR Stereo Vibrato (Incandescent Lamp + CdS Cell!)
// ==============================================================================
class SuitcaseOptoVibrato {
public:
    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        atkAlpha = static_cast<float>(1.0 - std::exp(-1.0 / (0.014 * sr)));
        relAlpha = static_cast<float>(1.0 - std::exp(-1.0 / (0.032 * sr)));
        depthSmoother.setTimeMs(20.0f, static_cast<float>(sr));
        rateSmoother.setTimeMs(15.0f, static_cast<float>(sr));
        stereoSmoother.setTimeMs(15.0f, static_cast<float>(sr));
        reset();
    }

    void reset() noexcept {
        phase = 0.0;
        ldrL = 1.0f;
        ldrR = 1.0f;
        smoothersInit = false;
        depthSmoother.reset(0.0f);
        rateSmoother.reset(0.36f);
        stereoSmoother.reset(0.85f);
    }

    void processSample(const RhodesParams& params, float& L, float& R) noexcept {
        const float targetDepth = params.tremoloOn ? clampf(params.tremoloDepth, 0.0f, 1.0f) : 0.0f;
        const float targetRate  = clampf(params.tremoloRate, 0.0f, 1.0f);
        const float targetStereo = clampf(params.tremoloStereo, 0.0f, 1.0f);

        if (!smoothersInit) {
            depthSmoother.reset(targetDepth);
            rateSmoother.reset(targetRate);
            stereoSmoother.reset(targetStereo);
            smoothersInit = true;
        }

        const float depth  = depthSmoother.process(targetDepth);
        const float smRate = rateSmoother.process(targetRate);
        const float smStereo = stereoSmoother.process(targetStereo);

        if (depth < 1.0e-4f && targetDepth < 1.0e-4f) {
            ldrL += atkAlpha * (1.0f - ldrL);
            ldrR += atkAlpha * (1.0f - ldrR);
            return;
        }

        const double rateHz = 0.55 * std::pow(17.2, static_cast<double>(smRate));
        phase += rateHz / sr;
        if (phase >= 1.0) phase -= 1.0;

        const double sL = std::sin(kTwoPi * phase);
        const double sR = std::sin(kTwoPi * (phase + 0.5 * static_cast<double>(smStereo)));

        // Hoisted constant 1.0 / tanh(1.55)
        constexpr double kInvTanh155 = 1.0 / 0.9137854909356137;
        auto shapeLamp = [](double s) noexcept -> float {
            double shaped = std::tanh(1.55 * s) * kInvTanh155;
            return static_cast<float>(0.5 + 0.5 * shaped);
        };

        const float targetL = shapeLamp(sL);
        const float targetR = shapeLamp(sR);

        ldrL = flushDenormal(ldrL + (targetL > ldrL ? atkAlpha : relAlpha) * (targetL - ldrL));
        ldrR = flushDenormal(ldrR + (targetR > ldrR ? atkAlpha : relAlpha) * (targetR - ldrR));

        const float gainL = 1.0f - depth * (1.0f - ldrL) * 0.94f;
        const float gainR = 1.0f - depth * (1.0f - ldrR) * 0.94f;
        const float comp  = 1.0f + depth * 0.30f;

        L *= gainL * comp;
        R *= gainR * comp;
    }

    float getLampL() const noexcept { return ldrL; }
    float getLampR() const noexcept { return ldrR; }

private:
    double sr = 44100.0;
    double phase = 0.0;
    float ldrL = 1.0f;
    float ldrR = 1.0f;
    float atkAlpha = 0.01f;
    float relAlpha = 0.005f;
    bool smoothersInit = false;
    OnePole depthSmoother;
    OnePole rateSmoother;
    OnePole stereoSmoother;
};

// ==============================================================================
// 2. 6-Stage Analog Optical Phaser (Small Stone / MXR Phase 90 Vintage Vibe)
// ==============================================================================
class AnalogPhaser {
public:
    static constexpr int kStages = 6;

    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        mixSmoother.setTimeMs(20.0f, static_cast<float>(sr));
        rateSmoother.setTimeMs(15.0f, static_cast<float>(sr));
        depthSmoother.setTimeMs(15.0f, static_cast<float>(sr));
        fbSmoother.setTimeMs(15.0f, static_cast<float>(sr));
        reset();
    }

    void reset() noexcept {
        phase = 0.0;
        apL.fill(0.0f);
        apR.fill(0.0f);
        fbL = 0.0f;
        fbR = 0.0f;
        smoothersInit = false;
        mixSmoother.reset(0.0f);
        rateSmoother.reset(0.25f);
        depthSmoother.reset(0.65f);
        fbSmoother.reset(0.52f);
    }

    void processSample(const RhodesParams& params, float& L, float& R) noexcept {
        const float targetMix = params.phaserOn ? clampf(params.phaserMix, 0.0f, 1.0f) : 0.0f;
        const float targetRate = clampf(params.phaserRate, 0.0f, 1.0f);
        const float targetDepth = clampf(params.phaserDepth, 0.0f, 1.0f);
        const float targetFb = clampf(params.phaserFeedback, 0.0f, 1.0f);

        if (!smoothersInit) {
            mixSmoother.reset(targetMix);
            rateSmoother.reset(targetRate);
            depthSmoother.reset(targetDepth);
            fbSmoother.reset(targetFb);
            smoothersInit = true;
        }

        const float mix = mixSmoother.process(targetMix);
        const float smRate = rateSmoother.process(targetRate);
        const float smDepth = depthSmoother.process(targetDepth);
        const float smFb = fbSmoother.process(targetFb);
        if (mix < 1e-4f) return;

        const double rateHz = 0.07 * std::pow(54.0, static_cast<double>(smRate));
        phase += rateHz / sr;
        if (phase >= 1.0) phase -= 1.0;

        const double lfoL = 0.5 + 0.5 * std::sin(kTwoPi * phase);
        const double lfoR = 0.5 + 0.5 * std::sin(kTwoPi * (phase + 0.16));

        const double minF = 210.0;
        const double maxF = 210.0 + 3400.0 * static_cast<double>(smDepth);

        const double fL = minF * std::pow(maxF / minF, lfoL);
        const double fR = minF * std::pow(maxF / minF, lfoR);

        auto calcApCoeff = [this](double f) noexcept -> float {
            double t = std::tan(kPi * clampd(f, 40.0, 0.42 * sr) / sr);
            return static_cast<float>((1.0 - t) / (1.0 + t));
        };

        const float aL = calcApCoeff(fL);
        const float aR = calcApCoeff(fR);
        const float fb = clampf(smFb * 0.72f, 0.0f, 0.72f);
        float xL = L + 1.5f * std::tanh((fbL * fb) * (1.0f / 1.5f));
        float xR = R + 1.5f * std::tanh((fbR * fb) * (1.0f / 1.5f));

        for (int i = 0; i < kStages; ++i) {
            float yL = aL * xL + apL[i];
            apL[i] = flushDenormal(xL - aL * yL);
            xL = yL;

            float yR = aR * xR + apR[i];
            apR[i] = flushDenormal(xR - aR * yR);
            xR = yR;
        }

        fbL = flushDenormal(xL);
        fbR = flushDenormal(xR);

        L = L * (1.0f - 0.5f * mix) + xL * (0.5f * mix);
        R = R * (1.0f - 0.5f * mix) + xR * (0.5f * mix);
    }

private:
    double sr = 44100.0;
    double phase = 0.0;
    std::array<float, kStages> apL{};
    std::array<float, kStages> apR{};
    float fbL = 0.0f;
    float fbR = 0.0f;
    bool smoothersInit = false;
    OnePole mixSmoother;
    OnePole rateSmoother;
    OnePole depthSmoother;
    OnePole fbSmoother;
};

// ==============================================================================
// 3. BBD Stereo Chorus (Boss CE-1 / Dyno-My-Piano Tri-Stereo Chorus Feel)
// ==============================================================================
class BbdStereoChorus {
public:
    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        uint32_t maxDelay = static_cast<uint32_t>(std::ceil(0.055 * sr)) + 16u;
        bufSize = nextPowerOfTwo(maxDelay);
        mask = bufSize - 1u;
        bufL.assign(bufSize, 0.0f);
        bufR.assign(bufSize, 0.0f);
        bbdLpL.setLowpass(sr, 6800.0, 0.707);
        bbdLpR.setLowpass(sr, 6800.0, 0.707);
        mixSmoother.setTimeMs(20.0f, static_cast<float>(sr));
        rateSmoother.setTimeMs(15.0f, static_cast<float>(sr));
        depthSmoother.setTimeMs(15.0f, static_cast<float>(sr));
        reset();
    }

    void reset() noexcept {
        std::fill(bufL.begin(), bufL.end(), 0.0f);
        std::fill(bufR.begin(), bufR.end(), 0.0f);
        writeIdx = 0;
        phase = 0.0;
        bbdLpL.reset();
        bbdLpR.reset();
        smoothersInit = false;
        mixSmoother.reset(0.0f);
        rateSmoother.reset(0.28f);
        depthSmoother.reset(0.48f);
    }

    void processSample(const RhodesParams& params, float& L, float& R) noexcept {
        const float targetMix = params.chorusOn ? clampf(params.chorusMix, 0.0f, 1.0f) : 0.0f;
        const float targetRate = clampf(params.chorusRate, 0.0f, 1.0f);
        const float targetDepth = clampf(params.chorusDepth, 0.0f, 1.0f);

        if (!smoothersInit) {
            mixSmoother.reset(targetMix);
            rateSmoother.reset(targetRate);
            depthSmoother.reset(targetDepth);
            smoothersInit = true;
        }

        const float mix = mixSmoother.process(targetMix);
        const float smRate = rateSmoother.process(targetRate);
        const float smDepth = depthSmoother.process(targetDepth);

        bufL[writeIdx] = L;
        bufR[writeIdx] = R;

        if (mix > 1e-4f) {
            const double rateHz = 0.14 * std::pow(24.0, static_cast<double>(smRate));
            phase += rateHz / sr;
            if (phase >= 1.0) phase -= 1.0;

            const double p0 = std::sin(kTwoPi * phase);
            const double p1 = std::sin(kTwoPi * (phase + 0.3333333));
            const double p2 = std::sin(kTwoPi * (phase + 0.6666667));

            const double depthMs = 1.2 + 5.8 * static_cast<double>(smDepth);
            const double dL1 = (7.5 + depthMs * p0) * 0.001 * sr;
            const double dL2 = (11.2 + depthMs * 0.75 * p1) * 0.001 * sr;
            const double dR1 = (8.1 + depthMs * p2) * 0.001 * sr;
            const double dR2 = (12.0 + depthMs * 0.75 * (-p0)) * 0.001 * sr;

            float wetL = 0.55f * readHermite(bufL, dL1) + 0.45f * readHermite(bufR, dL2);
            float wetR = 0.55f * readHermite(bufR, dR1) + 0.45f * readHermite(bufL, dR2);

            wetL = bbdLpL.process(wetL);
            wetR = bbdLpR.process(wetR);

            L = L * (1.0f - 0.35f * mix) + wetL * (0.72f * mix);
            R = R * (1.0f - 0.35f * mix) + wetR * (0.72f * mix);
        }

        writeIdx = (writeIdx + 1u) & mask;
    }

private:
    float readHermite(const std::vector<float>& buf, double delaySamples) const noexcept {
        const double clamped = clampd(delaySamples, 1.0, static_cast<double>(mask) - 3.0);
        const uint32_t intDelay = static_cast<uint32_t>(clamped);
        const float frac = static_cast<float>(clamped - static_cast<double>(intDelay));

        const uint32_t i0 = (writeIdx - intDelay) & mask;
        const uint32_t im1 = (i0 + 1u) & mask;
        const uint32_t i1 = (i0 - 1u) & mask;
        const uint32_t i2 = (i0 - 2u) & mask;

        const float ym1 = buf[im1];
        const float y0  = buf[i0];
        const float y1  = buf[i1];
        const float y2  = buf[i2];

        const float c0 = y0;
        const float c1 = 0.5f * (y1 - ym1);
        const float c2 = ym1 - 2.5f * y0 + 2.0f * y1 - 0.5f * y2;
        const float c3 = 0.5f * (y2 - ym1) + 1.5f * (y0 - y1);
        return ((c3 * frac + c2) * frac + c1) * frac + c0;
    }

    double sr = 44100.0;
    uint32_t bufSize = 4096;
    uint32_t mask = 4095;
    uint32_t writeIdx = 0;
    double phase = 0.0;
    std::vector<float> bufL, bufR;
    Biquad bbdLpL, bbdLpR;
    bool smoothersInit = false;
    OnePole mixSmoother;
    OnePole rateSmoother;
    OnePole depthSmoother;
};

// ==============================================================================
// 4. Vintage Spring / Studio Plate FDN Reverb (Cubic Hermite + Power-of-Two Mask)
// ==============================================================================
class VintageReverb {
public:
    static constexpr int kNumLines = 4;

    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        hpAlpha = static_cast<float>(1.0 - std::exp(-kTwoPi * 95.0 / sr));
        modDepthSamples = static_cast<float>(0.00055 * sr);

        static constexpr std::array<double, kNumLines> kBaseMs = { 29.7, 37.1, 41.9, 49.3 };
        static constexpr std::array<double, 2> kDiffMs = { 4.7, 11.3 };

        for (int i = 0; i < kNumLines; ++i) {
            float baseLen = std::max(32.0f, static_cast<float>(kBaseMs[i] * 0.001 * sr));
            lineDelay[i] = baseLen;
            uint32_t pow2 = nextPowerOfTwo(static_cast<uint32_t>(std::ceil(baseLen + modDepthSamples + 16.0f)));
            lineMask[i] = pow2 - 1u;
            lines[i].assign(pow2, 0.0f);
            linePos[i] = 0;
            dampState[i] = 0.0f;
            hpState[i] = 0.0f;
        }
        for (int i = 0; i < 2; ++i) {
            int len = std::max(16, static_cast<int>(std::lround(kDiffMs[i] * 0.001 * sr)));
            diffLen[i] = len;
            diffBufL[i].assign(static_cast<size_t>(len), 0.0f);
            diffBufR[i].assign(static_cast<size_t>(len), 0.0f);
            diffPos[i] = 0;
        }

        mixSmoother.setTimeMs(25.0f, static_cast<float>(sr));
        sizeSmoother.setTimeMs(20.0f, static_cast<float>(sr));
        dampSmoother.setTimeMs(20.0f, static_cast<float>(sr));
        reset();
    }

    void reset() noexcept {
        for (int i = 0; i < kNumLines; ++i) {
            std::fill(lines[i].begin(), lines[i].end(), 0.0f);
            linePos[i] = 0;
            dampState[i] = 0.0f;
            hpState[i] = 0.0f;
        }
        for (int i = 0; i < 2; ++i) {
            std::fill(diffBufL[i].begin(), diffBufL[i].end(), 0.0f);
            std::fill(diffBufR[i].begin(), diffBufR[i].end(), 0.0f);
            diffPos[i] = 0;
        }
        smoothersInit = false;
        cachedDampParam = -1.0f;
        mixSmoother.reset(0.0f);
        sizeSmoother.reset(0.48f);
        dampSmoother.reset(0.45f);
        modPhase = 0.0;
    }

    void processSample(const RhodesParams& params, float& L, float& R) noexcept {
        const float targetMix  = params.reverbOn ? clampf(params.reverbMix, 0.0f, 1.0f) : 0.0f;
        const float targetSize = clampf(params.reverbSize, 0.0f, 1.0f);
        const float targetDamp = clampf(params.reverbDamping, 0.0f, 1.0f);

        if (!smoothersInit) {
            mixSmoother.reset(targetMix);
            sizeSmoother.reset(targetSize);
            dampSmoother.reset(targetDamp);
            smoothersInit = true;
        }

        const float mix    = mixSmoother.process(targetMix);
        const float smSize = sizeSmoother.process(targetSize);
        const float smDamp = dampSmoother.process(targetDamp);
        if (mix < 1e-4f) return;

        float inL = L;
        float inR = R;
        for (int d = 0; d < 2; ++d) {
            const float g = (d == 0) ? 0.58f : 0.52f;
            int idx = diffPos[d];

            float dl = diffBufL[d][static_cast<size_t>(idx)];
            float yl = -g * inL + dl;
            diffBufL[d][static_cast<size_t>(idx)] = flushDenormal(inL + g * yl);
            inL = yl;

            float dr = diffBufR[d][static_cast<size_t>(idx)];
            float yr = -g * inR + dr;
            diffBufR[d][static_cast<size_t>(idx)] = flushDenormal(inR + g * yr);
            inR = yr;

            if (++idx >= diffLen[d]) idx = 0;
            diffPos[d] = idx;
        }

        modPhase += 0.65 / sr;
        if (modPhase >= 1.0) modPhase -= 1.0;
        const float mod = static_cast<float>(std::sin(kTwoPi * modPhase)) * modDepthSamples;

        std::array<float, kNumLines> rd{};
        for (int i = 0; i < kNumLines; ++i) {
            const float delaySamp = lineDelay[i] + ((i % 2 != 0) ? -mod : mod);
            rd[i] = readHermiteLine(lines[i], lineMask[i], linePos[i], delaySamp);
        }

        if (std::abs(smDamp - cachedDampParam) > 1.0e-4f) {
            cachedDampParam = smDamp;
            const float dampFreq = lerpf(8200.0f, 1600.0f, smDamp);
            cachedLpAlpha = static_cast<float>(1.0 - std::exp(-kTwoPi * static_cast<double>(dampFreq) / sr));
        }
        const float lpAlpha = cachedLpAlpha;
        const float fbGain = lerpf(0.62f, 0.905f, smSize);

        for (int i = 0; i < kNumLines; ++i) {
            dampState[i] = flushDenormal(dampState[i] + lpAlpha * (rd[i] - dampState[i]));
            hpState[i]   = flushDenormal(hpState[i]   + hpAlpha * (dampState[i] - hpState[i]));
            rd[i] = (dampState[i] - hpState[i]) * fbGain;
        }

        const float s0 = rd[0] + rd[1];
        const float d0 = rd[0] - rd[1];
        const float s1 = rd[2] + rd[3];
        const float d1 = rd[2] - rd[3];

        const std::array<float, kNumLines> mixed = {
            0.5f * (s0 + s1),
            0.5f * (d0 + d1),
            0.5f * (s0 - s1),
            0.5f * (d0 - d1)
        };

        const std::array<float, kNumLines> inject = {
            inL * 0.55f, inR * 0.55f, inL * 0.45f, inR * 0.45f
        };

        for (int i = 0; i < kNumLines; ++i) {
            lines[i][linePos[i]] = flushDenormal(mixed[i] + inject[i]);
            linePos[i] = (linePos[i] + 1u) & lineMask[i];
        }

        const float wetL = 0.65f * (rd[0] + rd[2] - 0.35f * rd[1]);
        const float wetR = 0.65f * (rd[1] + rd[3] - 0.35f * rd[0]);

        L = L * (1.0f - 0.25f * mix) + wetL * (mix * 0.85f);
        R = R * (1.0f - 0.25f * mix) + wetR * (mix * 0.85f);
    }

private:
    static float readHermiteLine(const std::vector<float>& buf, uint32_t mask,
                                 uint32_t writePos, float delaySamples) noexcept {
        const float clamped = clampf(delaySamples, 1.0f, static_cast<float>(mask) - 3.0f);
        const uint32_t intDelay = static_cast<uint32_t>(clamped);
        const float frac = clamped - static_cast<float>(intDelay);

        const uint32_t i0  = (writePos - intDelay) & mask;
        const uint32_t im1 = (i0 + 1u) & mask;
        const uint32_t i1  = (i0 - 1u) & mask;
        const uint32_t i2  = (i0 - 2u) & mask;

        const float ym1 = buf[im1];
        const float y0  = buf[i0];
        const float y1  = buf[i1];
        const float y2  = buf[i2];

        const float c0 = y0;
        const float c1 = 0.5f * (y1 - ym1);
        const float c2 = ym1 - 2.5f * y0 + 2.0f * y1 - 0.5f * y2;
        const float c3 = 0.5f * (y2 - ym1) + 1.5f * (y0 - y1);
        return ((c3 * frac + c2) * frac + c1) * frac + c0;
    }

    double sr = 44100.0;
    double modPhase = 0.0;
    float hpAlpha = 0.01f;
    float modDepthSamples = 24.0f;
    float cachedDampParam = -1.0f;
    float cachedLpAlpha = 0.5f;

    std::array<std::vector<float>, kNumLines> lines;
    std::array<float, kNumLines> lineDelay{};
    std::array<uint32_t, kNumLines> lineMask{};
    std::array<uint32_t, kNumLines> linePos{};
    std::array<float, kNumLines> dampState{};
    std::array<float, kNumLines> hpState{};

    std::array<std::vector<float>, 2> diffBufL, diffBufR;
    std::array<int, 2> diffLen{};
    std::array<int, 2> diffPos{};
    bool smoothersInit = false;
    OnePole mixSmoother;
    OnePole sizeSmoother;
    OnePole dampSmoother;
};

// ==============================================================================
// 5. Complete Master RHODEX Engine (Harp -> Preamp/Tube -> Phaser -> Vibrato ->
//    Chorus -> Cabinet -> Reverb -> dB-Domain Lookahead Output Limiter)
// ==============================================================================
class RhodexEngine {
public:
    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        harp.prepare(sr);
        preamp.prepare(sr);
        phaser.prepare(sr);
        vibrato.prepare(sr);
        chorus.prepare(sr);
        cab.prepare(sr);
        reverb.prepare(sr);
        outDcL.prepare(sr, 8.0);
        outDcR.prepare(sr, 8.0);
        volSmoother.setTimeMs(12.0f, static_cast<float>(sr));

        // 1.5 ms lookahead limiter (288 samples @ 192 kHz, fits cleanly in kLookaheadCap = 512)
        lookaheadSamples = std::clamp(static_cast<int>(std::lround(0.0015 * sr)), 1, kLookaheadCap - 2);
        // Fast attack completes well inside lookahead window; smooth musical 120 ms release in dB domain
        limAtkAlpha = static_cast<float>(1.0 - std::exp(-1.0 / (0.0005 * sr)));
        limRelAlpha = static_cast<float>(1.0 - std::exp(-1.0 / (0.120 * sr)));
        reset();
    }

    void reset() noexcept {
        harp.reset();
        preamp.reset();
        phaser.reset();
        vibrato.reset();
        chorus.reset();
        cab.reset();
        reverb.reset();
        outDcL.reset();
        outDcR.reset();
        volInit = false;
        volSmoother.reset(0.78f);

        laBufL.fill(0.0f);
        laBufR.fill(0.0f);
        laWritePos = 0;
        limGrDb = 0.0f;
        limSampleCounter = 0;
        dqHead = 0;
        dqTail = 0;
    }

    // Total plugin latency (PDC): 4x pickup OS (4) + 4x tube preamp OS (4) + lookahead limiter
    int getLatencySamples() const noexcept {
        return Oversampler4x::getLatencySamples() + PreampAndTubeStage::getLatencySamples() + lookaheadSamples;
    }

    void noteOn(int note, float velocity, const RhodesParams& params) noexcept {
        harp.noteOn(note, velocity, params);
    }

    void noteOff(int note, const RhodesParams& params) noexcept {
        harp.noteOff(note, params);
    }

    void setSustainPedal(bool down, const RhodesParams& params) noexcept {
        harp.setSustainPedal(down, params);
    }

    void setPitchBend(float semitones) noexcept {
        harp.setPitchBend(semitones);
    }

    void allNotesOff(const RhodesParams& params) noexcept {
        harp.allNotesOff(params);
    }

    void beginBlock(const RhodesParams& params) noexcept {
        preamp.updateCoeffs(params);
        cab.updateCoeffs(params.cabType);
    }

    void processSample(const RhodesParams& params, float& outL, float& outR) noexcept {
        float L = 0.0f;
        float R = 0.0f;

        // 1. 32-voice physical modeling Rhodes harp
        harp.processSample(params, L, R);

        // 2. Suitcase / Dyno Preamp EQ + 4x oversampled 12AX7/6L6 Tube Stage with Sag
        preamp.processSample(params, L, R);

        // 3. 6-Stage Analog Optical Phaser
        phaser.processSample(params, L, R);

        // 4. True Suitcase Opto-LDR Stereo Vibrato
        vibrato.processSample(params, L, R);

        // 5. BBD Tri-Stereo Chorus
        chorus.processSample(params, L, R);

        // 6. Vintage Speaker Cabinet Simulation
        cab.processSample(params.cabType, L, R);

        // 7. Vintage Spring / Studio Plate Reverb
        reverb.processSample(params, L, R);

        // 8. Master Gain + DC block
        if (!volInit) {
            volSmoother.reset(clampf(params.volume, 0.0f, 1.25f));
            volInit = true;
        }
        const float vol = volSmoother.process(clampf(params.volume, 0.0f, 1.25f)) * 1.35f;
        L = outDcL.process(L * vol);
        R = outDcR.process(R * vol);

        // 9. dB-Domain Lookahead Peak Limiter (O(1) sliding-window monotonic deque!)
        const float curPeak = std::max(std::abs(L), std::abs(R));

        // Write current stereo sample into lookahead delay line
        laBufL[laWritePos] = L;
        laBufR[laWritePos] = R;
        const uint32_t readPos = (laWritePos - static_cast<uint32_t>(lookaheadSamples)) & kLookaheadMask;
        float delL = laBufL[readPos];
        float delR = laBufR[readPos];
        laWritePos = (laWritePos + 1u) & kLookaheadMask;

        // Push curPeak into O(1) monotonic max-deque over [t - lookaheadSamples, t]
        const uint64_t t = ++limSampleCounter;
        while (dqHead != dqTail) {
            const uint32_t backIdx = (dqTail - 1u) & kLookaheadMask;
            if (dqVal[backIdx] <= curPeak) {
                dqTail = backIdx;
            } else {
                break;
            }
        }
        dqVal[dqTail] = curPeak;
        dqTime[dqTail] = t;
        dqTail = (dqTail + 1u) & kLookaheadMask;
        // Evict expired peaks older than lookaheadSamples
        while (dqHead != dqTail && (t - dqTime[dqHead]) > static_cast<uint64_t>(lookaheadSamples)) {
            dqHead = (dqHead + 1u) & kLookaheadMask;
        }

        const float winPeak = (dqHead != dqTail) ? dqVal[dqHead] : curPeak;

        // Compute target gain reduction in dB domain (threshold = 0.91 ~= -0.82 dBFS)
        constexpr float kThresh = 0.91f;
        float targetGrDb = 0.0f;
        if (winPeak > kThresh) {
            targetGrDb = 20.0f * std::log10(kThresh / winPeak); // negative dB
        }

        const float grAlpha = (targetGrDb < limGrDb) ? limAtkAlpha : limRelAlpha;
        limGrDb = flushDenormal(limGrDb + grAlpha * (targetGrDb - limGrDb));

        if (limGrDb < -1.0e-4f) {
            // Convert dB -> linear gain: 10^(dB/20) = exp(dB * ln(10)/20)
            const float limLin = std::exp(limGrDb * 0.11512925465f);
            delL *= limLin;
            delR *= limLin;
        }

        // Exact C1 stereo-linked safety ceiling above 0.92 (headroom 0.06 -> max 0.98)
        const float outPk = std::max(std::abs(delL), std::abs(delR));
        if (outPk > 0.92f) {
            const float softPk = 0.92f + 0.06f * std::tanh((outPk - 0.92f) / 0.06f);
            const float scale = softPk / outPk;
            delL *= scale;
            delR *= scale;
        }

        outL = delL;
        outR = delR;
    }

    void processBlock(const RhodesParams& params, float* outL, float* outR, int numSamples) noexcept {
        if (numSamples <= 0 || outL == nullptr || outR == nullptr) return;
        for (int i = 0; i < numSamples; ++i) {
            processSample(params, outL[i], outR[i]);
        }
    }

    int getActiveVoiceCount() const noexcept { return harp.getActiveVoiceCount(); }
    bool isSustainDown() const noexcept { return harp.isSustainDown(); }
    float getLampL() const noexcept { return vibrato.getLampL(); }
    float getLampR() const noexcept { return vibrato.getLampR(); }

private:
    static constexpr int kLookaheadCap = 512;
    static constexpr uint32_t kLookaheadMask = kLookaheadCap - 1u;

    double sr = 44100.0;
    RhodesHarp harp;
    PreampAndTubeStage preamp;
    AnalogPhaser phaser;
    SuitcaseOptoVibrato vibrato;
    BbdStereoChorus chorus;
    CabinetSimulator cab;
    VintageReverb reverb;
    DcBlocker outDcL, outDcR;
    bool volInit = false;
    OnePole volSmoother;

    // Lookahead buffer & O(1) monotonic sliding-window peak deque
    int lookaheadSamples = 72;
    std::array<float, kLookaheadCap> laBufL{};
    std::array<float, kLookaheadCap> laBufR{};
    uint32_t laWritePos = 0;

    std::array<float, kLookaheadCap> dqVal{};
    std::array<uint64_t, kLookaheadCap> dqTime{};
    uint32_t dqHead = 0;
    uint32_t dqTail = 0;
    uint64_t limSampleCounter = 0;

    float limGrDb = 0.0f;
    float limAtkAlpha = 0.05f;
    float limRelAlpha = 0.0002f;
};

} // namespace rhodex::dsp
