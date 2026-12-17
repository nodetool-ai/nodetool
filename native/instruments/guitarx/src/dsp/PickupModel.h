#pragma once

#include "DspUtils.h"
#include "../synth/GuitarParams.h"

namespace guitarx
{

// Authentic Electric Guitar Pickup, Guitar-Body & Passive RLC Electronics Model
// - 5 Guitar Architectures: Strat Single-Coil, Tele Twang, LP Humbucker, Jazz Archtop, Baritone Western
// - 5-Way Pickup Selector: Neck, Neck+Mid, Mid, Bridge+Mid, Bridge
// - Finite magnetic pole-piece aperture filter + Humbucker dual-coil spatial comb
// - Nonlinear magnetic flux reluctance (subtle warm even/odd magnetic saturation)
// - Resonant RLC pickup inductance + cable capacitance + interactive Tone Pot circuit
// - Acoustic hollowbody modal resonances for Jazz Archtop
class PickupModel
{
public:
    void prepare(double sr)
    {
        sampleRate = sr;
        humbuckerDelay.prepare(static_cast<size_t>(sr * 0.004) + 16);
        reset();
        updateFilters(0, 4, 0.85f, true);
    }

    void reset() noexcept
    {
        humbuckerDelay.clear();
        apertureLp.reset();
        rlcResonance.reset();
        tonePotLp.reset();
        bodyTilt.reset();
        archtopAir.reset();
        archtopTop.reset();
        archtopWood.reset();
        dcOut.reset();
        dcOut.setCutoff(7.5, sampleRate);
        lastBody = -1;
        lastPos = -1;
        lastTone = -1.0f;
    }

    float process(double neckSig,
                  double midSig,
                  double bridgeSig,
                  double acousticSig,
                  const GuitarParameters& params) noexcept
    {
        updateFilters(params.guitarBody, params.pickupPos, params.guitarTone, false);

        // 1. 5-Way Pickup Selector Matrix
        // Parallel positions (Neck+Mid, Bridge+Mid) combine spatially separated coils -> iconic Strat quack!
        double raw = 0.0;
        switch (static_cast<PickupPosition>(params.pickupPos))
        {
            case PickupPosition::Neck:
                raw = neckSig * 1.08;
                break;
            case PickupPosition::NeckMid:
                raw = (neckSig * 0.62 + midSig * 0.62);
                break;
            case PickupPosition::Middle:
                raw = midSig * 1.04;
                break;
            case PickupPosition::BridgeMid:
                raw = (bridgeSig * 0.64 + midSig * 0.60);
                break;
            case PickupPosition::Bridge:
                raw = bridgeSig * 1.10;
                break;
        }

        // 2. Dual-Coil Humbucker spatial width comb (two coils spaced ~19mm apart cancel upper fizz & fatten mids)
        const auto body = static_cast<GuitarBodyType>(params.guitarBody);
        humbuckerDelay.push(raw);
        if (body == GuitarBodyType::LpHumbucker || body == GuitarBodyType::JazzArchtop)
        {
            const double coilDelaySamples = (body == GuitarBodyType::LpHumbucker)
                ? (0.00018 * sampleRate)
                : (0.00022 * sampleRate);
            const double coil2 = humbuckerDelay.readLinear(std::max(1.0, coilDelaySamples));
            raw = 0.56 * (raw + coil2);
        }

        // 3. Nonlinear magnetic pole-piece reluctance (subtle asymmetric flux compression)
        // Gives electric guitar strings their unmistakable "bloom" & glassy harmonic sheen
        const double magDrive = raw * outputGain;
        const double flux = magDrive + 0.065 * magDrive * magDrive - 0.09 * magDrive * magDrive * magDrive;
        double sig = std::tanh(flux * 1.15) / 1.15;

        // 4. Finite magnetic aperture rolloff
        sig = apertureLp.process(sig);

        // 5. Passive RLC pickup resonance (coil inductance + winding/cable capacitance + tone pot loading!)
        sig = rlcResonance.process(sig);
        sig = tonePotLp.process(sig);
        sig = bodyTilt.process(sig);

        // 6. Carved Archtop Hollowbody acoustic modal warmth (and subtle solid-body wood resonance)
        if (body == GuitarBodyType::JazzArchtop)
        {
            const double bodyAir  = archtopAir.process(acousticSig) * 0.28;
            const double bodyTop  = archtopTop.process(acousticSig) * 0.24;
            const double bodyWood = archtopWood.process(acousticSig) * 0.16;
            sig = sig * 0.88 + (bodyAir + bodyTop + bodyWood);
        }
        else if (body == GuitarBodyType::TeleTwang)
        {
            // Ash body + steel bridge plate twang resonance
            sig += archtopWood.process(sig) * 0.14;
        }
        else if (body == GuitarBodyType::BaritoneWestern)
        {
            // Deep hollow chambered baritone resonance
            sig += archtopAir.process(acousticSig) * 0.18;
        }

        sig = dcOut.process(sig);
        return static_cast<float>(sig);
    }

private:
    void updateFilters(int bodyIdx, int posIdx, float tone, bool force) noexcept
    {
        if (!force && bodyIdx == lastBody && posIdx == lastPos && std::abs(tone - lastTone) < 0.002f)
            return;

        lastBody = bodyIdx;
        lastPos = posIdx;
        lastTone = tone;

        const auto body = static_cast<GuitarBodyType>(bodyIdx);
        const auto pos  = static_cast<PickupPosition>(posIdx);

        // Base pickup RLC resonant frequency, Q, aperture cutoff, and output level per guitar architecture
        double rlcFreq = 3600.0;
        double rlcQ = 2.4;
        double apertureHz = 7200.0;
        outputGain = 1.0;

        switch (body)
        {
            case GuitarBodyType::StratSingleCoil:
                rlcFreq = 3550.0;
                rlcQ = 1.65;
                apertureHz = 7200.0;
                outputGain = 1.05;
                break;
            case GuitarBodyType::TeleTwang:
                rlcFreq = 3250.0;
                rlcQ = 1.95; // musical Tele bridge-plate shimmer without ice-pick harshness
                apertureHz = 7600.0;
                outputGain = 1.12;
                break;
            case GuitarBodyType::LpHumbucker:
                rlcFreq = 2150.0; // warm vocal PAF midrange peak
                rlcQ = 1.45;
                apertureHz = 5000.0;
                outputGain = 1.38; // hotter PAF output driving amp tubes warmly
                break;
            case GuitarBodyType::JazzArchtop:
                rlcFreq = 1650.0;
                rlcQ = 1.15;
                apertureHz = 3900.0;
                outputGain = 1.15;
                break;
            case GuitarBodyType::BaritoneWestern:
                rlcFreq = 2850.0;
                rlcQ = 1.75; // lipstick Western twang
                apertureHz = 7000.0;
                outputGain = 1.14;
                break;
        }

        // Pickup position tonal shift (balanced warmth vs bite without thinning low-mids)
        double posTiltDb = 0.0;
        double posTiltFreq = 1350.0;
        switch (pos)
        {
            case PickupPosition::Neck:
                rlcFreq *= 0.78;
                rlcQ *= 0.86;
                posTiltDb = -2.6;
                posTiltFreq = 1300.0;
                break;
            case PickupPosition::NeckMid:
                rlcFreq *= 0.92;
                rlcQ *= 1.02;
                posTiltDb = -1.2;
                posTiltFreq = 1500.0;
                break;
            case PickupPosition::Middle:
                rlcFreq *= 0.96;
                posTiltDb = 0.0;
                posTiltFreq = 1500.0;
                break;
            case PickupPosition::BridgeMid:
                rlcFreq *= 1.06;
                rlcQ *= 1.06;
                posTiltDb = 1.2;
                posTiltFreq = 1600.0;
                break;
            case PickupPosition::Bridge:
                rlcFreq *= 1.14;
                rlcQ *= 1.10;
                posTiltDb = 2.6;
                posTiltFreq = 1500.0;
                break;
        }

        // Passive guitar Tone Pot interaction: rolling down tone lowers resonant peak & dampens Q!
        const double t = clampd(static_cast<double>(tone), 0.0, 1.0);
        const double effRlcFreq = rlcFreq * (0.38 + 0.62 * t);
        const double effRlcQ = rlcQ * (0.50 + 0.50 * t * t);
        const double toneLpHz = 680.0 * std::pow(13.0, t); // 680 Hz .. 8.8 kHz

        apertureLp.setLowpass(apertureHz, 0.707, sampleRate);
        // Resonant lowpass models the 2nd-order RLC circuit of a magnetic guitar pickup!
        rlcResonance.setLowpass(effRlcFreq, clampd(effRlcQ, 0.65, 2.35), sampleRate);
        tonePotLp.setLowpass(toneLpHz, 0.707, sampleRate);
        bodyTilt.setHighShelf(posTiltFreq, 0.75, posTiltDb, sampleRate);

        // Acoustic body resonators
        archtopAir.setBandpass(118.0, 4.2, sampleRate);
        archtopTop.setBandpass(245.0, 3.8, sampleRate);
        archtopWood.setBandpass(body == GuitarBodyType::TeleTwang ? 2150.0 : 510.0,
                                body == GuitarBodyType::TeleTwang ? 2.4 : 3.0,
                                sampleRate);
    }

    double sampleRate = 48000.0;
    FracDelayLine<double> humbuckerDelay;
    Biquad apertureLp;
    Biquad rlcResonance;
    Biquad tonePotLp;
    Biquad bodyTilt;
    Biquad archtopAir;
    Biquad archtopTop;
    Biquad archtopWood;
    DcBlocker dcOut;

    double outputGain = 1.0;
    int lastBody = -1;
    int lastPos = -1;
    float lastTone = -1.0f;
};

} // namespace guitarx
