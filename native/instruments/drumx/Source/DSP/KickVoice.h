#pragma once

#include "DrumVoice.h"
#include "MembraneSynth.h"

namespace drumx {

// Physical Acoustic Kick Drum Engine (22" Maple/Birch Shell + Felt/Wood Hunt-Crossley Beater)
// Features amplitude-dependent nonlinear membrane tension (f = f0 * sqrt(1 + k * E)),
// bidirectional batter-to-resonant head coupling through the Helmholtz air cavity,
// 2 maple shell wood modes, and Hunt-Crossley felt-to-wood/plastic beater contact.
class KickVoice final : public DrumVoice {
public:
    static constexpr size_t kNumResModes = 3;

    void prepare(float sampleRate) override {
        DrumVoice::prepare(sampleRate);
        dtScale = 48000.0f / sr;
        ctrlInterval = std::max(1, static_cast<int>(std::lround(sr / 12000.0f)));
        membrane.prepare(sr);
        for (auto& r : resHead) r.reset();
        airCavity.reset();
        shellWood1.reset();
        shellWood2.reset();
        beaterHp.reset();
        beaterBp.reset();
        bodyLowShelf.reset();
        subCleanLp.reset();
        sympBatter.reset();
        sympRes.reset();
        sympLp.reset();
        sympLp.setParams(SvfFilter::Type::LowPass, 240.0f, 0.707f, sr);
        sympConfigured = false;
    }

    void reset() override {
        DrumVoice::reset();
        membrane.reset();
        beaterExciter.reset();
        for (auto& r : resHead) r.reset();
        airCavity.reset();
        shellWood1.reset();
        shellWood2.reset();
        beaterHp.reset();
        beaterBp.reset();
        bodyLowShelf.reset();
        subCleanLp.reset();
        sympBatter.reset();
        sympRes.reset();
        sympLp.reset();
        sympLp.setParams(SvfFilter::Type::LowPass, 240.0f, 0.707f, sr);
        sympPending = 0.0f;
        sympEnergy = 0.0f;
        sympActive = false;
        sympConfigured = false;
        lastSympTune = -999.0f;
        lastSympDecay = -999.0f;
        clickEnv = 0.0f;
        resEnergySmooth = 0.0f;
        ctrlCounter = 0;
        activeSamples = 0;
        vel = 1.0f;
        f0 = 52.0f;
        resBaseF0 = 54.0f;
        resTensionK = 0.0f;
    }

    // Sympathetic resonance from Snare and Toms exciting the 22" kick shell & heads
    void exciteSympathetic(float kitPressure, const VoiceParams& p) noexcept {
        if (p.muted) return;
        float filt = sympLp.process(kitPressure);
        if (std::fabs(filt) < 1.0e-5f) return;
        if (!sympConfigured || std::fabs(p.tune - lastSympTune) > 0.02f || std::fabs(p.decay - lastSympDecay) > 0.02f) {
            float sf0 = clampf(50.0f * semitonesToRatio(p.tune), 28.0f, 118.0f);
            float sDec = lerpf(0.18f, 0.82f, p.decay);
            sympBatter.setFreqAndDecay(sf0, sDec, sr, 1.0f);
            sympRes.setFreqAndDecay(sf0 * 1.05f, sDec * 1.12f, sr, 0.75f);
            lastSympTune = p.tune;
            lastSympDecay = p.decay;
            sympConfigured = true;
        }
        sympPending += filt;
        if (std::fabs(filt) > 0.0004f) sympActive = true;
    }

    // Render pure sympathetic ring (non-recursive: never fed back into kitPressure)
    inline void processSympathetic(const VoiceParams& p, float& outL, float& outR) noexcept {
        if (!sympActive) {
            sympPending = 0.0f;
            outL = outR = 0.0f;
            return;
        }
        float drv = sympPending * dtScale * 0.032f;
        sympPending = 0.0f;
        float s = (sympBatter.process(drv) + sympRes.process(drv * 0.8f) * (0.4f + 0.6f * p.body)) * 0.036f * p.level;
        sympEnergy = sympBatter.energy() + sympRes.energy();
        outL = s;
        outR = s;
        if (sympEnergy < 1.0e-9f && std::fabs(drv) < 1.0e-7f) {
            sympActive = false;
        }
    }

    void trigger(float velocity, const VoiceParams& p) override {
        active = true;
        activeSamples = 0;
        ctrlCounter = 0;

        float baseVel = clampf(velocity, 0.05f, 1.0f);
        // Subtle human dynamic micro-variation (~0.5-0.8 dB spread over 8 hits)
        vel = clampf(baseVel * (1.0f + rng.nextGaussian() * 0.038f), 0.05f, 1.05f);

        // Natural per-hit tension, beater angle, strike position, and contact variation
        float pitchJitter = 1.0f + rng.nextBipolar() * 0.0055f;
        float tensionJitter = 1.0f + rng.nextBipolar() * 0.065f;
        float decayJitter = 1.0f + rng.nextBipolar() * 0.045f;
        float beaterAngle = rng.nextBipolar(); // -1..+1 beater face angle / rebound tilt
        float posJitter = rng.nextBipolar() * 0.065f;
        float contactDurJitter = 1.0f + rng.nextBipolar() * 0.14f;

        float tuneRatio = semitonesToRatio(p.tune) * pitchJitter;

        // Classic fat 22" acoustic kick fundamental ~50 Hz
        f0 = clampf(50.0f * tuneRatio, 28.0f, 118.0f);

        float decaySec = lerpf(0.15f, 0.78f, p.decay * p.decay * 0.55f + p.decay * 0.45f) * decayJitter;

        // Amplitude-dependent nonlinear tension stiffness k in f = f0 * sqrt(1 + k * E):
        // Replaces the fixed pitch-glide recipe so glide depth physically follows velocity^2!
        float tensionK = lerpf(1.2f, 9.5f, p.pitchEnv * p.pitchEnv * 0.45f + p.pitchEnv * 0.55f) * tensionJitter;

        // 8-mode circular batter membrane with monopole (0,1) radiation authority
        float strikePos = clampf(lerpf(0.10f, 0.30f, p.tone) + posJitter, 0.05f, 0.48f);
        float azAngle = beaterAngle * 0.85f;
        membrane.trigger(f0, decaySec, strikePos, vel,
                         0.014f, tensionK, 0.0f,
                         0.0f, 0.05f, &rng, azAngle, 0.32f, 2.50f);

        // Hunt-Crossley nonlinear felt (tone=0) to wood/plastic (tone=1) beater contact!
        float beaterHardness = clampf(p.tone + 0.08f * beaterAngle, 0.0f, 1.0f);
        float beaterMs = lerpf(2.85f, 0.85f, beaterHardness) * contactDurJitter;
        beaterExciter.trigger(vel, beaterMs, sr, beaterHardness);

        // Coupled 3-mode resonant (front) kick head: driven via enclosed air cavity compliance
        // Slightly higher than batter head (1.03-1.08x) with own nonlinear tension k
        static constexpr float kResRatios[kNumResModes] = { 1.000f, 1.593f, 2.295f };
        static constexpr float kResDamp[kNumResModes]   = { 1.00f,  1.35f,  1.75f  };
        resBaseF0 = clampf(f0 * lerpf(1.03f, 1.08f, p.body) * (1.0f + rng.nextBipolar() * 0.005f), 30.0f, 130.0f);
        resTensionK = tensionK * 0.45f;
        float resDecay = decaySec * lerpf(0.70f, 1.10f, p.body);
        for (size_t i = 0; i < kNumResModes; ++i) {
            float rf = clampf(resBaseF0 * kResRatios[i], 28.0f, sr * 0.42f);
            float rw = (i == 0) ? 1.0f : (0.38f / static_cast<float>(i + 1));
            resHead[i].setFreqAndDecay(rf, resDecay / kResDamp[i], sr, rw, rng.nextBipolar() * 0.16f);
        }

        // Enclosed air cavity Helmholtz resonance (~110 Hz chest knock) + passive compliance coupling
        float cavFreq = clampf(f0 * 2.15f * (1.0f + rng.nextBipolar() * 0.014f), 65.0f, 320.0f);
        airCavity.setFreqAndDecay(cavFreq, lerpf(0.055f, 0.135f, p.body) * decayJitter, sr,
                                  0.46f + 0.40f * p.body, rng.nextBipolar() * 0.22f);
        // Exact SR-invariant air-spring coupling scaled to fundamental angular step w0 = 2*pi*f0/sr!
        float w0Step = kTwoPi * f0 / sr;
        cavitySpringStep = w0Step * lerpf(0.08f, 0.20f, p.body);
        cavityVentDampStep = w0Step * 0.06f;

        // 2 Maple Shell wood/hoop structural modes
        shellWood1.setFreqAndDecay(clampf(f0 * 2.92f * (1.0f + rng.nextBipolar() * 0.016f), 90.0f, 600.0f),
                                   lerpf(0.045f, 0.11f, p.body) * decayJitter, sr,
                                   (0.24f + 0.24f * p.body) * (0.90f + 0.14f * beaterAngle), rng.nextBipolar() * 0.30f);
        shellWood2.setFreqAndDecay(clampf(f0 * 4.78f * (1.0f + rng.nextBipolar() * 0.020f), 150.0f, 950.0f),
                                   lerpf(0.028f, 0.075f, p.body) * decayJitter, sr,
                                   (0.14f + 0.18f * p.tone) * (0.90f - 0.12f * beaterAngle), rng.nextBipolar() * 0.35f);

        // Crisp felt/plastic beater patch transient (driven by Hunt-Crossley contact force!)
        clickEnv = vel * (0.55f + 0.55f * vel);
        float clickMs = lerpf(8.0f, 2.3f, clampf(beaterHardness * (0.65f + 0.45f * vel), 0.0f, 1.0f)) * contactDurJitter;
        clickDecayCoeff = std::exp(-1.0f / (clickMs * 0.001f * sr));
        float clickFreq = lerpf(1150.0f, 4400.0f, beaterHardness) * (0.58f + 0.58f * vel) * (1.0f + 0.14f * beaterAngle);
        beaterBp.setParams(SvfFilter::Type::BandPass, clampf(clickFreq, 600.0f, 7500.0f), 1.25f, sr);
        beaterHp.setParams(SvfFilter::Type::HighPass, lerpf(620.0f, 360.0f, vel), 0.707f, sr);

        memMixScale = (0.28f + 0.14f * p.tone) * (0.72f + 0.38f * vel) * (1.0f + 0.10f * beaterAngle);
        clickMixScale = 0.72f * (0.52f + 0.60f * vel) * (1.0f - 0.10f * beaterAngle);

        bodyLowShelf.setParams(SvfFilter::Type::LowShelf, f0 * 1.45f, 0.75f, sr, 1.8f + 3.0f * p.body);
        subCleanLp.setParams(SvfFilter::Type::LowPass, clampf(f0 * 4.2f, 140.0f, 420.0f), 0.707f, sr);
        resEnergySmooth = 0.0f;
        resEnergyCoeff = std::exp(-1.0f / (0.008f * sr));
    }

    void processSample(const VoiceParams& p, float& outL, float& outR) override {
        if (!active) {
            outL = outR = 0.0f;
            return;
        }

        // 1. Hunt-Crossley felt/wood beater contact against moving batter drumhead
        float batterDisp0 = membrane.getFundamentalDisp();
        float batterVel0  = membrane.getFundamentalVel();
        float beaterImpulse = 0.0f, beaterForce = 0.0f;
        beaterExciter.process(batterDisp0, beaterImpulse, beaterForce);
        float noise = rng.nextGaussian() * noiseSrScale;

        // 2. Strictly Passive Bidirectional Batter <-> Air Cavity <-> Resonant Front Head coupling!
        float resDisp0 = resHead[0].im;
        float resVel0  = resHead[0].re;
        float cavDiff = batterDisp0 - resDisp0;
        float cavVelDiff = batterVel0 - resVel0;

        // Passive air compliance spring + port viscous damping (SR-invariant & unconditionally stable!)
        float coupleImp = cavDiff * cavitySpringStep + cavVelDiff * cavityVentDampStep;
        membrane.injectModeForce(0, -coupleImp * 0.50f);
        resHead[0].re += coupleImp * 0.90f;

        // Unidirectional Helmholtz air-cavity port radiator (driven by head volume compression + beater shock)
        float cavModeOut = airCavity.process(cavDiff * cavitySpringStep * 1.8f + beaterImpulse * 0.62f);

        // Advance batter membrane (with f = f0 * sqrt(1 + k * E) amplitude-dependent tension!)
        float memEnergy = 0.0f;
        float memOut = membrane.process(beaterImpulse * 1.18f, memEnergy);

        // Update resonant front head nonlinear tension at fixed ~12 kHz control rate
        if (resTensionK > 0.001f && ctrlCounter == 0) {
            float resStretch = std::min(2.6f, std::sqrt(1.0f + resTensionK * std::min(resHead[0].energy(), 4.0f)));
            resHead[0].updateFrequencyFast(resBaseF0 * resStretch, sr);
        }
        if (++ctrlCounter >= ctrlInterval) ctrlCounter = 0;

        // Advance resonant front head modes (driven by air cavity + subtle shell-transmitted impulse)
        float resSum = resHead[0].process(beaterImpulse * 0.14f)
                     + resHead[1].process(cavModeOut * cavitySpringStep * 0.8f + beaterImpulse * 0.05f) * 0.42f
                     + resHead[2].process(cavModeOut * cavitySpringStep * 0.6f + beaterImpulse * 0.04f) * 0.30f;
        float resE = resHead[0].energy() + resHead[1].energy();
        resEnergySmooth = flushDenormal(resEnergySmooth * resEnergyCoeff + (1.0f - resEnergyCoeff) * resE);

        // 3. Maple shell wood modes (excited by rim reaction force from beater impact)
        float shellOut = cavModeOut * (0.26f + 0.22f * p.body)
                       + shellWood1.process(beaterImpulse * 0.56f) * 0.32f
                       + shellWood2.process(beaterImpulse * 0.44f) * 0.22f;

        // 4. Crisp Hunt-Crossley felt/plastic beater attack click
        float rawClick = beaterForce * 0.82f + noise * clickEnv * 0.38f;
        float clickSnap = (beaterBp.process(rawClick) * 1.35f + beaterHp.process(beaterForce) * 0.45f)
                          * (0.20f + 1.10f * p.snap);
        clickEnv = flushDenormal(clickEnv * clickDecayCoeff);

        // 5. Phase-coherent acoustic low-end monopole radiation (batter + front head breathing modes)
        // Gain-staged cleanly so vel=0.8 peaks around -3.5 dBFS with full dynamic range (no limiter crush)
        float monopoleLow = subCleanLp.process(membrane.getFundamentalDisp() * 0.88f + resHead[0].im * (0.26f + 0.36f * p.body));
        float subWeight = 0.68f + 0.30f * p.body;

        float mixed = (monopoleLow * subWeight
                    + memOut * memMixScale
                    + resSum * (0.10f + 0.16f * p.body)
                    + shellOut
                    + clickSnap * clickMixScale) * 0.62f;

        mixed = bodyLowShelf.process(mixed);

        float stereoDetail = clickSnap * 0.04f;
        applyChannelStrip(mixed + stereoDetail, mixed - stereoDetail, p, outL, outR);

        ++activeSamples;
        if (activeSamples > static_cast<int>(0.020f * sr)
            && !beaterExciter.isActive()
            && memEnergy < 1.0e-7f
            && resEnergySmooth < 1.0e-7f
            && clickEnv < 1.0e-4f) {
            active = false;
        }
    }

private:
    MembraneSynth<8> membrane;
    HuntCrossleyExciter beaterExciter;
    std::array<ModalResonator, kNumResModes> resHead;
    ModalResonator airCavity, shellWood1, shellWood2;
    ModalResonator sympBatter, sympRes;
    SvfFilter beaterBp, beaterHp, bodyLowShelf, subCleanLp, sympLp;

    float dtScale = 1.0f;
    float sympPending = 0.0f;
    float sympEnergy = 0.0f;
    float lastSympTune = -999.0f;
    float lastSympDecay = -999.0f;
    bool sympActive = false;
    bool sympConfigured = false;
    float f0 = 52.0f;
    float resBaseF0 = 54.0f;
    float resTensionK = 0.0f;
    float cavitySpringStep = 0.001f;
    float cavityVentDampStep = 0.0004f;
    float vel = 1.0f;
    float memMixScale = 0.42f;
    float clickMixScale = 0.70f;
    float clickEnv = 0.0f;
    float clickDecayCoeff = 0.99f;
    float resEnergySmooth = 0.0f;
    float resEnergyCoeff = 0.997f;
    int ctrlInterval = 4;
    int ctrlCounter = 0;
    int activeSamples = 0;
};

} // namespace drumx
