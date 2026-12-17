#pragma once

#include "DspUtils.h"
#include "../synth/GuitarParams.h"

namespace guitarx
{

// Pure-DSP Electric Guitar String Exciter
// Models a sub-millisecond plectrum release with pick click, a slower fingertip release,
// palm-muted picking (all combed at the pluck position), ambient volume-swell bow/e-bow onset, and harmonic feedback sustain.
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
        ebowLp.reset();
        clickRing.fill(0.0);
        clickEnv = 0.0;
        rng.reset();
    }

    // pluckPosition: pluck point as a fraction of the speaking length, measured from the bridge (beta).
    void trigger(float vel, PlayMode mode, int stringIdx, double fundamentalHz, float swellMs,
                 bool isHammerOn = false, double pluckPosition = 0.13) noexcept
    {
        velocity = clampf(vel, 0.05f, 1.0f);
        currentMode = mode;
        stringIndex = stringIdx;
        freqHz = std::max(40.0, fundamentalHz);
        elapsedSamples = 0;
        active = true;
        hammerOn = isHammerOn;
        scrapeFilter.reset();
        clickRing.fill(0.0);

        const double periodSamples = sampleRate / freqHz;
        const double v = static_cast<double>(velocity);

        if (isHammerOn)
        {
            // Soft finger-to-fret tap impulse (no plectrum click), at most ~half a period long
            const double tapSec = clampd(0.5 / freqHz, 0.0003, 0.0025);
            burstSamples = std::max(8, static_cast<int>(sampleRate * tapSec));
            pickFilter.setLowpass(1400.0 + 1800.0 * velocity, sampleRate);
            scrapeFilter.setBandpass(1800.0, 1.2, sampleRate);
            swellEnv = 1.0;
            swellInc = 0.0;
            return;
        }

        if (mode == PlayMode::Swell)
        {
            // Volume-pedal / ambient E-Bow onset: smooth harmonic seed with zero pick spike!
            const double contactSec = clampd(0.85 / freqHz, 0.0045, 0.011);
            burstSamples = std::max(24, static_cast<int>(sampleRate * contactSec));
            const double swSec = clampd(static_cast<double>(swellMs) * 0.001, 0.04, 1.8);
            swellEnv = 0.0;
            swellInc = 1.0 / (swSec * sampleRate);
            pickFilter.setLowpass(2400.0 + 1400.0 * velocity, sampleRate);
            ebowLp.setLowpass(std::min(freqHz * 4.5, 4200.0), sampleRate);
            return;
        }

        // Pick / Finger / PalmMute: the string is released from the plectrum or fingertip.
        // The release is a smooth step of rise time riseSamples. The pluck-position comb
        // (x[n] - x[n - beta*P]) turns it into a rounded rectangular pulse of width beta*P:
        // modal amplitudes ~ sin(n*pi*beta)/n, as for an ideal pluck at beta.
        swellEnv = 1.0;
        swellInc = 0.0;
        const bool wound = stringIdx <= 2;
        const double jitter = 1.0 + 0.10 * static_cast<double>(rng.nextBipolar());
        double riseSec = 0.0;
        double clickSec = 0.0;
        double clickHz = 3200.0;
        switch (mode)
        {
            case PlayMode::Finger:
                // Flesh releases slowly: 0.7 ms (hard) .. 2 ms (soft), at most ~half a period
                riseSec = std::min((0.0007 + 0.0013 * (1.0 - v)) * jitter, 0.45 / freqHz);
                clickSec = (v > 0.7) ? 0.0003 : 0.0;       // nail hint only on hard plucks
                clickLevel = (v > 0.7) ? 0.10 * (v - 0.7) / 0.3 : 0.0;
                clickHz = 2600.0 + 900.0 * v;
                break;
            case PlayMode::PalmMute:
                riseSec = std::min((0.00025 + 0.0005 * (1.0 - v)) * jitter, 0.25 / freqHz);
                clickSec = 0.0004;
                clickLevel = wound ? 0.07 : 0.045;
                clickHz = 2400.0 + 1200.0 * v;
                break;
            case PlayMode::Pick:
            case PlayMode::Swell:   // handled above; listed for -Wswitch-enum
                // Plectrum slips off in ~0.12 ms (hard) .. ~0.55 ms (soft), at most ~1/4 period
                riseSec = std::min((0.00012 + 0.00045 * std::pow(1.0 - v, 1.2)) * jitter, 0.25 / freqHz);
                clickSec = 0.00035 + 0.0002 * (1.0 - v);
                clickLevel = wound ? 0.12 : 0.075;          // celluloid tick / winding scrape
                clickHz = 3000.0 + 1800.0 * v + (wound ? 0.0 : 600.0);
                break;
        }

        riseSamples = std::max(1.0, riseSec * sampleRate);
        fallSamples = riseSamples * 1.4 + 1.0;          // reflected edge is a little softer: finite notch depth
        combDelaySamples = clampd(pluckPosition, 0.04, 0.45) * periodSamples;
        combDelayInt = std::clamp(static_cast<int>(std::lround(combDelaySamples)), 1, kClickRingSize - 1);
        clickSamples = static_cast<int>(clickSec * sampleRate);
        clickEnv = 1.0;
        clickDecay = (clickSamples > 0) ? std::exp(-4.0 / static_cast<double>(clickSamples)) : 0.0;
        scrapeFilter.setBandpass(clickHz, 1.4, sampleRate);

        // Pulse amplitude: velocity sets the pluck depth (displacement before release)
        const double modeGain = (mode == PlayMode::PalmMute) ? 1.35 : (mode == PlayMode::Finger ? 1.45 : 1.0);
        pluckAmp = kPluckGain * (0.35 + 0.65 * v) * modeGain;

        const int pulseEnd = static_cast<int>(std::ceil(combDelaySamples + fallSamples)) + 2;
        const int clickEnd = (clickSamples > 0) ? clickSamples + combDelayInt + 2 : 0;
        burstSamples = std::max(pulseEnd, clickEnd);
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
            double exc = 0.0;

            if (hammerOn || currentMode == PlayMode::Swell)
            {
                const double t = static_cast<double>(elapsedSamples) / static_cast<double>(std::max(1, burstSamples));
                const double window = std::sin(kPi * t); // smooth half-sine envelope
                const double noise = static_cast<double>(rng.nextBipolar());
                if (hammerOn)
                {
                    exc = pickFilter.processLP(window * (0.78 * std::sin(kTwoPi * t) + 0.14 * noise)) * 0.45 * velocity;
                }
                else
                {
                    // Pure harmonic string seed (zero harsh noise) so volume-pedal swells sound like a real guitar!
                    const double asymSlope = (t < 0.28) ? (t / 0.28) : (1.0 - (t - 0.28) / 0.72);
                    const double releaseWave = window * (2.0 * asymSlope - 0.65);
                    const double seed = pickFilter.processLP(releaseWave * 0.85 + window * 0.10 * noise);
                    exc = seed * (0.82 + 0.50 * velocity);
                }
            }
            else
            {
                // Release step, combed at the pluck position (closed form: exact fractional delay, zero DC after)
                const double t = static_cast<double>(elapsedSamples);
                const double pulse = smoothStep(t / riseSamples) - smoothStep((t - combDelaySamples) / fallSamples);

                // Short pick click / scrape, through the same pluck-position comb
                double click = 0.0;
                if (elapsedSamples < clickSamples)
                {
                    click = scrapeFilter.process(static_cast<double>(rng.nextBipolar())) * clickEnv;
                    clickEnv *= clickDecay;
                }
                const int ringIdx = static_cast<int>(static_cast<unsigned>(elapsedSamples) & static_cast<unsigned>(kClickRingSize - 1));
                clickRing[static_cast<size_t>(ringIdx)] = click;
                if (elapsedSamples >= combDelayInt)
                    click -= clickRing[static_cast<size_t>(static_cast<unsigned>(elapsedSamples - combDelayInt) & static_cast<unsigned>(kClickRingSize - 1))];

                exc = pluckAmp * (pulse + clickLevel * click);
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
    static double smoothStep(double u) noexcept
    {
        if (u <= 0.0) return 0.0;
        if (u >= 1.0) return 1.0;
        return 0.5 - 0.5 * std::cos(kPi * u);
    }

    static constexpr int kClickRingSize = 2048;   // > 0.45 * longest period (40 Hz) at 192 kHz
    static constexpr double kPluckGain = 0.68;   // level-matched to the previous exciter on mid-neck notes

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

    // Pluck release + pluck-position comb state
    double riseSamples = 8.0;
    double fallSamples = 12.0;
    double combDelaySamples = 40.0;
    int combDelayInt = 40;
    double pluckAmp = 0.4;
    int clickSamples = 0;
    double clickEnv = 0.0;
    double clickDecay = 0.0;
    double clickLevel = 0.0;
    std::array<double, kClickRingSize> clickRing{};

    OnePole pickFilter;
    Biquad scrapeFilter;
    OnePole ebowLp;
};

} // namespace guitarx
