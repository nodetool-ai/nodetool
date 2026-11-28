#pragma once

#include "DspUtils.h"
#include "GuitarExciter.h"
#include "../synth/GuitarParams.h"

namespace guitarx
{

// Dual-Polarization Physically-Modeled Electric Guitar String
// - Vertical & Horizontal waveguide polarizations with analytical phase-delay compensation
//   for exact concert tuning across the entire 24-fret neck.
// - Cascaded allpass steel-string stiffness dispersion (gauge-dependent wound vs plain strings).
// - Spatial pickup tapping along effective fretted speaking length for authentic Neck/Mid/Bridge comb tones.
// - Velocity-sensitive fret buzz, palm mute bridge damping, hammer-on/slide legato, and bridge coupling.
class GuitarString
{
public:
    static constexpr int kDispersionStages = 2;

    void prepare(double sr, int idx, int openMidi)
    {
        sampleRate = sr;
        stringIndex = idx;
        openMidiNote = openMidi;

        // Max delay needed down to ~45 Hz (even baritone/drop tunings)
        const size_t maxDelay = static_cast<size_t>(sr / 40.0) + 32;
        delayV.prepare(maxDelay);
        delayH.prepare(maxDelay);

        exciter.prepare(sr, 0x9E3779B9u + static_cast<uint32_t>(idx) * 2654435761u);
        reset();
    }

    void reset() noexcept
    {
        delayV.clear();
        delayH.clear();
        exciter.reset();
        lpV.reset();
        lpH.reset();
        dcV.reset();
        dcH.reset();
        dcV.setRadius(0.99996);
        dcH.setRadius(0.99996);
        for (int i = 0; i < kDispersionStages; ++i)
        {
            apV[i].reset();
            apH[i].reset();
        }
        buzzFilter.reset();
        buzzFilter.setBandpass(2800.0 + 350.0 * stringIndex, 1.4, sampleRate);

        active = false;
        gateOpen = false;
        currentMidi = openMidiNote;
        targetMidi = openMidiNote;
        currentFreqHz = midiToHz(openMidiNote);
        smoothedFreqHz = currentFreqHz;
        currentFret = 0;
        lastVelocity = 0.0f;
        energyEnv = 0.0;
        visualPhase = 0.0;
        lastBridgeForce = 0.0;
        ageSamples = 0;
        releaseDamp = 1.0;
    }

    void noteOn(int midiNote, float velocity, PlayMode mode, float swellMs, bool legatoSlide = false) noexcept
    {
        targetMidi = midiNote;
        currentMidi = midiNote;
        currentFret = std::max(0, midiNote - openMidiNote);
        currentFreqHz = midiToHz(static_cast<double>(midiNote));

        if (!legatoSlide || !active)
        {
            smoothedFreqHz = currentFreqHz;
            // Subtle string re-articulation damping (mimics pick touching vibrating string right before pluck)
            if (active && mode != PlayMode::Swell)
            {
                // Keep 25% residual energy for realism without runaway buildup
                dampBufferSlightly();
            }
            exciter.trigger(velocity, mode, stringIndex, currentFreqHz, swellMs, false);
        }
        else
        {
            // Legato hammer-on/pull-off: smooth pitch transition + soft fret tap
            exciter.trigger(velocity * 0.65f, mode, stringIndex, currentFreqHz, swellMs, true);
        }

        lastVelocity = velocity;
        active = true;
        gateOpen = true;
        ageSamples = 0;
        releaseDamp = 1.0;
    }

    void noteOff() noexcept
    {
        gateOpen = false;
    }

    void killFast() noexcept
    {
        gateOpen = false;
        releaseDamp = 0.94;
    }

    bool isActive() const noexcept { return active; }
    bool isGateOpen() const noexcept { return gateOpen; }
    int getCurrentMidi() const noexcept { return currentMidi; }
    int getCurrentFret() const noexcept { return currentFret; }
    float getEnergy() const noexcept { return static_cast<float>(energyEnv); }
    float getVisualPhase() const noexcept { return static_cast<float>(visualPhase); }
    uint64_t getAgeSamples() const noexcept { return ageSamples; }
    double getBridgeForce() const noexcept { return lastBridgeForce; }

    struct PickupOutputs
    {
        double neck = 0.0;
        double middle = 0.0;
        double bridge = 0.0;
        double acousticBody = 0.0;
    };

    // Process one sample and tap the waveguide at physical Neck, Mid, and Bridge pickup positions
    PickupOutputs process(double pitchBendSemis,
                          double vibratoSemis,
                          const GuitarParameters& params,
                          double sympatheticBridgeIn,
                          double speakerFeedbackIn) noexcept
    {
        PickupOutputs out;
        if (!active)
            return out;

        ++ageSamples;

        // Smooth pitch slide (legato) & apply pitch bend + vibrato
        const double targetHz = midiToHz(static_cast<double>(targetMidi) + pitchBendSemis + vibratoSemis);
        const double glideCoeff = 0.008; // ~2.5 ms smooth hammer-on/vibrato tracking
        smoothedFreqHz += (targetHz - smoothedFreqHz) * glideCoeff;
        const double f0 = clampd(smoothedFreqHz, 42.0, sampleRate * 0.22);

        const double omega0 = kTwoPi * f0 / sampleRate;

        // Effective palm-mute amount (either from PlayMode::PalmMute or continuous palmMute knob)
        const double pmAmt = clampd(
            static_cast<double>(params.palmMute) + (params.playMode == static_cast<int>(PlayMode::PalmMute) ? 0.72 : 0.0),
            0.0, 1.0);

        // Guitar body affects sustain & brightness slightly (LP mahogany = longer sustain; Strat/Tele = brighter snap; Archtop = woodier decay)
        double bodySustainBonus = 0.0;
        double bodyBrightMul = 1.0;
        double scaleTensionMul = 1.0;
        switch (static_cast<GuitarBodyType>(params.guitarBody))
        {
            case GuitarBodyType::StratSingleCoil: bodySustainBonus = 0.0;     bodyBrightMul = 1.12; scaleTensionMul = 1.00; break;
            case GuitarBodyType::TeleTwang:       bodySustainBonus = 0.0003;  bodyBrightMul = 1.18; scaleTensionMul = 1.04; break;
            case GuitarBodyType::LpHumbucker:     bodySustainBonus = 0.0009;  bodyBrightMul = 0.90; scaleTensionMul = 0.94; break;
            case GuitarBodyType::JazzArchtop:     bodySustainBonus = -0.0008; bodyBrightMul = 0.74; scaleTensionMul = 0.92; break;
            case GuitarBodyType::BaritoneWestern: bodySustainBonus = 0.0005;  bodyBrightMul = 1.08; scaleTensionMul = 1.15; break;
        }

        // Pitch-scaled loop loss lowpass cutoff so treble strings sustain with crystalline steel-string bell clarity
        // instead of dying out into dull sine waves 3x faster than bass strings!
        const double pitchBrightScale = std::sqrt(f0 / 110.0);
        double cutoffV = (11500.0 + 3200.0 * (1.0 - 0.10 * stringIndex)) * pitchBrightScale * bodyBrightMul;
        double cutoffH = cutoffV * 1.25; // Horizontal polarization decays slower & cleaner (2-stage electric guitar sustain!)

        if (pmAmt > 0.001)
        {
            // Palm muting rolls off upper harmonics and shortens sustain
            const double pmScale = std::pow(0.09, pmAmt);
            cutoffV *= pmScale;
            cutoffH *= pmScale * 1.1;
        }

        if (!gateOpen)
        {
            // Natural finger-lift damping (smooth musical decay rather than abrupt piano damper choke)
            cutoffV *= 0.42;
            cutoffH *= 0.48;
        }

        lpV.setLowpass(clampd(cutoffV, 240.0, sampleRate * 0.44), sampleRate);
        lpH.setLowpass(clampd(cutoffH, 280.0, sampleRate * 0.44), sampleRate);

        // Steel-string stiffness dispersion allpass coefficient (stronger on thick wound strings & high frets)
        const double gaugeStiff = (stringIndex <= 2 ? 0.048 : 0.022) * scaleTensionMul;
        const double fretStiff = 1.0 + 0.035 * static_cast<double>(currentFret);
        const double dispC = clampd(-0.14 * gaugeStiff * fretStiff, -0.35, -0.005);
        for (int i = 0; i < kDispersionStages; ++i)
        {
            apV[i].setCoefficient(dispC);
            apH[i].setCoefficient(dispC * 0.85);
        }

        // Exact analytical phase-delay compensation for concert-accurate tuning!
        // Note: DC leak (R=0.99996, fc~0.3Hz) has <0.5 cent effect; we compensate LP + stiffness allpass
        // so both fundamental and upper partials lock tightly to exact concert pitch.
        const double filterDelayV = lpV.phaseDelaySamples(omega0)
                                  + static_cast<double>(kDispersionStages) * apV[0].phaseDelaySamples(omega0);
        const double filterDelayH = lpH.phaseDelaySamples(omega0)
                                  + static_cast<double>(kDispersionStages) * apH[0].phaseDelaySamples(omega0);

        const double periodSamples = sampleRate / f0;
        const double delayLenV = clampd(periodSamples - filterDelayV, 3.0, sampleRate / 42.0);
        // Subtle 0.15% polarization detuning for lush organic electric-guitar beating!
        const double delayLenH = clampd(periodSamples * 1.0005 - filterDelayH, 3.0, sampleRate / 42.0);

        // Read waveguide outputs with 3rd-order Lagrange interpolation
        double outV = delayV.readLagrange3(delayLenV);
        double outH = delayH.readLagrange3(delayLenH);

        // Frequency-dependent decay gain per period (targeted T60: ~4.5s - 9s for open electric guitar, ~0.12s palm mute)
        double targetT60V = (5.2 + 0.55 * (5 - stringIndex)) * (1.0 + bodySustainBonus * 400.0);
        double targetT60H = targetT60V * 1.45;

        if (pmAmt > 0.001)
        {
            const double pmT60 = 0.09 + 0.25 * (1.0 - pmAmt);
            targetT60V = targetT60V * (1.0 - pmAmt) + pmT60 * pmAmt;
            targetT60H = targetT60H * (1.0 - pmAmt) + pmT60 * 1.15 * pmAmt;
        }
        if (!gateOpen)
        {
            const double relT60 = (params.playMode == static_cast<int>(PlayMode::Swell)) ? 1.25 : 0.26;
            targetT60V = std::min(targetT60V, relT60);
            targetT60H = std::min(targetT60H, relT60 * 1.20);
        }

        // gainPerPeriod = 10^(-3 / (T60 * f0))
        double gainV = std::pow(10.0, -3.0 / std::max(0.02, targetT60V * f0));
        double gainH = std::pow(10.0, -3.0 / std::max(0.02, targetT60H * f0));
        gainV = clampd(gainV, 0.80, 0.9993) * releaseDamp;
        gainH = clampd(gainH, 0.82, 0.9995) * releaseDamp;

        // Loop filters (loss LP -> stiffness dispersion allpasses -> DC blocker)
        double loopV = lpV.processLP(outV) * gainV;
        double loopH = lpH.processLP(outH) * gainH;
        for (int i = 0; i < kDispersionStages; ++i)
        {
            loopV = apV[i].process(loopV);
            loopH = apH[i].process(loopH);
        }
        loopV = dcV.process(loopV);
        loopH = dcH.process(loopH);

        // Subtle polarization coupling at the bridge saddle (transfers energy between V and H)
        const double bridgeCouple = 0.004;
        const double nextV = loopV * (1.0 - bridgeCouple) + loopH * bridgeCouple;
        const double nextH = loopH * (1.0 - bridgeCouple) - loopV * bridgeCouple;

        // Velocity-sensitive fret buzz (subtle realism only on very hard plucks on low frets)
        double buzz = 0.0;
        const double buzzThresh = 0.82 - 0.12 * static_cast<double>(lastVelocity) + 0.02 * static_cast<double>(stringIndex);
        if (std::abs(nextV) > buzzThresh && currentFret < 9 && pmAmt < 0.4)
        {
            const double excess = std::abs(nextV) - buzzThresh;
            buzz = buzzFilter.process(excess * (nextV > 0.0 ? 1.0 : -1.0)) * 0.10;
        }

        // String exciter (pick / finger / swell / palm mute / harmonic feedback)
        const double feedbackTap = speakerFeedbackIn * 0.65 + (outV + outH) * 0.35;
        const auto exc = exciter.process(f0, gateOpen, params.feedback, feedbackTap);

        // Sympathetic bridge resonance injection (stronger on undamped strings)
        const double sympScale = gateOpen ? 0.006 : 0.0015;
        const double sympIn = sympatheticBridgeIn * sympScale * (1.0 - 0.8 * pmAmt);

        // Gentle soft ceiling inside loop to guarantee zero blow-up even at 100% feedback
        const double writeV = std::tanh((nextV + exc.vertical + sympIn + buzz) * 0.85) / 0.85;
        const double writeH = std::tanh((nextH + exc.horizontal + sympIn * 0.5) * 0.85) / 0.85;

        delayV.push(flushDenormal(writeV));
        delayH.push(flushDenormal(writeH));

        // --- Authentic Spatial Pickup Tapping along speaking length ---
        // Effective speaking length shrinks with fret: L_eff = L_scale * 2^(-fret/12)
        // Physical distances from bridge on 648mm scale:
        //   Neck:   ~162 mm (0.250 * L_scale)
        //   Middle: ~104 mm (0.160 * L_scale)
        //   Bridge:  ~42 mm (0.065 * L_scale)
        const double fretRatio = std::pow(2.0, static_cast<double>(currentFret) / 12.0);
        const double betaNeck   = clampd(0.250 * fretRatio, 0.08, 0.48);
        const double betaMid    = clampd(0.160 * fretRatio, 0.06, 0.44);
        const double betaBridge = clampd(0.065 * fretRatio, 0.035, 0.36);

        // Spatial comb filter: on a single-loop waveguide of length D = 1 period,
        // the inverted reflection from the bridge arrives at pickup distance beta after 2*beta*D samples!
        // y_pickup(t) = x(t) - x(t - 2 * beta * D) gives the EXACT physical pickup harmonic spectrum:
        // Neck (beta~0.25 -> 2*beta=0.5) boosts fundamental & odd warmth, Bridge (beta~0.065) delivers biting twang!
        auto tapPickup = [&](double beta) noexcept -> double
        {
            const double tapDelayV = clampd(2.0 * beta * delayLenV, 1.0, std::max(1.5, delayLenV - 1.0));
            const double tapDelayH = clampd(2.0 * beta * delayLenH, 1.0, std::max(1.5, delayLenH - 1.0));
            const double tapV = delayV.readLinear(tapDelayV);
            const double tapH = delayH.readLinear(tapDelayH);
            // Magnetic pickups sense primarily vertical string velocity (~78%) + horizontal (~22%)
            const double vDiff = (writeV - tapV);
            const double hDiff = (writeH - tapH);
            // Compensate small-beta low-frequency comb attenuation so bridge stays punchy & thick
            const double norm = 1.0 / (0.38 + 0.62 * std::sin(kPi * clampd(beta * 1.4, 0.06, 0.5)));
            return (0.78 * vDiff + 0.22 * hDiff) * norm * 0.48;
        };

        const double swellGain = exc.swellGain;
        out.neck         = tapPickup(betaNeck)   * swellGain;
        out.middle       = tapPickup(betaMid)    * swellGain;
        out.bridge       = tapPickup(betaBridge) * swellGain;
        out.acousticBody = (outV * 0.7 + outH * 0.3) * swellGain;

        lastBridgeForce = out.acousticBody;

        // Track live energy & visual vibration phase for fretboard visualizer
        const double instMag = std::abs(outV) + 0.5 * std::abs(outH);
        const double envCoeff = (instMag > energyEnv) ? 0.02 : 0.0005;
        energyEnv = flushDenormal(energyEnv + (instMag * swellGain - energyEnv) * envCoeff);

        visualPhase += kTwoPi * (f0 * 0.08) / sampleRate; // slow enough for clear visual shimmer
        if (visualPhase >= kTwoPi) visualPhase -= kTwoPi;

        // Auto-sleep when silent after release
        if (!gateOpen && energyEnv < 1.0e-5 && ageSamples > static_cast<uint64_t>(sampleRate * 0.06))
        {
            active = false;
            energyEnv = 0.0;
        }

        return out;
    }

private:
    void dampBufferSlightly() noexcept
    {
        // Attenuate prior vibrating wave cleanly when re-picking the same string
        delayV.scale(0.18);
        delayH.scale(0.18);
    }

    double sampleRate = 48000.0;
    int stringIndex = 0;
    int openMidiNote = 40;

    FracDelayLine<double> delayV;
    FracDelayLine<double> delayH;
    OnePole lpV;
    OnePole lpH;
    DcBlocker dcV;
    DcBlocker dcH;
    std::array<FirstOrderAllpass, kDispersionStages> apV;
    std::array<FirstOrderAllpass, kDispersionStages> apH;
    Biquad buzzFilter;
    GuitarExciter exciter;

    bool active = false;
    bool gateOpen = false;
    int currentMidi = 40;
    int targetMidi = 40;
    int currentFret = 0;
    double currentFreqHz = 82.41;
    double smoothedFreqHz = 82.41;
    float lastVelocity = 0.0f;
    double energyEnv = 0.0;
    double visualPhase = 0.0;
    double lastBridgeForce = 0.0;
    uint64_t ageSamples = 0;
    double releaseDamp = 1.0;
};

} // namespace guitarx
