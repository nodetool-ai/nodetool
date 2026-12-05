#pragma once

#include "DspMath.h"
#include <cmath>

namespace worldx::dsp
{

// 1. DUDUK — Armenian Apricot-Wood Double Reed Physical Model
// Cylindrical bore closed at the reed end (strong odd harmonics 1, 3, 5) +
// nonlinear double-reed pressure-flow coupling + warm apricot-wood low-mid
// vocal formants (600-1400 Hz) + slow emotional vibrato & attack pitch scoop.
class DudukVoice
{
public:
    struct Params
    {
        float expression = 0.78f;  // Breath pressure / CC1
        float exciter = 0.55f;     // Reed stiffness & embouchure bite
        float bodyRes = 0.72f;     // Apricot-wood formant resonance depth
        float character = 0.35f;   // Warm breath halo & reed edge
        float vibratoDepth = 0.45f;
        float vibratoRate = 4.6f;  // Hz
        float glideSec = 0.08f;
    };

    void prepare(float sr)
    {
        sampleRate = std::max(8000.0f, sr);
        boreDelay.prepare(static_cast<int>(sampleRate / 30.0f) + 64);
        boreLp.setCutoff(1650.0f, sampleRate);
        reedDc.setSampleRate(sampleRate);
        outDc.setSampleRate(sampleRate);
        breathEnv.setSampleRate(sampleRate);
        breathSmooth.setCutoff(18.0f, sampleRate);
        freqSmooth.setCutoff(24.0f, sampleRate);

        // Signature Armenian apricot-wood Duduk vocal formants (warm low-mid 600-1400 Hz)
        formantBody.configure({
            ModalBody<4>::ModeSpec{340.0f, 3.2f, 0.48f},
            ModalBody<4>::ModeSpec{640.0f, 5.2f, 0.92f},
            ModalBody<4>::ModeSpec{1020.0f, 6.4f, 0.78f},
            ModalBody<4>::ModeSpec{1380.0f, 5.8f, 0.44f}
        }, sampleRate);

        warmLp.setLowpass(2150.0f, 0.72f, sampleRate);
        breathBp.setBandpass(1450.0f, 1.6f, sampleRate);
        scoopDecayCoeff = std::exp(-1.0f / (0.042f * sampleRate));
        vibDecayCoeff = std::exp(-1.0f / (0.026f * sampleRate));
        noise.seed(0xD0D0C123u);
        reset();
    }

    void reset() noexcept
    {
        boreDelay.clear();
        boreLp.reset();
        reedDc.reset();
        outDc.reset();
        formantBody.reset();
        warmLp.reset();
        breathBp.reset();
        breathEnv.reset();
        breathSmooth.reset(0.0f);
        noise.reset();
        active = false;
        currentFreq = 293.66f;
        targetFreq = 293.66f;
        vibPhase = 0.0f;
        vibDelayEnv = 0.0f;
        scoopEnv = 0.0f;
        lastBreathMeter = 0.0f;
    }

    void noteOn(float freqHz, float velocity, bool legato, const Params& p) noexcept
    {
        targetFreq = clampf(freqHz, 55.0f, 2200.0f);
        vel = clampf(velocity, 0.15f, 1.0f);

        const float attackSec = legato ? 0.035f : (0.095f - 0.045f * vel);
        breathEnv.setADSR(attackSec, 0.25f, 0.92f, 0.16f);
        breathEnv.noteOn(legato);

        if (!active || !legato)
        {
            currentFreq = targetFreq;
            freqSmooth.reset(targetFreq);
            vibDelayEnv = 0.0f;
            // Expressive mournful upward pitch scoop (~-35 cents settling quickly to exact pitch)
            scoopEnv = 0.12f + 0.35f * p.character;
        }
        else
        {
            scoopEnv = 0.0f;
        }

        // Seed SR-invariant warm air impulse (~0.5 ms) into bore so reed catches immediately at all sample rates
        if (!active)
        {
            boreDelay.clear();
            const int seedLen = std::max(8, static_cast<int>(sampleRate * 0.0005f));
            for (int i = 0; i < seedLen; ++i)
                boreDelay.push(0.025f * noise.nextPink());
        }
        active = true;
    }

    void setTargetFrequency(float freqHz) noexcept
    {
        targetFreq = clampf(freqHz, 55.0f, 2200.0f);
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

        // Smooth expressive portamento glide
        const float glideHz = 1.0f / std::max(0.004f, p.glideSec);
        freqSmooth.setCutoff(clampf(glideHz * 1.4f, 4.0f, 180.0f), sampleRate);
        currentFreq = freqSmooth.process(targetFreq);

        // Microtonal attack scoop (SR-invariant precomputed decay)
        scoopEnv = flushDenormal(scoopEnv * scoopDecayCoeff);
        const float scoopRatio = std::pow(2.0f, (-0.38f * scoopEnv) / 12.0f);

        // Delayed emotional Armenian vibrato (SR-invariant decay)
        if (env > 0.5f)
            vibDelayEnv = std::min(1.0f, vibDelayEnv + 1.0f / (0.42f * sampleRate));
        else
            vibDelayEnv = flushDenormal(vibDelayEnv * vibDecayCoeff);

        vibPhase += clampf(p.vibratoRate, 1.5f, 8.5f) / sampleRate;
        if (vibPhase >= 1.0f) vibPhase -= 1.0f;
        const float vibSin = std::sin(vibPhase * kTwoPi);
        const float vibCents = vibSin * (32.0f * p.vibratoDepth * vibDelayEnv);
        const float vibRatio = std::pow(2.0f, vibCents / 1200.0f);

        const float instFreq = clampf(currentFreq * scoopRatio * vibRatio, 50.0f, 2600.0f);

        // Expressive breath pressure modulated gently by vibrato & velocity
        const float expr = clampf(p.expression, 0.15f, 1.0f);
        const float rawBreath = env * (0.48f + 0.34f * vel) * (0.62f + 0.52f * expr)
                              * (1.0f + 0.045f * vibSin * p.vibratoDepth * vibDelayEnv);
        const float breath = breathSmooth.process(rawBreath);
        lastBreathMeter = clampf(breath, 0.0f, 1.0f);

        // Cylindrical closed-open bore:
        // Round-trip reflection is sign-inverting -> fundamental period = 2 * L_bore!
        // Thus L_bore = 0.5 * (sampleRate / instFreq) - loopFilterPhaseDelay.
        // Note: sign-inverting bore naturally rejects DC, so no DC blocker is needed inside the loop
        // (avoiding highpass phase lead and keeping 12-TET pitch dead-accurate!).
        const float boreCutoff = 1250.0f + 1350.0f * p.exciter + 600.0f * expr;
        boreLp.setCutoff(boreCutoff, sampleRate);
        const float filterDelay = boreLp.phaseDelayAt(instFreq, sampleRate);
        // Compensate loop DC-blocker phase lead + SR-invariant reed compliance (~23 us) for exact 12-TET tuning
        const float halfPeriod = 0.5f * (sampleRate / instFreq) - filterDelay + 1.1f * (sampleRate / 48000.0f);

        const float boreOut = boreDelay.read(std::max(2.0f, halfPeriod));
        const float reflected = -0.945f * boreLp.process(boreOut);

        // Double-reed nonlinear pressure-flow reflection table (apricot cane reed)
        const float breathNoise = breathBp.process(noise.nextPink()) * (0.045f + 0.085f * p.character) * breath;
        const float pMouth = breath * 0.92f + breathNoise;
        const float pDelta = reflected - pMouth;

        // Soft cane double-reed curve (slightly warmer/rounder than clarinet)
        const float reedOffset = 0.72f - 0.10f * p.exciter;
        const float reedSlope = -(0.38f + 0.16f * p.exciter);
        const float reedRefl = clampf(reedOffset + reedSlope * pDelta, -0.96f, 0.96f);

        const float nextBore = pMouth + pDelta * reedRefl;
        boreDelay.push(fastTanh(reedDc.process(nextBore) * 1.15f));

        // Acoustic radiation: warm low-mid apricot-wood formant resonance + direct velvety bore
        const float boreRadiated = boreOut - reflected * 0.35f;
        const float warmDirect = warmLp.process(boreRadiated);
        const float formants = formantBody.process(boreRadiated) * (0.45f + 0.75f * p.bodyRes);

        const float combined = (warmDirect * 0.42f + formants * 0.72f + breathNoise * 0.55f)
                             * std::min(1.0f, env * 2.2f);
        lastOut = outDc.process(softClip(combined * 1.15f)) * 0.78f;
        return lastOut;
    }

private:
    float sampleRate = 48000.0f;
    DelayLine boreDelay;
    OnePole boreLp;
    DcBlocker reedDc, outDc;
    ModalBody<4> formantBody;
    Biquad warmLp, breathBp;
    Envelope breathEnv;
    OnePole breathSmooth, freqSmooth;
    NoiseGen noise;

    bool active = false;
    float currentFreq = 293.66f;
    float targetFreq = 293.66f;
    float vel = 0.8f;
    float vibPhase = 0.0f;
    float vibDelayEnv = 0.0f;
    float scoopEnv = 0.0f;
    float lastOut = 0.0f;
    float lastBreathMeter = 0.0f;
    float scoopDecayCoeff = 0.9995f;
    float vibDecayCoeff = 0.9992f;
};

} // namespace worldx::dsp
