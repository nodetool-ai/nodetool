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
//  - Stiff-string dispersion: up to 16 2nd-order allpass sections designed per note for a
//    target inharmonicity B (roundwound growl), with exact loop phase compensation
//  - Dynamic tension-modulation pitch envelope (hard pluck pitch bloom/drop)
//  - One-sided fretboard collision barrier (authentic fret buzz & slap clack)
//  - Smooth legato slide / pitch bend / vibrato
//  - Physical hand muting inside the loop (release, choke, light touch): highs die first,
//    a short low thud remains; no output gate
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

        // Precompute SR-invariant time constants (zero per-sample std::exp in hot loop)
        tensionDecayCoeff = std::exp(-1.0 / (sr * 0.042));
        envAtkAlpha      = 1.0 - std::exp(-1.0 / (sr * 0.00051));
        envRelAlpha       = 1.0 - std::exp(-1.0 / (sr * 0.00832));
        visualDecayCoeff  = static_cast<float>(std::exp(-1.0 / (sr * 0.00416)));
        quietThresholdSamples = std::max(256, static_cast<int>(sr * 0.02133));
        muteThumpImpulseThreshold = static_cast<int>(sr * 0.009);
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
        vDispersion.reset();
        hDispersion.reset();
        dcV.reset();
        dcH.reset();
        buzzFilter.reset();
        slideNoiseFilter.reset();
        muteThumpFilter.reset();
        exciter.reset();
        rng.reset();
        clearMuteState();

        active = false;
        held = false;
        currentMidi = openMidi;
        targetFreq = openFreq;
        currentFreq = openFreq;
        pitchOffsetRatio = 1.0;
        pitchSmoother.reset(openFreq);
        energyEnv = 0.0;
        tensionEnv = 0.0;
        dispV = 0.0;
        dispH = 0.0;
        dispDecay = std::exp(-kTwoPi * (openFreq * 0.35) / sampleRate);
        visualAmp = 0.0f;
        muteThumpCounter = 0;
        rePluckDampCounter = 0;
        filterUpdateCounter = 0;
        quietCounter = 0;
        lastFilterHash = 0;
        lastFilterFreq = 0.0;
        dispDesign = StiffStringDispersion::Design {};
        vDispersion.setDesign(dispDesign);
        hDispersion.setDesign(dispDesign);
        designSections = 0;
        designF0 = 0.0;
        designB = 0.0;
        inharmonicityB = 0.0;
        forceDispersionRedesign = true;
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
        active = true;
        lastVelocity = velocity;
        // The plucking finger lifts any mute within ~1 ms (smoothly, no coefficient jump)
        disengageMute();

        if (!isLegatoSlide || energyEnv < 1.0e-4)
        {
            // Fresh pluck: clear residual energy smoothly and start cleanly on new pitch
            currentFreq = newFreq;
            pitchSmoother.reset(newFreq);
            rePluckDampCounter = static_cast<int>(sampleRate * 0.0028); // 2.8 ms finger touch damp
            chooseSectionsOnNextDesign = true;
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

        forceDispersionRedesign = true;
        updateLoopFilters(currentFreq * pitchOffsetRatio, params);
    }

    // How a vibrating string is being damped by the player's hands. Ordered by strength:
    // a stronger mute may replace a weaker one, never the other way round (until the next pluck).
    enum class MuteMode : int
    {
        None = 0,
        Light = 1,    // open string left ringing under a light touch while another string sounds
        Release = 2,  // left-hand / finger release mute at note-off
        Choke = 3     // plucking hand or fretting hand actively stops the string for the next note
    };

    // Soft physical choke (another string is plucked): the damping ramps into the waveguide
    // loop over ~10 ms and the note is gone (-60 dB) about 30-40 ms later.
    void muteChoke() noexcept
    {
        held = false;
        if (active)
            engageMute(MuteMode::Choke);
    }

    // Light touch: an open string that was not released keeps ringing, but its highs are
    // damped and it decays in ~0.2 s (no low-end build-up).
    void muteLight() noexcept
    {
        held = false;
        if (active)
            engageMute(MuteMode::Light);
    }

    void release(bool sustainedByPedal) noexcept
    {
        if (sustainedByPedal)
            return;
        held = false;
        if (active && muteMode < MuteMode::Release)
        {
            engageMute(MuteMode::Release);
            // Subtle palm/finger mute thud proportional to current string vibration
            muteThumpLevel = clampd(std::sqrt(energyEnv) * 0.30, 0.0, 0.22);
            muteThumpCounter = static_cast<int>(sampleRate * 0.010);
        }
    }

    MuteMode getMuteMode() const noexcept { return muteMode; }

    void setTargetPitchOffset(double semitoneOffset, const BassParameters& /*params*/) noexcept
    {
        pitchOffsetRatio = std::exp2(semitoneOffset * (1.0 / 12.0));
    }

    double getPitchOffsetRatio() const noexcept { return pitchOffsetRatio; }

    inline StringOutput process(const BassParameters& params,
                                double neckDistMm,
                                double bridgeDistMm,
                                double apertureMm,
                                double sympatheticInput) noexcept
    {
        StringOutput out;
        if (!active)
        {
            visualAmp *= visualDecayCoeff;
            if (visualAmp < 1.0e-6f) visualAmp = 0.0f;
            return out;
        }

        // Smooth pitch slide (for legato/hammer-on)
        const double prevFreq = currentFreq;
        currentFreq = pitchSmoother.next();
        const double freqDeltaRatio = std::fabs(currentFreq - prevFreq) / std::max(20.0, currentFreq);
        const bool isSliding = (freqDeltaRatio > 1.0e-5);

        const double effectiveFreq = clampd(currentFreq * pitchOffsetRatio, 24.0, 1000.0);

        // Update filters only when pitch moved meaningfully or string params changed
        const bool pitchMoved = std::fabs(effectiveFreq - lastFilterFreq) > (lastFilterFreq * 0.0015);
        if (pitchMoved || isSliding || ++filterUpdateCounter >= 32)
        {
            filterUpdateCounter = 0;
            updateLoopFiltersIfNeeded(effectiveFreq, params);
        }

        // Attack-only dynamic tension modulation: hard plucks stretch the string momentarily
        // (+6..+18 cents at t=0) and relax cleanly to exact concert pitch within ~65ms!
        tensionEnv = flushDenormal(tensionEnv * tensionDecayCoeff);
        const double gaugeTensionScale = (stringIndex <= 1) ? 1.10 : 0.85;
        const double tensionShift = tensionEnv * 0.0095 * gaugeTensionScale;
        const double modulatedFreq = effectiveFreq * (1.0 + tensionShift);

        // Hand-mute damping inside the loop (ramped per sample; phase delay compensated below)
        if (muteEngaged)
            updateMuteCoefficients();

        // Compute exact waveguide half-loop delay compensated for filter phase delays!
        // The two polarizations are detuned around the target pitch (vertical slightly sharp,
        // horizontal flat), weighted by their share of the pickup signal, so the heard pitch is exact.
        const double totalPeriod = sampleRate / modulatedFreq * vPeriodRatio;
        const double vDelayTotal = std::max(10.0, totalPeriod - vPhaseDelaySamples - mutePhaseDelaySamples);
        const double hDelayTotal = std::max(10.0, totalPeriod * hDetuneRatio - hPhaseDelaySamples - mutePhaseDelaySamples);
        const double vHalfL = vDelayTotal * 0.5;
        const double hHalfL = hDelayTotal * 0.5;

        // 1. Read end-of-rail waves (bridge = end of fwd, nut = end of bwd)
        const double vAtBridge = vFwd.readCubic(vHalfL);
        const double vAtNut    = vBwd.readCubic(vHalfL);
        const double hAtBridge = hFwd.readCubic(hHalfL);
        const double hAtNut    = hBwd.readCubic(hHalfL);

        // 2. Bridge reflection with loss and V<->H polarization coupling
        const double vReflBridge = -vLoss.process(vAtBridge);
        const double hReflBridge = -hLoss.process(hAtBridge);

        // Lossless orthogonal polarization coupling at the bridge (slow beat & bloom).
        // Kept small: a rotation of 0.01 rad per period split the fundamental into two modes
        // +-2.8 cents apart and pulled the measured pitch up to 7 cents off.
        constexpr double kCoupleSin = 0.004;
        constexpr double kCoupleCos = 0.99999199997;
        double vCoupled = kCoupleCos * vReflBridge + kCoupleSin * hReflBridge;
        double hCoupled = -kCoupleSin * vReflBridge + kCoupleCos * hReflBridge;

        // Hand mute, bridge side of the loop (the damping acts twice per period, like a real
        // finger or palm that both travelling waves pass)
        if (muteEngaged)
        {
            muteBridgeV = flushDenormal((1.0 - muteCoeff) * vCoupled + muteCoeff * muteBridgeV);
            muteBridgeH = flushDenormal((1.0 - muteCoeff) * hCoupled + muteCoeff * muteBridgeH);
            vCoupled = muteBridgeV * muteGainPerEnd;
            hCoupled = muteBridgeH * muteGainPerEnd;
        }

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

        // Hand mute, nut/fret side of the loop. A finger mute is physical damping, not an output
        // gate: the lowpass removes the high partials within a period or two, while the
        // fundamental keeps a short, decaying "thud" tail.
        if (muteEngaged)
        {
            muteNutV = flushDenormal((1.0 - muteCoeff) * vReflNut + muteCoeff * muteNutV);
            muteNutH = flushDenormal((1.0 - muteCoeff) * hReflNut + muteCoeff * muteNutH);
            vReflNut = muteNutV * muteGainPerEnd;
            hReflNut = muteNutH * muteGainPerEnd;
        }

        // 4. Fretboard collision & fret buzz nonlinearity on vertical polarization!
        const double midPos = vHalfL * 0.5;
        const double midVelV = vFwd.readLinear(midPos) + vBwd.readLinear(midPos);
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

        // Stiffness dispersion, lumped at the nut/fret end. The pickups sit near the bridge, so
        // the bridge-side round trip they see stays short (correct pickup comb filtering).
        vReflNut = vDispersion.process(vReflNut);
        hReflNut = hDispersion.process(hReflNut);

        // 5. Advance bidirectional waveguide delay lines
        vFwd.push(vReflNut);
        vBwd.push(vBridgeIn);
        hFwd.push(hReflNut);
        hBwd.push(hBridgeIn);

        // 6. Inject pluck excitation at exact physical pluck position beta along the string!
        auto exc = exciter.process();
        if (exc.verticalString != 0.0 || exc.horizontalString != 0.0)
        {
            // Pluck position normalized along fretted speaking length, measured from the bridge
            // (0.08 = bridge .. 0.45 = neck). Clamp to [0.07, 0.46] so the fundamental is always
            // strongly excited.
            const double beta = clampd(static_cast<double>(params.pluckPosition), 0.07, 0.46);
            const double vPluckDist = std::min(beta * spatialScale(beta, totalPeriod), vHalfL);
            const double hPluckDist = std::min(beta * spatialScale(beta, totalPeriod * hDetuneRatio), hHalfL);

            vFwd.addAt(vHalfL - vPluckDist, exc.verticalString * 0.5);
            vBwd.addAt(vPluckDist, exc.verticalString * 0.5);
            hFwd.addAt(hHalfL - hPluckDist, exc.horizontalString * 0.5);
            hBwd.addAt(hPluckDist, exc.horizontalString * 0.5);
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
            const double imp = (muteThumpCounter > muteThumpImpulseThreshold)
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

            // Distances from the bridge in delay-line samples. The scale follows the stiff
            // string's phase delay near the pickup's first comb notch, so the comb lands on the
            // right partials even though the dispersion is lumped at the nut.
            const double uMid = 1.0 - p1;
            const double vScale = spatialScale(uMid, totalPeriod);
            const double hScale = spatialScale(uMid, totalPeriod * hDetuneRatio);
            auto vAt = [&](double p) { const double d = std::min((1.0 - p) * vScale, vHalfL);
                                       return vFwd.readLinear(vHalfL - d) + vBwd.readLinear(d); };
            auto hAt = [&](double p) { const double d = std::min((1.0 - p) * hScale, hHalfL);
                                       return hFwd.readLinear(hHalfL - d) + hBwd.readLinear(d); };

            // Vertical polarization couples ~82% to magnetic pole pieces, horizontal ~35%
            const double vTap = 0.25 * vAt(p0) + 0.50 * vAt(p1) + 0.25 * vAt(p2);
            const double hTap = 0.25 * hAt(p0) + 0.50 * hAt(p1) + 0.25 * hAt(p2);

            return vTap * 0.85 + hTap * 0.42;
        };

        // No output gate: note ends come only from the physical damping inside the loop
        out.neckVelocity = readPickupAperture(neckFromNut);
        out.bridgeVelocity = readPickupAperture(bridgeFromNut);

        // Estimate displacement at pickup locations for magnetic flux nonlinearity
        // Fast parabolic approximation of sin(pi * u) on [0, 1]: 4u(1-u) (exact at 0, 0.5, 1, zero trig!)
        const double sinNeck   = 4.0 * neckFromNut * (1.0 - neckFromNut);
        const double sinBridge = 4.0 * bridgeFromNut * (1.0 - bridgeFromNut);
        out.neckDisplacement = dispV * sinNeck;
        out.bridgeDisplacement = dispV * sinBridge;

        // Bridge reaction force drives body modal resonators
        out.bridgeForce = (vAtBridge - vReflBridge) * 0.72 + (hAtBridge - hReflBridge) * 0.35;
        out.directTransient = exc.bodyTransient + fretBuzzTransient * 0.18 + slideNoise + muteThump;

        // Track string energy envelope (SR-invariant time constants for auto-sleep and fretboard UI)
        const double instEnergy = out.neckVelocity * out.neckVelocity + out.bridgeVelocity * out.bridgeVelocity;
        const double envAlpha = (instEnergy > energyEnv) ? envAtkAlpha : envRelAlpha;
        energyEnv = flushDenormal(energyEnv + envAlpha * (instEnergy - energyEnv));
        visualAmp = static_cast<float>(clampd(std::sqrt(energyEnv) * 1.4, 0.0, 1.0));

        // Sleep when decayed below -110 dB and exciter finished (SR-invariant ~21.3 ms window)
        if (!exciter.isActive() && energyEnv < 1.0e-11 && muteThumpCounter <= 0)
        {
            if (++quietCounter > quietThresholdSamples)
            {
                active = false;
                visualAmp = 0.0f;
                // A muted string that went quiet starts its next note from a clean slate
                if (muteMode != MuteMode::None)
                    clearLoopState();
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
    // Dispersion is matched up to this frequency (as far as 16 sections allow)
    static constexpr double kDispersionTopHz = 4000.0;

    // ---- Physical hand-mute model ------------------------------------------------------
    // The mute adds, at both loop terminations, a one-pole lowpass (pole muteCoeff) and a gain
    // (muteGainPerEnd). The gain is normalised so that the fundamental loses exactly
    // muteLossDbPerSec; partials above the lowpass corner lose much more per period. Both the
    // loss and the corner glide toward their targets (finger landing time), so the loop never
    // sees a coefficient step. The lowpass phase delay at f0 is removed from the delay line,
    // so the pitch stays put while the note dies.
    void engageMute(MuteMode mode) noexcept
    {
        if (mode <= muteMode)
            return;
        muteMode = mode;

        const double f0 = std::max(24.0, lastFilterFreq > 0.0 ? lastFilterFreq : currentFreq);
        const bool upright = (lastBassType == BassType::Upright);
        double t60 = 0.06;       // fundamental decay time under the mute (s)
        double cornerMul = 2.0;  // lowpass corner relative to f0
        double landingMs = 4.0;  // finger landing time constant
        switch (mode)
        {
            case MuteMode::Light:
                // Open string under a light touch: decays in ~0.2 s, upper partials go first
                t60 = 0.22;
                cornerMul = 2.5;
                landingMs = 10.0;
                break;
            case MuteMode::Release:
                // Finger release: 35..85 ms thud tail (lower notes ring a little longer)
                t60 = clampd(0.05 * std::pow(82.4 / f0, 0.35), 0.035, 0.085);
                cornerMul = 2.0;
                landingMs = 4.0;
                if (upright) { t60 *= 1.6; cornerMul = 2.6; landingMs = 6.0; }
                if (lastPlayStyle == PlayStyle::PalmMute) t60 *= 0.8;
                break;
            case MuteMode::Choke:
                // Active stop for the next note on another string: ~10 ms landing, gone ~30-40 ms later
                t60 = upright ? 0.045 : 0.030;
                cornerMul = 1.6;
                landingMs = 4.5;
                break;
            case MuteMode::None:
                break;
        }

        muteLossTarget = 60.0 / t60;
        const double cornerHz = clampd(cornerMul * f0, 55.0, std::min(sampleRate * 0.35, 1600.0));
        muteCoeffTarget = std::exp(-kTwoPi * cornerHz / sampleRate);
        muteSmooth = 1.0 - std::exp(-1.0 / (sampleRate * landingMs * 0.001));
        muteEngaged = true;
    }

    void disengageMute() noexcept
    {
        muteMode = MuteMode::None;
        muteLossTarget = 0.0;
        muteCoeffTarget = 0.0;
        muteSmooth = 1.0 - std::exp(-1.0 / (sampleRate * 0.0006));
        // muteEngaged stays on until the ramp-out has finished
    }

    void updateMuteCoefficients() noexcept
    {
        muteLossDbPerSec += muteSmooth * (muteLossTarget - muteLossDbPerSec);
        muteCoeff += muteSmooth * (muteCoeffTarget - muteCoeff);

        if (muteMode == MuteMode::None && muteLossDbPerSec < 1.0e-3 && muteCoeff < 1.0e-5)
        {
            // Ramp-out finished: the filters are an identity now, so bypass them seamlessly
            clearMuteState();
            return;
        }

        const double f0 = std::max(24.0, lastFilterFreq);
        const double w0 = kTwoPi * f0 / sampleRate;
        const double c = std::cos(w0);
        const double s = std::sin(w0);
        const double q = muteCoeff;
        const double magAtF0 = (1.0 - q) / std::sqrt(std::max(1.0e-12, 1.0 - 2.0 * q * c + q * q));
        // Half of the per-period loss at each of the two terminations
        const double lossPerEndDb = muteLossDbPerSec / (2.0 * f0);
        // Clamp <= 0.999 so round-trip DC gain (which sees (-1)*(-1) = +1 polarity and unity
        // lowpass gain at DC) always stays strictly passive (< 1.0) across all registers.
        muteGainPerEnd = clampd(std::pow(10.0, -lossPerEndDb / 20.0) / std::max(1.0e-6, magAtF0), 0.0, 0.999);
        // Phase delay of both lowpasses at f0 (removed from the delay line to hold the pitch)
        mutePhaseDelaySamples = 2.0 * std::atan2(q * s, 1.0 - q * c) / w0;
    }

    void clearMuteState() noexcept
    {
        muteMode = MuteMode::None;
        muteEngaged = false;
        muteLossDbPerSec = 0.0;
        muteLossTarget = 0.0;
        muteCoeff = 0.0;
        muteCoeffTarget = 0.0;
        muteGainPerEnd = 1.0;
        mutePhaseDelaySamples = 0.0;
        muteNutV = muteNutH = muteBridgeV = muteBridgeH = 0.0;
    }

    void clearLoopState() noexcept
    {
        vFwd.clear();
        vBwd.clear();
        hFwd.clear();
        hBwd.clear();
        vLoss.reset();
        hLoss.reset();
        vNutLP.reset();
        hNutLP.reset();
        vDispersion.reset();
        hDispersion.reset();
        clearMuteState();
        energyEnv = 0.0;
        dispV = 0.0;
        dispH = 0.0;
    }

    void updateLoopFiltersIfNeeded(double f0, const BassParameters& params) noexcept
    {
        const int h = static_cast<int>(params.bassType) * 1000003
                    + static_cast<int>(params.playStyle) * 10007
                    + static_cast<int>(params.stringType) * 1009
                    + static_cast<int>(params.sustain * 500.0f) * 97
                    + static_cast<int>(params.brightness * 500.0f) * 31
                    + static_cast<int>(params.stringAge * 500.0f) * 7
                    + (((currentMidi - openMidi) > 0.5) ? 1 : 0);

        if (h == lastFilterHash && std::fabs(f0 - lastFilterFreq) <= lastFilterFreq * 0.0005)
            return;

        lastFilterHash = h;
        updateLoopFilters(f0, params);
    }

    void updateLoopFilters(double f0, const BassParameters& params) noexcept
    {
        lastFilterFreq = f0;
        lastBassType = params.bassType;
        lastPlayStyle = params.playStyle;
        dispDecay = std::exp(-kTwoPi * (f0 * 0.35) / sampleRate);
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

        // Nut/fret termination subtle lowpass (SR-invariant pole scaling)
        const double nutPole48 = isFretted ? (0.03 + 0.05 * (1.0 - static_cast<double>(params.brightness))) : 0.012;
        const double nutPole = clampd(std::pow(clampd(nutPole48, 0.005, 0.5), srScale), 0.002, 0.85);
        vNutLP.setCoeff(nutPole);
        hNutLP.setCoeff(nutPole);

        // 3. Stiff-string dispersion (roundwound growl). Redesign only when the pitch or B moved
        //    noticeably; the exact phase compensation below keeps the tuning in between.
        inharmonicityB = inharmonicityFor(params);
        const double fDesign = std::max(24.0, f0);
        const bool pitchFar = std::fabs(fDesign - designF0) > designF0 * 0.004;
        const bool bFar = std::fabs(inharmonicityB - designB) > std::max(1.0e-7, designB * 0.02);
        if (forceDispersionRedesign || pitchFar || bFar)
        {
            if (chooseSectionsOnNextDesign)
            {
                designSections = StiffStringDispersion::chooseNumSections(sampleRate, fDesign, inharmonicityB, kDispersionTopHz);
                chooseSectionsOnNextDesign = false;
            }
            dispDesign = StiffStringDispersion::design(sampleRate, fDesign, inharmonicityB, designSections);
            vDispersion.setDesign(dispDesign);
            hDispersion.setDesign(dispDesign);
            designF0 = fDesign;
            designB = inharmonicityB;
            forceDispersionRedesign = false;
        }

        // Subtle polarization detuning (1.5 .. 2.9 cents) for natural organic beating, centred
        // on the target pitch (the vertical polarization carries ~55% of the pickup signal)
        hDetuneRatio = 1.0 + 0.0009 + 0.00020 * static_cast<double>(stringIndex);
        vPeriodRatio = 1.0 / (1.0 + 0.45 * (hDetuneRatio - 1.0));

        // 4. Analytical total loop phase delay at omega0 for sub-cent concert pitch accuracy!
        const double omegaV = omega0 / vPeriodRatio;
        const double omegaH = omegaV / hDetuneRatio;
        const double vDispDelay = StiffStringDispersion::phaseDelayAt(dispDesign, omegaV);
        const double hDispDelay = StiffStringDispersion::phaseDelayAt(dispDesign, omegaH);
        // Account for 1 sample of push/read latency per rail (2 rails = 2 samples)
        vPhaseDelaySamples = 2.0 + vLoss.phaseDelayAt(omegaV) + vNutLP.phaseDelayAt(omegaV) + vDispDelay;
        hPhaseDelaySamples = 2.0 + hLoss.phaseDelayAt(omegaH) + hNutLP.phaseDelayAt(omegaH) + hDispDelay;
    }

    // Inharmonicity coefficient B of the current note (f_n = n f0 sqrt(1 + B n^2)).
    // Open-string values for a 34" roundwound steel set (B0 .130 .. G .045); B = pi^3 E d^4 /
    // (64 T L^2) grows with the square of the fretted pitch ratio because L shrinks.
    double inharmonicityFor(const BassParameters& params) const noexcept
    {
        static constexpr std::array<double, 5> kOpenB = { 5.0e-4, 3.0e-4, 2.2e-4, 1.6e-4, 1.1e-4 };
        double B = kOpenB[static_cast<size_t>(std::clamp(stringIndex, 0, 4))];
        switch (params.stringType)
        {
            case StringType::RoundwoundSteel:  B *= 1.00; break;
            case StringType::RoundwoundNickel: B *= 0.88; break;
            case StringType::Flatwound:        B *= 0.70; break;
            case StringType::Tapewound:        B *= 0.50; break;
        }
        if (params.bassType == BassType::Upright)
            B *= 0.35; // longer scale, softer core
        // Fretting shortens the speaking length (bends change tension, not length: ignore them)
        const double ratio = clampd(currentFreq / openFreq, 0.85, 4.2);
        return clampd(B * ratio * ratio, 0.0, 2.5e-3);
    }

    // Delay-line samples per unit of string length (bridge -> nut = 1) for a point at relative
    // distance u from the bridge. The stiff string's partial n has phase delay
    // period * sqrt(1+B) / sqrt(1 + B n^2); a pickup or pluck point at u has its first comb notch
    // at n = 1/u, so that is where its spatial scale must be right.
    double spatialScale(double u, double period) const noexcept
    {
        const double nRef = std::min(40.0, 1.0 / std::max(0.025, u));
        const double B = designB;
        return 0.5 * period * std::sqrt((1.0 + B) / (1.0 + B * nRef * nRef));
    }

    double sampleRate = 48000.0;
    int stringIndex = 0;
    double openMidi = 28.0;
    double openFreq = 41.203445;

    WaveguideDelay vFwd, vBwd;
    WaveguideDelay hFwd, hBwd;

    StringLossFilter vLoss, hLoss;
    OnePoleLP vNutLP, hNutLP;
    StiffStringDispersion vDispersion, hDispersion;
    StiffStringDispersion::Design dispDesign;
    int designSections = 0;
    double designF0 = 0.0;
    double designB = 0.0;
    double inharmonicityB = 0.0;
    bool forceDispersionRedesign = true;
    bool chooseSectionsOnNextDesign = true;

    DCBlocker dcV, dcH;
    Biquad buzzFilter;
    Biquad slideNoiseFilter;
    Biquad muteThumpFilter;
    StringExciter exciter;
    FastRng rng;

    ParamSmoother pitchSmoother;

    bool active = false;
    bool held = false;

    // Hand-mute state (see engageMute)
    MuteMode muteMode = MuteMode::None;
    bool muteEngaged = false;
    double muteLossDbPerSec = 0.0;
    double muteLossTarget = 0.0;
    double muteCoeff = 0.0;
    double muteCoeffTarget = 0.0;
    double muteSmooth = 0.01;
    double muteGainPerEnd = 1.0;
    double mutePhaseDelaySamples = 0.0;
    double muteNutV = 0.0, muteNutH = 0.0, muteBridgeV = 0.0, muteBridgeH = 0.0;
    BassType lastBassType = BassType::PBass;
    PlayStyle lastPlayStyle = PlayStyle::Finger;
    double currentMidi = 28.0;
    double targetFreq = 41.2;
    double currentFreq = 41.2;
    double pitchOffsetRatio = 1.0;
    double lastVelocity = 0.8;

    double vPhaseDelaySamples = 2.0;
    double hPhaseDelaySamples = 2.0;
    double hDetuneRatio = 1.0012;
    double vPeriodRatio = 1.0;

    double energyEnv = 0.0;
    double tensionEnv = 0.0;
    double dispV = 0.0;
    double dispH = 0.0;
    float visualAmp = 0.0f;

    int filterUpdateCounter = 0;
    int quietCounter = 0;
    int quietThresholdSamples = 1024;
    int rePluckDampCounter = 0;
    int muteThumpCounter = 0;
    int muteThumpImpulseThreshold = 432;
    double muteThumpLevel = 0.0;

    // Precomputed SR-invariant coefficients
    double tensionDecayCoeff = 0.9995;
    double envAtkAlpha = 0.04;
    double envRelAlpha = 0.0025;
    float visualDecayCoeff = 0.995f;
    double dispDecay = 0.998;
    int lastFilterHash = 0;
    double lastFilterFreq = 0.0;
};

} // namespace bassx::dsp
