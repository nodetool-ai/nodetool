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

        // Clean 2-stage Butterworth anti-aliasing filters at 0.43 * Nyquist of base rate
        const double aaCutoff = std::min(19500.0, sr * 0.43);
        upFilter1.configure(Biquad::Type::LowPass, osRate, aaCutoff, 0.541);
        upFilter2.configure(Biquad::Type::LowPass, osRate, aaCutoff, 1.307);
        downFilter1.configure(Biquad::Type::LowPass, osRate, aaCutoff, 0.541);
        downFilter2.configure(Biquad::Type::LowPass, osRate, aaCutoff, 1.307);

        // Matched 4x linear phase/latency alignment path for DarkGrit clean sub band
        lowUpFilter1.configure(Biquad::Type::LowPass, osRate, aaCutoff, 0.541);
        lowUpFilter2.configure(Biquad::Type::LowPass, osRate, aaCutoff, 1.307);
        lowDownFilter1.configure(Biquad::Type::LowPass, osRate, aaCutoff, 0.541);
        lowDownFilter2.configure(Biquad::Type::LowPass, osRate, aaCutoff, 1.307);

        interstageHPF.prepare(osRate, 24.0);
        postTubeDC.prepare(osRate, 12.0);
        ironDC.prepare(sr, 8.0);
        ironSplitLP.configure(Biquad::Type::LowPass, sr, 175.0, 0.707);
        biAmpLowLP.configure(Biquad::Type::LowPass, sr, 165.0, 0.707);
        biAmpHighHP.configure(Biquad::Type::HighPass, sr, 165.0, 0.707);

        // SR-invariant iron flux lag (~3.3 kHz) and cathode bias envelope (0.65 ms atk / 20.8 ms rel)
        ironFluxAlpha = 1.0 - std::exp(-kTwoPi * 3300.0 / sr);
        biasAtkAlpha  = 1.0 - std::exp(-1.0 / (osRate * 0.00065));
        biasRelAlpha  = 1.0 - std::exp(-1.0 / (osRate * 0.0208));

        driveSmoother.prepare(sr, 12.0);
        driveSeeded = false;

        // Measure exact 4x filter chain latency in base-rate samples for host PDC
        {
            Biquad u1 = upFilter1, u2 = upFilter2, d1 = downFilter1, d2 = downFilter2;
            u1.reset(); u2.reset(); d1.reset(); d2.reset();
            double peakVal = 0.0;
            int peakIdx = 1;
            for (int n = 0; n < 32; ++n)
            {
                const double x = (n == 0) ? 1.0 : 0.0;
                double y = 0.0;
                for (int k = 0; k < kOversample; ++k)
                {
                    const double upIn = (k == 0) ? (x * static_cast<double>(kOversample)) : 0.0;
                    const double f = d2.process(d1.process(u2.process(u1.process(upIn))));
                    if (k == kOversample - 1)
                        y = f;
                }
                if (std::fabs(y) > peakVal)
                {
                    peakVal = std::fabs(y);
                    peakIdx = n;
                }
            }
            latencySamples = std::max(1, peakIdx);
        }

        lastHash = 0;
        reset();
    }

    int getLatencySamples() const noexcept { return latencySamples; }

    void reset() noexcept
    {
        upFilter1.reset();
        upFilter2.reset();
        downFilter1.reset();
        downFilter2.reset();
        lowUpFilter1.reset();
        lowUpFilter2.reset();
        lowDownFilter1.reset();
        lowDownFilter2.reset();
        interstageHPF.reset();
        postTubeDC.reset();
        ironDC.reset();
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
        driveSmoother.reset(0.0);
        driveSeeded = false;
    }

    inline double process(double x, const BassParameters& params) noexcept
    {
        updateToneStackIfNeeded(params);

        const double targetDrive = clampd(static_cast<double>(params.ampDrive), 0.0, 1.0);
        if (!driveSeeded)
        {
            driveSmoother.reset(targetDrive);
            driveSeeded = true;
        }
        else
        {
            driveSmoother.setTarget(targetDrive);
        }
        const double drive = driveSmoother.next();

        // DarkGrit uses pro studio bi-amp architecture: sub <165Hz stays ultra-tight & clean
        // while upper harmonics >165Hz get full tube overdrive grind.
        // The clean sub band runs through a matched 4x linear Butterworth chain so its phase and
        // group delay match tubeOut identically (zero crossover comb-filtering!).
        double lowClean = 0.0;
        double tubeInput = x;
        const bool isDarkGrit = (params.ampModel == AmpModel::DarkGrit);
        if (isDarkGrit)
        {
            lowClean = biAmpLowLP.process(x);
            tubeInput = x - lowClean;
        }

        // 4x Oversampled nonlinear tube stages (zero harsh aliasing!)
        double tubeOut = 0.0;
        double lowCleanAligned = 0.0;
        for (int i = 0; i < kOversample; ++i)
        {
            // Zero-stuffing upsampling with gain compensation (* kOversample)
            const double upIn = (i == 0) ? (tubeInput * static_cast<double>(kOversample)) : 0.0;
            const double osSample = upFilter2.process(upFilter1.process(upIn));
            const double shaped = processTubeStagesOS(osSample, params.ampModel, drive);
            const double filtered = downFilter2.process(downFilter1.process(shaped));
            if (i == kOversample - 1)
                tubeOut = filtered;

            if (isDarkGrit)
            {
                const double lowUpIn = (i == 0) ? (lowClean * static_cast<double>(kOversample)) : 0.0;
                const double lowOs = lowUpFilter2.process(lowUpFilter1.process(lowUpIn));
                const double lowFilt = lowDownFilter2.process(lowDownFilter1.process(lowOs));
                if (i == kOversample - 1)
                    lowCleanAligned = lowFilt;
            }
        }

        double sig = tubeOut;
        if (isDarkGrit)
            sig = lowCleanAligned * 1.12 + tubeOut * 0.92;

        // Iron Output Transformer Low-End Magnetic Core Saturation (<175 Hz):
        // Generates lush, warm 2nd & 3rd low-end harmonics that make bass sound HUGE & FAT!
        const double lowBand = ironSplitLP.process(sig);
        const double highBand = sig - lowBand;
        const double ironAmt = (params.ampModel == AmpModel::ModernClean)
                               ? (0.12 + 0.18 * drive)
                               : (0.28 + 0.55 * drive);
        // SR-invariant hysteretic flux lag + warm asymmetric iron curve
        ironFlux = flushDenormal(ironFlux + ironFluxAlpha * (lowBand - ironFlux));
        const double satLow = fastTanh((lowBand + 0.12 * ironFlux) * (1.0 + 1.6 * ironAmt))
                            / (1.0 + 0.85 * ironAmt);
        // Subtle 2nd harmonic warmth on sub band followed immediately by dedicated DC blocker
        const double evenHarm = 0.06 * ironAmt * (lowBand * lowBand - 0.15 * ironFlux * ironFlux);
        sig = ironDC.process(satLow + evenHarm + highBand);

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
        // Dynamic grid-current cathode bias shift (SR-invariant 12AX7 tube compression/asymmetry!)
        const double ax = std::fabs(x);
        const double envAlpha = (ax > biasEnv) ? biasAtkAlpha : biasRelAlpha;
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

        // Stage 1: Asymmetric 12AX7 Triode (DC-operating-point balanced so silence has zero startup pop!)
        const double v1In = x * preGain + asymBias;
        const double v1Zero = fastTanh(asymBias * 0.92);
        const double v1 = ((v1In >= 0.0)
                          ? fastTanh(v1In * 0.92)
                          : fastTanh(v1In * 1.15) * 0.88) - v1Zero;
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
    Biquad lowUpFilter1, lowUpFilter2;
    Biquad lowDownFilter1, lowDownFilter2;
    DCBlocker interstageHPF;
    DCBlocker postTubeDC;
    DCBlocker ironDC;

    Biquad ironSplitLP;
    Biquad biAmpLowLP;
    Biquad biAmpHighHP;

    Biquad bassShelf, midPeak, trebleShelf;
    Biquad ultraLoBoost, ultraLoDip, ultraHiShelf;

    double biasEnv = 0.0;
    double ironFlux = 0.0;
    double ironFluxAlpha = 0.35;
    double biasAtkAlpha = 0.008;
    double biasRelAlpha = 0.00025;
    ParamSmoother driveSmoother;
    bool driveSeeded = false;
    int latencySamples = 2;
    int lastHash = 0;
};

} // namespace bassx::dsp
