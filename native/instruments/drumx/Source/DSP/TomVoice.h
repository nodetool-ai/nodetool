#pragma once

#include "DrumVoice.h"
#include "MembraneSynth.h"

namespace drumx {

// Physical Acoustic Tom Engine (16" Floor Tom / 12" Rack Tom)
// Clean, lush, singing circular membranes with smooth nonlinear tension bloom and warm maple shell.
class TomVoice final : public DrumVoice {
public:
    explicit TomVoice(float defaultFundamentalHz = 95.0f) : defaultF0(defaultFundamentalHz) {}

    void prepare(float sampleRate) override {
        DrumVoice::prepare(sampleRate);
        membrane.prepare(sr);
        shellCavity.reset();
        shellWood.reset();
        stickBp.reset();
        warmthShelf.reset();
    }

    void reset() override {
        DrumVoice::reset();
        membrane.reset();
        shellCavity.reset();
        shellWood.reset();
        bodyEnv = 0.0f;
        pitchEnv = 0.0f;
        stickEnv = 0.0f;
        bodyPhase = 0.0f;
    }

    void trigger(float velocity, const VoiceParams& p) override {
        active = true;
        vel = clampf(velocity, 0.05f, 1.0f);

        float pitchJitter = 1.0f + rng.nextBipolar() * 0.006f;
        float posJitter = rng.nextBipolar() * 0.03f;
        float tuneRatio = semitonesToRatio(p.tune) * pitchJitter;

        f0 = clampf(defaultF0 * tuneRatio, 45.0f, 340.0f);
        float decaySec = lerpf(0.18f, 0.90f, p.decay);
        float strikePos = clampf(lerpf(0.15f, 0.55f, p.tone) + posJitter, 0.08f, 0.82f);

        float tensionBend = lerpf(0.14f, 0.78f, p.pitchEnv);
        membrane.trigger(f0, decaySec, strikePos, vel,
                         0.018f, tensionBend, lerpf(24.0f, 56.0f, p.decay),
                         0.38f + 0.45f * p.body, 0.05f);

        bodyPhase = 0.0f;
        pitchEnv = 1.0f;
        pitchDecay = std::exp(-1.0f / (lerpf(22.0f, 52.0f, p.decay) * 0.001f * sr));
        pitchDropHz = f0 * lerpf(0.16f, 0.70f, p.pitchEnv) * (0.45f + 0.55f * vel);

        bodyEnv = vel;
        bodyAttack = 0.0f;
        bodyAttackInc = 1.0f / std::max(1.0f, 0.0005f * sr);
        bodyDecayCoeff = std::exp(-6.907755f / (decaySec * 0.90f * sr));

        stickExciter.trigger(vel, lerpf(1.6f, 0.65f, p.snap), sr, lerpf(1.2f, 2.1f, p.snap));
        stickEnv = vel;
        stickDecayCoeff = std::exp(-1.0f / (0.0055f * sr));
        stickBp.setParams(SvfFilter::Type::BandPass, clampf(f0 * 9.0f + 1100.0f, 1200.0f, 5000.0f), 1.25f, sr);

        shellCavity.setFreqAndDecay(f0 * 1.56f, decaySec * 0.50f, sr, 0.28f + 0.36f * p.body);
        shellWood.setFreqAndDecay(f0 * 2.74f, decaySec * 0.26f, sr, 0.16f + 0.22f * p.body);

        warmthShelf.setParams(SvfFilter::Type::LowShelf, f0 * 1.35f, 0.75f, sr, 1.2f + 2.8f * p.body);
    }

    void processSample(const VoiceParams& p, float& outL, float& outR) override {
        if (!active) {
            outL = outR = 0.0f;
            return;
        }

        float stickImpulse = 0.0f, stickPeak = 0.0f;
        stickExciter.process(stickImpulse, stickPeak);
        float n = rng.nextGaussian();

        float memEnergy = 0.0f;
        float memOut = membrane.process(stickImpulse * 0.68f, memEnergy);

        float shellOut = shellCavity.process(stickImpulse * 0.62f) + shellWood.process(stickImpulse * 0.38f);

        float instF = f0 + pitchDropHz * pitchEnv;
        bodyPhase += instF / sr;
        if (bodyPhase >= 1.0f) bodyPhase -= 1.0f;
        pitchEnv *= pitchDecay;

        bodyAttack = std::min(1.0f, bodyAttack + bodyAttackInc);
        float bodySig = (std::sin(kTwoPi * bodyPhase) + 0.10f * std::sin(kTwoPi * bodyPhase * 2.0f)) * bodyEnv * bodyAttack;
        bodyEnv *= bodyDecayCoeff;

        float stickSig = stickBp.process(stickPeak * 0.60f + n * stickEnv * 0.28f) * (0.20f + 0.75f * p.snap);
        stickEnv *= stickDecayCoeff;

        float mixed = (memOut * 0.46f
                     + bodySig * (0.34f + 0.22f * p.body)
                     + shellOut * (0.20f + 0.20f * p.body)
                     + stickSig * 0.48f) * 0.82f;

        mixed = warmthShelf.process(mixed);

        float stereoDetail = stickSig * 0.04f;
        applyChannelStrip(mixed + stereoDetail, mixed - stereoDetail, p, outL, outR);

        if (bodyEnv < 1.0e-4f && memEnergy < 1.0e-7f) {
            active = false;
        }
    }

private:
    float defaultF0 = 95.0f;
    MembraneSynth<10> membrane;
    HertzianExciter stickExciter;
    ModalResonator shellCavity, shellWood;
    SvfFilter stickBp, warmthShelf;

    float f0 = 95.0f;
    float vel = 1.0f;
    float bodyPhase = 0.0f;
    float bodyEnv = 0.0f;
    float bodyAttack = 0.0f;
    float bodyAttackInc = 0.05f;
    float bodyDecayCoeff = 0.999f;
    float pitchEnv = 0.0f;
    float pitchDecay = 0.999f;
    float pitchDropHz = 35.0f;
    float stickEnv = 0.0f;
    float stickDecayCoeff = 0.99f;
};

} // namespace drumx
