#pragma once

#include "DspMath.h"
#include <array>
#include <cmath>

namespace worldx::dsp
{

// 6. CIMBALOM / SANTOOR — Hammered Dulcimer Physical Model
// Triple-course hammered metallic strings struck by cotton-wrapped / wooden spoon
// mallets (adjustable hardness) + stiff metallic dispersion + bright resonant
// trapezoidal soundboard + shimmering metallic sustain (Sherlock Holmes texture!).
class CimbalomVoice
{
public:
    struct Params
    {
        float expression = 0.82f;  // Strike energy & sustain length
        float malletHardness = 0.68f; // 0 = soft cotton mallet, 1 = hard wooden spoon mallet
        float bodyRes = 0.72f;     // Trapezoidal wooden soundboard resonance
        float shimmer = 0.62f;     // Triple-course detune & metallic dispersion
        float damper = 0.25f;      // Pedal / felt damping on noteOff
    };

    void prepare(float sr)
    {
        sampleRate = std::max(8000.0f, sr);
        const int maxLen = static_cast<int>(sampleRate / 50.0f) + 64;
        for (int c = 0; c < 3; ++c)
        {
            courseDelay[c].prepare(maxLen);
            courseLp[c].setCutoff(6500.0f, sampleRate);
            courseDisp[c].setCoeff(0.18f);
            courseDc[c].setSampleRate(sampleRate);
        }
        outDc.setSampleRate(sampleRate);
        env.setSampleRate(sampleRate);

        // Bright resonant trapezoidal Cimbalom / Santoor soundboard modes
        soundboard.configure({
            ModalBody<4>::ModeSpec{310.0f, 4.5f, 0.36f},
            ModalBody<4>::ModeSpec{880.0f, 5.5f, 0.68f},
            ModalBody<4>::ModeSpec{1920.0f, 5.8f, 1.05f},
            ModalBody<4>::ModeSpec{3650.0f, 4.8f, 1.15f}
        }, sampleRate);

        malletLp.setLowpass(8500.0f, 0.75f, sampleRate);
        strikeBp.setBandpass(3800.0f, 1.1f, sampleRate);
        brightHp.setHighpass(1400.0f, 0.707f, sampleRate);
        // SR-invariant exponential energy decay (matches 0.99995^n at 48 kHz -> ~2.80s to 0.0012)
        energyDecayCoeff = std::exp(-1.0f / (0.4167f * sampleRate));
        noise.seed(0xC1BBA109u);
        reset();
    }

    void reset() noexcept
    {
        for (int c = 0; c < 3; ++c)
        {
            courseDelay[c].clear();
            courseLp[c].reset();
            courseDisp[c].reset();
            courseDc[c].reset();
        }
        outDc.reset();
        soundboard.reset();
        malletLp.reset();
        strikeBp.reset();
        brightHp.reset();
        env.reset();
        noise.reset();
        active = false;
        baseFreq = 440.0f;
        malletSamplesLeft = 0;
        lastOut = 0.0f;
        lastMeter = 0.0f;
        energyDecay = 0.0f;
    }

    void noteOn(float freqHz, float velocity, bool /*legato*/, const Params& p) noexcept
    {
        baseFreq = clampf(freqHz, 65.0f, 2800.0f);
        vel = clampf(velocity, 0.15f, 1.0f);

        for (int c = 0; c < 3; ++c)
        {
            courseDelay[c].clear();
            courseLp[c].reset();
            courseDisp[c].reset();
            courseDc[c].reset();
        }

        // Mallet contact duration: soft cotton ~3.6ms -> hard wooden spoon ~0.75ms
        const float contactSec = 0.0036f - 0.00285f * clampf(p.malletHardness, 0.0f, 1.0f);
        malletSamplesLeft = std::max(10, static_cast<int>(sampleRate * contactSec));
        malletTotalLen = static_cast<float>(malletSamplesLeft);

        // Hammer force spectral cutoff linked to mallet hardness & strike velocity
        const float malletCut = 1400.0f + 9800.0f * clampf(p.malletHardness, 0.0f, 1.0f) * (0.45f + 0.55f * vel);
        malletLp.setLowpass(malletCut, 0.75f, sampleRate);

        env.setADSR(0.0008f, 3.8f, 0.0f, 0.55f + 1.2f * (1.0f - p.damper));
        env.noteOn(false);
        energyDecay = 1.0f;
        active = true;
    }

    void setTargetFrequency(float freqHz) noexcept
    {
        baseFreq = clampf(freqHz, 65.0f, 2800.0f);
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
        if ((!env.isActive() && std::abs(lastOut) < 1.0e-4f) || energyDecay < 0.0012f)
        {
            active = false;
            lastMeter = 0.0f;
            return 0.0f;
        }

        // Triple-course unison metallic spread (-spread, 0, +spread*1.08 cents)
        const float spread = 1.6f + 4.4f * clampf(p.shimmer, 0.0f, 1.0f);
        const float detune[3] = {
            std::pow(2.0f, -spread / 1200.0f),
            1.0f,
            std::pow(2.0f, +(spread * 1.08f) / 1200.0f)
        };

        // Hammer pulse excitation: crisp metallic broadband strike + bright wooden spoon transient
        // Using zero-mean differentiated strike impulse excites rich upper metallic partials (1.5-8 kHz)!
        float malletForce = 0.0f;
        float strikeKnock = 0.0f;
        if (malletSamplesLeft > 0)
        {
            const float t = static_cast<float>(malletSamplesLeft) / malletTotalLen;
            const float win = std::sin(t * kPi);
            const float rawNoise = noise.next();
            const float brightStrike = brightHp.process(rawNoise) * (0.45f + 0.95f * p.malletHardness);
            const float raw = (rawNoise * 0.55f + brightStrike * 0.85f + std::sin(t * kTwoPi) * 0.25f) * win;
            malletForce = malletLp.process(raw) * (0.52f + 0.62f * vel) * (0.75f + 0.35f * p.expression);
            strikeKnock = strikeBp.process(rawNoise) * win * (0.28f + 0.58f * p.malletHardness) * vel;
            --malletSamplesLeft;
        }

        const float lpCutoff = 6800.0f + 9200.0f * p.malletHardness + 2400.0f * p.shimmer;
        const float dispCoeff = 0.04f + 0.24f * p.shimmer;
        // Release pedal damping: softer release allows Santoor/Cimbalom shimmering ring-out
        const float dampRelease = env.isActive() ? 1.0f : (0.9988f - 0.008f * clampf(p.damper, 0.0f, 1.0f));

        float sum = 0.0f;
        for (int c = 0; c < 3; ++c)
        {
            const float f = clampf(baseFreq * detune[c], 55.0f, 3400.0f);
            courseLp[c].setCutoff(lpCutoff * (1.0f - 0.04f * static_cast<float>(c)), sampleRate);
            courseDisp[c].setCoeff(dispCoeff);

            // Account for 1-pole LP phase delay + 1st-order allpass phase delay (~(1-c)/(1+c) at low w)
            const float lpDelay = courseLp[c].phaseDelayAt(f, sampleRate);
            const float apDelay = (1.0f - dispCoeff) / (1.0f + dispCoeff);
            const float dSamples = std::max(3.0f, (sampleRate / f) - lpDelay - apDelay);

            const float delayed = courseDelay[c].read(dSamples);
            const float periodSec = 1.0f / f;
            const float t60 = 2.6f + 2.4f * p.expression;
            const float loopFb = clampf(std::pow(0.001f, periodSec / t60) * dampRelease, 0.960f, 0.9988f);

            const float filtered = courseDisp[c].process(courseLp[c].process(delayed));
            const float next = courseDc[c].process(filtered * loopFb + malletForce * (c == 1 ? 0.95f : 0.78f));
            courseDelay[c].push(fastTanh(next * 1.08f));
            sum += next * 0.42f;
        }

        const float boardOut = soundboard.process(sum) * (0.55f + 0.95f * p.bodyRes);
        const float combined = (sum * 0.48f + boardOut * 0.86f + strikeKnock * 0.65f)
                             * (0.30f + 0.70f * ampEnv);

        lastOut = outDc.process(softClip(combined * 1.18f)) * 0.84f;
        lastMeter = clampf(std::abs(lastOut) * 2.4f, 0.0f, 1.0f);
        return lastOut;
    }

private:
    float sampleRate = 48000.0f;
    std::array<DelayLine, 3> courseDelay;
    std::array<OnePole, 3> courseLp;
    std::array<Allpass1, 3> courseDisp;
    std::array<DcBlocker, 3> courseDc;

    DcBlocker outDc;
    ModalBody<4> soundboard;
    Biquad malletLp, strikeBp, brightHp;
    Envelope env;
    NoiseGen noise;

    bool active = false;
    float baseFreq = 440.0f;
    float vel = 0.8f;
    int malletSamplesLeft = 0;
    float malletTotalLen = 80.0f;
    float lastOut = 0.0f;
    float lastMeter = 0.0f;
    float energyDecay = 0.0f;
    float energyDecayCoeff = 0.99995f;
};

} // namespace worldx::dsp
