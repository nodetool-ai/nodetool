#pragma once

#include "DspMath.h"
#include <cmath>

namespace worldx::dsp
{

// 2. SHAKUHACHI — Japanese Bamboo Flute Physical Model
// Expressive Bickley air-jet waveguide + dramatic muraiki breathy chiff /
// overblow edge noise + bamboo bore modal resonances + meri/kari inflection.
class ShakuhachiVoice
{
public:
    struct Params
    {
        float expression = 0.75f;  // Breath intensity / overblow push
        float exciter = 0.62f;     // Air-jet edge sharpness
        float bodyRes = 0.65f;     // Bamboo bore resonance
        float chiff = 0.68f;       // Muraiki breathy chiff & wind turbulence
        float vibratoDepth = 0.38f;
        float vibratoRate = 5.0f;
        float glideSec = 0.06f;
    };

    void prepare(float sr)
    {
        sampleRate = std::max(8000.0f, sr);
        boreDelay.prepare(static_cast<int>(sampleRate / 40.0f) + 64);
        jetDelay.prepare(static_cast<int>(sampleRate / 40.0f) + 64);
        boreLp.setCutoff(3600.0f, sampleRate);
        boreDc.setSampleRate(sampleRate);
        outDc.setSampleRate(sampleRate);
        breathEnv.setSampleRate(sampleRate);
        breathSmooth.setCutoff(24.0f, sampleRate);
        freqSmooth.setCutoff(28.0f, sampleRate);

        // Bamboo bore wall resonances + edge-chiff air bands
        bambooBody.configure({
            ModalBody<3>::ModeSpec{520.0f, 4.5f, 0.55f},
            ModalBody<3>::ModeSpec{1180.0f, 5.5f, 0.45f},
            ModalBody<3>::ModeSpec{2650.0f, 4.0f, 0.35f}
        }, sampleRate);

        chiffBp1.setBandpass(2450.0f, 1.35f, sampleRate);
        chiffBp2.setBandpass(4650.0f, 1.8f, sampleRate);
        overblowBp.setBandpass(1200.0f, 2.8f, sampleRate);
        meriDecay = std::exp(-1.0f / (0.032f * sampleRate));
        chiffDecay = std::exp(-1.0f / (0.055f * sampleRate));
        vibDecay = std::exp(-1.0f / (0.020f * sampleRate));
        noise.seed(0x54A40811u);
        reset();
    }

    void reset() noexcept
    {
        boreDelay.clear();
        jetDelay.clear();
        boreLp.reset();
        boreDc.reset();
        outDc.reset();
        bambooBody.reset();
        chiffBp1.reset();
        chiffBp2.reset();
        overblowBp.reset();
        breathEnv.reset();
        breathSmooth.reset(0.0f);
        noise.reset();
        active = false;
        currentFreq = 440.0f;
        targetFreq = 440.0f;
        vibPhase = 0.0f;
        vibDelayEnv = 0.0f;
        chiffBurstEnv = 0.0f;
        meriScoop = 0.0f;
        lastOut = 0.0f;
        lastBreathMeter = 0.0f;
    }

    void noteOn(float freqHz, float velocity, bool legato, const Params& p) noexcept
    {
        targetFreq = clampf(freqHz, 80.0f, 3200.0f);
        vel = clampf(velocity, 0.15f, 1.0f);

        const float attackSec = legato ? 0.025f : (0.068f - 0.032f * vel);
        breathEnv.setADSR(attackSec, 0.22f, 0.88f, 0.18f);
        breathEnv.noteOn(legato);

        if (!active || !legato)
        {
            currentFreq = targetFreq;
            freqSmooth.reset(targetFreq);
            vibDelayEnv = 0.0f;
            // Dramatic muraiki attack breath chiff burst
            chiffBurstEnv = 0.65f + 0.55f * vel * (0.4f + 0.6f * p.chiff);
            // Expressive meri (downward) -> kari pitch inflection settling cleanly to exact pitch
            meriScoop = 0.18f + 0.28f * p.chiff;
        }
        else
        {
            chiffBurstEnv = 0.35f * p.chiff;
            meriScoop = 0.0f;
        }

        if (!active)
        {
            boreDelay.clear();
            jetDelay.clear();
            for (int i = 0; i < 6; ++i)
                boreDelay.push(0.02f * noise.next());
        }
        active = true;
    }

    void setTargetFrequency(float freqHz) noexcept
    {
        targetFreq = clampf(freqHz, 80.0f, 3200.0f);
    }

    void noteOff() noexcept
    {
        breathEnv.noteOff();
    }

    bool isActive() const noexcept { return active; }
    float getBreathMeter() const noexcept { return lastBreathMeter; }

    float process(const Params& p) noexcept
    {
        if (!active)
            return 0.0f;

        const float env = breathEnv.process();
        if (!breathEnv.isActive() && std::abs(lastOut) < 1.0e-4f)
        {
            active = false;
            lastBreathMeter = 0.0f;
            return 0.0f;
        }

        // Portamento glide
        const float glideHz = 1.0f / std::max(0.004f, p.glideSec);
        freqSmooth.setCutoff(clampf(glideHz * 1.6f, 5.0f, 200.0f), sampleRate);
        currentFreq = freqSmooth.process(targetFreq);

        // Meri/kari onset inflection decays quickly (~65ms) so steady note is exact pitch
        meriScoop = flushDenormal(meriScoop * meriDecay);
        chiffBurstEnv = flushDenormal(chiffBurstEnv * chiffDecay);

        // Kubi-furi (head-shake) vibrato
        if (env > 0.45f)
            vibDelayEnv = std::min(1.0f, vibDelayEnv + 1.0f / (0.35f * sampleRate));
        else
            vibDelayEnv = flushDenormal(vibDelayEnv * vibDecay);

        vibPhase += clampf(p.vibratoRate, 1.5f, 9.0f) / sampleRate;
        if (vibPhase >= 1.0f) vibPhase -= 1.0f;
        const float vibSin = std::sin(vibPhase * kTwoPi);
        const float vibRatio = std::pow(2.0f, (vibSin * 26.0f * p.vibratoDepth * vibDelayEnv) / 1200.0f);
        const float scoopRatio = std::pow(2.0f, (-0.42f * meriScoop) / 12.0f);

        const float instFreq = clampf(currentFreq * scoopRatio * vibRatio, 75.0f, 3500.0f);

        // Breath & turbulent air-jet noise
        const float expr = clampf(p.expression, 0.15f, 1.0f);
        const float breathTarget = env * (0.50f + 0.42f * vel) * (0.58f + 0.56f * expr);
        const float breath = breathSmooth.process(breathTarget);
        lastBreathMeter = clampf(breath + chiffBurstEnv * 0.35f, 0.0f, 1.0f);

        const float white = noise.next();
        const float chiffBand = chiffBp1.process(white) * 0.65f + chiffBp2.process(white) * 0.55f;

        // Open-open cylindrical bamboo bore waveguide:
        // Two phase-inverting open ends => positive bore feedback, total period = sampleRate / instFreq.
        const float boreCutoff = 2800.0f + 3200.0f * p.exciter + 1400.0f * expr;
        boreLp.setCutoff(boreCutoff, sampleRate);
        const float filterDelay = boreLp.phaseDelayAt(instFreq, sampleRate);
        const float period = sampleRate / instFreq;
        const float boreLen = std::max(3.0f, period - filterDelay);

        const float boreOut = boreDelay.read(boreLen);
        const float boreFilt = boreDc.process(boreLp.process(boreOut));

        // Phase-aligned Bickley air-jet delay (0.5 * period + negative feedback = 360 deg constructive lock
        // at exact fundamental f = sr/period, while rejecting DC!).
        const float jetLen = clampf(period * 0.5f, 2.0f, boreLen * 0.65f);
        const float jetBias = (0.36f + 0.34f * expr) * breath; // Asymmetric bias generates rich 2nd harmonic overblow!
        const float jetIn = jetBias
                          + chiffBand * (0.08f + 0.14f * p.chiff + 0.28f * chiffBurstEnv) * breath
                          - (0.88f + 0.24f * p.exciter) * boreFilt;
        jetDelay.push(clampf(jetIn, -2.5f, 2.5f));
        const float j = jetDelay.read(jetLen);

        // Smooth Bickley air-jet deflection nonlinearity
        const float jetFlow = fastTanh(j * (1.45f + 0.45f * p.exciter));

        // Bamboo bore coupling: strong self-sustaining open-tube oscillation
        const float boreNext = 0.82f * boreFilt + 0.42f * jetFlow;
        boreDelay.push(fastTanh(boreNext * 1.05f));

        // Breath-linked harmonic overblow emphasis (2x fundamental) via modulation-safe ZDF-SVF
        overblowBp.setBandpass(clampf(instFreq * 2.0f, 180.0f, sampleRate * 0.40f), 3.0f, sampleRate);
        const float overblowSig = overblowBp.processBandpass(jetFlow) * (0.22f + 0.48f * expr * p.exciter);

        // Bamboo wall resonance + expressive muraiki breathy chiff air radiation
        const float bodySig = bambooBody.process(boreOut) * (0.28f + 0.52f * p.bodyRes);
        const float muraikiAir = chiffBand * (0.08f + 0.26f * p.chiff + 0.48f * chiffBurstEnv)
                               * (0.35f + 0.65f * breath) * std::min(1.0f, env * 2.5f);

        const float combined = (boreOut * 0.72f + bodySig * 0.44f + overblowSig * 0.40f + muraikiAir * 0.85f)
                             * std::min(1.0f, env * 2.4f);

        lastOut = outDc.process(softClip(combined * 1.05f)) * 0.82f;
        return lastOut;
    }

private:
    float sampleRate = 48000.0f;
    DelayLine boreDelay, jetDelay;
    OnePole boreLp;
    DcBlocker boreDc, outDc;
    ModalBody<3> bambooBody;
    Biquad chiffBp1, chiffBp2;
    ZdfSvf overblowBp;
    float meriDecay = 0.9993f, chiffDecay = 0.9996f, vibDecay = 0.999f;
    Envelope breathEnv;
    OnePole breathSmooth, freqSmooth;
    NoiseGen noise;

    bool active = false;
    float currentFreq = 440.0f;
    float targetFreq = 440.0f;
    float vel = 0.8f;
    float vibPhase = 0.0f;
    float vibDelayEnv = 0.0f;
    float chiffBurstEnv = 0.0f;
    float meriScoop = 0.0f;
    float lastOut = 0.0f;
    float lastBreathMeter = 0.0f;
};

} // namespace worldx::dsp
