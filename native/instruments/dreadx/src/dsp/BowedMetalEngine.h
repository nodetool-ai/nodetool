#pragma once

#include "DreadMath.h"
#include <array>
#include <cmath>

namespace dreadx::dsp {

enum class MetalModel : int {
    Waterphone = 0,
    BowedMetal = 1,
    SpringTank = 2
};

// Layer A: Physical Bowed Metal / Waterphone / Apprehension Ruler & Spring Tank Engine
class BowedMetalEngine {
public:
    static constexpr int kNumModes = 10;
    static constexpr int kSpringAllpasses = 8;

    void prepare(double sr, uint32_t rngSeed = 0x517CC1B7u) {
        sampleRate = static_cast<float>(std::max(sr, 8000.0));
        initialSeed = rngSeed;
        chaos.prepare(sampleRate, static_cast<float>(rngSeed & 0xFFu) * 0.13f);
        springDelayA.prepare(static_cast<int>(sampleRate * 0.18));
        springDelayB.prepare(static_cast<int>(sampleRate * 0.18));
        dcL.prepare(sampleRate);
        dcR.prepare(sampleRate);
        rulerDropDecay = std::exp(-14.0f / sampleRate);
        pluckDecaySpring = std::exp(-38.0f / sampleRate);
        pluckDecayMetal = std::exp(-16.0f / sampleRate);
        reset();
    }

    void reset() noexcept {
        rng.seed(initialSeed);
        chaos.reset();
        for (auto& m : modes) m.reset();
        for (auto& ap : springApA) ap.reset();
        for (auto& ap : springApB) ap.reset();
        springDelayA.reset();
        springDelayB.reset();
        cavitySvf.reset();
        bowFilter.reset();
        springLpA.reset();
        springLpB.reset();
        dcL.reset();
        dcR.reset();
        sloshPhase = 0.0f;
        tremorPhase = 0.0f;
        lastFeedbackVel = 0.0f;
        pluckImpulseEnv = 0.0f;
        rulerPitchDrop = 0.0f;
        modeUpdateCounter = 0;
        cachedBowHz = -1.0f;
        cachedSpringHz = -1.0f;
    }

    void trigger(float freqHz, float velocity, MetalModel model) noexcept {
        baseFreq = clampf(freqHz, 24.0f, 3200.0f);
        noteVelocity = clampf(velocity, 0.15f, 1.0f);
        currentModel = model;
        // Initial physical contact transient (bow rosin catch / ruler pluck / spring mallet)
        pluckImpulseEnv = 0.45f + 0.55f * noteVelocity;
        rulerPitchDrop = (model == MetalModel::SpringTank) ? 0.18f * noteVelocity : 0.0f;
        modeUpdateCounter = 0; // force immediate modal tuning on first sample
    }

    void setPitch(float freqHz) noexcept {
        baseFreq = clampf(freqHz, 24.0f, 3200.0f);
    }

    // Processes one stereo sample of Layer A
    void process(MetalModel model,
                 float bowPressure,
                 float sloshWarp,
                 float dissonance,
                 float metallicDecay,
                 float dread,
                 float& outL,
                 float& outR) noexcept {
        currentModel = model;

        // Effective tension escalations driven by the DREAD macro
        const float effPressure = clampf(bowPressure + dread * 0.42f, 0.05f, 1.0f);
        const float effSlosh = clampf(sloshWarp + dread * 0.35f, 0.0f, 1.0f);
        const float effDiss = clampf(dissonance + dread * 0.38f, 0.0f, 1.0f);
        const float decaySec = 0.25f + metallicDecay * 3.8f + dread * 0.9f;

        // Advance organic chaos & sloshing water pendulum
        const float sloshRate = 0.22f + effSlosh * 1.65f + dread * 0.55f;
        chaos.step(sloshRate, sampleRate);
        sloshPhase += kTwoPi * (0.28f + effSlosh * 1.15f) / sampleRate;
        if (sloshPhase >= kTwoPi) sloshPhase -= kTwoPi;

        tremorPhase += kTwoPi * (3.2f + effPressure * 5.8f) / sampleRate;
        if (tremorPhase >= kTwoPi) tremorPhase -= kTwoPi;

        // Sloshing pitch warp ratio (for Waterphone water cavity & metallic tension bend)
        const float sloshWave = 0.62f * std::sin(sloshPhase) + 0.38f * chaos.getX();
        float pitchMult = 1.0f;
        if (model == MetalModel::Waterphone) {
            // Unmistakable eerie Waterphone fluid pitch glissando (+/- 0.25 to +/- 4.8 semitones)
            const float semitones = sloshWave * (0.25f + effSlosh * 4.55f);
            pitchMult = std::pow(2.0f, semitones / 12.0f);
        } else if (model == MetalModel::BowedMetal) {
            // Subtle thermal/bending sheet-metal pitch sag + chaotic screech wobble
            const float semitones = sloshWave * (0.08f + effSlosh * 1.35f);
            pitchMult = std::pow(2.0f, semitones / 12.0f);
        } else {
            // SpringTank: initial ruler tension pitch-drop + slow mechanical wobble
            rulerPitchDrop = flushDenormal(rulerPitchDrop * rulerDropDecay);
            const float semitones = sloshWave * (0.12f + effSlosh * 1.6f) - rulerPitchDrop * 3.2f;
            pitchMult = std::pow(2.0f, semitones / 12.0f);
        }

        // Refresh modal frequencies every 8 samples (smooth & very CPU efficient)
        if ((modeUpdateCounter & 7) == 0) {
            updateModes(model, baseFreq * pitchMult, effDiss, decaySec);
        }
        ++modeUpdateCounter;

        // --- Nonlinear Stick-Slip Bow / Mallet Exciter ---
        // Slow bow stroke velocity with slight hand tremor
        const float bowVel = (0.18f + effPressure * 0.85f) * (0.82f + 0.18f * std::sin(tremorPhase));
        const float vRel = bowVel - lastFeedbackVel * (0.55f + effPressure * 0.65f);

        // Friedlander-style stick-slip friction curve: high static grip, sharp slip release
        const float muStat = 0.95f + effPressure * 0.85f;
        const float muDyn = 0.24f;
        const float kSlip = 3.6f + effPressure * 5.2f;
        const float friction = (muDyn + (muStat - muDyn) / (1.0f + kSlip * std::abs(vRel))) * (vRel >= 0.0f ? 1.0f : -1.0f);

        // Rosin micro-chatter noise + self-exciting impulse
        const float noise = rng.nextBipolar();
        const float rosinGrit = noise * (0.09f + effPressure * 0.34f + dread * 0.16f);

        // Decaying attack transient (initial bow bite / ruler pluck / spring mallet strike)
        float transient = 0.0f;
        if (pluckImpulseEnv > 1.0e-4f) {
            transient = noise * pluckImpulseEnv * (model == MetalModel::SpringTank ? 1.65f : 0.75f);
            pluckImpulseEnv = flushDenormal(pluckImpulseEnv * (model == MetalModel::SpringTank ? pluckDecaySpring : pluckDecayMetal));
        }

        // Band-shape bow excitation (cached cutoff avoids redundant exp())
        const float bowHz = 950.0f + effPressure * 4600.0f + dread * 2400.0f;
        if (std::abs(bowHz - cachedBowHz) > 0.5f) {
            cachedBowHz = bowHz;
            bowFilter.setCutoff(bowHz, sampleRate);
        }
        const float rawExcite = bowFilter.process((friction * 0.42f + rosinGrit) * noteVelocity + transient);

        // --- Model-Specific Physical Resonator Bank ---
        float sumL = 0.0f;
        float sumR = 0.0f;
        float velFeedback = 0.0f;

        if (model == MetalModel::Waterphone) {
            // Waterphone: 4 primary cantilever modes + 4 sympathetic rod modes + 2 bronze bowl modes
            float lowModeEnergy = 0.0f;
            for (int i = 0; i < kNumModes; ++i) {
                const float modeDrive = rawExcite * modeWeights[static_cast<size_t>(i)];
                const float y = modes[static_cast<size_t>(i)].process(modeDrive);
                const float pan = modePans[static_cast<size_t>(i)];
                sumL += y * (1.0f - pan);
                sumR += y * pan;
                if (i < 4) {
                    velFeedback += modes[static_cast<size_t>(i)].velocity() * 0.32f;
                    lowModeEnergy += y;
                }
            }

            // Coupled sloshing water cavity formant filter (resonates liquid reflections inside bowl)
            const float cavFreq = clampf(420.0f + (sloshWave * 0.5f + 0.5f) * (920.0f + effSlosh * 780.0f),
                                         220.0f, 2600.0f);
            cavitySvf.setParams(cavFreq, 2.2f + effSlosh * 3.4f, sampleRate);
            const float cavRes = cavitySvf.processBP((sumL + sumR) * 0.5f);
            sumL = sumL * 0.76f + cavRes * 0.42f;
            sumR = sumR * 0.76f - cavRes * 0.34f + lowModeEnergy * 0.08f;
        } else if (model == MetalModel::BowedMetal) {
            // Bowed Cymbal / Sheet Metal: 10-mode dense inharmonic plate with Föppl-von Kármán cubic shimmer
            float lowSum = 0.0f;
            for (int i = 0; i < 5; ++i) {
                const float y = modes[static_cast<size_t>(i)].process(rawExcite * modeWeights[static_cast<size_t>(i)]);
                const float pan = modePans[static_cast<size_t>(i)];
                sumL += y * (1.0f - pan);
                sumR += y * pan;
                lowSum += y;
                velFeedback += modes[static_cast<size_t>(i)].velocity() * 0.24f;
            }
            // Nonlinear Föppl-von Kármán geometric coupling: v^3 energy transfer into upper metallic screech modes
            const float fvkNonlin = fastTanh(lowSum * (1.4f + effPressure * 2.2f));
            const float fvkCubic = fvkNonlin * fvkNonlin * fvkNonlin * (0.45f + effPressure * 0.95f + dread * 0.65f);
            const float upperDrive = rawExcite * 0.75f + fvkCubic;
            for (int i = 5; i < kNumModes; ++i) {
                const float y = modes[static_cast<size_t>(i)].process(upperDrive * modeWeights[static_cast<size_t>(i)]);
                const float pan = modePans[static_cast<size_t>(i)];
                sumL += y * (1.0f - pan);
                sumR += y * pan;
                velFeedback += modes[static_cast<size_t>(i)].velocity() * 0.12f;
            }
        } else {
            // Apprehension Rulers & Dispersive Acoustic Spring Tank
            float rulerSum = 0.0f;
            for (int i = 0; i < 6; ++i) {
                const float y = modes[static_cast<size_t>(i)].process(rawExcite * modeWeights[static_cast<size_t>(i)]);
                const float pan = modePans[static_cast<size_t>(i)];
                sumL += y * (1.0f - pan) * 0.72f;
                sumR += y * pan * 0.72f;
                rulerSum += y;
                velFeedback += modes[static_cast<size_t>(i)].velocity() * 0.22f;
            }

            // Dual dispersive acoustic spring tank loops (SR-invariant ms modulation depth)
            const float springDelayTimeA = clampf(sampleRate / std::max(baseFreq * 0.5f, 22.0f),
                                                  sampleRate * 0.006f, sampleRate * 0.085f);
            const float springDelayTimeB = clampf(springDelayTimeA * (1.37f + effDiss * 0.19f),
                                                  sampleRate * 0.008f, sampleRate * 0.12f);
            const float msScale = sampleRate * 0.001f;
            const float modA = chaos.getX() * (0.052f + effSlosh * 0.375f) * msScale;
            const float modB = chaos.getY() * (0.062f + effSlosh * 0.458f) * msScale;

            float sA = springDelayA.readCubic(springDelayTimeA + modA);
            float sB = springDelayB.readCubic(springDelayTimeB + modB);

            // Cascade of 8 allpass dispersion stages creates characteristic spring chirp/twang
            const float dispCoeff = 0.58f + effSlosh * 0.22f;
            for (int k = 0; k < kSpringAllpasses; ++k) {
                sA = springApA[static_cast<size_t>(k)].process(sA, dispCoeff);
                sB = springApB[static_cast<size_t>(k)].process(sB, dispCoeff * 0.94f);
            }

            const float spHzA = 1600.0f + effPressure * 3400.0f;
            if (std::abs(spHzA - cachedSpringHz) > 0.5f) {
                cachedSpringHz = spHzA;
                springLpA.setCutoff(spHzA, sampleRate);
                springLpB.setCutoff(1350.0f + effPressure * 2900.0f, sampleRate);
            }
            sA = springLpA.process(sA);
            sB = springLpB.process(sB);

            const float springFb = clampf(0.58f + metallicDecay * 0.34f + dread * 0.04f, 0.45f, 0.945f);
            const float springIn = rawExcite * 0.70f + rulerSum * 0.38f;
            springDelayA.push(fastTanh(springIn + sA * springFb + sB * 0.14f));
            springDelayB.push(fastTanh(springIn * 0.85f + sB * springFb - sA * 0.14f));

            sumL += sA * 0.65f + sB * 0.22f;
            sumR += sB * 0.65f + sA * 0.22f;
        }

        lastFeedbackVel = clampf(velFeedback, -2.5f, 2.5f);

        // Gentle metallic saturation & DC block
        outL = dcL.process(fastTanh(sumL * 0.62f));
        outR = dcR.process(fastTanh(sumR * 0.62f));
    }

private:
    void updateModes(MetalModel model, float f0, float dissonance, float decaySec) noexcept {
        // Inharmonic modal tables derived from physical beam/plate acoustics
        // Waterphone: Euler-Bernoulli cantilever beam modes (1.00, 6.27, 17.55, 34.39) + adjacent coupled rods + bronze bowl
        static constexpr std::array<float, kNumModes> kWaterphoneRatios = {
            1.00f, 6.27f, 17.55f, 34.39f,
            1.414f, 2.756f, 4.38f, 9.12f,
            0.50f, 0.749f
        };
        static constexpr std::array<float, kNumModes> kWaterphoneWeights = {
            0.95f, 0.88f, 0.62f, 0.38f,
            0.48f, 0.54f, 0.42f, 0.34f,
            0.35f, 0.28f
        };

        // Bowed Cymbal / Sheet Metal: 10-mode dense inharmonic circular plate ratios
        static constexpr std::array<float, kNumModes> kPlateRatios = {
            1.00f, 1.593f, 2.136f, 2.296f, 2.653f,
            2.918f, 3.156f, 3.600f, 4.060f, 4.824f
        };
        static constexpr std::array<float, kNumModes> kPlateWeights = {
            0.85f, 0.76f, 0.72f, 0.68f, 0.64f,
            0.60f, 0.56f, 0.52f, 0.46f, 0.40f
        };

        // Apprehension Rulers: stiff clamped steel ruler bar modes
        static constexpr std::array<float, kNumModes> kRulerRatios = {
            1.00f, 2.756f, 5.404f, 8.933f, 13.344f, 18.64f,
            1.06f, 2.91f, 5.71f, 9.42f
        };
        static constexpr std::array<float, kNumModes> kRulerWeights = {
            0.95f, 0.78f, 0.62f, 0.48f, 0.36f, 0.28f,
            0.30f, 0.24f, 0.18f, 0.14f
        };

        static constexpr std::array<float, kNumModes> kPans = {
            0.42f, 0.64f, 0.28f, 0.76f, 0.55f,
            0.34f, 0.71f, 0.22f, 0.50f, 0.60f
        };

        const auto& ratios = (model == MetalModel::Waterphone)
                                 ? kWaterphoneRatios
                                 : (model == MetalModel::BowedMetal ? kPlateRatios : kRulerRatios);
        const auto& weights = (model == MetalModel::Waterphone)
                                  ? kWaterphoneWeights
                                  : (model == MetalModel::BowedMetal ? kPlateWeights : kRulerWeights);

        for (int i = 0; i < kNumModes; ++i) {
            // Dissonance warps upper modes into unsettling microtonal/tritone stretches
            const float stretch = 1.0f + dissonance * 0.11f * static_cast<float>(i % 4) * ((i & 1) ? 1.0f : -0.65f);
            float modeFreq = f0 * ratios[static_cast<size_t>(i)] * stretch;

            // Keep Waterphone cantilever upper modes singing smoothly in the eerie 200-9500 Hz range
            if (model == MetalModel::Waterphone && i >= 2 && modeFreq > 9500.0f) {
                modeFreq *= 0.5f;
            }

            // Higher modes naturally damp slightly faster than low modes
            const float modeDecay = decaySec / (1.0f + 0.14f * static_cast<float>(i));
            modes[static_cast<size_t>(i)].setParams(modeFreq, modeDecay, sampleRate);
            modeWeights[static_cast<size_t>(i)] = weights[static_cast<size_t>(i)];
            modePans[static_cast<size_t>(i)] = kPans[static_cast<size_t>(i)];
        }
    }

    float sampleRate = 48000.0f;
    uint32_t initialSeed = 0x517CC1B7u;
    float rulerDropDecay = 0.9997f;
    float pluckDecaySpring = 0.9992f;
    float pluckDecayMetal = 0.9996f;
    float cachedBowHz = -1.0f;
    float cachedSpringHz = -1.0f;
    float baseFreq = 130.81f;
    float noteVelocity = 0.8f;
    MetalModel currentModel = MetalModel::Waterphone;

    std::array<ModalResonator, kNumModes> modes;
    std::array<float, kNumModes> modeWeights{};
    std::array<float, kNumModes> modePans{};

    FractionalDelay springDelayA, springDelayB;
    std::array<Allpass1, kSpringAllpasses> springApA;
    std::array<Allpass1, kSpringAllpasses> springApB;
    OnePoleLP springLpA, springLpB;

    TptSvf cavitySvf;
    OnePoleLP bowFilter;
    DCBlocker dcL, dcR;
    ChaosLFO chaos;
    FastRng rng;

    float sloshPhase = 0.0f;
    float tremorPhase = 0.0f;
    float lastFeedbackVel = 0.0f;
    float pluckImpulseEnv = 0.0f;
    float rulerPitchDrop = 0.0f;
    int modeUpdateCounter = 0;
};

} // namespace dreadx::dsp
