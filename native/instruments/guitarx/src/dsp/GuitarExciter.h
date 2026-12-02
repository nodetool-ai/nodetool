#pragma once

#include "DspUtils.h"
#include "../synth/GuitarParams.h"

namespace guitarx
{

// Pure-DSP Electric Guitar String Exciter
// Models crisp plectrum pick attack, warm fingerstyle thumb/nail pluck,
// palm-muted thump, ambient volume-swell bow/e-bow onset, and harmonic feedback sustain.
class GuitarExciter
{
public:
    void prepare(double sr, uint32_t seed = 0x51A7F311u) noexcept
    {
        sampleRate = sr;
        rng.setSeed(seed);
        reset();
    }

    void reset() noexcept
    {
        active = false;
        elapsedSamples = 0;
        burstSamples = 0;
        swellEnv = 0.0;
        swellInc = 0.0;
        ebowPhase = 0.0;
        pickFilter.reset();
        scrapeFilter.reset();
        bodyThump.reset();
        ebowLp.reset();
    }

    void trigger(float vel, PlayMode mode, int stringIdx, double fundamentalHz, float swellMs, bool isHammerOn = false) noexcept
    {
        velocity = clampf(vel, 0.05f, 1.0f);
        currentMode = mode;
        stringIndex = stringIdx;
        freqHz = std::max(40.0, fundamentalHz);
        elapsedSamples = 0;
        active = true;
        hammerOn = isHammerOn;

        // String gauge factor: wound bass strings (0..2) have stronger scrape & slightly longer contact
        const double gaugeFactor = 1.0 - 0.11 * static_cast<double>(stringIdx);

        if (isHammerOn)
        {
            // Soft finger-to-fret tap impulse (no plectrum click)
            burstSamples = static_cast<int>(sampleRate * 0.0045);
            pickFilter.setLowpass(1400.0 + 1800.0 * velocity, sampleRate);
            scrapeFilter.setBandpass(1800.0, 1.2, sampleRate);
            swellEnv = 1.0;
            swellInc = 0.0;
            return;
        }

        switch (mode)
        {
            case PlayMode::Pick:
            {
                // Real plectrum pluck: clean physical string displacement pulse (~0.75 period or 2.2-4.2 ms)
                // with crisp subtle celluloid scrape (no fuzzy Karplus-Strong white-noise cloud!)
                const double halfPeriod = 0.65 / freqHz;
                const double contactSec = clampd(halfPeriod, 0.0020, 0.0052) * (1.12 - 0.25 * velocity);
                burstSamples = std::max(16, static_cast<int>(sampleRate * contactSec));
                const double brightHz = 2800.0 + 4600.0 * velocity + 450.0 * stringIdx;
                pickFilter.setLowpass(brightHz, sampleRate);
                scrapeFilter.setBandpass(3100.0 + 1800.0 * velocity, 1.9, sampleRate);
                bodyThump.setLowpass(340.0, sampleRate);
                swellEnv = 1.0;
                swellInc = 0.0;
                break;
            }
            case PlayMode::Finger:
            {
                // Warm flesh/thumb pluck: smooth half-sine displacement, mellow rich fundamental
                const double contactSec = clampd(0.85 / freqHz, 0.0042, 0.0092) * gaugeFactor;
                burstSamples = std::max(24, static_cast<int>(sampleRate * contactSec));
                const double warmHz = 1250.0 + 1800.0 * velocity + 220.0 * stringIdx;
                pickFilter.setLowpass(warmHz, sampleRate);
                scrapeFilter.setBandpass(1800.0 + 700.0 * velocity, 1.2, sampleRate);
                bodyThump.setLowpass(260.0, sampleRate);
                swellEnv = 1.0;
                swellInc = 0.0;
                break;
            }
            case PlayMode::Swell:
            {
                // Volume-pedal / ambient E-Bow onset: smooth harmonic seed with zero pick spike!
                const double contactSec = clampd(0.85 / freqHz, 0.0045, 0.011);
                burstSamples = std::max(24, static_cast<int>(sampleRate * contactSec));
                const double swSec = clampd(static_cast<double>(swellMs) * 0.001, 0.04, 1.8);
                swellEnv = 0.0;
                swellInc = 1.0 / (swSec * sampleRate);
                pickFilter.setLowpass(2400.0 + 1400.0 * velocity, sampleRate);
                ebowLp.setLowpass(std::min(freqHz * 4.5, 4200.0), sampleRate);
                break;
            }
            case PlayMode::PalmMute:
            {
                const double contactSec = clampd(0.60 / freqHz, 0.0020, 0.0044) * gaugeFactor;
                burstSamples = std::max(14, static_cast<int>(sampleRate * contactSec));
                pickFilter.setLowpass(2100.0 + 2200.0 * velocity, sampleRate);
                scrapeFilter.setBandpass(2100.0 + 1000.0 * velocity, 1.6, sampleRate);
                bodyThump.setLowpass(280.0, sampleRate);
                swellEnv = 1.0;
                swellInc = 0.0;
                break;
            }
        }
    }

    // Returns {verticalExcitation, horizontalExcitation, outputSwellGain}
    struct Output
    {
        double vertical = 0.0;
        double horizontal = 0.0;
        double swellGain = 1.0;
    };

    Output process(double currentFreqHz, bool gateOpen, float feedbackAmount, double stringFeedbackTap) noexcept
    {
        Output out;
        freqHz = std::max(40.0, currentFreqHz);

        // Advance volume-swell envelope
        if (currentMode == PlayMode::Swell)
        {
            if (gateOpen)
                swellEnv = std::min(1.0, swellEnv + swellInc);
            else
                swellEnv = std::max(0.0, swellEnv - 1.0 / (0.18 * sampleRate));

            // Smooth S-curve (squared cosine / quadratic ease) for violin-like swell
            const double s = swellEnv;
            out.swellGain = s * s * (3.0 - 2.0 * s);
        }
        else
        {
            out.swellGain = 1.0;
        }

        // Initial pluck burst
        if (active && elapsedSamples < burstSamples)
        {
            const double t = static_cast<double>(elapsedSamples) / static_cast<double>(std::max(1, burstSamples));
            const double window = std::sin(kPi * t); // smooth half-sine envelope
            const double noise = static_cast<double>(rng.nextBipolar());

            double exc = 0.0;
            // Clean deterministic asymmetric plucked-string velocity wave (triangle/release slope)
            // -> excites rich, solid steel-string harmonics instead of fuzzy white-noise Karplus-Strong!
            const double asymSlope = (t < 0.28) ? (t / 0.28) : (1.0 - (t - 0.28) / 0.72);
            const double releaseWave = window * (2.0 * asymSlope - 0.65);

            if (hammerOn)
            {
                exc = pickFilter.processLP(window * (0.78 * std::sin(kTwoPi * t) + 0.14 * noise)) * 0.45 * velocity;
            }
            else if (currentMode == PlayMode::Pick)
            {
                // Solid plucked steel-string wave + subtle crisp celluloid pick-click (only 12-18% noise!)
                const double scrapeAmt = (stringIndex <= 2) ? 0.16 : 0.09;
                const double scrape = scrapeFilter.process(noise) * scrapeAmt * (1.0 - t) * (1.0 - t);
                const double pluckCore = pickFilter.processLP(releaseWave * 0.88 + window * 0.14 * noise);
                const double thump = bodyThump.processLP(window) * 0.14;
                exc = (pluckCore + scrape + thump) * (0.78 + 0.62 * velocity);
            }
            else if (currentMode == PlayMode::Finger)
            {
                // Smooth warm flesh pluck (almost pure rounded harmonic impulse, tiny nail hint at ff)
                const double nailClick = (velocity > 0.74f)
                    ? scrapeFilter.process(noise) * (velocity - 0.74) * 0.16 * (1.0 - t)
                    : 0.0;
                const double pluckCore = pickFilter.processLP(window * (0.86 * std::sin(kTwoPi * t) + 0.22 * (1.0 - 2.0 * t) + 0.08 * noise));
                const double thump = bodyThump.processLP(window) * 0.20;
                exc = (pluckCore + nailClick + thump) * (0.74 + 0.56 * velocity);
            }
            else if (currentMode == PlayMode::PalmMute)
            {
                const double scrape = scrapeFilter.process(noise) * 0.15 * (1.0 - t);
                const double pluckCore = pickFilter.processLP(releaseWave * 0.82 + window * 0.18 * noise);
                const double thump = bodyThump.processLP(window) * 0.28;
                exc = (pluckCore + scrape + thump) * (0.86 + 0.62 * velocity);
            }
            else if (currentMode == PlayMode::Swell)
            {
                // Pure harmonic string seed (zero harsh noise) so volume-pedal swells sound like a real guitar!
                const double seed = pickFilter.processLP(releaseWave * 0.85 + window * 0.10 * noise);
                exc = seed * (0.82 + 0.50 * velocity);
            }

            // Pick angle excites both vertical (perpendicular to body) & horizontal (parallel) polarizations
            const double angle = (currentMode == PlayMode::Finger) ? 0.58 : 0.74;
            out.vertical += exc * angle;
            out.horizontal += exc * (1.0 - angle * 0.55);

            ++elapsedSamples;
            if (elapsedSamples >= burstSamples)
                active = false;
        }

        // True self-sustaining magnetic E-Bow feedback for Swell mode (zero artificial sine beating!)
        if (currentMode == PlayMode::Swell && gateOpen)
        {
            const double selfDrive = ebowLp.processLP(std::tanh(stringFeedbackTap * 2.2) * 0.015 * (0.55 + 0.45 * velocity));
            const double driveAmt = 0.45 + 0.55 * swellEnv;
            out.vertical += selfDrive * driveAmt;
            out.horizontal += selfDrive * driveAmt * 0.55;
        }

        // Continuous acoustic speaker-to-string Harmonic Feedback loop!
        if (feedbackAmount > 0.01f && gateOpen)
        {
            const double fb = static_cast<double>(feedbackAmount);
            // Acoustic positive feedback naturally reinforces the string's own resonant modes!
            const double acousticCoupling = std::tanh(stringFeedbackTap * 2.6) * 0.018 * fb * (0.6 + 0.4 * velocity);
            out.vertical += acousticCoupling;
            out.horizontal += acousticCoupling * 0.45;
        }

        return out;
    }

private:
    double sampleRate = 48000.0;
    FastRng rng;
    PlayMode currentMode = PlayMode::Pick;
    int stringIndex = 0;
    float velocity = 0.8f;
    double freqHz = 110.0;
    bool active = false;
    bool hammerOn = false;
    int elapsedSamples = 0;
    int burstSamples = 0;

    double swellEnv = 1.0;
    double swellInc = 0.0;
    double ebowPhase = 0.0;

    OnePole pickFilter;
    Biquad scrapeFilter;
    OnePole bodyThump;
    OnePole ebowLp;
};

} // namespace guitarx
