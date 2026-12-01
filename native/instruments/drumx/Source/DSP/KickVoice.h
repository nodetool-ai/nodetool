#pragma once

#include "DrumVoice.h"
#include "MembraneSynth.h"

namespace drumx {

// Physical Acoustic Kick Drum Engine (22" Maple/Birch Shell + Felt/Wood Beater)
// Clean, massive, phase-coherent low end with zero harsh distortion.
class KickVoice final : public DrumVoice {
public:
    void prepare(float sampleRate) override {
        DrumVoice::prepare(sampleRate);
        membrane.prepare(sr);
        shellResonator.reset();
        beaterHp.reset();
        beaterBp.reset();
        bodyLowShelf.reset();
        subPhase = 0.0f;
    }

    void reset() override {
        DrumVoice::reset();
        membrane.reset();
        shellResonator.reset();
        beaterHp.reset();
        beaterBp.reset();
        bodyLowShelf.reset();
        bodyEnv = 0.0f;
        clickEnv = 0.0f;
        subPhase = 0.0f;
        pitchEnvFast = 0.0f;
        pitchEnvSlow = 0.0f;
    }

    void trigger(float velocity, const VoiceParams& p) override {
        active = true;
        vel = clampf(velocity, 0.05f, 1.0f);

        float pitchJitter = 1.0f + rng.nextBipolar() * 0.004f;
        float tuneRatio = semitonesToRatio(p.tune) * pitchJitter;

        // Classic fat 22" acoustic kick fundamental ~52 Hz
        f0 = clampf(52.0f * tuneRatio, 30.0f, 120.0f);

        float decaySec = lerpf(0.14f, 0.78f, p.decay * p.decay * 0.55f + p.decay * 0.45f);

        // Smooth dual-stage physical pitch glide (170 Hz -> 52 Hz chest thump)
        pitchEnvFast = 1.0f;
        pitchEnvSlow = 1.0f;
        float fastMs = lerpf(14.0f, 7.0f, p.pitchEnv);
        float slowMs = lerpf(45.0f, 95.0f, p.decay);
        pitchFastDecay = std::exp(-1.0f / (fastMs * 0.001f * sr));
        pitchSlowDecay = std::exp(-1.0f / (slowMs * 0.001f * sr));
        pitchDropFastHz = f0 * lerpf(1.1f, 3.8f, p.pitchEnv) * (0.55f + 0.45f * vel);
        pitchDropSlowHz = f0 * lerpf(0.20f, 0.72f, p.pitchEnv);

        // Clean 0.6ms attack ramp eliminates digital click while keeping explosive punch
        bodyEnv = 1.0f;
        bodyAttack = 0.0f;
        bodyAttackInc = 1.0f / std::max(1.0f, 0.0006f * sr);
        bodyDecayCoeff = std::exp(-6.907755f / (decaySec * sr));

        subPhase = 0.0f;

        // 8-mode circular batter membrane (clean momentum-normalized excitation)
        float strikePos = lerpf(0.12f, 0.34f, p.tone);
        membrane.trigger(f0 * 1.03f, decaySec * 0.68f, strikePos, vel,
                         0.016f, lerpf(0.35f, 1.25f, p.pitchEnv), 18.0f,
                         0.30f + 0.40f * p.body, 0.05f);

        // Hertzian felt/wood beater pulse
        float beaterMs = lerpf(2.8f, 0.80f, p.tone);
        float hardness = lerpf(1.1f, 2.2f, p.tone);
        beaterExciter.trigger(vel, beaterMs, sr, hardness);

        // Maple shell Helmholtz air cavity (~112 Hz warm wood knock)
        shellResonator.setFreqAndDecay(f0 * 2.15f, lerpf(0.055f, 0.14f, p.body), sr, 0.45f + 0.45f * p.body);

        // Crisp felt/plastic beater patch transient
        clickEnv = vel;
        float clickMs = lerpf(7.5f, 2.8f, p.tone);
        clickDecayCoeff = std::exp(-1.0f / (clickMs * 0.001f * sr));
        float clickFreq = lerpf(1600.0f, 4400.0f, p.tone) * (0.85f + 0.3f * vel);
        beaterBp.setParams(SvfFilter::Type::BandPass, clickFreq, 1.25f, sr);
        beaterHp.setParams(SvfFilter::Type::HighPass, 420.0f, 0.707f, sr);

        bodyLowShelf.setParams(SvfFilter::Type::LowShelf, f0 * 1.4f, 0.75f, sr, 1.5f + 3.0f * p.body);
    }

    void processSample(const VoiceParams& p, float& outL, float& outR) override {
        if (!active) {
            outL = outR = 0.0f;
            return;
        }

        float beaterImpulse = 0.0f, beaterPeak = 0.0f;
        beaterExciter.process(beaterImpulse, beaterPeak);
        float noise = rng.nextGaussian();

        // 1. Cleanly normalized circular membrane + maple shell cavity
        float memEnergy = 0.0f;
        float memOut = membrane.process(beaterImpulse * 0.55f, memEnergy);
        float shellOut = shellResonator.process(beaterImpulse * 0.65f);

        // 2. Phase-coherent fundamental chest-thump body
        float instFreq = f0 + pitchDropFastHz * pitchEnvFast + pitchDropSlowHz * pitchEnvSlow;
        subPhase += instFreq / sr;
        if (subPhase >= 1.0f) subPhase -= 1.0f;

        pitchEnvFast *= pitchFastDecay;
        pitchEnvSlow *= pitchSlowDecay;

        bodyAttack = std::min(1.0f, bodyAttack + bodyAttackInc);
        float env = bodyAttack * bodyEnv;
        bodyEnv *= bodyDecayCoeff;

        float s1 = std::sin(kTwoPi * subPhase);
        float s2 = std::sin(kTwoPi * subPhase * 2.0f);
        float chestBody = (s1 + (0.08f + 0.09f * p.body) * s2) * env * vel;

        // 3. Crisp felt/plastic beater attack click (cuts cleanly through any speakers)
        float rawClick = beaterPeak * 0.75f + noise * clickEnv * 0.42f;
        float clickSnap = (beaterBp.process(rawClick) * 1.35f + beaterHp.process(beaterPeak) * 0.45f)
                          * (0.20f + 1.10f * p.snap);
        clickEnv *= clickDecayCoeff;

        // 4. Balanced studio gain staging (fat, commanding low-end peaking around -2.5 dBFS)
        float subWeight = 0.62f + 0.36f * p.body;
        float mixed = chestBody * subWeight
                    + memOut * (0.34f + 0.18f * p.tone)
                    + shellOut * (0.28f + 0.22f * p.body)
                    + clickSnap * 0.68f;

        mixed = bodyLowShelf.process(mixed);

        float stereoDetail = clickSnap * 0.04f;
        applyChannelStrip(mixed + stereoDetail, mixed - stereoDetail, p, outL, outR);

        if (bodyEnv < 1.0e-4f && memEnergy < 1.0e-7f && clickEnv < 1.0e-4f) {
            active = false;
        }
    }

private:
    MembraneSynth<8> membrane;
    HertzianExciter beaterExciter;
    ModalResonator shellResonator;
    SvfFilter beaterBp, beaterHp, bodyLowShelf;

    float f0 = 52.0f;
    float vel = 1.0f;
    float subPhase = 0.0f;
    float bodyEnv = 0.0f;
    float bodyAttack = 0.0f;
    float bodyAttackInc = 0.05f;
    float bodyDecayCoeff = 0.999f;
    float pitchEnvFast = 0.0f;
    float pitchEnvSlow = 0.0f;
    float pitchFastDecay = 0.99f;
    float pitchSlowDecay = 0.999f;
    float pitchDropFastHz = 120.0f;
    float pitchDropSlowHz = 25.0f;
    float clickEnv = 0.0f;
    float clickDecayCoeff = 0.99f;
};

} // namespace drumx
