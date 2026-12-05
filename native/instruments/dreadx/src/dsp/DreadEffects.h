#pragma once

#include "DreadMath.h"
#include <array>
#include <cmath>

namespace dreadx::dsp {

// Dual-head constant-power sine-windowed rotating pitch shifter for dark downward ghost feedback inside the Abyssal FDN
class DarkPitchShifter {
public:
    void prepare(double sr) {
        sampleRate = static_cast<float>(std::max(sr, 8000.0));
        // ~68 ms smooth granular window, uncapped up to 192 kHz (13056 samples @ 192 kHz)
        windowSamples = clampf(sampleRate * 0.068f, 512.0f, 16384.0f);
        delay.prepare(static_cast<int>(windowSamples * 2.5f) + 64);
        postLp.reset();
        // Hoisted constant 2200 Hz LP coefficient out of per-sample hot path
        postLp.setCutoff(2200.0f, sampleRate);
        reset();
    }

    void reset() noexcept {
        delay.reset();
        postLp.reset();
        phase = 0.0f;
        cachedSemitones = 100.0f;
        cachedRate = 0.0f;
    }

    // semitones <= 0 shifts pitch downward (e.g. -1.0, -6.0, -12.0 st)
    float process(float input, float semitones) noexcept {
        delay.push(input);

        const float clampedSemi = clampf(semitones, -14.0f, 0.0f);
        if (std::abs(clampedSemi - cachedSemitones) > 1.0e-4f) {
            cachedSemitones = clampedSemi;
            const float ratio = std::pow(2.0f, clampedSemi / 12.0f);
            cachedRate = (1.0f - ratio) / windowSamples;
        }
        phase += cachedRate;
        if (phase >= 1.0f) phase -= 1.0f;
        if (phase < 0.0f) phase += 1.0f;

        const float p1 = phase;
        float p2 = phase + 0.5f;
        if (p2 >= 1.0f) p2 -= 1.0f;

        // Constant-amplitude crossfade: both heads read the same signal, so the windows must sum to 1.
        // sin windows summed to up to 1.41 and, with the 1.08 gain, pushed the FDN loop gain above 1.
        const float s1 = std::sin(kPi * p1);
        const float s2 = std::sin(kPi * p2);
        const float w1 = s1 * s1;
        const float w2 = s2 * s2;

        const float d1 = 4.0f + p1 * windowSamples;
        const float d2 = 4.0f + p2 * windowSamples;

        const float shifted = (delay.readCubic(d1) * w1 + delay.readCubic(d2) * w2);
        return postLp.process(shifted);
    }

private:
    float sampleRate = 48000.0f;
    float windowSamples = 3264.0f;
    float phase = 0.0f;
    float cachedSemitones = 100.0f;
    float cachedRate = 0.0f;
    FractionalDelay delay;
    OnePoleLP postLp;
};

// Corrupted Analog Tape Warper + Pitch-Shifted 8x8 Householder FDN Abyssal Cavern Reverb
class DreadEffects {
public:
    static constexpr int kFdnLines = 8;

    void prepare(double sr) {
        sampleRate = static_cast<float>(std::max(sr, 8000.0));
        tapeChaos.prepare(sampleRate, 0.84f);
        dropoutAlpha = 1.0f - std::exp(-120.0f / sampleRate);

        // Tape warper delay buffers (~60 ms max)
        tapeDelayL.prepare(static_cast<int>(sampleRate * 0.08));
        tapeDelayR.prepare(static_cast<int>(sampleRate * 0.08));

        // 8x8 Householder FDN delay lines (mutually prime cavern reflections up to ~220 ms)
        for (int i = 0; i < kFdnLines; ++i) {
            fdnLines[static_cast<size_t>(i)].prepare(static_cast<int>(sampleRate * 0.25));
            fdnDamp[static_cast<size_t>(i)].reset();
        }

        // 6 dark ghost pitch shifters coupled into the FDN feedback network
        for (auto& ps : ghostShifters) {
            ps.prepare(sr);
        }

        tapeDcL.prepare(sampleRate);
        tapeDcR.prepare(sampleRate);
        dcL.prepare(sampleRate);
        dcR.prepare(sampleRate);
        reset();
    }

    void reset() noexcept {
        rng.seed(0xA511E9B3u);
        tapeChaos.reset();
        tapeDelayL.reset();
        tapeDelayR.reset();
        tapeLpL.reset();
        tapeLpR.reset();
        tapeDcL.reset();
        tapeDcR.reset();
        dropoutEnv = 1.0f;
        dropoutTarget = 1.0f;
        dropoutTimer = 0;
        wowPhase = 0.0f;
        flutterPhase = 0.0f;
        lfoPhase = 0.0f;
        cachedOxideHz = -1.0f;
        cachedDampHz = -1.0f;
        fdnActive = false;

        for (int i = 0; i < kFdnLines; ++i) {
            fdnLines[static_cast<size_t>(i)].reset();
            fdnDamp[static_cast<size_t>(i)].reset();
        }
        for (auto& ps : ghostShifters) ps.reset();
        dcL.reset();
        dcR.reset();
    }

    void process(float& ioL,
                 float& ioR,
                 float tapeCorrupt,
                 float abyssSize,
                 float ghostShift,
                 float fxMix,
                 bool abyssFreeze,
                 float dread) noexcept {
        // --- 1. Corrupted Analog Tape Warper ---
        const float effTape = clampf(tapeCorrupt + dread * 0.34f, 0.0f, 1.0f);

        tapeChaos.step(0.45f + effTape * 2.2f, sampleRate);
        wowPhase += kTwoPi * (0.38f + effTape * 0.85f) / sampleRate;
        if (wowPhase >= kTwoPi) wowPhase -= kTwoPi;
        flutterPhase += kTwoPi * (7.2f + effTape * 11.5f) / sampleRate;
        if (flutterPhase >= kTwoPi) flutterPhase -= kTwoPi;

        tapeDelayL.push(ioL);
        tapeDelayR.push(ioR);

        if (effTape > 0.005f) {
            const float baseMs = 6.0f + effTape * 12.0f;
            const float wowMs = (std::sin(wowPhase) * 0.65f + tapeChaos.getX() * 0.35f) * (effTape * effTape * 8.5f);
            const float flutterMs = std::sin(flutterPhase) * (effTape * 0.95f);

            const float delaySampL = clampf((baseMs + wowMs + flutterMs) * 0.001f * sampleRate, 2.0f, sampleRate * 0.055f);
            const float delaySampR = clampf((baseMs + wowMs * 0.92f - flutterMs + tapeChaos.getY() * effTape * 1.4f) * 0.001f * sampleRate,
                                            2.0f, sampleRate * 0.055f);

            float tL = tapeDelayL.readCubic(delaySampL);
            float tR = tapeDelayR.readCubic(delaySampR);

            // Stochastic tape dropout stutter (worn oxide flaking)
            if (dropoutTimer <= 0) {
                const float dropoutProb = (effTape * effTape) * (2.5f / sampleRate);
                if (rng.nextUnit() < dropoutProb) {
                    dropoutTarget = 0.18f + 0.45f * rng.nextUnit();
                    dropoutTimer = static_cast<int>((0.018f + 0.065f * rng.nextUnit()) * sampleRate);
                } else {
                    dropoutTarget = 1.0f;
                }
            } else {
                --dropoutTimer;
                if (dropoutTimer == 0) dropoutTarget = 1.0f;
            }
            dropoutEnv += (dropoutTarget - dropoutEnv) * dropoutAlpha;

            // Dark oxide asymmetric saturation + immediate DC blocker BEFORE FDN
            const float satDrive = 1.0f + effTape * 2.4f + dread * 0.9f;
            const float bias = effTape * 0.09f;
            tL = (fastTanh((tL + bias) * satDrive) - fastTanh(bias * satDrive)) / (0.85f + satDrive * 0.35f);
            tR = (fastTanh((tR - bias) * satDrive) - fastTanh(-bias * satDrive)) / (0.85f + satDrive * 0.35f);
            tL = tapeDcL.process(tL);
            tR = tapeDcR.process(tR);

            const float oxideCutoff = clampf(15500.0f - effTape * 10800.0f - dread * 1800.0f, 1800.0f, 16000.0f);
            if (std::abs(oxideCutoff - cachedOxideHz) > 0.5f) {
                cachedOxideHz = oxideCutoff;
                const float a = 1.0f - std::exp(-kTwoPi * clampf(oxideCutoff, 1.0f, sampleRate * 0.45f) / sampleRate);
                tapeLpL.setCoeff(a);
                tapeLpR.setCoeff(a);
            }

            // Subtle analog tape hiss
            const float hiss = rng.nextBipolar() * effTape * effTape * 0.0045f;
            tL = (tapeLpL.process(tL) + hiss) * dropoutEnv;
            tR = (tapeLpR.process(tR) - hiss) * dropoutEnv;

            const float tapeBlend = clampf(effTape * 1.35f, 0.0f, 1.0f);
            ioL = lerpf(ioL, tL, tapeBlend);
            ioR = lerpf(ioR, tR, tapeBlend);
        }

        // --- 2. Pitch-Shifted Abyssal Cavern (8x8 Householder FDN Reverb) ---
        // Note: when effMix == 0 (strictly dry), bypass idle FDN & 6 pitch shifters to save CPU!
        // effMix is continuous in fxMix and dread (DREAD alone adds up to 22 % wet).
        const float effMix = clampf(fxMix + dread * 0.22f, 0.0f, 0.92f);
        if (effMix <= 1.0e-5f && !fdnActive) {
            ioL = softLimit(sanitize(dcL.process(ioL)));
            ioR = softLimit(sanitize(dcR.process(ioR)));
            return;
        }
        if (effMix > 1.0e-5f) {
            fdnActive = true;
        }

        const float effSize = clampf(abyssSize + dread * 0.16f, 0.05f, 1.0f);
        const float effGhost = clampf(ghostShift + dread * 0.28f, 0.0f, 1.0f);

        // Mutually prime base cavern lengths (ms)
        static constexpr std::array<float, kFdnLines> kBaseMs = {
            29.3f, 37.1f, 43.7f, 53.3f, 61.9f, 71.1f, 83.7f, 97.3f
        };
        const float sizeScale = 0.45f + effSize * 1.45f;
        const float msScale = 0.001f * sampleRate;

        lfoPhase += kTwoPi * 0.31f / sampleRate;
        if (lfoPhase >= kTwoPi) lfoPhase -= kTwoPi;

        // SR-invariant ms-based FDN modulation depth (~0.045..0.160 ms) + Cubic Hermite read
        const float modDepthSamp = (0.045f + effSize * 0.115f) * msScale;
        std::array<float, kFdnLines> taps{};
        float sum = 0.0f;
        float maxTapAbs = 0.0f;
        for (int i = 0; i < kFdnLines; ++i) {
            const float mod = std::sin(lfoPhase + static_cast<float>(i) * 0.7854f) * modDepthSamp;
            const float dSamp = clampf(kBaseMs[static_cast<size_t>(i)] * sizeScale * msScale + mod,
                                       8.0f, sampleRate * 0.23f);
            taps[static_cast<size_t>(i)] = fdnLines[static_cast<size_t>(i)].readCubic(dSamp);
            sum += taps[static_cast<size_t>(i)];
            maxTapAbs = std::max(maxTapAbs, std::abs(taps[static_cast<size_t>(i)]));
        }

        // Lossless orthogonal 8x8 Householder matrix: H(x)_i = x_i - (2/8) * sum(x)
        const float householderMean = sum * 0.25f;

        // Feedback gain & damping
        const bool isFrozen = abyssFreeze || (abyssSize >= 0.985f);
        const float feedback = isFrozen ? 0.9965f : clampf(0.68f + effSize * 0.30f, 0.60f, 0.980f);
        const float dampHz = isFrozen
                                 ? 3600.0f
                                 : clampf(8200.0f - effSize * 2400.0f - effGhost * 3600.0f - dread * 1400.0f, 750.0f, 8800.0f);
        const float inInject = isFrozen ? 0.05f : 0.65f;

        // Hoisted FDN damping exp() calculation: compute once for all 8 lines when dampHz changes
        if (std::abs(dampHz - cachedDampHz) > 0.5f) {
            cachedDampHz = dampHz;
            const float a = 1.0f - std::exp(-kTwoPi * clampf(dampHz, 1.0f, sampleRate * 0.45f) / sampleRate);
            for (int i = 0; i < kFdnLines; ++i) {
                fdnDamp[static_cast<size_t>(i)].setCoeff(a);
            }
        }

        // Smooth continuous ghost pitch shift interval (no discontinuous jumps at 0.35 / 0.70)
        float ghostSemiA = -1.0f;
        float ghostSemiB = -6.0f;
        if (effGhost < 0.35f) {
            const float u = effGhost / 0.35f;
            ghostSemiA = lerpf(-0.35f, -1.0f, u);
            ghostSemiB = lerpf(-1.0f, -2.0f, u);
        } else if (effGhost < 0.70f) {
            const float u = (effGhost - 0.35f) / 0.35f;
            ghostSemiA = lerpf(-1.0f, -6.0f, u);
            ghostSemiB = lerpf(-2.0f, -1.0f, u);
        } else {
            const float u = (effGhost - 0.70f) / 0.30f;
            ghostSemiA = lerpf(-6.0f, -12.0f, u);
            ghostSemiB = lerpf(-1.0f, -6.0f, u);
        }
        const float ghostBlend = effGhost * 0.80f;

        float wetL = 0.0f;
        float wetR = 0.0f;

        for (int i = 0; i < kFdnLines; ++i) {
            float scattered = taps[static_cast<size_t>(i)] - householderMean;

            // Inject dark downward-shifted ghost feedback into 6 of the 8 FDN channels
            if (i < 6 && effGhost > 0.02f) {
                const float semi = (i & 1) ? ghostSemiB : ghostSemiA;
                const float shifted = ghostShifters[static_cast<size_t>(i)].process(scattered, semi);
                scattered = lerpf(scattered, shifted, ghostBlend);
            }

            float damped = fdnDamp[static_cast<size_t>(i)].process(scattered);

            const float src = (effMix <= 1.0e-5f) ? 0.0f : (((i & 1) == 0) ? ioL : ioR);
            const float nextVal = fastTanh((damped * feedback + src * inInject) * 0.85f) * 1.176f;
            fdnLines[static_cast<size_t>(i)].push(nextVal);

            // Balanced stereo decorrelation tap sum
            if ((i & 1) == 0) {
                wetL += taps[static_cast<size_t>(i)] * ((i & 2) ? 0.42f : -0.42f);
                wetR += taps[static_cast<size_t>(i)] * 0.16f;
            } else {
                wetR += taps[static_cast<size_t>(i)] * ((i & 2) ? -0.42f : 0.42f);
                wetL += taps[static_cast<size_t>(i)] * 0.16f;
            }
        }

        if (effMix <= 1.0e-5f && maxTapAbs < 1.0e-6f) {
            fdnActive = false;
        }

        const float outL = lerpf(ioL, wetL * 1.15f, effMix);
        const float outR = lerpf(ioR, wetR * 1.15f, effMix);

        ioL = softLimit(sanitize(dcL.process(outL)));
        ioR = softLimit(sanitize(dcR.process(outR)));
    }

private:
    float sampleRate = 48000.0f;
    float dropoutAlpha = 0.0025f;
    float cachedOxideHz = -1.0f;
    float cachedDampHz = -1.0f;
    bool fdnActive = false;

    FractionalDelay tapeDelayL, tapeDelayR;
    OnePoleLP tapeLpL, tapeLpR;
    DCBlocker tapeDcL, tapeDcR;
    ChaosLFO tapeChaos;
    FastRng rng;

    float dropoutEnv = 1.0f;
    float dropoutTarget = 1.0f;
    int dropoutTimer = 0;
    float wowPhase = 0.0f;
    float flutterPhase = 0.0f;
    float lfoPhase = 0.0f;

    std::array<FractionalDelay, kFdnLines> fdnLines;
    std::array<OnePoleLP, kFdnLines> fdnDamp;
    std::array<DarkPitchShifter, 6> ghostShifters;

    DCBlocker dcL, dcR;
};

} // namespace dreadx::dsp
