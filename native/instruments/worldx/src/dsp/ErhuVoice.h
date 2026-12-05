#pragma once

#include "DspMath.h"
#include <cmath>

namespace worldx::dsp
{

// 3. ERHU — Chinese Two-String Bowed Spike Fiddle Physical Model
// Stick-slip Helmholtz bowed waveguide string coupled to a resonant
// python-skin hexagonal soundbox modal resonator (singing nasal vocal formants
// 800-2500 Hz) + expressive portamento glide & soulful vibrato.
class ErhuVoice
{
public:
    struct Params
    {
        float expression = 0.80f;  // Bow pressure / velocity
        float exciter = 0.58f;     // Bow rosin bite & force
        float bodyRes = 0.78f;     // Python-skin hexagonal soundbox formants
        float character = 0.42f;   // Rosin grain & nasal expressivity
        float vibratoDepth = 0.55f;
        float vibratoRate = 5.4f;
        float glideSec = 0.11f;    // Expressive Erhu portamento
    };

    void prepare(float sr)
    {
        sampleRate = std::max(8000.0f, sr);
        const int maxLen = static_cast<int>(sampleRate / 55.0f) + 64;
        neckDelay.prepare(maxLen);
        bridgeDelay.prepare(maxLen);
        stringLp.setCutoff(3800.0f, sampleRate);
        loopDc.setSampleRate(sampleRate);
        outDc.setSampleRate(sampleRate);
        bowEnv.setSampleRate(sampleRate);
        bowSmooth.setCutoff(20.0f, sampleRate);
        freqSmooth.setCutoff(16.0f, sampleRate);

        // Signature Erhu python-skin hexagonal soundbox vocal formants (800-2500 Hz)
        pythonBox.configure({
            ModalBody<4>::ModeSpec{420.0f, 3.8f, 0.38f},   // Hexagonal hardwood chamber
            ModalBody<4>::ModeSpec{890.0f, 6.2f, 0.95f},   // Singing chest/nasal formant 1
            ModalBody<4>::ModeSpec{1520.0f, 7.5f, 1.05f},  // Classic Erhu vocal cry formant 2
            ModalBody<4>::ModeSpec{2280.0f, 6.8f, 0.78f}   // Python-skin membrane sheen
        }, sampleRate);

        rosinBp.setBandpass(3100.0f, 1.4f, sampleRate);
        vibDecayCoeff = std::exp(-1.0f / (0.0208f * sampleRate));
        noise.seed(0xE1803456u);
        reset();
    }

    void reset() noexcept
    {
        neckDelay.clear();
        bridgeDelay.clear();
        stringLp.reset();
        loopDc.reset();
        outDc.reset();
        pythonBox.reset();
        rosinBp.reset();
        bowEnv.reset();
        bowSmooth.reset(0.0f);
        noise.reset();
        active = false;
        currentFreq = 440.0f;
        targetFreq = 440.0f;
        vibPhase = 0.0f;
        vibDelayEnv = 0.0f;
        lastOut = 0.0f;
        lastBowMeter = 0.0f;
    }

    void noteOn(float freqHz, float velocity, bool legato, const Params& p) noexcept
    {
        targetFreq = clampf(freqHz, 110.0f, 3100.0f);
        vel = clampf(velocity, 0.15f, 1.0f);

        const float attackSec = legato ? 0.025f : (0.11f - 0.055f * vel);
        bowEnv.setADSR(attackSec, 0.25f, 0.90f, 0.20f);
        bowEnv.noteOn(legato);

        if (!active || !legato)
        {
            currentFreq = targetFreq;
            freqSmooth.reset(targetFreq);
            vibDelayEnv = 0.0f;
        }

        if (!active)
        {
            neckDelay.clear();
            bridgeDelay.clear();
            // Gentle initial string slip seed for immediate clean Helmholtz lock-in
            for (int i = 0; i < 10; ++i)
                neckDelay.push(0.012f * noise.next());
        }
        (void)p;
        active = true;
    }

    void setTargetFrequency(float freqHz) noexcept
    {
        targetFreq = clampf(freqHz, 110.0f, 3100.0f);
    }

    void noteOff() noexcept
    {
        bowEnv.noteOff();
    }

    bool isActive() const noexcept { return active; }
    float getBowMeter() const noexcept { return lastBowMeter; }

    float process(const Params& p) noexcept
    {
        if (!active)
            return 0.0f;

        const float env = bowEnv.process();
        if (!bowEnv.isActive() && std::abs(lastOut) < 1.0e-4f)
        {
            active = false;
            lastBowMeter = 0.0f;
            return 0.0f;
        }

        // Expressive Erhu portamento glide
        const float glideHz = 1.0f / std::max(0.005f, p.glideSec);
        freqSmooth.setCutoff(clampf(glideHz * 1.25f, 3.0f, 160.0f), sampleRate);
        currentFreq = freqSmooth.process(targetFreq);

        // Soulful singing vibrato (SR-invariant delayed onset/decay)
        if (env > 0.45f)
            vibDelayEnv = std::min(1.0f, vibDelayEnv + 1.0f / (0.36f * sampleRate));
        else
            vibDelayEnv = flushDenormal(vibDelayEnv * vibDecayCoeff);

        vibPhase += clampf(p.vibratoRate, 2.0f, 9.0f) / sampleRate;
        if (vibPhase >= 1.0f) vibPhase -= 1.0f;
        const float vibSin = std::sin(vibPhase * kTwoPi);
        const float vibRatio = std::pow(2.0f, (vibSin * 36.0f * p.vibratoDepth * vibDelayEnv) / 1200.0f);

        const float instFreq = clampf(currentFreq * vibRatio, 95.0f, 3400.0f);

        // Bow velocity & stick-slip excitation
        const float expr = clampf(p.expression, 0.15f, 1.0f);
        const float vBow = bowSmooth.process(env * (0.20f + 0.24f * vel) * (0.60f + 0.55f * expr));
        lastBowMeter = clampf(vBow * 2.3f, 0.0f, 1.0f);

        // Two-segment bowed string waveguide:
        // Nut reflection (-1) and bridge reflection (-1) => positive round-trip phase,
        // total loop delay = neckDelay + bridgeDelay + stringLpPhaseDelay = sampleRate / instFreq.
        const float lpCutoff = 2600.0f + 3400.0f * p.exciter + 1200.0f * expr;
        stringLp.setCutoff(lpCutoff, sampleRate);
        const float filterDelay = stringLp.phaseDelayAt(instFreq, sampleRate);

        const float totalDelay = std::max(6.0f, (sampleRate / instFreq) - filterDelay);
        const float bowPos = 0.145f; // Classic ~1/7 string bow contact point
        const float bridgeLen = std::max(2.0f, totalDelay * bowPos);
        const float neckLen = std::max(3.0f, totalDelay - bridgeLen);

        const float bridgeRefl = -0.975f * stringLp.process(bridgeDelay.read(bridgeLen));
        const float nutRefl = -0.985f * neckDelay.read(neckLen);

        const float stringVel = bridgeRefl + nutRefl;
        const float rosinNoise = rosinBp.process(noise.next()) * (0.012f + 0.025f * p.character) * vBow;
        const float dv = (vBow + rosinNoise) - stringVel;

        // Smooth Friedlander / Cook stick-slip friction curve
        const float slope = 3.2f + 2.6f * p.exciter;
        const float stickFactor = 1.0f / std::pow(std::abs(slope * dv) + 0.76f, 4.0f);
        const float friction = clampf(stickFactor, 0.015f, 0.96f);

        const float newVel = dv * friction;
        const float toNeck = loopDc.process(bridgeRefl + newVel);
        const float toBridge = nutRefl + newVel;

        neckDelay.push(fastTanh(toNeck * 1.15f));
        bridgeDelay.push(fastTanh(toBridge * 1.15f));

        // Couple bridge force into resonant python-skin hexagonal soundbox!
        const float bridgeForce = bridgeRefl;
        const float boxOut = pythonBox.process(bridgeForce) * (0.55f + 0.85f * p.bodyRes);

        const float combined = (bridgeForce * 0.24f + boxOut * 0.95f + rosinNoise * 1.4f)
                             * std::min(1.0f, env * 2.5f);
        lastOut = outDc.process(softClip(combined * 1.15f)) * 0.84f;
        return lastOut;
    }

private:
    float sampleRate = 48000.0f;
    DelayLine neckDelay, bridgeDelay;
    OnePole stringLp;
    DcBlocker loopDc, outDc;
    ModalBody<4> pythonBox;
    Biquad rosinBp;
    Envelope bowEnv;
    OnePole bowSmooth, freqSmooth;
    NoiseGen noise;

    bool active = false;
    float currentFreq = 440.0f;
    float targetFreq = 440.0f;
    float vel = 0.8f;
    float vibPhase = 0.0f;
    float vibDelayEnv = 0.0f;
    float lastOut = 0.0f;
    float lastBowMeter = 0.0f;
    float vibDecayCoeff = 0.999f;
};

} // namespace worldx::dsp
