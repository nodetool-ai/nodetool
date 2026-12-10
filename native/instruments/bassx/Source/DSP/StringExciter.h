#pragma once

#include "BassModelParams.h"
#include "DspUtils.h"

namespace bassx::dsp {

// Physically modeled pluck / pick / slap / palm-mute exciter.
// Uses asymmetric flesh/plectrum release waveforms:
//  - Smooth ramp-up + crisp physical release edge -> HUGE fundamental weight AND rich realistic
//    harmonic growl (200 Hz - 4.5 kHz) with zero samples!
class StringExciter
{
public:
    void prepare(double sr, uint32_t rngSeed) noexcept
    {
        sampleRate = sr;
        rng.seed(rngSeed);
        noiseLP.reset();
        noiseHP.reset();
        thumpBP.reset();
        reset();
    }

    void reset() noexcept
    {
        active = false;
        sampleIndex = 0;
        totalSamples = 0;
        transientSamples = 0;
        velocity = 0.0;
        pulseAmp = 0.0;
        noiseAmp = 0.0;
        slapBounceSample = -1;
        noiseLP.reset();
        noiseHP.reset();
        thumpBP.reset();
        rng.reset();
    }

    void trigger(double f0,
                 double vel,
                 const BassParameters& params,
                 bool isHammerOn = false) noexcept
    {
        velocity = clampd(vel, 0.05, 1.0);
        style = params.playStyle;
        active = true;
        sampleIndex = 0;

        const double freqNorm = clampd((f0 - 30.0) / 220.0, 0.0, 1.0);
        const double gaugeFactor = 1.0 - 0.38 * freqNorm;

        double stringBright = 1.0;
        switch (params.stringType)
        {
            case StringType::RoundwoundSteel:  stringBright = 1.25; break;
            case StringType::RoundwoundNickel: stringBright = 1.00; break;
            case StringType::Flatwound:        stringBright = 0.52; break;
            case StringType::Tapewound:        stringBright = 0.38; break;
        }
        stringBright *= (1.0 - 0.48 * static_cast<double>(params.stringAge));
        stringBright *= (0.45 + 0.90 * static_cast<double>(params.brightness));

        double pulseMs = 1.5 * gaugeFactor;
        double noiseCutoff = 3200.0 * stringBright;
        double noiseHighpass = 520.0;
        double transientMs = 8.0;
        releaseSkew = 0.72; // Controls sharpness of string release off fingertip/pick
        edgeSnapGain = 0.28;
        slapBounceSample = -1;

        switch (style)
        {
            case PlayStyle::Finger:
                // Warm fleshy pull + crisp fingertip roll-off -> fat fundamental + singing mid growl!
                pulseMs = (2.1 - 0.85 * velocity) * gaugeFactor;
                releaseSkew = 0.65 - 0.18 * velocity;
                edgeSnapGain = (0.28 + 0.42 * velocity) * stringBright;
                pulseAmp = (0.80 + 1.15 * std::pow(velocity, 1.12)) * (isHammerOn ? 0.45 : 1.0);
                noiseAmp = 0.22 * velocity * (0.35 + 0.65 * static_cast<double>(params.fingerNoise)) * stringBright;
                noiseCutoff = (2200.0 + 3200.0 * velocity) * stringBright;
                noiseHighpass = 450.0;
                transientMs = 7.5;
                verticalRatio = 0.68;
                thumpAmp = 0.22 * velocity * (0.5 + 0.5 * static_cast<double>(params.fingerNoise));
                thumpBP.configure(Biquad::Type::BandPass, sampleRate, 130.0 + 45.0 * freqNorm, 1.35);
                break;

            case PlayStyle::Pick:
                // Sharp tortex plectrum snap -> crisp upper-mid attack + aggressive pick bark!
                pulseMs = (0.95 - 0.35 * velocity) * gaugeFactor;
                releaseSkew = 0.35;
                edgeSnapGain = (0.78 + 0.55 * velocity) * stringBright;
                pulseAmp = (0.85 + 1.15 * std::pow(velocity, 1.05)) * (isHammerOn ? 0.40 : 1.0);
                noiseAmp = 0.48 * (0.45 + 0.55 * velocity) * (0.35 + 0.65 * static_cast<double>(params.fingerNoise)) * stringBright;
                noiseCutoff = (3600.0 + 4800.0 * velocity) * stringBright;
                noiseHighpass = 950.0;
                transientMs = 5.0;
                verticalRatio = 0.54;
                thumpAmp = 0.20 * velocity;
                thumpBP.configure(Biquad::Type::BandPass, sampleRate, 2400.0 * clampd(stringBright, 0.5, 1.3), 2.1);
                break;

            case PlayStyle::Slap:
                // Explosive thumb slap / finger pop: sharp fret-bounce double impulse + bright metallic clack!
                pulseMs = (0.88 - 0.32 * velocity) * gaugeFactor;
                releaseSkew = 0.28;
                edgeSnapGain = (1.15 + 0.65 * velocity) * stringBright;
                pulseAmp = (1.05 + 1.25 * std::pow(velocity, 1.2)) * (isHammerOn ? 0.45 : 1.0);
                noiseAmp = 0.68 * velocity * (0.45 + 0.55 * static_cast<double>(params.fingerNoise)) * stringBright;
                noiseCutoff = (4600.0 + 5200.0 * velocity) * stringBright;
                noiseHighpass = 850.0;
                transientMs = 10.5;
                verticalRatio = 0.94;
                slapBounceSample = static_cast<int>(sampleRate * (0.00085 + 0.00035 * gaugeFactor));
                thumpAmp = 0.46 * velocity;
                thumpBP.configure(Biquad::Type::BandPass, sampleRate, 220.0 + 80.0 * velocity, 1.5);
                break;

            case PlayStyle::PalmMute:
                // Soft vintage foam/palm-muted Motown thump
                pulseMs = (2.8 - 0.8 * velocity) * gaugeFactor;
                releaseSkew = 0.82;
                edgeSnapGain = 0.14 * stringBright;
                pulseAmp = (0.85 + 0.95 * velocity) * (isHammerOn ? 0.42 : 1.0);
                noiseAmp = 0.10 * velocity * static_cast<double>(params.fingerNoise) * stringBright;
                noiseCutoff = (1050.0 + 1300.0 * velocity) * stringBright;
                noiseHighpass = 260.0;
                transientMs = 5.5;
                verticalRatio = 0.62;
                thumpAmp = 0.28 * velocity;
                thumpBP.configure(Biquad::Type::BandPass, sampleRate, 108.0, 1.25);
                break;
        }

        if (params.bassType == BassType::Upright)
        {
            pulseMs *= 1.38;
            edgeSnapGain *= 0.58;
            noiseCutoff *= 0.68;
            thumpAmp *= 1.55;
            verticalRatio = 0.60;
            thumpBP.configure(Biquad::Type::BandPass, sampleRate, 95.0 + 25.0 * freqNorm, 1.25);
        }

        if (isHammerOn)
        {
            pulseMs *= 1.35;
            edgeSnapGain *= 0.50;
            noiseAmp *= 0.50;
            thumpAmp *= 0.60;
            slapBounceSample = -1;
        }

        const double maxPulseMs = (1000.0 / std::max(28.0, f0)) * 0.36;
        pulseMs = clampd(pulseMs, 0.28, std::min(5.5, maxPulseMs));

        totalSamples = std::max(8, static_cast<int>(sampleRate * pulseMs * 0.001));
        transientSamples = std::max(totalSamples, static_cast<int>(sampleRate * transientMs * 0.001));

        pulseAmp *= (0.96 + 0.08 * static_cast<double>(rng.nextUnipolar()));
        noiseCutoff *= (0.92 + 0.16 * static_cast<double>(rng.nextUnipolar()));

        noiseLP.configure(Biquad::Type::LowPass, sampleRate, clampd(noiseCutoff, 250.0, sampleRate * 0.42), 0.90);
        noiseHP.configure(Biquad::Type::HighPass, sampleRate, clampd(noiseHighpass, 80.0, 2200.0), 0.707);
        noiseLP.reset();
        noiseHP.reset();
        thumpBP.reset();
    }

    struct ExcitationSample
    {
        double verticalString = 0.0;
        double horizontalString = 0.0;
        double bodyTransient = 0.0;
    };

    inline ExcitationSample process() noexcept
    {
        ExcitationSample out;
        if (!active)
            return out;

        double pulse = 0.0;
        if (sampleIndex < totalSamples)
        {
            const double phase = static_cast<double>(sampleIndex) / static_cast<double>(totalSamples);

            // 1. Fat fundamental body pulse (asymmetric raised cosine)
            const double skewed = std::pow(phase, releaseSkew);
            const double bodyPulse = (0.5 - 0.5 * std::cos(kTwoPi * skewed)) * pulseAmp;

            // 2. Crisp physical snap-off edge pulse (short 2nd derivative impulse at peak release)
            //    Injects rich natural 2nd..12th string harmonics so the bass growls & cuts through!
            const double snapPhase = clampd(phase * 4.5, 0.0, 1.0);
            const double snapPulse = std::sin(kTwoPi * snapPhase) * (1.0 - snapPhase) * pulseAmp * edgeSnapGain;

            pulse = bodyPulse + snapPulse;

            // Slap thumb-bounce off the 24th fret
            if (style == PlayStyle::Slap && slapBounceSample > 0)
            {
                const int d = sampleIndex - slapBounceSample;
                if (d >= 0 && d < std::max(6, totalSamples / 2))
                {
                    const double bp = static_cast<double>(d) / std::max(1.0, static_cast<double>(totalSamples) * 0.5);
                    pulse -= 0.62 * pulseAmp * std::sin(kPi * bp);
                }
            }
        }

        double scrape = 0.0;
        double thump = 0.0;
        if (sampleIndex < transientSamples)
        {
            const double tNorm = static_cast<double>(sampleIndex) / static_cast<double>(transientSamples);
            const double env = std::exp(-4.0 * tNorm) * std::sin(kPi * std::min(1.0, tNorm * 7.0));
            const double white = static_cast<double>(rng.nextBipolar());
            scrape = noiseLP.process(noiseHP.process(white)) * env * noiseAmp;

            const double imp = (sampleIndex < 4) ? (0.38 * velocity) : (white * 0.07 * env);
            thump = thumpBP.process(imp) * thumpAmp;
        }

        // Inject crisp scrape into the string waveguide AND direct mechanical transient
        const double totalStringExcite = pulse + scrape * 0.85;
        out.verticalString = totalStringExcite * verticalRatio;
        out.horizontalString = totalStringExcite * std::sqrt(std::max(0.0, 1.0 - verticalRatio * verticalRatio));
        out.bodyTransient = thump + scrape * 0.48;

        ++sampleIndex;
        if (sampleIndex >= transientSamples + 64)
            active = false;

        return out;
    }

    bool isActive() const noexcept { return active; }

private:
    double sampleRate = 48000.0;
    FastRng rng;

    PlayStyle style = PlayStyle::Finger;
    bool active = false;
    int sampleIndex = 0;
    int totalSamples = 0;
    int transientSamples = 0;
    int slapBounceSample = -1;

    double velocity = 0.0;
    double pulseAmp = 0.0;
    double noiseAmp = 0.0;
    double thumpAmp = 0.0;
    double releaseSkew = 0.65;
    double edgeSnapGain = 0.35;
    double verticalRatio = 0.65;

    Biquad noiseLP;
    Biquad noiseHP;
    Biquad thumpBP;
};

} // namespace bassx::dsp
