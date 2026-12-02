#pragma once

#include "BassModelParams.h"
#include "DspUtils.h"

namespace bassx::dsp {

// 4x Oversampled All-Tube Bass Amplifier Model.
// Models:
//  - Ampeg SVT Classic (iron output transformer bass bloom + 12AX7/6550 warmth + Ultra-Lo/Hi)
//  - Ampeg B-15 FlipTop (creamy Motown 60s tube studio combo)
//  - Modern Clean (high-headroom punchy studio solid-state / Neve warmth)
//  - DarkGrit Bi-Amp (tight clean sub <160Hz + aggressive tube overdrive >160Hz!)
class TubeAmpModel
{
public:
    static constexpr int kOversample = 4;

    void prepare(double sr) noexcept
    {
        sampleRate = sr;
        osRate = sr * kOversample;

        // Clean 2-stage Butterworth anti-aliasing filters at 0.44 * Nyquist of base rate
        const double aaCutoff = std::min(19500.0, sr * 0.43);
        upFilter1.configure(Biquad::Type::LowPass, osRate, aaCutoff, 0.541);
        upFilter2.configure(Biquad::Type::LowPass, osRate, aaCutoff, 1.307);
        downFilter1.configure(Biquad::Type::LowPass, osRate, aaCutoff, 0.541);
        downFilter2.configure(Biquad::Type::LowPass, osRate, aaCutoff, 1.307);

        interstageHPF.prepare(osRate, 24.0);
        postTubeDC.prepare(osRate, 12.0);
        ironSplitLP.configure(Biquad::Type::LowPass, sr, 175.0, 0.707);
        biAmpLowLP.configure(Biquad::Type::LowPass, sr, 165.0, 0.707);
        biAmpHighHP.configure(Biquad::Type::HighPass, sr, 165.0, 0.707);

        lastHash = 0;
        reset();
    }

    void reset() noexcept
    {
        upFilter1.reset();
        upFilter2.reset();
        downFilter1.reset();
        downFilter2.reset();
        interstageHPF.reset();
        postTubeDC.reset();
        ironSplitLP.reset();
        biAmpLowLP.reset();
        biAmpHighHP.reset();
        bassShelf.reset();
        midPeak.reset();
        trebleShelf.reset();
        ultraLoBoost.reset();
        ultraLoDip.reset();
        ultraHiShelf.reset();
        biasEnv = 0.0;
        ironFlux = 0.0;
    }

    inline double process(double x, const BassParameters& params) noexcept
    {
        updateToneStackIfNeeded(params);

        const double drive = clampd(static_cast<double>(params.ampDrive), 0.0, 1.0);

        // DarkGrit uses pro studio bi-amp architecture: sub <165Hz stays ultra-tight & clean
        // while upper harmonics >165Hz get full tube overdrive grind (complementary zero-notch split)!
        double lowClean = 0.0;
        double tubeInput = x;
        if (params.ampModel == AmpModel::DarkGrit)
        {
            lowClean = biAmpLowLP.process(x);
            tubeInput = x - lowClean;
        }

        // 4x Oversampled nonlinear tube stages (zero harsh aliasing!)
        double tubeOut = 0.0;
        for (int i = 0; i < kOversample; ++i)
        {
            // Zero-stuffing upsampling with gain compensation (* kOversample)
            const double upIn = (i == 0) ? (tubeInput * static_cast<double>(kOversample)) : 0.0;
            const double osSample = upFilter2.process(upFilter1.process(upIn));
            const double shaped = processTubeStagesOS(osSample, params.ampModel, drive);
            const double filtered = downFilter2.process(downFilter1.process(shaped));
            if (i == kOversample - 1)
                tubeOut = filtered;
        }

        double sig = tubeOut;
        if (params.ampModel == AmpModel::DarkGrit)
            sig = lowClean * 1.12 + tubeOut * 0.92;

        // Iron Output Transformer Low-End Magnetic Core Saturation (<175 Hz):
        // Generates lush, warm 2nd & 3rd low-end harmonics that make bass sound HUGE & FAT!
        const double lowBand = ironSplitLP.process(sig);
        const double highBand = sig - lowBand;
        const double ironAmt = (params.ampModel == AmpModel::ModernClean)
                               ? (0.12 + 0.18 * drive)
                               : (0.28 + 0.55 * drive);
        // Subtle hysteretic flux lag + warm asymmetric iron curve
        ironFlux = flushDenormal(ironFlux * 0.65 + lowBand * 0.35);
        const double satLow = fastTanh((lowBand + 0.12 * ironFlux) * (1.0 + 1.6 * ironAmt))
                            / (1.0 + 0.85 * ironAmt);
        // Subtle 2nd harmonic warmth on sub band (DC-balanced)
        const double evenHarm = 0.06 * ironAmt * (lowBand * lowBand - 0.15 * ironFlux * ironFlux);
        sig = satLow + evenHarm + highBand;

        // Authentic Amp Tone Stack (Bass / Mid / Treble + SVT Ultra-Lo & Ultra-Hi!)
        sig = bassShelf.process(sig);
        sig = midPeak.process(sig);
        sig = trebleShelf.process(sig);

        if (params.ultraLo)
        {
            sig = ultraLoBoost.process(sig);
            sig = ultraLoDip.process(sig);
        }
        if (params.ultraHi)
        {
            sig = ultraHiShelf.process(sig);
        }

        return sig;
    }

private:
    inline double processTubeStagesOS(double x, AmpModel model, double drive) noexcept
    {
        // Dynamic grid-current cathode bias shift (authentic 12AX7 tube compression/asymmetry!)
        const double ax = std::fabs(x);
        const double envAlpha = (ax > biasEnv) ? 0.008 : 0.00025;
        biasEnv = flushDenormal(biasEnv + envAlpha * (ax - biasEnv));

        double preGain = 1.0;
        double asymBias = 0.08;
        double powerDrive = 1.0;
        double outTrim = 1.0;

        switch (model)
        {
            case AmpModel::SVTClassic:
                preGain = 1.15 + 3.4 * drive;
                asymBias = 0.10 + 0.18 * biasEnv;
                powerDrive = 1.05 + 1.45 * drive;
                outTrim = 1.0 / (1.0 + 1.15 * drive);
                break;

            case AmpModel::B15FlipTop:
                // Creamy 6SL7/6L6 vintage Motown warmth — smooth even-order bloom
                preGain = 1.25 + 2.8 * drive;
                asymBias = 0.14 + 0.22 * biasEnv;
                powerDrive = 1.15 + 1.25 * drive;
                outTrim = 1.0 / (1.0 + 1.05 * drive);
                break;

            case AmpModel::ModernClean:
                // High-headroom clean solid-state with gentle musical studio saturation
                preGain = 1.0 + 1.1 * drive;
                asymBias = 0.03;
                powerDrive = 1.0 + 0.45 * drive;
                outTrim = 1.0 / (1.0 + 0.45 * drive);
                break;

            case AmpModel::DarkGrit:
                // Aggressive cascaded dual-triode rock/metal overdrive on upper band
                preGain = 1.8 + 7.5 * drive;
                asymBias = 0.15 + 0.25 * biasEnv;
                powerDrive = 1.3 + 2.2 * drive;
                outTrim = 1.0 / (1.0 + 1.9 * drive);
                break;
        }

        // Stage 1: Asymmetric 12AX7 Triode (soft positive grid conduction, rounder negative cutoff)
        const double v1In = x * preGain + asymBias;
        const double v1 = (v1In >= 0.0)
                          ? fastTanh(v1In * 0.92)
                          : fastTanh(v1In * 1.15) * 0.88;
        const double v1Ac = interstageHPF.process(v1);

        // Stage 2: Push-Pull 6550 Power Tube Stage (warm symmetric odd-harmonic glue)
        const double v2 = fastTanh(v1Ac * powerDrive);

        return postTubeDC.process(v2) * outTrim;
    }

    void updateToneStackIfNeeded(const BassParameters& params) noexcept
    {
        const int h = static_cast<int>(params.ampModel) * 1000003
                    + static_cast<int>(params.ampBass * 200.0f) * 1009
                    + static_cast<int>(params.ampMid * 200.0f) * 97
                    + static_cast<int>(params.ampTreble * 200.0f) * 7
                    + (params.ultraLo ? 3 : 0)
                    + (params.ultraHi ? 5 : 0);

        if (h == lastHash)
            return;
        lastHash = h;

        const double bassDb   = (static_cast<double>(params.ampBass)   - 0.5) * 16.0; // -8..+8 dB
        const double midDb    = (static_cast<double>(params.ampMid)    - 0.5) * 14.0; // -7..+7 dB
        const double trebleDb = (static_cast<double>(params.ampTreble) - 0.5) * 16.0; // -8..+8 dB

        double bassFreq = 62.0;
        double midFreq = 450.0;
        double trebleFreq = 3200.0;

        switch (params.ampModel)
        {
            case AmpModel::SVTClassic:  bassFreq = 58.0; midFreq = 460.0; trebleFreq = 3400.0; break;
            case AmpModel::B15FlipTop:  bassFreq = 72.0; midFreq = 360.0; trebleFreq = 2600.0; break;
            case AmpModel::ModernClean: bassFreq = 52.0; midFreq = 580.0; trebleFreq = 3800.0; break;
            case AmpModel::DarkGrit:    bassFreq = 60.0; midFreq = 720.0; trebleFreq = 3200.0; break;
        }

        bassShelf.configure(Biquad::Type::LowShelf, sampleRate, bassFreq, 0.72, bassDb);
        midPeak.configure(Biquad::Type::Peak, sampleRate, midFreq, 1.05, midDb);
        trebleShelf.configure(Biquad::Type::HighShelf, sampleRate, trebleFreq, 0.707, trebleDb);

        // Classic Ampeg SVT Ultra-Lo contour (+3.8 dB deep sub + -2.8 dB low-mid de-mud!)
        ultraLoBoost.configure(Biquad::Type::LowShelf, sampleRate, 54.0, 0.78, 3.8);
        ultraLoDip.configure(Biquad::Type::Peak, sampleRate, 290.0, 0.95, -2.6);
        // Classic SVT Ultra-Hi sheen
        ultraHiShelf.configure(Biquad::Type::HighShelf, sampleRate, 4200.0, 0.707, 4.5);
    }

    double sampleRate = 48000.0;
    double osRate = 192000.0;

    Biquad upFilter1, upFilter2;
    Biquad downFilter1, downFilter2;
    DCBlocker interstageHPF;
    DCBlocker postTubeDC;

    Biquad ironSplitLP;
    Biquad biAmpLowLP;
    Biquad biAmpHighHP;

    Biquad bassShelf, midPeak, trebleShelf;
    Biquad ultraLoBoost, ultraLoDip, ultraHiShelf;

    double biasEnv = 0.0;
    double ironFlux = 0.0;
    int lastHash = 0;
};

} // namespace bassx::dsp
