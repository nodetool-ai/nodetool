#pragma once

#include "DrumVoice.h"
#include <array>

namespace drumx {

// Physical B20 Bronze Cymbal & Two-Plate Coupled Hi-Hat Engine
// - ClosedHat & OpenHat: Two coupled B20 bronze modal plates (10 top + 8 bottom modes)
//   interacting via one-sided Hertzian rim contact nonlinearity, continuous pedal-pressure
//   tightness, velocity/accent tip-vs-shank strike mapping, and physical plate-closure choke.
// - RideCrash: 18-mode 3-tier B20 bronze plate with von Karman nonlinear modal energy cascade
//   (low -> mid -> high shimmer bloom over 100-300 ms growing with velocity) and bow-vs-edge strike position.
class CymbalVoice final : public DrumVoice {
public:
    enum class Mode { ClosedHat, OpenHat, RideCrash };

    explicit CymbalVoice(Mode m = Mode::ClosedHat) : mode(m) {}

    void setMode(Mode m) noexcept { mode = m; }

    // Pedal pressure [0 = loose/sloshy .. 1 = tight/clamped]; presets set this and it can be modulated
    void setPedalPressure(float pressure) noexcept {
        pedalPressure = clampf(pressure, 0.0f, 1.0f);
    }
    float getPedalPressure() const noexcept { return pedalPressure; }

    void prepare(float sampleRate) override {
        DrumVoice::prepare(sampleRate);
        dtScale = 48000.0f / sr;
        for (auto& m : plateModes) m.reset();
        for (auto& m : topModes) m.reset();
        for (auto& m : botModes) m.reset();
        for (auto& ap : washAllpassL) ap.reset();
        for (auto& ap : washAllpassR) ap.reset();
        plateHpL.reset();
        plateHpR.reset();
        shimmerHp.reset();
        shimmerBp.reset();
        airShelf.reset();
        stickBp.reset();
        bodyNotch.reset();
        contactHp.reset();
        contactBp.reset();
        roughLp.reset();
    }

    void reset() override {
        DrumVoice::reset();
        stickExciter.reset();
        for (auto& m : plateModes) m.reset();
        for (auto& m : topModes) m.reset();
        for (auto& m : botModes) m.reset();
        for (auto& ap : washAllpassL) ap.reset();
        for (auto& ap : washAllpassR) ap.reset();
        plateHpL.reset();
        plateHpR.reset();
        shimmerHp.reset();
        shimmerBp.reset();
        airShelf.reset();
        stickBp.reset();
        bodyNotch.reset();
        contactHp.reset();
        contactBp.reset();
        roughLp.reset();
        stickEnv = 0.0f;
        choking = false;
        chokeGain = 1.0f;
        chokeCloseEnv = 0.0f;
        chokeBurstEnv = 0.0f;
        currentGap = 0.0f;
        targetGap = 0.0f;
        hatEnergySmooth = 0.0f;
        crashEnergySmooth = 0.0f;
        crashBloomState = 0.0f;
        crashActiveSamples = 0;
        hatActiveSamples = 0;
    }

    void choke(float chokeSpeed = 1.0f) override {
        if (!active) return;
        choking = true;
        float speed = std::max(chokeSpeed, 0.25f);
        if (mode == Mode::OpenHat) {
            // Physical plate closure: top plate snaps down onto bottom plate,
            // creating a short collision "chick" burst and clamping modal decay!
            float closeMs = 9.0f / speed;
            chokeCloseCoeff = std::exp(-1.0f / std::max(1.0f, closeMs * 0.001f * sr));
            chokeCloseEnv = 1.0f;
            float ringAmt = clampf(std::sqrt(hatEnergySmooth) * 1.8f, 0.12f, 0.75f);
            chokeBurstEnv = ringAmt;
            chokeBurstDecay = std::exp(-1.0f / (0.0045f * sr));
            targetGap = 0.0015f;
            float clampMs = 20.0f / speed;
            chokeDecay = std::exp(-6.907755f / (clampMs * 0.001f * sr));
            for (size_t i = 0; i < kNumTopModes; ++i) {
                topModes[i].r = std::min(topModes[i].r, std::exp(-6.907755f / ((clampMs * (0.75f + 0.04f * static_cast<float>(i))) * 0.001f * sr)));
                topModes[i].re -= ringAmt * topContactW[i] * 0.16f;
            }
            for (size_t i = 0; i < kNumBotModes; ++i) {
                botModes[i].r = std::min(botModes[i].r, std::exp(-6.907755f / ((clampMs * (0.80f + 0.04f * static_cast<float>(i))) * 0.001f * sr)));
                botModes[i].re += ringAmt * botContactW[i] * 0.14f;
            }
        } else {
            float chokeMs = 20.0f / speed;
            chokeDecay = std::exp(-6.907755f / (chokeMs * 0.001f * sr));
        }
    }

    void trigger(float velocity, const VoiceParams& p) override {
        active = true;
        choking = false;
        chokeGain = 1.0f;
        chokeCloseEnv = 0.0f;
        chokeBurstEnv = 0.0f;

        float baseVel = clampf(velocity, 0.05f, 1.0f);
        vel = clampf(baseVel * (1.0f + rng.nextGaussian() * 0.028f), 0.05f, 1.05f);

        // Per-hit strike position, stick angle, contact duration/hardness & slight detune
        float pitchJitter = 1.0f + rng.nextBipolar() * 0.011f;
        float strikePosJitter = rng.nextBipolar() * 0.14f;
        float stickAngle = rng.nextBipolar(); // tip vs shoulder variation
        float contactDurJitter = 1.0f + rng.nextBipolar() * 0.15f;
        float contactStiffJitter = 1.0f + rng.nextBipolar() * 0.13f;
        float decayJitter = 1.0f + rng.nextBipolar() * 0.06f;
        float tuneRatio = semitonesToRatio(p.tune) * pitchJitter;

        if (mode == Mode::ClosedHat || mode == Mode::OpenHat) {
            triggerTwoPlateHiHat(p, tuneRatio, strikePosJitter, stickAngle, contactDurJitter, contactStiffJitter, decayJitter);
            return;
        }

        // RideCrash: 3-tier nonlinear von Karman modal plate (low -> mid -> high energy cascade bloom!)
        // Strike position: p.body = 0 (bell/bow ride) .. 1 (outer edge crash)
        crashStrikePos = clampf(p.body + strikePosJitter * 0.35f, 0.05f, 0.98f);
        float decaySec = lerpf(0.65f, 2.90f, p.decay) * decayJitter;

        // 18 inharmonic Mindlin/Chladni B20 bronze plate modes organized in 3 physical frequency tiers:
        // Tier 0 (0..5):   Low radial/edge bending modes (310 Hz .. 1.65 kHz) — nonlinear energy reservoir
        // Tier 1 (6..11):  Mid bow/bell modes (2.15 kHz .. 5.65 kHz) — ride ping & cascade bridge
        // Tier 2 (12..17): High bronze shimmer modes (6.7 kHz .. 14.8 kHz) — bloomed via nonlinear cascade!
        static constexpr float kCrashHz[kNumModes] = {
            // Tier 0: low edge bending modes
            318.0f,  492.0f,  714.0f,  986.0f,  1310.0f, 1695.0f,
            // Tier 1: mid bow & bell modes
            2180.0f, 2740.0f, 3380.0f, 4090.0f, 4870.0f, 5740.0f,
            // Tier 2: high shimmer modes
            6760.0f, 7940.0f, 9280.0f, 10840.0f, 12680.0f, 14820.0f
        };

        for (size_t i = 0; i < kNumModes; ++i) {
            float fi = static_cast<float>(i);
            float f = clampf(kCrashHz[i] * tuneRatio * (1.0f + rng.nextBipolar() * 0.008f), 160.0f, sr * 0.45f);

            // Low modes sustain longest (feeding the bloom); high modes decay smoothly once cascade subsides
            float mDecay = (i < 6)  ? (decaySec * (1.05f - 0.04f * fi))
                         : (i < 12) ? (decaySec * (0.86f - 0.03f * (fi - 6.0f)))
                                    : (decaySec * (0.68f - 0.035f * (fi - 12.0f)));

            // Strike position (bow vs edge) strongly shapes initial modal excitation:
            // - Edge strike (crashStrikePos -> 1): huge excitation of low edge bending modes (0..5)!
            // - Bow/bell strike (crashStrikePos -> 0): crisp mid/bell modes (6..11), restrained low edge modes!
            // - High shimmer modes (12..17) start modest on direct strike so nonlinear cascade creates true bloom!
            float posW = 1.0f;
            if (i < 6) {
                posW = lerpf(0.22f, 1.45f, crashStrikePos);
            } else if (i < 12) {
                float bellBoost = (i == 6 || i == 8 || i == 10) ? (1.0f + 1.35f * p.snap * (1.0f - 0.65f * crashStrikePos)) : 1.0f;
                posW = lerpf(1.35f, 0.70f, crashStrikePos) * bellBoost;
            } else {
                // High shimmer modes start gently on direct strike on edge hits so the
                // 100-250 ms nonlinear cascade visibly and audibly blooms the bronze highs!
                posW = lerpf(0.75f, 0.24f, crashStrikePos);
            }

            float modalStanding = 0.78f + 0.22f * std::cos(kPi * (0.25f + 0.65f * crashStrikePos) * (fi * 0.68f + 1.0f));
            float hfComp = (i < 6) ? 1.0f : ((i < 12) ? 1.35f : 1.75f);
            float w = posW * modalStanding * hfComp * 0.65f;
            float phaseRad = rng.nextBipolar() * kPi;
            plateModes[i].setFreqAndDecay(f, mDecay, sr, w, phaseRad);
        }

        // Nonlinear von Karman coupling strength (strictly feed-forward: low -> mid -> high, zero self-feedback!)
        crashCascadeK1 = lerpf(0.25f, 0.85f, p.pitchEnv) * lerpf(0.25f, 1.15f, crashStrikePos);
        crashCascadeK2 = lerpf(0.30f, 0.95f, p.pitchEnv) * lerpf(0.30f, 1.20f, crashStrikePos);
        // Physical bloom rise time (~45-95 ms) and smooth bronze shimmer decay
        crashBloomCoeff = std::exp(-1.0f / (lerpf(0.045f, 0.095f, p.decay) * sr));
        crashBloomDecayCoeff = std::exp(-1.0f / (decaySec * 0.48f * sr));
        crashBloomState = vel * (0.28f + 0.35f * crashStrikePos);
        crashEnergySmooth = vel * vel * 0.5f;
        crashEnergyCoeff = std::exp(-1.0f / (0.020f * sr));
        crashActiveSamples = 0;

        // Stick contact: shorter/harder on bow/bell, slightly broader shoulder on edge crash
        float stickDurMs = lerpf(0.14f, 0.34f, crashStrikePos) * contactDurJitter;
        float stickHard = lerpf(2.4f, 1.65f, crashStrikePos) * contactStiffJitter;
        stickExciter.trigger(vel, stickDurMs, sr, stickHard);
        stickEnv = vel * (0.55f + 0.55f * vel);
        stickDecayCoeff = std::exp(-1.0f / (lerpf(0.0024f, 0.0042f, crashStrikePos) * contactDurJitter * sr));

        float effTone = clampf(p.tone * (0.54f + 0.54f * vel) + 0.08f * stickAngle, 0.05f, 1.0f);
        stickBp.setParams(SvfFilter::Type::BandPass,
                          clampf(lerpf(4600.0f, 11200.0f, effTone) * std::sqrt(tuneRatio), 2600.0f, 15000.0f),
                          1.45f, sr);

        float plateHpHz = lerpf(620.0f, 1750.0f, effTone);
        plateHpL.setParams(SvfFilter::Type::HighPass, plateHpHz, 0.72f, sr);
        plateHpR.setParams(SvfFilter::Type::HighPass, plateHpHz, 0.72f, sr);

        shimmerHp.setParams(SvfFilter::Type::HighPass, lerpf(2800.0f, 5600.0f, effTone), 0.72f, sr);
        contactHp.setParams(SvfFilter::Type::HighPass, lerpf(3200.0f, 5800.0f, effTone), 0.72f, sr);
        shimmerBp.setParams(SvfFilter::Type::BandPass,
                            clampf(lerpf(6200.0f, 12800.0f, effTone), 3400.0f, 15500.0f),
                            0.62f, sr);
        airShelf.setParams(SvfFilter::Type::HighShelf, 6800.0f, 0.707f, sr, lerpf(0.0f, 7.2f, effTone));
        bodyNotch.setParams(SvfFilter::Type::Peak, 1950.0f, 1.25f, sr, -3.5f);
        roughLp.setParams(SvfFilter::Type::LowPass, 14500.0f, 0.707f, sr);

        static constexpr float apCoeffsL[4] = { 0.62f, -0.55f, 0.68f, -0.47f };
        static constexpr float apCoeffsR[4] = { 0.57f, -0.64f, 0.51f, -0.66f };
        for (size_t i = 0; i < 4; ++i) {
            washAllpassL[i].setCoeff(apCoeffsL[i]);
            washAllpassR[i].setCoeff(apCoeffsR[i]);
        }
    }

    void processSample(const VoiceParams& p, float& outL, float& outR) override {
        if (!active) {
            outL = outR = 0.0f;
            return;
        }

        if (mode == Mode::ClosedHat || mode == Mode::OpenHat) {
            processTwoPlateHiHat(p, outL, outR);
            return;
        }

        processNonlinearRideCrash(p, outL, outR);
    }

private:
    static constexpr size_t kNumModes = 18;
    static constexpr size_t kNumTopModes = 10;
    static constexpr size_t kNumBotModes = 8;

    inline void processNonlinearRideCrash(const VoiceParams& p, float& outL, float& outR) noexcept {
        if (choking) {
            chokeGain = flushDenormal(chokeGain * chokeDecay);
            if (chokeGain < 1.0e-4f) {
                active = false;
                outL = outR = 0.0f;
                return;
            }
        }

        float stickImpulse = 0.0f, stickPeak = 0.0f;
        stickExciter.process(stickImpulse, stickPeak);
        // Independent L/R micro-grain streams (zero mono phase cancellation!)
        float grainL = roughLp.process(rng.nextGaussian() * noiseSrScale);
        float grainR = rng.nextGaussian() * noiseSrScale;

        // 1. Wood/nylon stick ping (sharper & louder on bow/bell strikes)
        float bowStickScale = lerpf(1.25f, 0.58f, crashStrikePos);
        float stickPing = stickBp.process(stickPeak * 0.85f + grainL * stickEnv * 0.14f)
                        * (0.25f + 0.80f * p.snap) * bowStickScale;
        stickEnv = flushDenormal(stickEnv * stickDecayCoeff);

        // 2. Read current modal displacements across the 3 tiers
        float q[kNumModes];
        for (size_t i = 0; i < kNumModes; ++i) q[i] = plateModes[i].im;

        // 3. Strictly feed-forward von Karman modal cascade (Tier 0 -> Tier 1 -> Tier 2, ZERO self-feedback!):
        float lowE = 0.0f;
        for (size_t i = 0; i < 6; ++i) lowE += plateModes[i].energy();

        auto softNL = [](float x) noexcept { return x / (1.0f + 1.5f * std::fabs(x)); };
        float nlLow[6] = {
            softNL(q[0] * q[1] + q[2] * q[3]),
            softNL(q[1] * q[2] - q[3] * q[4]),
            softNL(q[0] * q[4] + q[2] * q[5]),
            softNL(q[1] * q[5] - q[0] * q[3]),
            softNL(q[3] * q[5] + q[1] * q[4]),
            softNL(q[2] * q[4] - q[0] * q[5])
        };

        float midE = 0.0f;
        for (size_t i = 6; i < 12; ++i) midE += plateModes[i].energy();

        // Physical wave-turbulence bloom envelope driven by low/mid bronze bending energy
        float cascadeFlux = std::min(1.6f, (lowE * 1.4f + midE * 0.85f) * (0.45f + 0.75f * crashCascadeK1));
        float bloomCoeff = (cascadeFlux > crashBloomState) ? crashBloomCoeff : crashBloomDecayCoeff;
        crashBloomState = flushDenormal(crashBloomState * bloomCoeff + (1.0f - bloomCoeff) * cascadeFlux);

        // Strictly feed-forward Tier 0 x Tier 1 cross-products (NO q[12..17] self-feedback -> zero 6.7 kHz whistle!)
        float nlMid[6] = {
            softNL(q[6] * q[7] + q[0] * q[9]),
            softNL(q[7] * q[8] - q[1] * q[10]),
            softNL(q[8] * q[9] + q[2] * q[11]),
            softNL(q[9] * q[10] - q[3] * q[6]),
            softNL(q[10] * q[11] + q[4] * q[7]),
            softNL(q[6] * q[11] - q[5] * q[8])
        };

        // Passive energy drain on Tier 0 as energy cascades upward into Tier 1/2
        float lowDrain = 1.0f - clampf(lowE * crashCascadeK1 * 0.00018f * dtScale, 0.0f, 0.003f);

        float c1Drive = crashCascadeK1 * dtScale * 0.045f;
        float c2Drive = crashCascadeK2 * dtScale * 0.055f * (0.30f + 0.90f * crashBloomState);

        // 4. Advance all 18 bronze plate modes with clean feed-forward cascade
        float plateSumL = 0.0f;
        float plateSumR = 0.0f;
        float totalE = 0.0f;

        for (size_t i = 0; i < kNumModes; ++i) {
            float mIn = stickImpulse * 0.85f;
            if (i < 6) {
                plateModes[i].re *= lowDrain;
                plateModes[i].im *= lowDrain;
            } else if (i < 12) {
                plateModes[i].re += nlLow[i - 6] * c1Drive;
            } else {
                plateModes[i].re += nlMid[i - 12] * c2Drive;
            }

            float mOut = plateModes[i].process(mIn);
            totalE += plateModes[i].energy();

            float tierWeight = (i < 6) ? 0.26f : ((i < 12) ? 0.58f : 0.72f);
            float wOut = mOut * tierWeight;
            if (i & 1u) { plateSumL += wOut * 0.58f; plateSumR += wOut * 0.42f; }
            else        { plateSumL += wOut * 0.42f; plateSumR += wOut * 0.58f; }
        }
        crashEnergySmooth = flushDenormal(crashEnergySmooth * crashEnergyCoeff + (1.0f - crashEnergyCoeff) * totalE);

        plateSumL = plateHpL.process(plateSumL);
        plateSumR = plateHpR.process(plateSumR);

        // 5. Dense B20 bronze wave-turbulence shimmer wash (uncorrelated stereo noise + subtle modal texture)
        // Strictly driven by physical plate energy & nonlinear bloom state (follows velocity, decay, strike pos & choke!)
        float turbEnv = clampf(std::sqrt(std::max(0.0f, crashEnergySmooth)) * 0.55f + crashBloomState * 0.85f, 0.0f, 1.45f);
        float nlTexL = (nlMid[0] + nlMid[2] + nlMid[4]) * 0.35f;
        float nlTexR = (nlMid[1] + nlMid[3] + nlMid[5]) * 0.35f;
        float rawWashL = (grainL * 0.82f + grainR * 0.25f) * turbEnv + nlTexL * (0.18f + 0.45f * crashBloomState);
        float rawWashR = (grainR * 0.82f + grainL * 0.25f) * turbEnv + nlTexR * (0.18f + 0.45f * crashBloomState);

        for (size_t i = 0; i < 4; ++i) {
            rawWashL = washAllpassL[i].process(rawWashL);
            rawWashR = washAllpassR[i].process(rawWashR);
        }

        // High-pass & shape BOTH mono and stereo shimmer cleanly (zero unfiltered low-end side rumble!)
        float monoWash = 0.5f * (rawWashL + rawWashR);
        float sideWash = 0.5f * (rawWashL - rawWashR);
        float shapedWash = shimmerHp.process(monoWash) * 0.92f + shimmerBp.process(monoWash) * 0.88f;
        shapedWash = airShelf.process(bodyNotch.process(shapedWash));
        float sideHp = sideWash - (sideWash * 0.15f); // gentle stereo air shimmer scaled conservatively
        sideHp = contactHp.process(sideHp);

        float washGain = (0.42f + 0.85f * crashStrikePos) * (0.65f + 0.45f * p.pitchEnv);
        float plateGain = 0.36f + 0.28f * (1.0f - crashStrikePos * 0.55f);

        auto softCym = [](float x) noexcept { return x / (1.0f + 0.65f * std::fabs(x)); };
        float finalL = softCym(plateSumL * plateGain + (shapedWash + sideHp * 0.32f) * washGain + stickPing * 0.36f) * 0.58f * chokeGain;
        float finalR = softCym(plateSumR * plateGain + (shapedWash - sideHp * 0.32f) * washGain + stickPing * 0.36f) * 0.58f * chokeGain;

        applyChannelStrip(finalL, finalR, p, outL, outR);

        ++crashActiveSamples;
        if (crashActiveSamples > static_cast<int>(0.030f * sr)
            && crashEnergySmooth < 1.0e-8f
            && crashBloomState < 1.0e-4f
            && stickEnv < 1.0e-4f) {
            active = false;
        }
    }

    void triggerTwoPlateHiHat(const VoiceParams& p,
                              float tuneRatio,
                              float strikePosJitter,
                              float stickAngle,
                              float contactDurJitter,
                              float contactStiffJitter,
                              float decayJitter) noexcept {
        const bool isClosed = (mode == Mode::ClosedHat);

        // Combine kit/modulated pedalPressure with voice TIGHT (1 - decay) knob for ClosedHat
        // effTight: 0 = loose/sloshy, 1 = clamped tight
        effTight = isClosed
            ? clampf(pedalPressure * 0.55f + (1.0f - p.decay) * 0.45f, 0.05f, 0.98f)
            : 0.0f;

        // Tip vs Shank strike position:
        // Soft hits -> tip on bow (shank = 0.15); accented/loud hits -> shank near edge (shank = 0.85)
        float shankAmt = clampf(0.14f + 0.74f * vel * vel + 0.20f * (1.0f - p.snap) + 0.14f * strikePosJitter, 0.05f, 0.98f);

        // Top cymbal (lighter 14" B20): dense inharmonic plate modes 1.45 kHz .. 16.4 kHz
        // Bottom cymbal (heavier 14" B20): offset frequencies 1.24 kHz .. 14.9 kHz
        static constexpr float kTopHz[kNumTopModes] = {
            1480.0f, 2290.0f, 3340.0f, 4590.0f, 6080.0f,
            7720.0f, 9480.0f, 11340.0f, 13460.0f, 15920.0f
        };
        static constexpr float kBotHz[kNumBotModes] = {
            1260.0f, 2030.0f, 3020.0f, 4210.0f,
            5640.0f, 7280.0f, 9120.0f, 12180.0f
        };

        // Physical modal decay: pedal pressure strongly clamps closed-hat plate decay
        float looseCurve = (1.0f - effTight) * (1.0f - effTight);
        float baseDecaySec = isClosed
            ? lerpf(0.048f, 0.36f, looseCurve) * lerpf(0.75f, 1.38f, p.pitchEnv) * decayJitter
            : lerpf(0.45f, 1.85f, p.decay) * decayJitter;

        float bronzeBody = 0.62f + 0.42f * p.body;
        float topFreqScale = tuneRatio * (1.0f + 0.03f * p.body);
        float botFreqScale = tuneRatio * (0.98f - 0.02f * p.body);

        for (size_t i = 0; i < kNumTopModes; ++i) {
            float fi = static_cast<float>(i);
            float f = clampf(kTopHz[i] * topFreqScale * (1.0f + rng.nextBipolar() * 0.011f), 500.0f, sr * 0.45f);
            float modeDecay = baseDecaySec / std::pow(1.0f + 0.08f * fi, isClosed ? 0.52f : 0.62f);

            // Tip excites high bow modes (i >= 4); shank excites low/mid edge modes (i < 5) strongly!
            float tipBias = (i >= 4) ? lerpf(1.28f, 0.88f, shankAmt) : lerpf(0.46f, 1.38f, shankAmt);
            float posPattern = 0.78f + 0.22f * std::cos(kPi * (0.28f + 0.62f * shankAmt) * (fi * 0.74f + 1.0f));
            float velTilt = std::pow(clampf(vel, 0.12f, 1.0f), 0.07f * fi);
            float hfPresence = 0.42f + 0.12f * fi;
            float w = hfPresence * tipBias * posPattern * velTilt * bronzeBody * 0.34f;
            float phaseRad = rng.nextBipolar() * kPi;
            topModes[i].setFreqAndDecay(f, modeDecay, sr, w, phaseRad);

            // Physical plate displacement scales as ~1/f: only lower bending modes (0..4) have
            // significant rim displacement; high modes receive unidirectional collision scatter!
            topContactW[i] = (i < 5) ? (0.38f / (1.0f + 0.32f * fi)) : 0.0f;
            topScatterW[i] = (i < 5) ? 0.0f : (0.14f + 0.03f * (fi - 5.0f));
        }

        for (size_t i = 0; i < kNumBotModes; ++i) {
            float fi = static_cast<float>(i);
            float f = clampf(kBotHz[i] * botFreqScale * (1.0f + rng.nextBipolar() * 0.011f), 450.0f, sr * 0.45f);
            float modeDecay = baseDecaySec * (isClosed ? 0.96f : 0.95f) / std::pow(1.0f + 0.09f * fi, 0.60f);

            float directW = (isClosed ? 0.24f : 0.22f) * (0.55f + 0.65f * shankAmt) * (0.45f + 0.11f * fi) * bronzeBody;
            float phaseRad = rng.nextBipolar() * kPi;
            botModes[i].setFreqAndDecay(f, modeDecay, sr, directW, phaseRad);

            botContactW[i] = (i < 4) ? (0.34f / (1.0f + 0.35f * fi)) : 0.0f;
            botScatterW[i] = (i < 4) ? 0.0f : (0.13f + 0.03f * (fi - 4.0f));
        }

        // Plate-to-plate equilibrium gap and strictly passive Hertzian contact stiffness
        if (isClosed) {
            currentGap = lerpf(0.014f, 0.0008f, effTight) * (1.0f + rng.nextBipolar() * 0.08f);
            targetGap = currentGap;
            contactStiffness = lerpf(4.0f, 7.5f, effTight) * (0.75f + 0.55f * p.pitchEnv);
            contactFriction = lerpf(0.24f, 0.68f, effTight);
        } else {
            // Open hat: plates slightly apart so strong edge strokes graze & sizzle without clamping
            currentGap = lerpf(0.024f, 0.006f, p.pitchEnv) * (1.0f + rng.nextBipolar() * 0.08f);
            targetGap = currentGap;
            contactStiffness = 4.5f * (0.70f + 0.60f * p.pitchEnv);
            contactFriction = 0.14f;
        }

        // Hertzian stick contact on bronze: crisp ~0.12-0.26 ms contact excites full bronze spectrum!
        float stickDurMs = lerpf(0.12f, 0.26f, shankAmt) * contactDurJitter;
        float stickHard = lerpf(2.4f, 1.55f, shankAmt) * contactStiffJitter;
        stickExciter.trigger(vel, stickDurMs, sr, stickHard);
        stickEnv = vel * (0.55f + 0.55f * vel);
        stickDecayCoeff = std::exp(-1.0f / (lerpf(0.0022f, 0.0040f, shankAmt) * contactDurJitter * sr));

        float effTone = clampf(p.tone * (0.52f + 0.58f * vel) + 0.07f * stickAngle - 0.08f * shankAmt, 0.05f, 1.0f);
        stickBp.setParams(SvfFilter::Type::BandPass,
                          clampf(lerpf(5400.0f, 12200.0f, effTone) * std::sqrt(tuneRatio), 3200.0f, 15500.0f),
                          1.40f, sr);

        // Acoustic radiation filters for plate modes and plate-to-plate collision impulse
        float plateHpHz = isClosed ? lerpf(2600.0f, 5400.0f, effTone)
                                   : lerpf(2400.0f, 5000.0f, effTone);
        plateHpL.setParams(SvfFilter::Type::HighPass, plateHpHz, 0.72f, sr);
        plateHpR.setParams(SvfFilter::Type::HighPass, plateHpHz, 0.72f, sr);

        contactHp.setParams(SvfFilter::Type::HighPass, lerpf(3800.0f, 7600.0f, effTone), 0.74f, sr);
        contactBp.setParams(SvfFilter::Type::BandPass,
                            clampf(lerpf(6800.0f, 13200.0f, effTone), 3800.0f, 15800.0f),
                            0.68f, sr);
        airShelf.setParams(SvfFilter::Type::HighShelf, 7600.0f, 0.707f, sr, lerpf(0.0f, 6.5f, effTone));
        bodyNotch.setParams(SvfFilter::Type::Peak, 2400.0f, 1.25f, sr, -3.5f);
        // Band-limited lathe micro-asperity filter (keeps asperity roughness SR-invariant!)
        roughLp.setParams(SvfFilter::Type::LowPass, 11500.0f, 0.707f, sr);

        // Light 2-stage stereo dispersion for realistic rim acoustics
        washAllpassL[0].setCoeff(0.56f);
        washAllpassL[1].setCoeff(-0.48f);
        washAllpassR[0].setCoeff(-0.52f);
        washAllpassR[1].setCoeff(0.61f);

        // Initial downward drive of top cymbal toward bottom cymbal on strike (stronger on shank!)
        strikePushEnv = vel * (0.45f + 0.85f * shankAmt);
        strikePushDecay = std::exp(-1.0f / (lerpf(0.008f, 0.032f, 1.0f - effTight) * sr));
        hatEnergySmooth = vel * vel * 0.5f;
        hatEnergyCoeff = std::exp(-1.0f / (0.012f * sr));
        hatActiveSamples = 0;
    }

    inline void processTwoPlateHiHat(const VoiceParams& p, float& outL, float& outR) noexcept {
        // Handle physical choke closure for OpenHat
        float chokeImpact = 0.0f;
        if (choking) {
            if (mode == Mode::OpenHat) {
                currentGap = targetGap + (currentGap - targetGap) * chokeCloseCoeff;
                chokeCloseEnv = flushDenormal(chokeCloseEnv * chokeCloseCoeff);
                chokeImpact = chokeBurstEnv;
                chokeBurstEnv = flushDenormal(chokeBurstEnv * chokeBurstDecay);
                if (chokeCloseEnv < 0.30f) {
                    chokeGain = flushDenormal(chokeGain * chokeDecay);
                }
            } else {
                chokeGain = flushDenormal(chokeGain * chokeDecay);
            }
            if (chokeGain < 1.0e-4f && chokeBurstEnv < 1.0e-4f) {
                active = false;
                outL = outR = 0.0f;
                return;
            }
        }

        float stickImpulse = 0.0f, stickPeak = 0.0f;
        stickExciter.process(stickImpulse, stickPeak);

        // Tiny band-limited rim micro-asperity (models B20 tonal lathing grooves, NOT a noise bed!)
        float rawNoise = rng.nextGaussian() * noiseSrScale;
        float asperity = roughLp.process(rawNoise);

        // 1. Read rim displacements & velocities from low/mid bending modes (strictly passive & SR-invariant)
        float yTop = 0.0f, vTop = 0.0f;
        for (size_t i = 0; i < 5; ++i) {
            yTop += topModes[i].im * topContactW[i];
            vTop += topModes[i].re * topContactW[i];
        }
        float yBot = 0.0f, vBot = 0.0f;
        for (size_t i = 0; i < 4; ++i) {
            yBot += botModes[i].im * botContactW[i];
            vBot += botModes[i].re * botContactW[i];
        }

        // 2. One-sided nonlinear plate-to-plate rim contact (Hertzian repulsion + viscous friction)
        float rimDist = (yTop - yBot) + strikePushEnv * 0.22f + chokeImpact * 0.36f
                      - (currentGap + asperity * 0.005f);
        strikePushEnv = flushDenormal(strikePushEnv * strikePushDecay);

        float contactForce = 0.0f;
        float frictionForce = 0.0f;
        if (rimDist > 0.0f) {
            float relVel = vTop - vBot;
            float hertz = contactStiffness * rimDist * std::sqrt(rimDist);
            float dampMod = clampf(1.0f + 0.35f * relVel, 0.30f, 1.9f);
            float rawF = hertz * dampMod;
            contactForce = rawF / (1.0f + rawF * 1.10f);
            frictionForce = clampf(contactFriction * relVel, -0.35f, 0.35f);
        }

        // 3. Advance Top Plate (10 modes) and Bottom Plate (8 modes) with SR-invariant coupling
        // Low/mid modes feel equal-and-opposite repulsive contact + friction;
        // high rim modes receive unidirectional collision scatter (energy cascade -> bronze sizzle!).
        float fCouple = (contactForce + frictionForce) * dtScale * 0.22f;
        float fScatter = (contactForce * (1.0f + 0.35f * asperity) + chokeImpact * 0.50f) * dtScale * 0.30f;
        float topL = 0.0f, topR = 0.0f;
        float botL = 0.0f, botR = 0.0f;
        float totalE = 0.0f;

        for (size_t i = 0; i < kNumTopModes; ++i) {
            if (i < 5) topModes[i].re -= fCouple * topContactW[i];
            else       topModes[i].re += fScatter * topScatterW[i] * ((i & 1u) ? 1.0f : -1.0f);
            float mOut = topModes[i].process(stickImpulse * 0.95f);
            totalE += topModes[i].energy();
            if (i & 1u) { topL += mOut * 0.58f; topR += mOut * 0.42f; }
            else        { topL += mOut * 0.42f; topR += mOut * 0.58f; }
        }
        for (size_t i = 0; i < kNumBotModes; ++i) {
            if (i < 4) botModes[i].re += fCouple * botContactW[i];
            else       botModes[i].re += fScatter * botScatterW[i] * ((i & 1u) ? -1.0f : 1.0f);
            float mOut = botModes[i].process(stickImpulse * 0.32f + chokeImpact * dtScale * 0.40f);
            totalE += botModes[i].energy();
            if (i & 1u) { botL += mOut * 0.44f; botR += mOut * 0.56f; }
            else        { botL += mOut * 0.56f; botR += mOut * 0.44f; }
        }

        hatEnergySmooth = flushDenormal(hatEnergySmooth * hatEnergyCoeff + (1.0f - hatEnergyCoeff) * totalE);

        // 4. Radiated sound: two bronze plates + nonlinear collision "chick/sizzle" + stick tip/shank
        float plateL = plateHpL.process(topL + botL * 0.88f);
        float plateR = plateHpR.process(topR + botR * 0.88f);

        // Collision pulse & intermodulation edge sizzle (strictly driven by plate-to-plate contactForce!)
        float collisionSig = contactForce * (1.0f + 0.42f * asperity) + chokeImpact * (0.65f + 0.25f * asperity);
        float colDiffL = washAllpassL[1].process(washAllpassL[0].process(collisionSig));
        float colDiffR = washAllpassR[1].process(washAllpassR[0].process(collisionSig));
        float colMono = 0.5f * (colDiffL + colDiffR);
        float colSide = 0.5f * (colDiffL - colDiffR);

        float chickSizzle = contactHp.process(colMono) * 1.25f + contactBp.process(colMono) * 1.15f;
        chickSizzle = airShelf.process(bodyNotch.process(chickSizzle));

        // Stick tip/shank wood-on-bronze transient
        float stickPing = stickBp.process(stickPeak * 0.85f + asperity * stickEnv * 0.10f)
                        * (0.28f + 0.78f * p.snap);
        stickEnv = flushDenormal(stickEnv * stickDecayCoeff);

        float sizzleGain = (mode == Mode::ClosedHat) ? (1.95f + 1.45f * p.pitchEnv) : (2.60f + 1.85f * p.pitchEnv);
        float plateGain  = (mode == Mode::ClosedHat) ? (1.65f + 0.85f * p.body)     : (3.60f + 1.60f * p.body);
        float stickGain  = (mode == Mode::ClosedHat) ? 0.24f : 0.20f;

        // Soft acoustic bronze rim compression prevents ultra-narrow 1ms digital spikes while keeping crisp chick
        auto softBronze = [](float x) noexcept {
            return x / (1.0f + 1.10f * std::fabs(x));
        };
        float rawL = plateL * plateGain + (chickSizzle + colSide * 0.42f) * sizzleGain + stickPing * stickGain;
        float rawR = plateR * plateGain + (chickSizzle - colSide * 0.42f) * sizzleGain + stickPing * stickGain;
        float outScale = (mode == Mode::ClosedHat) ? 1.38f : 1.78f;
        float finalL = softBronze(rawL) * outScale * chokeGain;
        float finalR = softBronze(rawR) * outScale * chokeGain;

        applyChannelStrip(finalL, finalR, p, outL, outR);

        ++hatActiveSamples;
        if (hatActiveSamples > static_cast<int>(0.015f * sr)
            && hatEnergySmooth < 1.0e-8f
            && stickEnv < 1.0e-4f
            && chokeBurstEnv < 1.0e-4f) {
            active = false;
        }
    }

    Mode mode = Mode::ClosedHat;
    float dtScale = 1.0f;
    float pedalPressure = 0.74f; // 0 = loose, 1 = tight
    float effTight = 0.74f;

    // RideCrash 18-mode nonlinear cascade state (replaces old 6-osc PM cluster)
    std::array<ModalResonator, kNumModes> plateModes;
    float crashStrikePos = 0.64f;
    float crashCascadeK1 = 0.5f;
    float crashCascadeK2 = 0.7f;
    float crashBloomState = 0.0f;
    float crashBloomCoeff = 0.999f;
    float crashBloomDecayCoeff = 0.9995f;
    float crashEnergySmooth = 0.0f;
    float crashEnergyCoeff = 0.998f;
    int crashActiveSamples = 0;

    // Hi-Hat two-plate modal banks (10 top + 8 bottom)
    std::array<ModalResonator, kNumTopModes> topModes;
    std::array<ModalResonator, kNumBotModes> botModes;
    std::array<float, kNumTopModes> topContactW{};
    std::array<float, kNumBotModes> botContactW{};
    std::array<float, kNumTopModes> topScatterW{};
    std::array<float, kNumBotModes> botScatterW{};
    float currentGap = 0.005f;
    float targetGap = 0.005f;
    float contactStiffness = 3.0f;
    float contactFriction = 0.35f;
    float strikePushEnv = 0.0f;
    float strikePushDecay = 0.99f;
    float hatEnergySmooth = 0.0f;
    float hatEnergyCoeff = 0.99f;
    int hatActiveSamples = 0;

    std::array<Allpass1, 4> washAllpassL;
    std::array<Allpass1, 4> washAllpassR;

    HertzianExciter stickExciter;
    SvfFilter plateHpL, plateHpR;
    SvfFilter shimmerHp, shimmerBp, airShelf, stickBp, bodyNotch;
    SvfFilter contactHp, contactBp, roughLp;

    float vel = 1.0f;
    float stickEnv = 0.0f;
    float stickDecayCoeff = 0.99f;

    bool choking = false;
    float chokeGain = 1.0f;
    float chokeDecay = 0.995f;
    float chokeCloseEnv = 0.0f;
    float chokeCloseCoeff = 0.99f;
    float chokeBurstEnv = 0.0f;
    float chokeBurstDecay = 0.99f;
};

} // namespace drumx
