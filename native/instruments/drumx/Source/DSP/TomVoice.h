#pragma once

#include "DrumVoice.h"
#include "MembraneSynth.h"

namespace drumx {

// Physical Acoustic Tom Engine (16" Floor Tom / 12" Rack Tom)
// Features amplitude-dependent nonlinear membrane tension (f = f0 * sqrt(1 + k * E)),
// bidirectional batter-to-resonant head coupling through the shell air cavity,
// 2 maple shell wood modes, and Hunt-Crossley stick contact.
class TomVoice final : public DrumVoice {
public:
    static constexpr size_t kNumResModes = 3;

    explicit TomVoice(float defaultFundamentalHz = 95.0f) : defaultF0(defaultFundamentalHz) {}

    void prepare(float sampleRate) override {
        DrumVoice::prepare(sampleRate);
        dtScale = 48000.0f / sr;
        ctrlInterval = std::max(1, static_cast<int>(std::lround(sr / 12000.0f)));
        membrane.prepare(sr);
        for (auto& r : resHead) r.reset();
        airCavity.reset();
        shellWood1.reset();
        shellWood2.reset();
        stickBp.reset();
        warmthShelf.reset();
        sympBatter.reset();
        sympRes.reset();
        sympLp.reset();
        sympLp.setParams(SvfFilter::Type::LowPass, 480.0f, 0.707f, sr);
        sympConfigured = false;
    }

    void reset() override {
        DrumVoice::reset();
        membrane.reset();
        stickExciter.reset();
        for (auto& r : resHead) r.reset();
        airCavity.reset();
        shellWood1.reset();
        shellWood2.reset();
        stickBp.reset();
        warmthShelf.reset();
        sympBatter.reset();
        sympRes.reset();
        sympLp.reset();
        sympLp.setParams(SvfFilter::Type::LowPass, 480.0f, 0.707f, sr);
        sympPending = 0.0f;
        sympEnergy = 0.0f;
        sympActive = false;
        sympConfigured = false;
        lastSympTune = -999.0f;
        lastSympDecay = -999.0f;
        stickEnv = 0.0f;
        resEnergySmooth = 0.0f;
        ctrlCounter = 0;
        activeSamples = 0;
        vel = 1.0f;
        f0 = defaultF0;
        resBaseF0 = defaultF0 * 1.04f;
        resTensionK = 0.0f;
    }

    // Sympathetic tom ring excited by Kick, Snare, and sibling Tom through air & rack stands
    void exciteSympathetic(float kitPressure, const VoiceParams& p) noexcept {
        if (p.muted) return;
        float filt = sympLp.process(kitPressure);
        if (std::fabs(filt) < 1.0e-5f) return;
        if (!sympConfigured || std::fabs(p.tune - lastSympTune) > 0.02f || std::fabs(p.decay - lastSympDecay) > 0.02f) {
            float sf0 = clampf(defaultF0 * semitonesToRatio(p.tune), 45.0f, 340.0f);
            float sDec = lerpf(0.22f, 0.95f, p.decay);
            sympBatter.setFreqAndDecay(sf0, sDec, sr, 1.0f);
            sympRes.setFreqAndDecay(sf0 * 1.045f, sDec * 1.15f, sr, 0.80f);
            lastSympTune = p.tune;
            lastSympDecay = p.decay;
            sympConfigured = true;
        }
        sympPending += filt;
        if (std::fabs(filt) > 0.0004f) sympActive = true;
    }

    // Render pure sympathetic tom ring (panned to tom position, non-recursive!)
    inline void processSympathetic(const VoiceParams& p, float& outL, float& outR) noexcept {
        if (!sympActive) {
            sympPending = 0.0f;
            outL = outR = 0.0f;
            return;
        }
        float drv = sympPending * dtScale * 0.036f;
        sympPending = 0.0f;
        float s = (sympBatter.process(drv) + sympRes.process(drv * 0.85f) * (0.4f + 0.6f * p.body)) * 0.032f * p.level;
        sympEnergy = sympBatter.energy() + sympRes.energy();
        float panNorm = clampf((p.pan + 1.0f) * 0.5f, 0.0f, 1.0f);
        outL = s * (1.0f - panNorm) * 1.4142f;
        outR = s * panNorm * 1.4142f;
        if (sympEnergy < 1.0e-9f && std::fabs(drv) < 1.0e-7f) {
            sympActive = false;
        }
    }

    void trigger(float velocity, const VoiceParams& p) override {
        active = true;
        activeSamples = 0;
        ctrlCounter = 0;

        float baseVel = clampf(velocity, 0.05f, 1.0f);
        // Natural drummer micro-dynamics (~0.6-0.9 dB spread)
        vel = clampf(baseVel * (1.0f + rng.nextGaussian() * 0.026f), 0.05f, 1.05f);

        float pitchJitter = 1.0f + rng.nextBipolar() * 0.0080f;
        float posJitter = rng.nextBipolar() * 0.070f;
        float stickAngle = rng.nextBipolar(); // -1..+1 stick tip/shoulder angle
        float tensionJitter = 1.0f + rng.nextBipolar() * 0.085f;
        float decayJitter = 1.0f + rng.nextBipolar() * 0.05f;
        float contactDurJitter = 1.0f + rng.nextBipolar() * 0.14f;

        float tuneRatio = semitonesToRatio(p.tune) * pitchJitter;

        f0 = clampf(defaultF0 * tuneRatio, 45.0f, 340.0f);
        float decaySec = lerpf(0.18f, 0.90f, p.decay) * decayJitter;
        float strikePos = clampf(lerpf(0.15f, 0.55f, p.tone) + posJitter, 0.08f, 0.84f);

        // Amplitude-dependent nonlinear tension stiffness k in f = f0 * sqrt(1 + k * E)
        float tensionK = lerpf(0.25f, 2.2f, p.pitchEnv) * tensionJitter;
        membrane.trigger(f0, decaySec, strikePos, vel,
                         0.018f, tensionK, 0.0f,
                         0.0f, 0.05f, &rng, stickAngle * 1.1f, 0.36f, 1.95f);

        // Hunt-Crossley nonlinear wood/nylon stick contact (p.snap controls tip hardness!)
        float stickHardness = clampf(p.snap * 0.85f + 0.15f + 0.08f * stickAngle, 0.05f, 1.0f);
        float stickMs = lerpf(1.55f, 0.62f, stickHardness) * contactDurJitter;
        stickExciter.trigger(vel, stickMs, sr, stickHardness);

        stickEnv = vel * (0.55f + 0.55f * vel);
        stickDecayCoeff = std::exp(-1.0f / (lerpf(0.0070f, 0.0038f, vel) * contactDurJitter * sr));
        float stickHz = clampf((f0 * 8.5f + 950.0f) * (0.62f + 0.56f * vel) * (1.0f + 0.14f * stickAngle), 850.0f, 6500.0f);
        stickBp.setParams(SvfFilter::Type::BandPass, stickHz, 1.25f, sr);

        // Coupled 3-mode resonant bottom head (tuned slightly above batter head for rich tom sustain!)
        static constexpr float kResRatios[kNumResModes] = { 1.000f, 1.593f, 2.295f };
        static constexpr float kResDamp[kNumResModes]   = { 1.00f,  1.28f,  1.65f  };
        resBaseF0 = clampf(f0 * lerpf(1.02f, 1.07f, p.body) * (1.0f + rng.nextBipolar() * 0.005f), 46.0f, 360.0f);
        resTensionK = tensionK * 0.45f;
        float resDecay = decaySec * lerpf(0.85f, 1.18f, p.body);
        for (size_t i = 0; i < kNumResModes; ++i) {
            float rf = clampf(resBaseF0 * kResRatios[i], 45.0f, sr * 0.42f);
            float rw = (i == 0) ? 1.0f : (0.42f / static_cast<float>(i + 1));
            resHead[i].setFreqAndDecay(rf, resDecay / kResDamp[i], sr, rw, rng.nextBipolar() * 0.20f);
        }

        // Enclosed air cavity + 2 maple shell wood modes
        airCavity.setFreqAndDecay(clampf(f0 * 1.56f * (1.0f + rng.nextBipolar() * 0.012f), 70.0f, 650.0f),
                                  decaySec * 0.48f, sr, 0.30f + 0.34f * p.body, rng.nextBipolar() * 0.28f);
        float w0Step = kTwoPi * f0 / sr;
        cavitySpringStep = w0Step * lerpf(0.08f, 0.22f, p.body);
        cavityVentDampStep = w0Step * 0.05f;

        shellWood1.setFreqAndDecay(clampf(f0 * 2.28f * (1.0f + rng.nextBipolar() * 0.015f), 110.0f, 950.0f),
                                   decaySec * 0.30f, sr, 0.20f + 0.24f * p.body, rng.nextBipolar() * 0.35f);
        shellWood2.setFreqAndDecay(clampf(f0 * 3.42f * (1.0f + rng.nextBipolar() * 0.018f), 170.0f, 1400.0f),
                                   decaySec * 0.18f, sr, 0.14f + 0.18f * p.body, rng.nextBipolar() * 0.40f);

        memMixScale = 0.56f * (0.76f + 0.34f * vel) * (1.0f + 0.07f * stickAngle);
        stickMixScale = 0.50f * (0.50f + 0.62f * vel) * (1.0f + 0.10f * stickAngle);
        warmthShelf.setParams(SvfFilter::Type::LowShelf, f0 * 1.38f, 0.75f, sr, 1.5f + 3.0f * p.body);
        resEnergySmooth = 0.0f;
        resEnergyCoeff = std::exp(-1.0f / (0.008f * sr));
    }

    void processSample(const VoiceParams& p, float& outL, float& outR) override {
        if (!active) {
            outL = outR = 0.0f;
            return;
        }

        // 1. Hunt-Crossley nonlinear stick contact against moving batter drumhead
        float batterDisp0 = membrane.getFundamentalDisp();
        float batterVel0  = membrane.getFundamentalVel();
        float stickImpulse = 0.0f, stickForce = 0.0f;
        stickExciter.process(batterDisp0, stickImpulse, stickForce);
        float n = rng.nextGaussian() * noiseSrScale;

        // 2. Strictly Passive Bidirectional Batter <-> Air Cavity <-> Resonant Bottom Head coupling!
        float resDisp0 = resHead[0].im;
        float resVel0  = resHead[0].re;
        float cavDiff = batterDisp0 - resDisp0;
        float cavVelDiff = batterVel0 - resVel0;

        float coupleImp = cavDiff * cavitySpringStep + cavVelDiff * cavityVentDampStep;
        membrane.injectModeForce(0, -coupleImp * 0.48f);
        resHead[0].re += coupleImp * 0.92f;

        // Unidirectional air cavity radiator
        float cavModeOut = airCavity.process(cavDiff * cavitySpringStep * 1.8f + stickImpulse * 0.52f);

        // Advance batter membrane (with f = f0 * sqrt(1 + k * E)!)
        float memEnergy = 0.0f;
        float memOut = membrane.process(stickImpulse * 1.05f, memEnergy);

        // Update resonant head nonlinear tension at fixed ~12 kHz control rate
        if (resTensionK > 0.001f && ctrlCounter == 0) {
            float resStretch = std::min(2.2f, std::sqrt(1.0f + resTensionK * std::min(resHead[0].energy(), 4.0f)));
            resHead[0].updateFrequencyFast(resBaseF0 * resStretch, sr);
        }
        if (++ctrlCounter >= ctrlInterval) ctrlCounter = 0;

        float resSum = resHead[0].process(stickImpulse * 0.14f)
                     + resHead[1].process(cavModeOut * cavitySpringStep * 0.9f + stickImpulse * 0.05f) * 0.42f
                     + resHead[2].process(cavModeOut * cavitySpringStep * 0.7f + stickImpulse * 0.04f) * 0.30f;
        float resE = resHead[0].energy() + resHead[1].energy();
        resEnergySmooth = flushDenormal(resEnergySmooth * resEnergyCoeff + (1.0f - resEnergyCoeff) * resE);

        // 3. Maple shell wood modes + air cavity
        float shellOut = cavModeOut * (0.20f + 0.22f * p.body)
                       + shellWood1.process(stickImpulse * 0.46f) * 0.30f
                       + shellWood2.process(stickImpulse * 0.34f) * 0.20f;

        // 4. Crisp Hunt-Crossley stick attack
        float stickSig = stickBp.process(stickForce * 0.65f + n * stickEnv * 0.28f) * (0.20f + 0.75f * p.snap);
        stickEnv = flushDenormal(stickEnv * stickDecayCoeff);

        // 5. Phase-coherent tom body (batter monopole + coupled resonant bottom head + shell)
        float monopoleBody = membrane.getFundamentalDisp() * 0.40f + resSum * (0.26f + 0.28f * p.body);
        float mixed = (memOut * memMixScale
                     + monopoleBody
                     + shellOut
                     + stickSig * stickMixScale) * 0.56f;

        mixed = warmthShelf.process(mixed);

        float stereoDetail = stickSig * 0.04f;
        applyChannelStrip(mixed + stereoDetail, mixed - stereoDetail, p, outL, outR);

        ++activeSamples;
        if (activeSamples > static_cast<int>(0.020f * sr)
            && !stickExciter.isActive()
            && memEnergy < 1.0e-7f
            && resEnergySmooth < 1.0e-7f
            && stickEnv < 1.0e-4f) {
            active = false;
        }
    }

private:
    float defaultF0 = 95.0f;
    MembraneSynth<10> membrane;
    HuntCrossleyExciter stickExciter;
    std::array<ModalResonator, kNumResModes> resHead;
    ModalResonator airCavity, shellWood1, shellWood2;
    ModalResonator sympBatter, sympRes;
    SvfFilter stickBp, warmthShelf, sympLp;

    float dtScale = 1.0f;
    float sympPending = 0.0f;
    float sympEnergy = 0.0f;
    float lastSympTune = -999.0f;
    float lastSympDecay = -999.0f;
    bool sympActive = false;
    bool sympConfigured = false;
    float f0 = 95.0f;
    float resBaseF0 = 99.0f;
    float resTensionK = 0.0f;
    float cavitySpringStep = 0.002f;
    float cavityVentDampStep = 0.0005f;
    float vel = 1.0f;
    float memMixScale = 0.62f;
    float stickMixScale = 0.50f;
    float stickEnv = 0.0f;
    float stickDecayCoeff = 0.99f;
    float resEnergySmooth = 0.0f;
    float resEnergyCoeff = 0.997f;
    int ctrlInterval = 4;
    int ctrlCounter = 0;
    int activeSamples = 0;
};

} // namespace drumx
