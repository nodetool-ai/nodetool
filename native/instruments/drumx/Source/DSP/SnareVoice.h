#pragma once

#include "DrumVoice.h"
#include "MembraneSynth.h"

namespace drumx {

// Physical 14" Snare Drum Engine (Maple/Brass Shell + 12-Mode Batter/Resonant Head + Natural Steel Snare Wires)
// Clean studio gain staging: fat 185 Hz wood-shell punch + silky airy steel snare wires + crisp stick crack!
class SnareVoice final : public DrumVoice {
public:
    void prepare(float sampleRate) override {
        DrumVoice::prepare(sampleRate);
        membrane.prepare(sr);
        for (auto& r : shellRing) r.reset();
        for (auto& r : rimModes) r.reset();
        wireBp1.reset();
        wireBp2.reset();
        wireHp.reset();
        wireAirShelf.reset();
        crackBp.reset();
        bodyPunchEq.reset();
        for (auto& ap : wireDiffuser) ap.reset();
    }

    void reset() override {
        DrumVoice::reset();
        membrane.reset();
        for (auto& r : shellRing) r.reset();
        for (auto& r : rimModes) r.reset();
        wireEnv = 0.0f;
        wireBuzzEnv = 0.0f;
        crackEnv = 0.0f;
        bodyEnv = 0.0f;
    }

    void trigger(float velocity, const VoiceParams& p) override {
        active = true;
        vel = clampf(velocity, 0.05f, 1.0f);

        float pitchJitter = 1.0f + rng.nextBipolar() * 0.008f;
        float posJitter = rng.nextBipolar() * 0.035f;
        float tuneRatio = semitonesToRatio(p.tune) * pitchJitter;

        float f0 = clampf(185.0f * tuneRatio, 85.0f, 420.0f);
        float decaySec = lerpf(0.11f, 0.52f, p.decay);
        float strikePos = clampf(lerpf(0.14f, 0.65f, p.tone) + posJitter, 0.06f, 0.88f);

        // 12-mode circular drumhead (clean momentum-normalized excitation)
        membrane.trigger(f0, decaySec * 0.72f, strikePos, vel,
                         0.022f, 0.22f + 0.24f * vel, 12.0f,
                         0.40f + 0.35f * p.pitchEnv, 0.03f);

        stickExciter.trigger(vel, lerpf(1.2f, 0.50f, p.tone), sr, lerpf(1.4f, 2.3f, p.snap));

        // Shell ring overtones
        float ringDecay = lerpf(0.08f, 0.36f, p.pitchEnv) * lerpf(0.65f, 1.30f, p.decay);
        static constexpr float shellRatios[3] = { 1.62f, 2.41f, 3.38f };
        for (size_t i = 0; i < 3; ++i) {
            float fi = static_cast<float>(i);
            shellRing[i].setFreqAndDecay(f0 * shellRatios[i], ringDecay / (1.0f + 0.35f * fi), sr,
                                         (0.14f + 0.42f * p.pitchEnv) / (1.0f + 0.4f * fi));
        }

        // Rimshot / hoop crack modes
        float rimIntensity = p.snap * (0.30f + 0.70f * vel * vel);
        static constexpr float rimFreqs[3] = { 1180.0f, 1940.0f, 3150.0f };
        for (size_t i = 0; i < 3; ++i) {
            float fi = static_cast<float>(i);
            rimModes[i].setFreqAndDecay(rimFreqs[i] * std::sqrt(tuneRatio),
                                        0.018f + 0.020f * p.decay, sr,
                                        rimIntensity * (0.35f - 0.06f * fi));
        }

        // Fat close-mic shell fundamental thump
        bodyPhase = 0.0f;
        bodyFreq = f0;
        bodyPitchEnv = 1.0f;
        bodyPitchDecay = std::exp(-1.0f / (0.0085f * sr));
        bodyEnv = vel;
        bodyAttack = 0.0f;
        bodyAttackInc = 1.0f / std::max(1.0f, 0.0004f * sr);
        bodyDecayCoeff = std::exp(-6.907755f / (lerpf(0.055f, 0.18f, p.decay) * sr));

        // Natural Acoustic Steel Snare Wire Bed
        wireEnv = vel;
        wireBuzzEnv = vel * (0.55f + 0.45f * vel);
        wireAttack = 0.0f;
        wireAttackInc = 1.0f / std::max(1.0f, 0.0008f * sr);
        float wireSlapSec = lerpf(0.055f, 0.18f, p.decay);
        float wireTailSec = lerpf(0.12f, 0.54f, p.decay) * (0.75f + 0.45f * p.body);
        wireDecayCoeff = std::exp(-6.907755f / (wireSlapSec * sr));
        wireBuzzDecayCoeff = std::exp(-6.907755f / (wireTailSec * sr));

        float wireBase = lerpf(2100.0f, 4100.0f, p.tone);
        wireBp1.setParams(SvfFilter::Type::BandPass, wireBase, 0.75f, sr);
        wireBp2.setParams(SvfFilter::Type::BandPass, clampf(wireBase * 2.1f, 3600.0f, 11200.0f), 0.85f, sr);
        wireHp.setParams(SvfFilter::Type::HighPass, lerpf(1200.0f, 2200.0f, p.tone), 0.707f, sr);
        wireAirShelf.setParams(SvfFilter::Type::HighShelf, 5200.0f, 0.707f, sr, lerpf(1.5f, 6.0f, p.tone));

        wireDiffuser[0].setCoeff(0.58f);
        wireDiffuser[1].setCoeff(-0.51f);
        wireDiffuser[2].setCoeff(0.43f);

        // Crisp stick attack transient
        crackEnv = vel;
        crackDecayCoeff = std::exp(-1.0f / (lerpf(0.0045f, 0.0020f, p.snap) * sr));
        crackBp.setParams(SvfFilter::Type::BandPass, lerpf(2100.0f, 4400.0f, p.snap), 1.10f, sr);

        bodyPunchEq.setParams(SvfFilter::Type::Peak, f0 * 1.05f, 1.3f, sr, 2.5f);
    }

    void processSample(const VoiceParams& p, float& outL, float& outR) override {
        if (!active) {
            outL = outR = 0.0f;
            return;
        }

        float stickImpulse = 0.0f, stickPeak = 0.0f;
        stickExciter.process(stickImpulse, stickPeak);
        float n1 = rng.nextGaussian();
        float n2 = rng.nextGaussian();

        // 1. Crisp wood stick crack
        float crackBurst = crackBp.process(stickPeak * 0.55f + n1 * crackEnv * 0.35f) * (0.25f + 0.75f * p.snap);
        crackEnv *= crackDecayCoeff;

        // 2. Cleanly normalized circular membrane
        float memEnergy = 0.0f;
        float memOut = membrane.process(stickImpulse * 0.75f, memEnergy);

        // 3. Close-mic shell fundamental thump
        float instBodyFreq = bodyFreq * (1.0f + 0.38f * bodyPitchEnv);
        bodyPhase += instBodyFreq / sr;
        if (bodyPhase >= 1.0f) bodyPhase -= 1.0f;
        bodyPitchEnv *= bodyPitchDecay;
        bodyAttack = std::min(1.0f, bodyAttack + bodyAttackInc);
        float chestThump = std::sin(kTwoPi * bodyPhase) * bodyEnv * bodyAttack * 0.42f;
        bodyEnv *= bodyDecayCoeff;

        // 4. Shell ring & rimshot modes
        float ringSum = 0.0f;
        for (size_t i = 0; i < 3; ++i) {
            ringSum += shellRing[i].process(stickImpulse * 0.45f);
        }
        float rimSum = 0.0f;
        for (size_t i = 0; i < 3; ++i) {
            rimSum += rimModes[i].process(stickImpulse * 0.85f);
        }

        // 5. Silky, natural physical snare wire bed (smooth bottom-head modulation, zero fuzz!)
        wireAttack = std::min(1.0f, wireAttack + wireAttackInc);
        float headMotion = std::min(1.0f, std::fabs(memOut + chestThump) * 1.4f);
        float wireDrive = (wireEnv * 0.55f + wireBuzzEnv * 0.48f) * (0.72f + 0.45f * headMotion) * wireAttack;

        float wireRawL = n1 * wireDrive;
        float wireRawR = (n1 * 0.70f + n2 * 0.70f) * wireDrive;

        float wireDiff = wireDiffuser[0].process(wireRawL);
        wireDiff = wireDiffuser[1].process(wireDiff);
        wireDiff = wireDiffuser[2].process(wireDiff);

        float wireFiltered = wireBp1.process(wireDiff) * 0.65f
                           + wireBp2.process(wireRawL) * 0.75f
                           + wireHp.process(wireDiff) * 0.42f;
        wireFiltered = wireAirShelf.process(wireFiltered);
        float wireMix = wireFiltered * (0.14f + 0.72f * p.body);

        wireEnv *= wireDecayCoeff;
        wireBuzzEnv *= wireBuzzDecayCoeff;

        // 6. Clean balanced acoustic sum (peaking cleanly ~ -3 dBFS with crisp wires & fat body)
        float bodyLayer = bodyPunchEq.process(memOut * 0.52f + chestThump * 0.62f + ringSum * 0.26f);
        float monoCore = bodyLayer + rimSum * 0.32f + crackBurst * 0.42f;

        float wireSide = (wireRawL - wireRawR) * 0.05f * p.body;
        float outRawL = (monoCore + wireMix * 0.88f + wireSide) * 0.85f;
        float outRawR = (monoCore + wireMix * 0.88f - wireSide) * 0.85f;

        applyChannelStrip(outRawL, outRawR, p, outL, outR);

        if (wireBuzzEnv < 1.0e-4f && bodyEnv < 1.0e-4f && memEnergy < 1.0e-7f) {
            active = false;
        }
    }

private:
    MembraneSynth<12> membrane;
    HertzianExciter stickExciter;
    std::array<ModalResonator, 3> shellRing;
    std::array<ModalResonator, 3> rimModes;
    SvfFilter wireBp1, wireBp2, wireHp, wireAirShelf, crackBp, bodyPunchEq;
    std::array<Allpass1, 3> wireDiffuser;

    float vel = 1.0f;
    float bodyPhase = 0.0f;
    float bodyFreq = 185.0f;
    float bodyPitchEnv = 0.0f;
    float bodyPitchDecay = 0.99f;
    float bodyEnv = 0.0f;
    float bodyAttack = 0.0f;
    float bodyAttackInc = 0.05f;
    float bodyDecayCoeff = 0.999f;
    float wireEnv = 0.0f;
    float wireDecayCoeff = 0.999f;
    float wireBuzzEnv = 0.0f;
    float wireBuzzDecayCoeff = 0.999f;
    float wireAttack = 0.0f;
    float wireAttackInc = 0.05f;
    float crackEnv = 0.0f;
    float crackDecayCoeff = 0.99f;
};

} // namespace drumx
