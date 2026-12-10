#pragma once

#include "DrumVoice.h"
#include "MembraneSynth.h"

namespace drumx {

// Physical 14" Snare Drum Engine (Maple/Brass Shell + 12-Mode Batter Head +
// 4-Mode Resonant Snare-Side Head + 8-Strand Physical Wire Mass-Contact Model)
// Snare wire rattle is physically driven by one-sided collisions against the resonant head,
// following head tuning, velocity, strike position, decay, and sympathetic kit excitation.
class SnareVoice final : public DrumVoice {
public:
    static constexpr size_t kNumResModes = 4;
    static constexpr size_t kNumWires = 8;

    void prepare(float sampleRate) override {
        DrumVoice::prepare(sampleRate);
        dt = 1.0f / sr;
        dtScale = 48000.0f / sr;
        membrane.prepare(sr);
        for (auto& r : shellRing) r.reset();
        for (auto& r : rimModes) r.reset();
        for (auto& r : resHeadModes) r.reset();
        for (auto& w : wires) w.reset();
        for (auto& ap : wireDiffuser) ap.reset();
        wireBp1.reset();
        wireBp2.reset();
        wireHp.reset();
        wireAirShelf.reset();
        crackBp.reset();
        bodyPunchEq.reset();
        sympLp.reset();
        sympLp.setParams(SvfFilter::Type::LowPass, 420.0f, 0.707f, sr);
        initDefaultResonantAndWires();
    }

    void reset() override {
        DrumVoice::reset();
        membrane.reset();
        stickExciter.reset();
        for (auto& r : shellRing) r.reset();
        for (auto& r : rimModes) r.reset();
        for (auto& r : resHeadModes) r.reset();
        for (auto& w : wires) w.reset();
        for (auto& ap : wireDiffuser) ap.reset();
        wireBp1.reset();
        wireBp2.reset();
        wireHp.reset();
        wireAirShelf.reset();
        crackBp.reset();
        bodyPunchEq.reset();
        sympLp.reset();
        sympLp.setParams(SvfFilter::Type::LowPass, 420.0f, 0.707f, sr);
        crackEnv = 0.0f;
        bodyEnv = 0.0f;
        bodyAttack = 0.0f;
        bodyPhase = 0.0f;
        bodyPitchEnv = 0.0f;
        resHeadStrikeKick = 0.0f;
        resHeadKickDecay = 0.99f;
        currentF0 = 185.0f;
        currentStrikePos = 0.36f;
        vel = 1.0f;
        resEnergySmooth = 0.0f;
        wireEnergySmooth = 0.0f;
        sympInputPending = 0.0f;
        sympBuzzMode = false;
        activeSamples = 0;
        initDefaultResonantAndWires();
    }

    // Subtle sympathetic acoustic excitation from Kick & Toms:
    // Drives the snare-side resonant head so the steel wires buzz faintly when low drums hit.
    void exciteSympathetic(float drumAcousticPressure, const VoiceParams& p) noexcept {
        if (p.body <= 0.02f || p.muted) return;
        float filt = sympLp.process(drumAcousticPressure);
        if (std::fabs(filt) < 1.0e-5f) return;

        sympInputPending += filt;
        if (!active && std::fabs(filt) > 0.0008f) {
            // Wake snare quietly in sympathetic-only state (wires/res head tuned to current params)
            configureResonantAndWires(p, 0.22f, 0.0f, true);
            active = true;
            sympBuzzMode = true;
            activeSamples = 0;
            resEnergySmooth = 1.0e-5f;
        }
    }

    void trigger(float velocity, const VoiceParams& p) override {
        active = true;
        sympBuzzMode = false;
        activeSamples = 0;

        float baseVel = clampf(velocity, 0.05f, 1.0f);
        // Subtle drummer micro-dynamics (~0.5-0.8 dB spread)
        vel = clampf(baseVel * (1.0f + rng.nextGaussian() * 0.026f), 0.05f, 1.05f);

        float pitchJitter = 1.0f + rng.nextBipolar() * 0.009f;
        float posJitter = rng.nextBipolar() * 0.070f;
        float stickAngle = rng.nextBipolar(); // -1..+1 stick tip vs shoulder/rim angle
        float contactDurJitter = 1.0f + rng.nextBipolar() * 0.14f;
        float contactStiffJitter = 1.0f + rng.nextBipolar() * 0.12f;
        float tensionJitter = 1.0f + rng.nextBipolar() * 0.11f;
        float decayJitter = 1.0f + rng.nextBipolar() * 0.05f;
        float tuneRatio = semitonesToRatio(p.tune) * pitchJitter;

        currentF0 = clampf(185.0f * tuneRatio, 85.0f, 420.0f);
        float decaySec = lerpf(0.11f, 0.52f, p.decay) * decayJitter;
        currentStrikePos = clampf(lerpf(0.14f, 0.65f, p.tone) + posJitter, 0.06f, 0.88f);

        // 12-mode circular batter drumhead with realistic snare-head tension (~1.2-1.6 st lift)
        membrane.trigger(currentF0, decaySec * 0.72f, currentStrikePos, vel,
                         0.022f, (0.28f + 0.36f * vel) * tensionJitter, 0.0f,
                         0.40f + 0.35f * p.pitchEnv, 0.03f, &rng, stickAngle * 1.2f, 0.50f);

        stickExciter.trigger(vel, lerpf(1.2f, 0.50f, p.tone) * contactDurJitter, sr,
                             lerpf(1.4f, 2.3f, p.snap) * contactStiffJitter);

        // Shell ring overtones
        float ringDecay = lerpf(0.08f, 0.36f, p.pitchEnv) * lerpf(0.65f, 1.30f, p.decay) * decayJitter;
        static constexpr float shellRatios[3] = { 1.62f, 2.41f, 3.38f };
        for (size_t i = 0; i < 3; ++i) {
            float fi = static_cast<float>(i);
            shellRing[i].setFreqAndDecay(currentF0 * shellRatios[i] * (1.0f + rng.nextBipolar() * 0.008f),
                                         ringDecay / (1.0f + 0.35f * fi), sr,
                                         (0.14f + 0.42f * p.pitchEnv) / (1.0f + 0.4f * fi),
                                         rng.nextBipolar() * 0.45f);
        }

        // Rimshot / hoop crack modes (stick angle + velocity shape rim prominence)
        float rimIntensity = p.snap * (0.18f + 0.82f * vel * vel) * (1.0f + 0.18f * stickAngle);
        static constexpr float rimFreqs[3] = { 1180.0f, 1940.0f, 3150.0f };
        for (size_t i = 0; i < 3; ++i) {
            float fi = static_cast<float>(i);
            rimModes[i].setFreqAndDecay(rimFreqs[i] * std::sqrt(tuneRatio) * (1.0f + rng.nextBipolar() * 0.012f),
                                        0.018f + 0.020f * p.decay, sr,
                                        rimIntensity * (0.35f - 0.06f * fi),
                                        rng.nextBipolar() * 0.65f);
        }

        // Fat close-mic shell fundamental thump
        bodyPhase = rng.nextUnipolar() * 0.03f;
        bodyFreq = currentF0;
        bodyPitchEnv = 1.0f;
        bodyPitchDecay = std::exp(-1.0f / (0.0085f * (1.0f + rng.nextBipolar() * 0.12f) * sr));
        bodyEnv = vel;
        bodyAttack = 0.0f;
        bodyAttackInc = 1.0f / std::max(1.0f, lerpf(0.65f, 0.32f, vel) * 0.001f * sr);
        bodyDecayCoeff = std::exp(-6.907755f / (lerpf(0.055f, 0.18f, p.decay) * decayJitter * sr));

        // Configure resonant (snare-side) head & 8-strand physical snare wire bed
        configureResonantAndWires(p, vel, stickAngle, false);

        // Air pressure pulse across shell cavity into resonant head on strike
        // Slightly delayed/broadened relative to batter impact, scaled by velocity
        resHeadStrikeKick = vel * (0.65f + 0.45f * vel);
        resHeadKickDecay = std::exp(-1.0f / (lerpf(0.0028f, 0.0014f, vel) * sr));

        // Crisp stick attack transient (velocity + angle shape cutoff & snap)
        crackEnv = vel * (0.55f + 0.55f * vel);
        crackDecayCoeff = std::exp(-1.0f / (lerpf(0.0052f, 0.0019f, clampf(p.snap * (0.65f + 0.45f * vel), 0.0f, 1.0f)) * contactDurJitter * sr));
        crackBp.setParams(SvfFilter::Type::BandPass,
                          clampf(lerpf(1700.0f, 4500.0f, p.snap) * (0.68f + 0.44f * vel) * (1.0f + 0.12f * stickAngle), 1100.0f, 7500.0f),
                          1.10f, sr);

        bodyPunchEq.setParams(SvfFilter::Type::Peak, currentF0 * 1.05f, 1.3f, sr, 2.5f);
        resEnergySmooth = vel * vel * 0.5f;
        wireEnergySmooth = vel * vel * 0.25f;
    }

    void processSample(const VoiceParams& p, float& outL, float& outR) override {
        if (!active) {
            sympInputPending = 0.0f;
            outL = outR = 0.0f;
            return;
        }

        float stickImpulse = 0.0f, stickPeak = 0.0f;
        stickExciter.process(stickImpulse, stickPeak);
        float rawNoise = rng.nextGaussian() * noiseSrScale;

        // 1. Crisp wood stick crack (zero during sympathetic-only buzz)
        float crackBurst = 0.0f;
        if (crackEnv > 1.0e-5f || stickPeak > 1.0e-5f) {
            crackBurst = crackBp.process(stickPeak * 0.55f + rawNoise * crackEnv * 0.35f) * (0.25f + 0.75f * p.snap);
            crackEnv = flushDenormal(crackEnv * crackDecayCoeff);
        }

        // 2. Batter circular membrane
        float memEnergy = 0.0f;
        float memOut = membrane.process(stickImpulse * 0.75f, memEnergy);

        // 3. Close-mic shell fundamental thump
        float chestThump = 0.0f;
        if (bodyEnv > 1.0e-5f) {
            float instBodyFreq = bodyFreq * (1.0f + 0.24f * bodyPitchEnv);
            bodyPhase += instBodyFreq / sr;
            if (bodyPhase >= 1.0f) bodyPhase -= 1.0f;
            bodyPitchEnv = flushDenormal(bodyPitchEnv * bodyPitchDecay);
            bodyAttack = std::min(1.0f, bodyAttack + bodyAttackInc);
            chestThump = std::sin(kTwoPi * bodyPhase) * bodyEnv * bodyAttack * 0.42f;
            bodyEnv = flushDenormal(bodyEnv * bodyDecayCoeff);
        }

        // 4. Shell ring & rimshot modes
        float ringSum = 0.0f;
        for (size_t i = 0; i < 3; ++i) {
            ringSum += shellRing[i].process(stickImpulse * 0.45f);
        }
        float rimSum = 0.0f;
        for (size_t i = 0; i < 3; ++i) {
            rimSum += rimModes[i].process(stickImpulse * 0.85f);
        }

        // 5. Resonant (snare-side) head driven by batter head + air cavity + sympathetic kit pressure!
        float sympDrive = sympInputPending;
        sympInputPending = 0.0f;

        float cavityDrive = (memOut * 0.65f + chestThump * 0.85f) * dtScale * 0.072f
                          + stickImpulse * 0.62f
                          + resHeadStrikeKick * dtScale * 0.068f
                          + sympDrive * dtScale * 0.44f;
        resHeadStrikeKick = flushDenormal(resHeadStrikeKick * resHeadKickDecay);

        float resDisp[kNumResModes];
        float resVel[kNumResModes];
        float resE = 0.0f;
        for (size_t m = 0; m < kNumResModes; ++m) {
            // Azimuthal/radial modes receive strike-position-weighted air coupling
            resDisp[m] = resHeadModes[m].process(cavityDrive * resModeDriveW[m]);
            resVel[m] = resHeadModes[m].re * resModeOmega[m];
            resE += resHeadModes[m].energy();
        }
        resEnergySmooth = flushDenormal(resEnergySmooth * energySmoothCoeff + (1.0f - energySmoothCoeff) * resE);

        // 6. Physical 8-strand snare wire masses with one-sided contact against resonant head!
        // Each wire strand is thrown off the head when head displacement pushes up into it,
        // pulled back by wire tension, and energizes dense micro-coil contact chatter along the strand.
        float wireImpactL = 0.0f;
        float wireImpactR = 0.0f;
        float totalWireE = 0.0f;

        if (p.body > 0.01f) {
            for (size_t i = 0; i < kNumWires; ++i) {
                auto& w = wires[i];
                // Local resonant head displacement & velocity at strand i's contact point
                float yHead = resDisp[0] * w.headW[0] + resDisp[1] * w.headW[1]
                            + resDisp[2] * w.headW[2] + resDisp[3] * w.headW[3];
                float vHead = resVel[0]  * w.headW[0] + resVel[1]  * w.headW[1]
                            + resVel[2]  * w.headW[2] + resVel[3]  * w.headW[3];

                // One-sided contact: head pushes upward (+yHead) against wire mass at z
                float pen = (yHead - w.z) + w.preload;
                float contactForce = 0.0f;
                if (pen > 0.0f) {
                    float relVel = vHead - w.v;
                    float hertz = w.contactK * pen * std::sqrt(pen);
                    float damp = clampf(1.0f + 0.00025f * relVel, 0.20f, 2.4f);
                    float rawF = hertz * damp;
                    // Smooth physical upper bound ensures unconditional stability at all SRs
                    contactForce = rawF / (1.0f + rawF * w.invMaxF);
                }

                // Symplectic Euler update (exact physical dt = 1/sr -> SR invariant!)
                float springAcc = -w.omega2 * w.z - w.damp2w * w.v + contactForce;
                w.v = flushDenormal(w.v + springAcc * dt);
                w.z = flushDenormal(w.z + w.v * dt);

                // Clamp pathological extremes (chaos safety)
                if (w.z > 2.5f) { w.z = 2.5f; w.v *= -0.25f; }
                else if (w.z < -2.5f) { w.z = -2.5f; w.v *= -0.25f; }

                // Acoustic radiation from the dozens of steel coil loops along strand i:
                // Macro contact impacts pump this strand's physical micro-chatter energy (fast rise,
                // ~9-16 ms coil-chatter decay) so the 8 strands produce silky, dense broadband snare
                // sizzle that strictly tracks head motion without periodic 233 Hz AM/FM buzzing!
                float impNorm = contactForce * w.radScale;
                float impDelta = impNorm - w.prevImp;
                w.prevImp = impNorm;

                float impactPump = impNorm * 0.60f + std::fabs(impDelta) * dtScale * 0.85f;
                float targetChatter = std::min(1.6f, impactPump * 2.2f);
                float chatterCoeff = (targetChatter > w.chatter) ? w.chatterAtt : w.chatterRel;
                w.chatter = flushDenormal(w.chatter * chatterCoeff + (1.0f - chatterCoeff) * targetChatter);

                // Independent uncorrelated micro-impact noise per strand (zero mono cancellation!)
                float strandNoise = rng.nextGaussian() * noiseSrScale;
                float strandOut = strandNoise * w.chatter * 0.28f + impDelta * dtScale * 0.05f;
                if (i & 1u) { wireImpactL += strandOut * 0.60f; wireImpactR += strandOut * 0.40f; }
                else        { wireImpactL += strandOut * 0.40f; wireImpactR += strandOut * 0.60f; }

                totalWireE += w.z * w.z + w.chatter * w.chatter;
            }
        }
        wireEnergySmooth = flushDenormal(wireEnergySmooth * energySmoothCoeff + (1.0f - energySmoothCoeff) * totalWireE);

        // Diffuse & shape physical wire rattle into smooth, natural close-mic steel snare wire timbre
        float impMono = 0.5f * (wireImpactL + wireImpactR);
        float impSide = 0.5f * (wireImpactL - wireImpactR);
        float wireDiff = wireDiffuser[0].process(impMono);
        wireDiff = wireDiffuser[1].process(wireDiff);
        wireDiff = wireDiffuser[2].process(wireDiff);

        float wireFiltered = wireBp1.process(wireDiff) * 0.72f
                           + wireBp2.process(impMono)  * 0.82f
                           + wireHp.process(wireDiff)  * 0.48f;
        wireFiltered = wireAirShelf.process(wireFiltered);

        // Smooth physical compression only on extreme impact bursts (preserves linear vel dynamics!)
        wireFiltered = wireFiltered / (1.0f + 0.30f * std::fabs(wireFiltered));
        float wireAmount = (p.body > 0.01f) ? (0.14f + 0.78f * p.body) : 0.0f;
        float sympGainTrim = sympBuzzMode ? 0.22f : 1.0f;
        float wireMix = wireFiltered * wireAmount * sympGainTrim;

        // 7. Balanced acoustic sum (fat batter+resonant body + physical head-driven snare wires)
        float resBodyShare = sympBuzzMode ? 0.005f : 0.025f;
        float bodyLayer = bodyPunchEq.process(memOut * 0.52f + chestThump * 0.62f + ringSum * 0.26f + resDisp[0] * resBodyShare);
        float monoCore = bodyLayer + rimSum * 0.32f + crackBurst * 0.42f;

        float wireSide = impSide * 0.14f * wireAmount * sympGainTrim;
        float outRawL = (monoCore + wireMix * 0.76f + wireSide) * 0.96f;
        float outRawR = (monoCore + wireMix * 0.76f - wireSide) * 0.96f;

        applyChannelStrip(outRawL, outRawR, p, outL, outR);

        ++activeSamples;
        int minSamples = sympBuzzMode ? static_cast<int>(0.025f * sr) : static_cast<int>(0.035f * sr);
        if (activeSamples > minSamples
            && bodyEnv < 1.0e-4f
            && memEnergy < 1.0e-7f
            && resEnergySmooth < 1.0e-8f
            && wireEnergySmooth < 1.0e-8f
            && crackEnv < 1.0e-4f) {
            active = false;
            sympBuzzMode = false;
        }
    }

private:
    struct WireStrand {
        float z = 0.0f;
        float v = 0.0f;
        float prevImp = 0.0f;
        float chatter = 0.0f;
        float chatterAtt = 0.90f;
        float chatterRel = 0.998f;
        float omega2 = 1.0e6f;
        float damp2w = 150.0f;
        float preload = 0.002f;
        float contactK = 2.0e6f;
        float invMaxF = 1.0f / 4.0e5f;
        float radScale = 1.0e-5f;
        float headW[kNumResModes]{ 1.0f, 0.3f, 0.2f, 0.15f };

        void reset() noexcept { z = v = prevImp = chatter = 0.0f; }
    };

    void initDefaultResonantAndWires() noexcept {
        VoiceParams def;
        def.tune = 0.0f;
        def.decay = 0.46f;
        def.tone = 0.48f;
        def.body = 0.72f;
        def.snap = 0.56f;
        def.pitchEnv = 0.42f;
        energySmoothCoeff = std::exp(-1.0f / (0.015f * sr));
        configureResonantAndWires(def, 0.75f, 0.0f, true);
    }

    void configureResonantAndWires(const VoiceParams& p, float effVel, float stickAngle, bool isSympathetic) noexcept {
        float tuneRatio = semitonesToRatio(p.tune);
        float f0 = isSympathetic ? clampf(185.0f * tuneRatio, 85.0f, 420.0f) : currentF0;
        float decaySec = lerpf(0.11f, 0.52f, p.decay);
        float strikePos = isSympathetic ? 0.22f : currentStrikePos;

        // Snare-side resonant head (3-mil mylar, tuned ~1.26x batter head)
        static constexpr float kResRatios[kNumResModes] = { 1.000f, 1.593f, 2.136f, 2.295f };
        static constexpr float kResDamp[kNumResModes]   = { 1.00f,  1.25f,  1.52f,  1.62f  };
        float resF0 = clampf(f0 * 1.26f, 105.0f, 540.0f);
        float resBaseDecay = decaySec * lerpf(0.58f, 0.88f, p.body);

        for (size_t m = 0; m < kNumResModes; ++m) {
            float f = clampf(resF0 * kResRatios[m], 95.0f, sr * 0.42f);
            float mDecay = resBaseDecay / kResDamp[m];
            // Strike position strongly shifts resonant head modal distribution:
            // Center strike -> strong (0,1) & (0,2); off-center -> strong (1,1) & (2,1)
            float posW = (m == 0) ? lerpf(1.25f, 0.72f, strikePos)
                       : (m == 1) ? lerpf(0.32f, 1.15f, strikePos)
                       : (m == 2) ? lerpf(0.22f, 0.95f, strikePos)
                                  : lerpf(0.85f, 0.38f, strikePos);
            resModeDriveW[m] = posW;
            resModeOmega[m] = kTwoPi * f;
            float phaseRad = isSympathetic ? 0.0f : (rng.nextBipolar() * 0.35f);
            resHeadModes[m].setFreqAndDecay(f, mDecay, sr, 0.52f, phaseRad);
        }

        // Configure 8 physical coiled-steel wire strands with spread tension & spatial head pickup
        // Higher p.body ("WIRES") engages more sensitive wire coupling & richer strand spread
        float tensionScale = lerpf(0.85f, 1.25f, p.tone) * std::sqrt(tuneRatio);
        static constexpr float kStrandFreqs[kNumWires] = {
            215.0f, 258.0f, 296.0f, 338.0f, 382.0f, 429.0f, 478.0f, 535.0f
        };
        static constexpr float kStrandPos[kNumWires] = {
            -0.78f, -0.56f, -0.34f, -0.12f, 0.14f, 0.36f, 0.58f, 0.80f
        };

        for (size_t i = 0; i < kNumWires; ++i) {
            auto& w = wires[i];
            float fJitter = isSympathetic ? 1.0f : (1.0f + rng.nextBipolar() * 0.05f);
            float fw = kStrandFreqs[i] * tensionScale * fJitter;
            float om = kTwoPi * fw;
            w.omega2 = om * om;
            w.damp2w = 2.0f * lerpf(0.24f, 0.14f, p.body) * om;

            // Spatial modal pickup across snare bed (outer strands see more asymmetric modes!)
            float x = kStrandPos[i];
            w.headW[0] = 1.0f - 0.32f * x * x;           // (0,1) peak at center
            w.headW[1] = x * 0.88f;                      // (1,1) dipole across bed
            w.headW[2] = (1.0f - 2.0f * x * x) * 0.65f;  // (2,1) quadrupole
            w.headW[3] = (0.75f - 1.4f * x * x) * 0.55f; // (0,2) radial ring

            // Resting preload: inner/looser strands sit right against head (so they buzz even on
            // ghost notes & sympathetic kick/tom hits!), outer/tighter strands need larger throw!
            float idxFrac = static_cast<float>(i) / static_cast<float>(kNumWires - 1);
            w.preload = lerpf(0.0012f, -0.018f, idxFrac * (1.15f - 0.35f * p.body));

            // Contact stiffness tuned for crisp physical bounce & guaranteed stability @ 44.1..192 kHz
            w.contactK = (2.2e7f + 0.4e7f * static_cast<float>(i)) * (0.78f + 0.38f * effVel);
            float maxF = 1.6e7f;
            w.invMaxF = 1.0f / maxF;
            w.radScale = (1.0f / 6.8e6f) * (0.75f + 0.45f * (1.0f - idxFrac * 0.4f));
            // Per-strand micro-chatter envelope (SR-invariant): fast impact onset (~0.8ms),
            // natural multi-coil rattle tail (~9-17ms) that smooths out 233 Hz AM chopping.
            float attSec = lerpf(0.00055f, 0.0012f, idxFrac);
            float relSec = lerpf(0.009f, 0.017f, idxFrac) * lerpf(0.75f, 1.35f, p.decay);
            w.chatterAtt = std::exp(-1.0f / (attSec * sr));
            w.chatterRel = std::exp(-1.0f / (relSec * sr));
            if (!isSympathetic) {
                // Keep small residual motion on rapid rolls instead of hard zeroing
                w.z *= 0.25f;
                w.v *= 0.25f;
                w.chatter *= 0.30f;
            }
        }

        wireDiffuser[0].setCoeff(0.58f);
        wireDiffuser[1].setCoeff(-0.51f);
        wireDiffuser[2].setCoeff(0.43f);

        // Wire radiation filters (velocity + strike angle shift tonal brightness)
        float velTone = clampf(p.tone * (0.58f + 0.52f * effVel) + 0.06f * stickAngle, 0.05f, 1.0f);
        float wireBase = lerpf(1900.0f, 4100.0f, velTone);
        wireBp1.setParams(SvfFilter::Type::BandPass, wireBase, 0.75f, sr);
        wireBp2.setParams(SvfFilter::Type::BandPass, clampf(wireBase * 2.15f, 3400.0f, 11800.0f), 0.82f, sr);
        wireHp.setParams(SvfFilter::Type::HighPass, lerpf(1300.0f, 2400.0f, velTone), 0.707f, sr);
        wireAirShelf.setParams(SvfFilter::Type::HighShelf, 5200.0f, 0.707f, sr, lerpf(1.0f, 5.8f, velTone));
        bodyPunchEq.setParams(SvfFilter::Type::Peak, f0 * 1.05f, 1.3f, sr, 2.5f);
        crackBp.setParams(SvfFilter::Type::BandPass, clampf(lerpf(1700.0f, 4500.0f, p.snap), 1100.0f, 7500.0f), 1.10f, sr);
    }

    MembraneSynth<12> membrane;
    HertzianExciter stickExciter;
    std::array<ModalResonator, 3> shellRing;
    std::array<ModalResonator, 3> rimModes;
    std::array<ModalResonator, kNumResModes> resHeadModes;
    std::array<WireStrand, kNumWires> wires;
    std::array<Allpass1, 3> wireDiffuser;
    std::array<float, kNumResModes> resModeDriveW{ 1.0f, 0.5f, 0.4f, 0.5f };
    std::array<float, kNumResModes> resModeOmega{ 1400.0f, 2200.0f, 3000.0f, 3200.0f };

    SvfFilter wireBp1, wireBp2, wireHp, wireAirShelf, crackBp, bodyPunchEq, sympLp;

    float dt = 1.0f / 48000.0f;
    float dtScale = 1.0f;
    float vel = 1.0f;
    float currentF0 = 185.0f;
    float currentStrikePos = 0.36f;
    float bodyPhase = 0.0f;
    float bodyFreq = 185.0f;
    float bodyPitchEnv = 0.0f;
    float bodyPitchDecay = 0.99f;
    float bodyEnv = 0.0f;
    float bodyAttack = 0.0f;
    float bodyAttackInc = 0.05f;
    float bodyDecayCoeff = 0.999f;
    float resHeadStrikeKick = 0.0f;
    float resHeadKickDecay = 0.99f;
    float crackEnv = 0.0f;
    float crackDecayCoeff = 0.99f;
    float resEnergySmooth = 0.0f;
    float wireEnergySmooth = 0.0f;
    float energySmoothCoeff = 0.998f;
    float sympInputPending = 0.0f;
    bool sympBuzzMode = false;
    int activeSamples = 0;
};

} // namespace drumx
