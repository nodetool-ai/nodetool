#pragma once

#include "DspUtils.h"
#include "PreampAndCab.h"
#include "RhodesParameters.h"
#include "RhodesSynth.h"

#include <array>
#include <cmath>
#include <vector>

namespace rhodex::dsp {

// ==============================================================================
// 1. Authentic Suitcase Opto-LDR Stereo Vibrato (Incandescent Lamp + CdS Cell!)
// Real Rhodes Suitcase vibrato drives two opposite-phase incandescent bulbs
// illuminating cadmium sulfide photoresistors. Thermal/photo lag rounds the LFO
// into a hypnotic, warm, asymmetric organic sweep!
// ==============================================================================
class SuitcaseOptoVibrato {
public:
    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        phase = 0.0;
        ldrL = 1.0f;
        ldrR = 1.0f;
        // CdS cell asymmetric attack (~14 ms bright) / decay (~32 ms dark)
        atkAlpha = 1.0f - std::exp(-1.0f / static_cast<float>(0.014 * sr));
        relAlpha = 1.0f - std::exp(-1.0f / static_cast<float>(0.032 * sr));
        depthSmoother.setTimeMs(20.0f, static_cast<float>(sr));
        depthSmoother.reset(0.0f);
    }

    void reset() noexcept {
        phase = 0.0;
        ldrL = 1.0f;
        ldrR = 1.0f;
        depthSmoother.reset(0.0f);
    }

    void processSample(const RhodesParams& params, float& L, float& R) noexcept {
        const float targetDepth = params.tremoloOn ? params.tremoloDepth : 0.0f;
        const float depth = depthSmoother.process(targetDepth);

        // Rate: 0.55 Hz .. 9.5 Hz exponential mapping
        const double rateHz = 0.55 * std::pow(17.2, static_cast<double>(params.tremoloRate));
        phase += rateHz / sr;
        if (phase >= 1.0) phase -= 1.0;

        // Soft rounded trapezoid-sine lamp drive (iconic Suitcase vibrato feel!)
        const double sL = std::sin(kTwoPi * phase);
        const double sR = std::sin(kTwoPi * (phase + 0.5 * static_cast<double>(params.tremoloStereo)));

        auto shapeLamp = [](double s) noexcept -> float {
            // Soft-clipping incandescent filament warmth -> slightly broader bright phase
            double shaped = std::tanh(1.55 * s) / std::tanh(1.55);
            return static_cast<float>(0.5 + 0.5 * shaped); // 0..1
        };

        const float targetL = shapeLamp(sL);
        const float targetR = shapeLamp(sR);

        // Asymmetric CdS LDR photo-response lag
        ldrL += (targetL > ldrL ? atkAlpha : relAlpha) * (targetL - ldrL);
        ldrR += (targetR > ldrR ? atkAlpha : relAlpha) * (targetR - ldrR);

        // Subtle power-compensated gain curve so average loudness stays fat and steady!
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
    OnePole depthSmoother;
};

// ==============================================================================
// 2. 6-Stage Analog Optical Phaser (Small Stone / MXR Phase 90 Vintage Vibe)
// Stereo quadrature LFO offset gives lush 70s jazz-fusion swirl!
// ==============================================================================
class AnalogPhaser {
public:
    static constexpr int kStages = 6;

    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        mixSmoother.setTimeMs(20.0f, static_cast<float>(sr));
        mixSmoother.reset(0.0f);
        reset();
    }

    void reset() noexcept {
        phase = 0.0;
        apL.fill(0.0f);
        apR.fill(0.0f);
        fbL = 0.0f;
        fbR = 0.0f;
        mixSmoother.reset(0.0f);
    }

    void processSample(const RhodesParams& params, float& L, float& R) noexcept {
        const float mix = mixSmoother.process(params.phaserOn ? params.phaserMix : 0.0f);
        if (mix < 1e-4f) return;

        // 0.07 Hz .. 3.8 Hz
        const double rateHz = 0.07 * std::pow(54.0, static_cast<double>(params.phaserRate));
        phase += rateHz / sr;
        if (phase >= 1.0) phase -= 1.0;

        // Exponential frequency sweep (240 Hz .. 3600 Hz) with subtle stereo offset
        const double lfoL = 0.5 + 0.5 * std::sin(kTwoPi * phase);
        const double lfoR = 0.5 + 0.5 * std::sin(kTwoPi * (phase + 0.16)); // Gentle lush stereo spread

        const double minF = 210.0;
        const double maxF = 210.0 + 3400.0 * static_cast<double>(params.phaserDepth);

        const double fL = minF * std::pow(maxF / minF, lfoL);
        const double fR = minF * std::pow(maxF / minF, lfoR);

        auto calcApCoeff = [this](double f) noexcept -> float {
            double t = std::tan(kPi * clampd(f, 40.0, 0.42 * sr) / sr);
            return static_cast<float>((1.0 - t) / (1.0 + t));
        };

        const float aL = calcApCoeff(fL);
        const float aR = calcApCoeff(fR);
        // Soft-saturated feedback kept clean and musical (no harsh phaser clipping)
        const float fb = clampf(params.phaserFeedback * 0.72f, 0.0f, 0.72f);
        float xL = L + 1.5f * std::tanh((fbL * fb) / 1.5f);
        float xR = R + 1.5f * std::tanh((fbR * fb) / 1.5f);

        for (int i = 0; i < kStages; ++i) {
            float yL = aL * xL + apL[i];
            apL[i] = xL - aL * yL;
            xL = yL;

            float yR = aR * xR + apR[i];
            apR[i] = xR - aR * yR;
            xR = yR;
        }

        fbL = xL;
        fbR = xR;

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
    OnePole mixSmoother;
};

// ==============================================================================
// 3. BBD Stereo Chorus (Boss CE-1 / Dyno-My-Piano Tri-Stereo Chorus Feel)
// Warm analog lowpass-filtered multi-phase modulated delay lines!
// ==============================================================================
class BbdStereoChorus {
public:
    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        int maxDelay = static_cast<int>(0.055 * sr) + 16;
        bufSize = 1;
        while (bufSize < maxDelay) bufSize <<= 1;
        mask = bufSize - 1;
        bufL.assign(static_cast<size_t>(bufSize), 0.0f);
        bufR.assign(static_cast<size_t>(bufSize), 0.0f);
        bbdLpL.setLowpass(sr, 6800.0, 0.707);
        bbdLpR.setLowpass(sr, 6800.0, 0.707);
        mixSmoother.setTimeMs(20.0f, static_cast<float>(sr));
        mixSmoother.reset(0.0f);
        reset();
    }

    void reset() noexcept {
        std::fill(bufL.begin(), bufL.end(), 0.0f);
        std::fill(bufR.begin(), bufR.end(), 0.0f);
        writeIdx = 0;
        phase = 0.0;
        bbdLpL.reset();
        bbdLpR.reset();
        mixSmoother.reset(0.0f);
    }

    void processSample(const RhodesParams& params, float& L, float& R) noexcept {
        const float mix = mixSmoother.process(params.chorusOn ? params.chorusMix : 0.0f);

        bufL[static_cast<size_t>(writeIdx)] = L;
        bufR[static_cast<size_t>(writeIdx)] = R;

        const double rateHz = 0.14 * std::pow(24.0, static_cast<double>(params.chorusRate));
        phase += rateHz / sr;
        if (phase >= 1.0) phase -= 1.0;

        if (mix > 1e-4f) {
            // 3-phase Tri-Stereo style chorus (0°, 120°, 240°)
            const double p0 = std::sin(kTwoPi * phase);
            const double p1 = std::sin(kTwoPi * (phase + 0.3333333));
            const double p2 = std::sin(kTwoPi * (phase + 0.6666667));

            const double depthMs = 1.2 + 5.8 * static_cast<double>(params.chorusDepth);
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

        writeIdx = (writeIdx + 1) & mask;
    }

private:
    float readHermite(const std::vector<float>& buf, double delaySamples) const noexcept {
        double readPos = static_cast<double>(writeIdx) - delaySamples;
        while (readPos < 0.0) readPos += static_cast<double>(bufSize);
        int i1 = static_cast<int>(readPos) & mask;
        float frac = static_cast<float>(readPos - std::floor(readPos));
        int i0 = (i1 - 1) & mask;
        int i2 = (i1 + 1) & mask;
        int i3 = (i1 + 2) & mask;

        float y0 = buf[static_cast<size_t>(i0)];
        float y1 = buf[static_cast<size_t>(i1)];
        float y2 = buf[static_cast<size_t>(i2)];
        float y3 = buf[static_cast<size_t>(i3)];

        float c0 = y1;
        float c1 = 0.5f * (y2 - y0);
        float c2 = y0 - 2.5f * y1 + 2.0f * y2 - 0.5f * y3;
        float c3 = 0.5f * (y3 - y0) + 1.5f * (y1 - y2);
        return ((c3 * frac + c2) * frac + c1) * frac + c0;
    }

    double sr = 44100.0;
    int bufSize = 4096;
    int mask = 4095;
    int writeIdx = 0;
    double phase = 0.0;
    std::vector<float> bufL, bufR;
    Biquad bbdLpL, bbdLpR;
    OnePole mixSmoother;
};

// ==============================================================================
// 4. Vintage Spring / Studio Plate FDN Reverb (4-Channel Hadamard Feedback Network
//    with Input Allpass Diffusers + Low/High Damping + Subtle Tank Modulation)
// Lush, dense, metallic-free tail that wraps around Rhodes chords effortlessly!
// ==============================================================================
class VintageReverb {
public:
    static constexpr int kNumLines = 4;

    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);

        // Prime-spaced delay lengths scaled to sample rate (classic studio plate / warm spring density)
        static constexpr std::array<double, kNumLines> kBaseMs = { 29.7, 37.1, 41.9, 49.3 };
        static constexpr std::array<double, 2> kDiffMs = { 4.7, 11.3 };

        for (int i = 0; i < kNumLines; ++i) {
            int len = std::max(32, static_cast<int>(std::round(kBaseMs[i] * 0.001 * sr)));
            lineLen[i] = len;
            lines[i].assign(static_cast<size_t>(len + 16), 0.0f);
            linePos[i] = 0;
            dampState[i] = 0.0f;
            hpState[i] = 0.0f;
        }
        for (int i = 0; i < 2; ++i) {
            int len = std::max(16, static_cast<int>(std::round(kDiffMs[i] * 0.001 * sr)));
            diffLen[i] = len;
            diffBufL[i].assign(static_cast<size_t>(len), 0.0f);
            diffBufR[i].assign(static_cast<size_t>(len), 0.0f);
            diffPos[i] = 0;
        }

        mixSmoother.setTimeMs(25.0f, static_cast<float>(sr));
        mixSmoother.reset(0.0f);
        modPhase = 0.0;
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
        mixSmoother.reset(0.0f);
        modPhase = 0.0;
    }

    void processSample(const RhodesParams& params, float& L, float& R) noexcept {
        const float mix = mixSmoother.process(params.reverbOn ? params.reverbMix : 0.0f);
        if (mix < 1e-4f) return;

        // Input stereo allpass diffusion for smooth, non-ringy transient bloom
        float inL = L;
        float inR = R;
        for (int d = 0; d < 2; ++d) {
            const float g = (d == 0) ? 0.58f : 0.52f;
            int idx = diffPos[d];

            float dl = diffBufL[d][static_cast<size_t>(idx)];
            float yl = -g * inL + dl;
            diffBufL[d][static_cast<size_t>(idx)] = inL + g * yl;
            inL = yl;

            float dr = diffBufR[d][static_cast<size_t>(idx)];
            float yr = -g * inR + dr;
            diffBufR[d][static_cast<size_t>(idx)] = inR + g * yr;
            inR = yr;

            diffPos[d] = (idx + 1) % diffLen[d];
        }

        // Gentle chorus-like modulation in tank eliminates metallic comb ringing
        modPhase += 0.65 / sr;
        if (modPhase >= 1.0) modPhase -= 1.0;
        const float mod = static_cast<float>(std::sin(kTwoPi * modPhase)) * static_cast<float>(0.00055 * sr);

        // Read 4 delay lines with subtle fractional modulation
        std::array<float, kNumLines> rd{};
        for (int i = 0; i < kNumLines; ++i) {
            float mOffset = (i & 1) ? mod : -mod;
            float rPos = static_cast<float>(linePos[i]) - static_cast<float>(lineLen[i]) + mOffset;
            int sz = static_cast<int>(lines[i].size());
            while (rPos < 0.0f) rPos += static_cast<float>(sz);
            while (rPos >= static_cast<float>(sz)) rPos -= static_cast<float>(sz);
            int i0 = static_cast<int>(rPos);
            int i1 = (i0 + 1) % sz;
            float frac = rPos - static_cast<float>(i0);
            rd[i] = lines[i][static_cast<size_t>(i0)] * (1.0f - frac)
                  + lines[i][static_cast<size_t>(i1)] * frac;
        }

        // Lowpass damping + gentle 100 Hz highpass in feedback loop (keeps bass clean & fat!)
        const float dampFreq = lerpf(8200.0f, 1600.0f, params.reverbDamping);
        const float lpAlpha = 1.0f - std::exp(-static_cast<float>(kTwoPi) * dampFreq / static_cast<float>(sr));
        const float hpAlpha = 1.0f - std::exp(-static_cast<float>(kTwoPi) * 95.0f / static_cast<float>(sr));
        const float fbGain = lerpf(0.62f, 0.905f, params.reverbSize);

        for (int i = 0; i < kNumLines; ++i) {
            dampState[i] += lpAlpha * (rd[i] - dampState[i]);
            hpState[i]   += hpAlpha * (dampState[i] - hpState[i]);
            rd[i] = (dampState[i] - hpState[i]) * fbGain;
        }

        // Orthogonal 4x4 Hadamard feedback matrix (lossless maximal diffusion!)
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
            int sz = static_cast<int>(lines[i].size());
            lines[i][static_cast<size_t>(linePos[i])] = mixed[i] + inject[i];
            linePos[i] = (linePos[i] + 1) % sz;
        }

        const float wetL = 0.65f * (rd[0] + rd[2] - 0.35f * rd[1]);
        const float wetR = 0.65f * (rd[1] + rd[3] - 0.35f * rd[0]);

        L = L * (1.0f - 0.25f * mix) + wetL * (mix * 0.85f);
        R = R * (1.0f - 0.25f * mix) + wetR * (mix * 0.85f);
    }

private:
    double sr = 44100.0;
    double modPhase = 0.0;
    std::array<std::vector<float>, kNumLines> lines;
    std::array<int, kNumLines> lineLen{};
    std::array<int, kNumLines> linePos{};
    std::array<float, kNumLines> dampState{};
    std::array<float, kNumLines> hpState{};

    std::array<std::vector<float>, 2> diffBufL, diffBufR;
    std::array<int, 2> diffLen{};
    std::array<int, 2> diffPos{};
    OnePole mixSmoother;
};

// ==============================================================================
// 5. Complete Master RHODEX Engine (Harp -> Preamp/Tube -> Phaser -> Vibrato ->
//    Chorus -> Cabinet -> Reverb -> Warm Analog Output Limiter)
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
        volSmoother.reset(0.78f);
        limGain = 1.0f;
        limAtkAlpha = 1.0f - std::exp(-1.0f / static_cast<float>(0.0025 * sr));
        limRelAlpha = 1.0f - std::exp(-1.0f / static_cast<float>(0.140 * sr));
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
        limGain = 1.0f;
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

        // 8. Master Gain + Transparent Linear Output Stage (100% distortion-free below 0.92!)
        const float vol = volSmoother.process(params.volume) * 1.35f;
        L = outDcL.process(L * vol);
        R = outDcR.process(R * vol);

        // Smooth safety envelope limiter ONLY engages above -0.8 dBFS (0.91)
        const float pk = std::max(std::abs(L), std::abs(R));
        const float thresh = 0.91f;
        const float desiredGain = (pk > thresh) ? (thresh / pk) : 1.0f;
        const float alpha = (desiredGain < limGain) ? limAtkAlpha : limRelAlpha;
        limGain += alpha * (desiredGain - limGain);

        L *= limGain;
        R *= limGain;

        // Piecewise transparent ceiling: 100% EXACT LINEAR for |x| <= 0.92, gentle soft-knee above
        auto safeCeiling = [](float x) noexcept -> float {
            const float ax = std::abs(x);
            if (ax <= 0.92f) return x;
            const float excess = ax - 0.92f;
            const float soft = 0.92f + 0.06f * std::tanh(excess / 0.06f);
            return (x >= 0.0f) ? soft : -soft;
        };

        outL = safeCeiling(L);
        outR = safeCeiling(R);
    }

    int getActiveVoiceCount() const noexcept { return harp.getActiveVoiceCount(); }
    bool isSustainDown() const noexcept { return harp.isSustainDown(); }
    float getLampL() const noexcept { return vibrato.getLampL(); }
    float getLampR() const noexcept { return vibrato.getLampR(); }

private:
    double sr = 44100.0;
    RhodesHarp harp;
    PreampAndTubeStage preamp;
    AnalogPhaser phaser;
    SuitcaseOptoVibrato vibrato;
    BbdStereoChorus chorus;
    CabinetSimulator cab;
    VintageReverb reverb;
    DcBlocker outDcL, outDcR;
    OnePole volSmoother;
    float limGain = 1.0f;
    float limAtkAlpha = 0.01f;
    float limRelAlpha = 0.001f;
};

} // namespace rhodex::dsp
