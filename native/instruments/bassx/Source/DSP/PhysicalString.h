#pragma once

#include "BassModelParams.h"
#include "DspUtils.h"
#include "StringExciter.h"

namespace bassx::dsp {

// Bidirectional dual-polarization physical bass string waveguide.
// Models:
//  - Two coupled polarizations (Vertical perpendicular to fretboard, Horizontal parallel)
//  - True forward & backward traveling waves for exact physical pluck & pickup comb filtering
//  - Fretted speaking-length scaling (34" scale, fixed pickup distance from bridge!)
//  - Frequency-dependent T60 loop damping (compensated for exact concert tuning!)
//  - 3-stage cascaded stiffness dispersion allpass filters (thick wound string inharmonicity)
//  - Dynamic tension-modulation pitch envelope (hard pluck pitch bloom/drop)
//  - One-sided fretboard collision barrier (authentic fret buzz & slap clack)
//  - Smooth legato slide / pitch bend / vibrato + realistic release muting
class PhysicalString
{
public:
    static constexpr double kScaleLengthMm = 863.6; // Standard 34" bass scale

    struct StringOutput
    {
        double neckVelocity = 0.0;
        double neckDisplacement = 0.0;
        double bridgeVelocity = 0.0;
        double bridgeDisplacement = 0.0;
        double bridgeForce = 0.0;
        double directTransient = 0.0;
    };

    void prepare(double sr, int stringIdx, double openNoteMidi)
    {
        sampleRate = sr;
        stringIndex = stringIdx;
        openMidi = openNoteMidi;
        openFreq = midiToFreq(openNoteMidi);

        // Max delay needed for B0 bent down a whole step (~26 Hz): half-loop ~1850 samples at 96k
        const int maxHalfLoop = static_cast<int>(sr / 22.0) + 64;
        vFwd.prepare(maxHalfLoop);
        vBwd.prepare(maxHalfLoop);
        hFwd.prepare(maxHalfLoop);
        hBwd.prepare(maxHalfLoop);

        exciter.prepare(sr, 0xB5500001u + static_cast<uint32_t>(stringIdx) * 7919u);
        rng.seed(0x51A90001u + static_cast<uint32_t>(stringIdx) * 3571u);

        dcV.prepare(sr, 7.0);
        dcH.prepare(sr, 7.0);
        buzzFilter.configure(Biquad::Type::BandPass, sr, 2400.0, 1.2);
        slideNoiseFilter.configure(Biquad::Type::BandPass, sr, 1850.0, 2.0);
        muteThumpFilter.configure(Biquad::Type::LowPass, sr, 190.0, 0.9);

        pitchSmoother.prepare(sr, 12.0);
        reset();
    }

    void reset() noexcept
    {
        vFwd.clear();
        vBwd.clear();
        hFwd.clear();
        hBwd.clear();
        vLoss.reset();
        hLoss.reset();
        vNutLP.reset();
        hNutLP.reset();
        for (auto& ap : vDisp) ap.reset();
        for (auto& ap : hDisp) ap.reset();
        dcV.reset();
        dcH.reset();
        buzzFilter.reset();
        slideNoiseFilter.reset();
        muteThumpFilter.reset();
        exciter.reset();

        active = false;
        held = false;
        damping = false;
        choking = false;
        chokeGain = 1.0;
        releaseGain = 1.0;
        currentMidi = openMidi;
        targetFreq = openFreq;
        currentFreq = openFreq;
        pitchSmoother.reset(openFreq);
        energyEnv = 0.0;
        tensionEnv = 0.0;
        dispV = 0.0;
        dispH = 0.0;
        visualAmp = 0.0f;
        muteThumpCounter = 0;
        rePluckDampCounter = 0;
    }

    void pluck(double midiNote,
               double velocity,
               const BassParameters& params,
               bool isLegatoSlide = false) noexcept
    {
        const double newFreq = clampd(midiToFreq(midiNote), 24.0, 880.0);
        currentMidi = midiNote;
        targetFreq = newFreq;
        held = true;
        damping = false;
        choking = false;
        chokeGain = 1.0;
        releaseGain = 1.0;
        active = true;
        lastVelocity = velocity;

        if (!isLegatoSlide || energyEnv < 1.0e-4)
        {
            // Fresh pluck: clear residual energy smoothly and start cleanly on new pitch
            currentFreq = newFreq;
            pitchSmoother.reset(newFreq);
            rePluckDampCounter = static_cast<int>(sampleRate * 0.0028); // 2.8 ms finger touch damp
            // Attack-only dynamic string tension bloom (relaxes to 0.0 cents within ~65ms!)
            tensionEnv = clampd(velocity * velocity, 0.0, 1.0);
            exciter.trigger(newFreq, velocity, params, false);
        }
        else
        {
            // Legato hammer-on / slide: glide pitch smoothly + light hammer excitation
            pitchSmoother.prepare(sampleRate, clampd(static_cast<double>(params.slideTimeMs), 6.0, 240.0));
            pitchSmoother.setTarget(newFreq);
            tensionEnv = std::max(tensionEnv, velocity * 0.35);
            exciter.trigger(newFreq, velocity * 0.65, params, true);
        }

        updateLoopFilters(currentFreq, params);
    }

    // Fast click-free palm/finger choke (~7 ms) used when another string is plucked
    // so two strings never sound together.
    void muteChoke() noexcept
    {
        held = false;
        if (active)
        {
            choking = true;
            damping = true;
            exciter.reset();
        }
    }

    void release(bool sustainedByPedal) noexcept
    {
        if (sustainedByPedal)
            return;
        held = false;
        if (active && !damping)
        {
            damping = true;
            // Subtle palm/finger mute thud proportional to current string vibration
            muteThumpLevel = clampd(std::sqrt(energyEnv) * 0.30, 0.0, 0.22);
            muteThumpCounter = static_cast<int>(sampleRate * 0.010);
        }
    }

    void setTargetPitchOffset(double semitoneOffset, const BassParameters& params) noexcept
    {
        pitchOffsetRatio = std::pow(2.0, semitoneOffset / 12.0);
        if (active)
            updateLoopFilters(currentFreq * pitchOffsetRatio, params);
    }

    inline StringOutput process(const BassParameters& params,
                                double neckDistMm,
                                double bridgeDistMm,
                                double apertureMm,
                                double sympatheticInput) noexcept
    {
        StringOutput out;
        if (!active)
        {
            visualAmp *= 0.995f;
            return out;
        }

        // Smooth pitch slide (for legato/hammer-on)
        const double prevFreq = currentFreq;
        currentFreq = pitchSmoother.next();
        const double freqDeltaRatio = std::fabs(currentFreq - prevFreq) / std::max(20.0, currentFreq);
        const bool isSliding = (freqDeltaRatio > 1.0e-5);

        const double effectiveFreq = clampd(currentFreq * pitchOffsetRatio, 24.0, 1000.0);

        // Update filters periodically when sliding or damping
        if (++filterUpdateCounter >= 32 || isSliding)
        {
            filterUpdateCounter = 0;
            updateLoopFilters(effectiveFreq, params);
        }

        // Attack-only dynamic tension modulation: hard plucks stretch the string momentarily
        // (+6..+18 cents at t=0) and relax cleanly to exact concert pitch within ~65ms!
        const double tensionDecay = std::exp(-1.0 / (sampleRate * 0.042));
        tensionEnv = flushDenormal(tensionEnv * tensionDecay);
        const double gaugeTensionScale = (stringIndex <= 1) ? 1.10 : 0.85;
        const double tensionShift = tensionEnv * 0.0095 * gaugeTensionScale;
        const double modulatedFreq = effectiveFreq * (1.0 + tensionShift);

        // Compute exact waveguide half-loop delay compensated for filter phase delays!
        const double totalPeriod = sampleRate / modulatedFreq;
        const double vDelayTotal = std::max(10.0, totalPeriod - vPhaseDelaySamples);
        const double hDelayTotal = std::max(10.0, totalPeriod * hDetuneRatio - hPhaseDelaySamples);
        const double vHalfL = vDelayTotal * 0.5;
        const double hHalfL = hDelayTotal * 0.5;

        // 1. Read end-of-rail waves (bridge = end of fwd, nut = end of bwd)
        const double vAtBridge = vFwd.readCubic(vHalfL);
        const double vAtNut    = vBwd.readCubic(vHalfL);
        const double hAtBridge = hFwd.readCubic(hHalfL);
        const double hAtNut    = hBwd.readCubic(hHalfL);

        // 2. Bridge reflection with loss, stiffness dispersion, and V<->H polarization coupling
        double vReflBridge = -vLoss.process(vAtBridge);
        double hReflBridge = -hLoss.process(hAtBridge);

        for (size_t i = 0; i < static_cast<size_t>(kNumDispStages); ++i)
        {
            vReflBridge = vDisp[i].process(vReflBridge);
            hReflBridge = hDisp[i].process(hReflBridge);
        }

        // Lossless orthogonal polarization coupling at the bridge (slow beat & bloom)
        constexpr double kCoupleCos = 0.99995;
        constexpr double kCoupleSin = 0.010;
        const double vCoupled = kCoupleCos * vReflBridge + kCoupleSin * hReflBridge;
        const double hCoupled = -kCoupleSin * vReflBridge + kCoupleCos * hReflBridge;

        // 3. Nut/Fret reflection (fretted notes have subtly warmer finger-behind-fret damping)
        double vReflNut = -vNutLP.process(vAtNut);
        double hReflNut = -hNutLP.process(hAtNut);

        // Extra gentle damping during 2.8 ms finger touch of re-pluck (eliminates clicks cleanly)
        if (rePluckDampCounter > 0)
        {
            --rePluckDampCounter;
            vReflNut *= 0.86;
            hReflNut *= 0.86;
        }

        // Rapid natural finger/palm muting when key is released or choked by another string
        if (choking)
        {
            // Fast 7 ms click-free mute ramp + strong waveguide damping
            chokeGain *= std::exp(-1.0 / (sampleRate * 0.0018));
            vReflNut *= 0.25;
            hReflNut *= 0.25;
            if (chokeGain < 1.0e-4)
            {
                reset();
                return out;
            }
        }
        else if (damping)
        {
            // Natural left-hand/palm release muting (~40 ms electric, ~75 ms upright)
            const double relTau = (params.bassType == BassType::Upright) ? 0.024 : 0.013;
            releaseGain *= std::exp(-1.0 / (sampleRate * relTau));
            const double dampFactor = (params.bassType == BassType::Upright) ? 0.72 : 0.55;
            vReflNut *= dampFactor;
            hReflNut *= dampFactor;
            if (releaseGain < 1.0e-4 && muteThumpCounter <= 0)
            {
                reset();
                return out;
            }
        }

        // 4. Fretboard collision & fret buzz nonlinearity on vertical polarization!
        const double midPos = vHalfL * 0.5;
        const double midVelV = vFwd.readLinear(midPos) + vBwd.readLinear(midPos);
        const double dispDecay = std::exp(-kTwoPi * (effectiveFreq * 0.35) / sampleRate);
        dispV = flushDenormal(dispV * dispDecay + midVelV * (240.0 / sampleRate));
        dispH = flushDenormal(dispH * dispDecay + (hFwd.readLinear(midPos) + hBwd.readLinear(midPos)) * (240.0 / sampleRate));

        double fretBuzzTransient = 0.0;
        const double buzzAmt = static_cast<double>(params.fretBuzz);
        if (buzzAmt > 0.01)
        {
            const double styleBoost = (params.playStyle == PlayStyle::Slap) ? 0.45 : 1.0;
            const double clearance = (0.32 - 0.24 * buzzAmt) * styleBoost;
            if (dispV < -clearance)
            {
                const double penetration = (-clearance - dispV);
                const double reaction = fastTanh(penetration * 3.8) * (0.30 + 0.50 * buzzAmt);
                vReflNut += reaction * 0.18;
                const double rattle = static_cast<double>(rng.nextBipolar()) * penetration * (0.8 + 2.2 * buzzAmt);
                fretBuzzTransient = buzzFilter.process(rattle);
                vReflNut += fretBuzzTransient * 0.14;
            }
        }

        // Keep loop phase 100% exact (NO DC blocker inside feedback loop -> zero low-end phase lead!)
        // Both bridge and nut invert polarity (-1), naturally rejecting DC inside the waveguide.
        const double vBridgeIn = fastTanh(vCoupled * 0.52) / 0.52 + sympatheticInput * 0.0025;
        const double hBridgeIn = fastTanh(hCoupled * 0.52) / 0.52 + sympatheticInput * 0.0018;

        // 5. Advance bidirectional waveguide delay lines
        vFwd.push(vReflNut);
        vBwd.push(vBridgeIn);
        hFwd.push(hReflNut);
        hBwd.push(hBridgeIn);

        // 6. Inject pluck excitation at exact physical pluck position beta along the string!
        auto exc = exciter.process();
        if (exc.verticalString != 0.0 || exc.horizontalString != 0.0)
        {
            // Pluck position normalized along fretted speaking length
            // Clamp to [0.07, 0.46] so fundamental is always strongly excited
            const double beta = clampd(static_cast<double>(params.pluckPosition), 0.07, 0.46);
            const double vPluckDistFromNut = beta * vHalfL;
            const double hPluckDistFromNut = beta * hHalfL;

            vFwd.addAt(vPluckDistFromNut, exc.verticalString * 0.5);
            vBwd.addAt(vHalfL - vPluckDistFromNut, exc.verticalString * 0.5);
            hFwd.addAt(hPluckDistFromNut, exc.horizontalString * 0.5);
            hBwd.addAt(hHalfL - hPluckDistFromNut, exc.horizontalString * 0.5);
        }

        // Wound-string fret slide zip noise during legato slides
        double slideNoise = 0.0;
        if (isSliding && params.fingerNoise > 0.02f)
        {
            const double slideIntensity = clampd(freqDeltaRatio * 800.0, 0.0, 1.0);
            const double woundFactor = (params.stringType == StringType::Flatwound || params.stringType == StringType::Tapewound) ? 0.30 : 1.0;
            slideNoise = slideNoiseFilter.process(static_cast<double>(rng.nextBipolar())) * slideIntensity
                         * static_cast<double>(params.fingerNoise) * woundFactor * 0.08;
        }

        // Release mute palm thud
        double muteThump = 0.0;
        if (muteThumpCounter > 0)
        {
            --muteThumpCounter;
            const double imp = (muteThumpCounter > static_cast<int>(sampleRate * 0.009))
                               ? (static_cast<double>(rng.nextBipolar()) * muteThumpLevel)
                               : 0.0;
            muteThump = muteThumpFilter.process(imp);
        }

        // 7. Physical multi-tap finite-aperture pickup sensing!
        // Speaking length shortens as note is fretted: L_eff = 34" * (f_open / f_fretted)
        const double fretRatio = clampd(openFreq / std::max(openFreq * 0.75, effectiveFreq), 0.18, 1.05);
        const double speakingLengthMm = kScaleLengthMm * fretRatio;

        // Pickup normalized position from NUT (0 = nut, 1 = bridge)
        const double neckFromNut   = clampd(1.0 - (neckDistMm / speakingLengthMm), 0.10, 0.90);
        const double bridgeFromNut = clampd(1.0 - (bridgeDistMm / speakingLengthMm), 0.06, 0.93);
        const double halfApertureNorm = clampd((apertureMm * 0.5) / speakingLengthMm, 0.004, 0.04);

        auto readPickupAperture = [&](double posFromNut) -> double
        {
            const double p0 = clampd(posFromNut - halfApertureNorm, 0.02, 0.98);
            const double p1 = posFromNut;
            const double p2 = clampd(posFromNut + halfApertureNorm, 0.02, 0.98);

            // Vertical polarization couples ~82% to magnetic pole pieces, horizontal ~35%
            const double vTap = 0.25 * (vFwd.readLinear(p0 * vHalfL) + vBwd.readLinear((1.0 - p0) * vHalfL))
                              + 0.50 * (vFwd.readLinear(p1 * vHalfL) + vBwd.readLinear((1.0 - p1) * vHalfL))
                              + 0.25 * (vFwd.readLinear(p2 * vHalfL) + vBwd.readLinear((1.0 - p2) * vHalfL));

            const double hTap = 0.25 * (hFwd.readLinear(p0 * hHalfL) + hBwd.readLinear((1.0 - p0) * hHalfL))
                              + 0.50 * (hFwd.readLinear(p1 * hHalfL) + hBwd.readLinear((1.0 - p1) * hHalfL))
                              + 0.25 * (hFwd.readLinear(p2 * hHalfL) + hBwd.readLinear((1.0 - p2) * hHalfL));

            return vTap * 0.85 + hTap * 0.42;
        };

        const double envGate = chokeGain * releaseGain;
        out.neckVelocity = readPickupAperture(neckFromNut) * envGate;
        out.bridgeVelocity = readPickupAperture(bridgeFromNut) * envGate;

        // Estimate displacement at pickup locations for magnetic flux nonlinearity
        out.neckDisplacement = dispV * std::sin(kPi * neckFromNut) * envGate;
        out.bridgeDisplacement = dispV * std::sin(kPi * bridgeFromNut) * envGate;

        // Bridge reaction force drives body modal resonators
        out.bridgeForce = ((vAtBridge - vReflBridge) * 0.72 + (hAtBridge - hReflBridge) * 0.35) * envGate;
        out.directTransient = (exc.bodyTransient + fretBuzzTransient * 0.18 + slideNoise) * chokeGain + muteThump;

        // Track string energy envelope (used for auto-sleep and fretboard UI)
        const double instEnergy = out.neckVelocity * out.neckVelocity + out.bridgeVelocity * out.bridgeVelocity;
        const double envAlpha = (instEnergy > energyEnv) ? 0.04 : 0.0025;
        energyEnv = flushDenormal(energyEnv + envAlpha * (instEnergy - energyEnv));
        visualAmp = static_cast<float>(clampd(std::sqrt(energyEnv) * 1.4 * envGate, 0.0, 1.0));

        // Sleep when decayed below -105 dB and exciter finished
        if (!exciter.isActive() && energyEnv < 1.0e-11 && muteThumpCounter <= 0)
        {
            if (++quietCounter > 1024)
            {
                active = false;
                visualAmp = 0.0f;
            }
        }
        else
        {
            quietCounter = 0;
        }

        return out;
    }

    bool isActive() const noexcept { return active; }
    bool isHeld() const noexcept { return held; }
    double getCurrentMidi() const noexcept { return currentMidi; }
    double getOpenMidi() const noexcept { return openMidi; }
    float getVisualAmplitude() const noexcept { return visualAmp; }
    int getFretNumber() const noexcept
    {
        return std::max(0, static_cast<int>(std::round(currentMidi - openMidi)));
    }

private:
    static constexpr int kNumDispStages = 3;

    void updateLoopFilters(double f0, const BassParameters& params) noexcept
    {
        const double omega0 = kTwoPi * f0 / sampleRate;

        // 1. Physical T60 sustain at fundamental f0 (low strings sustain longer than high strings)
        double baseT60 = 3.2 + 7.5 * static_cast<double>(params.sustain); // 3.2s .. 10.7s
        const double pitchScale = std::pow(41.2 / std::max(28.0, f0), 0.42);
        baseT60 *= clampd(pitchScale, 0.42, 1.35);

        if (params.playStyle == PlayStyle::PalmMute)
            baseT60 *= 0.24; // Tight woody palm mute decay!
        if (params.bassType == BassType::Upright)
            baseT60 *= 0.58; // Acoustic wood absorbs energy faster than solid body

        // Open strings ring slightly longer than fretted notes
        const bool isFretted = (currentMidi - openMidi) > 0.5;
        if (isFretted)
            baseT60 *= 0.88;

        // Exact gain per fundamental period for desired T60: G0 = 10^(-3 / (f0 * T60))
        const double periodsInT60 = std::max(4.0, f0 * baseT60);
        const double g0Vertical = clampd(std::pow(10.0, -3.0 / periodsInT60), 0.72, 0.9994);
        // Horizontal polarization sustains ~25% longer (creates natural two-stage swell)
        const double g0Horizontal = clampd(std::pow(10.0, -3.0 / (periodsInT60 * 1.25)), 0.75, 0.9996);

        // 2. High-frequency damping pole based on StringType, brightness, and stringAge
        double basePole = 0.16;
        switch (params.stringType)
        {
            case StringType::RoundwoundSteel:  basePole = 0.08; break;
            case StringType::RoundwoundNickel: basePole = 0.15; break;
            case StringType::Flatwound:        basePole = 0.42; break;
            case StringType::Tapewound:        basePole = 0.56; break;
        }
        // Brightness lowers the pole (brighter highs); stringAge raises it (warmer, darker)
        double hfPole = basePole + 0.30 * static_cast<double>(params.stringAge)
                        - 0.16 * (static_cast<double>(params.brightness) - 0.5);
        if (params.playStyle == PlayStyle::PalmMute)
            hfPole += 0.30;
        if (params.bassType == BassType::Upright)
            hfPole += 0.18;
        const double srScale = 48000.0 / sampleRate;
        hfPole = clampd(std::pow(clampd(hfPole, 0.03, 0.85), srScale), 0.03, 0.85);

        vLoss.configure(g0Vertical, hfPole, omega0);
        hLoss.configure(g0Horizontal, clampd(hfPole * 0.90, 0.03, 0.85), omega0);

        // Nut/fret termination subtle lowpass (fretted notes slightly softer than hard nut)
        const double nutPole = isFretted ? (0.03 + 0.05 * (1.0 - static_cast<double>(params.brightness))) : 0.012;
        vNutLP.setCoeff(nutPole);
        hNutLP.setCoeff(nutPole);

        // 3. Stiffness dispersion allpass cascade (thick wound bass strings stretch upper partials)
        double stiffCoeff = (stringIndex == 0) ? -0.32 : (stringIndex == 1 ? -0.24 : (stringIndex == 2 ? -0.16 : -0.10));
        if (params.stringType == StringType::Flatwound) stiffCoeff *= 1.15;
        if (params.stringType == StringType::Tapewound) stiffCoeff *= 0.65;
        if (params.bassType == BassType::Upright) stiffCoeff *= 0.45;
        stiffCoeff = clampd(stiffCoeff, -0.55, -0.02);

        for (size_t i = 0; i < static_cast<size_t>(kNumDispStages); ++i)
        {
            vDisp[i].setCoeff(stiffCoeff);
            hDisp[i].setCoeff(stiffCoeff * 0.96);
        }

        // Subtle polarization detuning (1.5 .. 2.6 cents) for natural organic beating
        hDetuneRatio = 1.0 + 0.0009 + 0.00020 * static_cast<double>(stringIndex);

        // 4. Analytical total loop phase delay at omega0 for sub-cent concert pitch accuracy!
        double vDispDelay = 0.0;
        double hDispDelay = 0.0;
        for (size_t i = 0; i < static_cast<size_t>(kNumDispStages); ++i)
        {
            vDispDelay += vDisp[i].phaseDelayAt(omega0);
            hDispDelay += hDisp[i].phaseDelayAt(omega0);
        }
        // Account for 1 sample of push/read latency per rail (2 rails = 2 samples)
        vPhaseDelaySamples = 2.0 + vLoss.phaseDelayAt(omega0) + vNutLP.phaseDelayAt(omega0) + vDispDelay;
        hPhaseDelaySamples = 2.0 + hLoss.phaseDelayAt(omega0) + hNutLP.phaseDelayAt(omega0) + hDispDelay;
    }

    double sampleRate = 48000.0;
    int stringIndex = 0;
    double openMidi = 28.0;
    double openFreq = 41.203445;

    WaveguideDelay vFwd, vBwd;
    WaveguideDelay hFwd, hBwd;

    StringLossFilter vLoss, hLoss;
    OnePoleLP vNutLP, hNutLP;
    std::array<Allpass1, kNumDispStages> vDisp;
    std::array<Allpass1, kNumDispStages> hDisp;

    DCBlocker dcV, dcH;
    Biquad buzzFilter;
    Biquad slideNoiseFilter;
    Biquad muteThumpFilter;
    StringExciter exciter;
    FastRng rng;

    ParamSmoother pitchSmoother;

    bool active = false;
    bool held = false;
    bool damping = false;
    bool choking = false;
    double chokeGain = 1.0;
    double releaseGain = 1.0;
    double currentMidi = 28.0;
    double targetFreq = 41.2;
    double currentFreq = 41.2;
    double pitchOffsetRatio = 1.0;
    double lastVelocity = 0.8;

    double vPhaseDelaySamples = 2.0;
    double hPhaseDelaySamples = 2.0;
    double hDetuneRatio = 1.0012;

    double energyEnv = 0.0;
    double tensionEnv = 0.0;
    double dispV = 0.0;
    double dispH = 0.0;
    float visualAmp = 0.0f;

    int filterUpdateCounter = 0;
    int quietCounter = 0;
    int rePluckDampCounter = 0;
    int muteThumpCounter = 0;
    double muteThumpLevel = 0.0;
};

} // namespace bassx::dsp
