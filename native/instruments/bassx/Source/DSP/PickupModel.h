#pragma once

#include "BassModelParams.h"
#include "DspUtils.h"

namespace bassx::dsp {

// Physical Electromagnetic Bass Pickup & Active Preamp Model.
// Models:
//  - Instrument-specific pickup geometry (P-Bass split coil, J-Bass dual single coil,
//    StingRay wide humbucker, Modern 5-string soapbars, Upright piezo/mic transducer)
//  - Nonlinear magnetic flux reluctance: V ~ v / (1 - k*y)^2 -> warm asymmetric even harmonics!
//  - Pickup coil inductance + cable/tone-pot capacitance RLC resonant lowpass
//  - Classic J-Bass parallel phase-cancellation mid scoop when blending both pickups
//  - Onboard Active 3-Band Bass/Mid/Treble Preamp
class PickupModel
{
public:
    struct Geometry
    {
        double neckDistFromBridgeMm = 142.0;
        double bridgeDistFromBridgeMm = 64.0;
        double apertureMm = 16.0;
    };

    static Geometry getGeometry(BassType type) noexcept
    {
        switch (type)
        {
            case BassType::PBass:    return { 142.0,  64.0, 18.0 }; // Classic P-split + optional J bridge
            case BassType::JBass:    return { 158.0,  62.0, 14.0 }; // Classic 60s/70s Jazz Bass spacing
            case BassType::MusicMan: return { 170.0, 102.0, 24.0 }; // Iconic wide-aperture MM sweet spot!
            case BassType::Upright:  return { 210.0,  28.0, 32.0 }; // Fingerboard warmth + bridge piezo
            case BassType::Modern5:  return { 165.0,  70.0, 22.0 }; // Dual modern soapbar humbuckers
        }
        return { 142.0, 64.0, 16.0 };
    }

    void prepare(double sr) noexcept
    {
        sampleRate = sr;
        neckCoilSVF.reset();
        bridgeCoilSVF.reset();
        dcBlock.prepare(sr, 10.0);
        bassShelf.reset();
        midPeak.reset();
        trebleShelf.reset();
        fatLowBoost.reset();
        neckGainSmoother.prepare(sr, 12.0);
        bridgeGainSmoother.prepare(sr, 12.0);
        heightGainSmoother.prepare(sr, 12.0);
        neckGainSmoother.reset(1.0);
        bridgeGainSmoother.reset(0.0);
        heightGainSmoother.reset(1.0);
        lastUpdateHash = 0;
        lastBlend = -1.0f;
        lastHeight = -1.0f;
        smoothersSeeded = false;
    }

    void reset() noexcept
    {
        neckCoilSVF.reset();
        bridgeCoilSVF.reset();
        dcBlock.reset();
        bassShelf.reset();
        midPeak.reset();
        trebleShelf.reset();
        fatLowBoost.reset();
        lastBlend = -1.0f;
        lastHeight = -1.0f;
        smoothersSeeded = false;
    }

    inline double process(double neckVel,
                          double neckDisp,
                          double bridgeVel,
                          double bridgeDisp,
                          const BassParameters& params) noexcept
    {
        updateFiltersIfNeeded(params);

        // 1. Nonlinear magnetic flux reluctance (Faraday's law near Alnico/Ceramic magnets):
        // Stronger when pickupHeight is closer to strings -> warm 2nd harmonic fatness & natural compression!
        const double magDepth = (params.bassType == BassType::Upright)
                                ? 0.05
                                : (0.12 + 0.58 * static_cast<double>(params.pickupHeight));

        auto applyMagneticFlux = [magDepth](double vel, double disp) noexcept -> double
        {
            const double d = clampd(disp * magDepth, -0.55, 0.55);
            const double reluctance = 1.0 / ((1.0 - d) * (1.0 - d));
            // Normalize average sensitivity while keeping asymmetric even-order warmth
            const double raw = vel * (0.45 + 0.55 * reluctance);
            return fastTanh(raw * 0.65) / 0.65;
        };

        const double neckRaw = applyMagneticFlux(neckVel, neckDisp);
        const double bridgeRaw = applyMagneticFlux(bridgeVel, bridgeDisp);

        // 2. Pickup coil RLC resonant lowpass (tone knob shifts capacitive load!)
        const double neckOut = neckCoilSVF.process(neckRaw).lp;
        const double bridgeOut = bridgeCoilSVF.process(bridgeRaw).lp;

        // 3. Pickup blend with hoisted cos/sin + per-sample smoothing (zero per-sample trig!)
        if (params.pickupBlend != lastBlend || !smoothersSeeded)
        {
            lastBlend = params.pickupBlend;
            const double blend = clampd(static_cast<double>(params.pickupBlend), 0.0, 1.0);
            const double nG = std::cos(blend * kPi * 0.5);
            const double bG = std::sin(blend * kPi * 0.5) * 1.68;
            if (!smoothersSeeded)
            {
                neckGainSmoother.reset(nG);
                bridgeGainSmoother.reset(bG);
            }
            else
            {
                neckGainSmoother.setTarget(nG);
                bridgeGainSmoother.setTarget(bG);
            }
        }
        if (params.pickupHeight != lastHeight || !smoothersSeeded)
        {
            lastHeight = params.pickupHeight;
            const double hG = 0.85 + 0.45 * static_cast<double>(params.pickupHeight);
            if (!smoothersSeeded)
                heightGainSmoother.reset(hG);
            else
                heightGainSmoother.setTarget(hG);
        }
        smoothersSeeded = true;

        const double neckGain = neckGainSmoother.next();
        const double bridgeGain = bridgeGainSmoother.next();

        double mixed = neckOut * neckGain + bridgeOut * bridgeGain;

        // Subtle magnetic output boost from pickup height
        mixed *= heightGainSmoother.next();

        // 4. Fundamental magnetic coupling warmth (bass pickups naturally reinforce sub-150Hz body)
        mixed = fatLowBoost.process(mixed);

        // 5. Onboard Active 3-Band Preamp EQ
        mixed = bassShelf.process(mixed);
        mixed = midPeak.process(mixed);
        mixed = trebleShelf.process(mixed);

        return dcBlock.process(mixed);
    }

private:
    void updateFiltersIfNeeded(const BassParameters& params) noexcept
    {
        // Fast quantized check to avoid recalculating trig every sample
        const int h = static_cast<int>(params.bassType) * 1000003
                    + static_cast<int>(params.toneKnob * 200.0f) * 1009
                    + static_cast<int>((params.activeBassDb + 15.0f) * 20.0f) * 97
                    + static_cast<int>((params.activeMidDb + 15.0f) * 20.0f) * 31
                    + static_cast<int>((params.activeTrebleDb + 15.0f) * 20.0f) * 7
                    + static_cast<int>(params.pickupBlend * 100.0f);

        if (h == lastUpdateHash)
            return;
        lastUpdateHash = h;

        const double tone = clampd(static_cast<double>(params.toneKnob), 0.0, 1.0);
        // Tone pot sweeps capacitive rolloff from dark wool (420 Hz) to open coil resonance (3.2 - 5.4 kHz)
        double neckResHz = 2800.0;
        double bridgeResHz = 3800.0;
        double coilQ = 1.65;
        double lowWarmthDb = 2.4;

        switch (params.bassType)
        {
            case BassType::PBass:
                neckResHz = 2400.0;
                bridgeResHz = 3400.0;
                coilQ = 1.75;
                lowWarmthDb = 3.2; // Thick P-Bass split-coil low-mid punch
                break;

            case BassType::JBass:
                neckResHz = 3200.0;
                bridgeResHz = 4100.0;
                coilQ = 2.05; // Single-coil glassy resonance peak
                lowWarmthDb = 2.0;
                break;

            case BassType::MusicMan:
                neckResHz = 3400.0;
                bridgeResHz = 4600.0;
                coilQ = 2.25; // Iconic StingRay aggressive upper-mid sparkle
                lowWarmthDb = 2.6;
                break;

            case BassType::Upright:
                neckResHz = 1800.0;
                bridgeResHz = 2900.0;
                coilQ = 0.85;
                lowWarmthDb = 3.8;
                break;

            case BassType::Modern5:
                neckResHz = 3600.0;
                bridgeResHz = 5000.0;
                coilQ = 1.50;
                lowWarmthDb = 2.8;
                break;
        }

        const double toneFactor = std::pow(tone, 1.65);
        const double neckCutoff = 380.0 + (neckResHz - 380.0) * toneFactor;
        const double bridgeCutoff = 460.0 + (bridgeResHz - 460.0) * toneFactor;
        const double effQ = 0.72 + (coilQ - 0.72) * tone;

        neckCoilSVF.setParams(neckCutoff, effQ, sampleRate);
        bridgeCoilSVF.setParams(bridgeCutoff, effQ, sampleRate);

        // Fundamental magnetic fullness shelf
        fatLowBoost.configure(Biquad::Type::LowShelf, sampleRate, 115.0, 0.72, lowWarmthDb);

        // Onboard Active 3-Band EQ
        const double bassFreq = (params.bassType == BassType::MusicMan) ? 55.0 : 70.0;
        const double midFreq = (params.bassType == BassType::JBass) ? 620.0 : 480.0;
        const double trebleFreq = (params.bassType == BassType::MusicMan) ? 3800.0 : 3000.0;

        bassShelf.configure(Biquad::Type::LowShelf, sampleRate, bassFreq, 0.72, static_cast<double>(params.activeBassDb));
        midPeak.configure(Biquad::Type::Peak, sampleRate, midFreq, 1.15, static_cast<double>(params.activeMidDb));
        trebleShelf.configure(Biquad::Type::HighShelf, sampleRate, trebleFreq, 0.707, static_cast<double>(params.activeTrebleDb));
    }

    double sampleRate = 48000.0;
    TptSVF neckCoilSVF;
    TptSVF bridgeCoilSVF;
    DCBlocker dcBlock;
    Biquad fatLowBoost;
    Biquad bassShelf;
    Biquad midPeak;
    Biquad trebleShelf;
    ParamSmoother neckGainSmoother;
    ParamSmoother bridgeGainSmoother;
    ParamSmoother heightGainSmoother;
    float lastBlend = -1.0f;
    float lastHeight = -1.0f;
    bool smoothersSeeded = false;
    int lastUpdateHash = 0;
};

} // namespace bassx::dsp
