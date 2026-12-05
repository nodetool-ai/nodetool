#pragma once

#include "DspMath.h"
#include <array>
#include <cmath>

namespace worldx::dsp
{

// 4. OUD — Middle Eastern Fretless Lute Physical Model
// Paired double-course plucked waveguide strings (subtle ±4c course detune
// for authentic shimmering richness) + wooden plectrum (risha) scrape transient +
// deep pear-shaped resonant wooden bowl cavity modal body.
class OudVoice
{
public:
    struct Params
    {
        float expression = 0.78f;  // Pluck dynamics / brightness
        float exciter = 0.58f;     // Risha plectrum sharpness & scrape
        float bodyRes = 0.76f;     // Pear-shaped bowl cavity resonance
        float character = 0.52f;   // Double-course detune & woody shimmer
        float vibratoDepth = 0.20f;
        float vibratoRate = 5.0f;
        float glideSec = 0.02f;
    };

    void prepare(float sr)
    {
        sampleRate = std::max(8000.0f, sr);
        const int maxLen = static_cast<int>(sampleRate / 45.0f) + 64;
        for (int c = 0; c < 2; ++c)
        {
            courseDelay[c].prepare(maxLen);
            courseLp[c].setCutoff(3200.0f, sampleRate);
            courseDc[c].setSampleRate(sampleRate);
        }
        outDc.setSampleRate(sampleRate);
        env.setSampleRate(sampleRate);

        // Deep pear-shaped wooden bowl cavity + spruce/cedar top plate modes
        bowlBody.configure({
            ModalBody<4>::ModeSpec{178.0f, 5.2f, 0.72f},  // Deep Helmholtz bowl air mode
            ModalBody<4>::ModeSpec{385.0f, 6.0f, 0.88f},  // Cedar soundboard main mode
            ModalBody<4>::ModeSpec{840.0f, 6.8f, 0.62f},  // Warm wooden mid body
            ModalBody<4>::ModeSpec{1680.0f, 6.2f, 0.36f}  // Upper rosewood/soundhole brilliance
        }, sampleRate);

        rishaBp.setBandpass(2350.0f, 1.5f, sampleRate);
        pluckLp.setLowpass(2600.0f, 0.707f, sampleRate);
        // SR-invariant exponential energy decay (matches 0.99993^n at 48 kHz -> ~1.85s to 0.002)
        energyDecayCoeff = std::exp(-1.0f / (0.2976f * sampleRate));
        noise.seed(0x00D77219u);
        reset();
    }

    void reset() noexcept
    {
        for (int c = 0; c < 2; ++c)
        {
            courseDelay[c].clear();
            courseLp[c].reset();
            courseDc[c].reset();
            pluckSamplesLeft[c] = 0;
            pluckStaggerDelay[c] = 0;
        }
        outDc.reset();
        bowlBody.reset();
        rishaBp.reset();
        pluckLp.reset();
        env.reset();
        noise.reset();
        active = false;
        baseFreq = 220.0f;
        vibPhase = 0.0f;
        lastOut = 0.0f;
        lastMeter = 0.0f;
        energyDecay = 0.0f;
    }

    void noteOn(float freqHz, float velocity, bool /*legato*/, const Params& p) noexcept
    {
        baseFreq = clampf(freqHz, 65.0f, 2200.0f);
        vel = clampf(velocity, 0.15f, 1.0f);

        for (int c = 0; c < 2; ++c)
        {
            courseDelay[c].clear();
            courseLp[c].reset();
            courseDc[c].reset();
        }

        // Authentic risha plectrum sweeps across string 1 then string 2 (~0.9ms stagger)
        const int burstLen = static_cast<int>(sampleRate * (0.0042f - 0.0018f * p.exciter));
        pluckSamplesLeft[0] = std::max(16, burstLen);
        pluckSamplesLeft[1] = std::max(16, burstLen);
        pluckStaggerDelay[0] = 0;
        pluckStaggerDelay[1] = static_cast<int>(sampleRate * (0.0005f + 0.0009f * p.character));
        pluckTotalLen = static_cast<float>(std::max(16, burstLen));

        pluckLp.setLowpass(1600.0f + 3600.0f * p.exciter * (0.5f + 0.5f * vel), 0.707f, sampleRate);

        env.setADSR(0.001f, 2.2f, 0.0f, 0.32f);
        env.noteOn(false);
        energyDecay = 1.0f;
        active = true;
    }

    void setTargetFrequency(float freqHz) noexcept
    {
        baseFreq = clampf(freqHz, 65.0f, 2200.0f);
    }

    void noteOff() noexcept
    {
        env.noteOff();
    }

    bool isActive() const noexcept { return active; }
    float getMeter() const noexcept { return lastMeter; }

    float process(const Params& p) noexcept
    {
        if (!active)
            return 0.0f;

        const float ampEnv = env.process();
        energyDecay = flushDenormal(energyDecay * energyDecayCoeff);
        if ((!env.isActive() && std::abs(lastOut) < 1.0e-4f) || energyDecay < 0.002f)
        {
            active = false;
            lastMeter = 0.0f;
            return 0.0f;
        }

        vibPhase += clampf(p.vibratoRate, 2.0f, 8.0f) / sampleRate;
        if (vibPhase >= 1.0f) vibPhase -= 1.0f;
        const float vibRatio = std::pow(2.0f, (std::sin(vibPhase * kTwoPi) * 14.0f * p.vibratoDepth) / 1200.0f);

        const float expr = clampf(p.expression, 0.2f, 1.0f);
        // Subtle double-course detune (±2.5 to ±5.5 cents) for rich Oud shimmer
        const float detuneCents = 2.0f + 4.2f * p.character;
        const float courseMult[2] = {
            std::pow(2.0f, -detuneCents / 1200.0f),
            std::pow(2.0f, +detuneCents / 1200.0f)
        };

        // Nylon/gut Oud string damping (warm mid-rich decay)
        const float lpCutoff = 2200.0f + 3400.0f * expr + 1600.0f * p.exciter;
        const float dampRelease = env.isActive() ? 1.0f : 0.994f;

        float stringSum = 0.0f;
        float rishaClick = 0.0f;

        for (int c = 0; c < 2; ++c)
        {
            const float f = clampf(baseFreq * courseMult[c] * vibRatio, 55.0f, 2600.0f);
            courseLp[c].setCutoff(lpCutoff * (c == 0 ? 1.0f : 0.93f), sampleRate);
            const float dSamples = std::max(3.0f, (sampleRate / f) - courseLp[c].phaseDelayAt(f, sampleRate));

            float exc = 0.0f;
            if (pluckStaggerDelay[c] > 0)
            {
                --pluckStaggerDelay[c];
            }
            else if (pluckSamplesLeft[c] > 0)
            {
                const float t = static_cast<float>(pluckSamplesLeft[c]) / pluckTotalLen;
                const float win = std::sin(t * kPi);
                const float rawNoise = noise.next() * 0.72f + noise.nextPink() * 0.28f;
                exc = pluckLp.process(rawNoise) * win * (0.42f + 0.55f * vel) * (0.75f + 0.35f * expr);
                // Risha wooden plectrum scrape transient
                rishaClick += rishaBp.process(rawNoise) * win * (0.12f + 0.25f * p.exciter) * vel;
                --pluckSamplesLeft[c];
            }

            const float delayed = courseDelay[c].read(dSamples);
            // Frequency-compensated natural acoustic string decay
            const float periodSec = 1.0f / f;
            const float targetT60 = 1.6f + 1.5f * expr; // seconds
            const float loopFb = clampf(std::pow(0.001f, periodSec / targetT60) * dampRelease, 0.955f, 0.9975f);

            const float next = courseDc[c].process(courseLp[c].process(delayed) * loopFb + exc);
            courseDelay[c].push(fastTanh(next * 1.1f));
            stringSum += next * 0.55f;
        }

        const float bodySig = bowlBody.process(stringSum) * (0.48f + 0.82f * p.bodyRes);
        const float combined = (stringSum * 0.52f + bodySig * 0.72f + rishaClick * 0.45f)
                             * (0.35f + 0.65f * ampEnv);

        lastOut = outDc.process(softClip(combined * 1.25f)) * 0.85f;
        lastMeter = clampf(std::abs(lastOut) * 2.2f, 0.0f, 1.0f);
        return lastOut;
    }

private:
    float sampleRate = 48000.0f;
    std::array<DelayLine, 2> courseDelay;
    std::array<OnePole, 2> courseLp;
    std::array<DcBlocker, 2> courseDc;
    std::array<int, 2> pluckSamplesLeft{};
    std::array<int, 2> pluckStaggerDelay{};
    float pluckTotalLen = 128.0f;

    DcBlocker outDc;
    ModalBody<4> bowlBody;
    Biquad rishaBp, pluckLp;
    Envelope env;
    NoiseGen noise;

    bool active = false;
    float baseFreq = 220.0f;
    float vel = 0.8f;
    float vibPhase = 0.0f;
    float lastOut = 0.0f;
    float lastMeter = 0.0f;
    float energyDecay = 0.0f;
    float energyDecayCoeff = 0.99993f;
};

} // namespace worldx::dsp
