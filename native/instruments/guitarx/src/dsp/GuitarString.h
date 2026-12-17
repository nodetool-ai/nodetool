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
        rng.setSeed(0x5EED1234u + static_cast<uint32_t>(idx) * 747796405u);

        // Precompute SR-invariant coefficients (zero per-sample exp!)
        glideCoeff = 1.0 - std::exp(-1.0 / (sr * 0.0026));
        envAtkCoeff = 1.0 - std::exp(-1.0 / (sr * 0.00103));
        envRelCoeff = 1.0 - std::exp(-1.0 / (sr * 0.0416));
        sleepMinAgeSamples = static_cast<uint64_t>(sr * 0.06);
        repickAgeSamples = static_cast<uint64_t>(sr * 0.150);
        pickSlideDelaySamples = std::max(1, static_cast<int>(sr * 0.025));
        tapSmoothCoeff = 1.0 - std::exp(-1.0 / (sr * 0.001));
        tickDecay = std::exp(-1.0 / (sr * 0.0004));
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
        dcV.setCutoff(0.3, sampleRate);
        dcH.setCutoff(0.3, sampleRate);
        for (int i = 0; i < kDispersionStages; ++i)
        {
            apV[i].reset();
            apH[i].reset();
        }
        rng.reset();
        buzzFilter.reset();
        buzzFilter.setBandpass(2800.0 + 350.0 * stringIndex, 1.4, sampleRate);

        active = false;
        gateOpen = false;
        currentMidi = openMidiNote;
        targetMidi = openMidiNote;
        currentFreqHz = midiToHz(openMidiNote);
        smoothedFreqHz = currentFreqHz;
        currentFret = 0;
        updateFretCache(0);
        lastVelocity = 0.0f;
        energyEnv = 0.0;
        visualPhase = 0.0;
        lastBridgeForce = 0.0;
        ageSamples = 0;
        releaseDamp = 1.0;
        sliding = false;
        slideOffsetSemis = 0.0;
        slidePos = 0.0;
        pendingSlide = false;
        pendingSlideDelay = 0;
        slideStep = 0;
        tickEnv = 0.0;
        zipFilter.reset();
        snapPickupTaps();
        muting = false;
        mutePos = 0;
        muteTotal = 72;
        muteGainPrev = 1.0;
        muteGainInv = 1.0;
        pendingNoteOff = false;
        lastPitchArg = -9999.0;
        cachedTargetHz = currentFreqHz;
        lastLoopFreq = -1.0;
        lastLoopHash = -1;
        cachedFilterDelayV = 1.0;
        cachedFilterDelayH = 1.0;
        cachedGainV = 0.995;
        cachedGainH = 0.996;
    }

    void noteOn(int midiNote, float velocity, PlayMode mode, float swellMs, bool legatoSlide = false) noexcept
    {
        // A re-pluck while the string is being muted just updates the pending note
        if (muting)
        {
            setPendingNote(midiNote, velocity, mode, swellMs);
            gateOpen = true;
            return;
        }

        if (!legatoSlide || !active)
        {
            // Re-pluck of a ringing string: the pick first stops the old vibration. Fade the whole
            // waveguide smoothly to ~-46 dB (1.5 ms pick / 2 ms finger), then start the new note on a
            // quiet string. The old waveform can not replay at the new pitch, and the delay-length
            // and pickup-tap jumps happen on silence (no step in the output).
            if (active && mode != PlayMode::Swell && energyEnv > kMuteEnergyThreshold)
            {
                setPendingNote(midiNote, velocity, mode, swellMs);
                muting = true;
                mutePos = 0;
                muteTotal = std::max(8, static_cast<int>(sampleRate * (mode == PlayMode::Finger ? 0.002 : 0.0015)));
                muteGainPrev = 1.0;
                muteGainInv = 1.0;
                gateOpen = true;
                releaseDamp = 1.0;
                ageSamples = 0;
                lastLoopHash = -1;
                return;
            }
            startNote(midiNote, velocity, mode, swellMs);
            return;
        }

        // Legato hammer-on/pull-off: smooth pitch transition + soft fret tap
        setPitchTarget(midiNote);
        exciter.trigger(velocity * 0.65f, mode, stringIndex, currentFreqHz, swellMs, true);
        markNoteStarted(velocity);
    }

    // Fretting-hand slide to midiNote on this string (no new pluck): the pitch steps through
    // every fret over `seconds` (quantized glissando, smoothed by the glide), with a soft
    // fret-noise zip and a little energy loss from the sliding finger.
    void slideTo(int midiNote, float velocity, PlayMode mode, float swellMs, double seconds) noexcept
    {
        if (muting || !active)
        {
            noteOn(midiNote, velocity, mode, swellMs, false);
            return;
        }
        const int from = static_cast<int>(std::lround(static_cast<double>(targetMidi) + slideOffsetSemis));
        const int steps = std::abs(midiNote - from);
        if (steps == 0)
            return;

        // Pick-and-slide: a slide adds no energy, so from a note that has already decayed the target
        // would arrive weak. A player picks the start note again and slides at once.
        if (mode != PlayMode::Swell && !sliding && ageSamples > repickAgeSamples)
        {
            pendingSlide = true;
            pendingSlideMidi = midiNote;
            pendingSlideVelocity = velocity;
            pendingSlideSeconds = seconds;
            pendingSlideMode = mode;
            noteOn(from, velocity * 0.92f, mode, swellMs, false);   // mutes, then startNote(from)
            return;
        }

        slideFromMidi = from;
        slideDir = (midiNote > from) ? 1 : -1;
        slideSteps = steps;
        slideStep = 0;
        slidePos = 0.0;
        slideLen = std::max(16.0, seconds * sampleRate);
        sliding = true;

        targetMidi = midiNote;
        currentMidi = midiNote;
        slideOffsetSemis = static_cast<double>(from - midiNote);
        currentFreqHz = midiToHz(static_cast<double>(midiNote));
        lastPitchArg = -9999.0;

        // Fret-noise zip: wound strings rub the windings (pitched, louder), plain strings hiss softly
        const bool wound = stringIndex <= 2;
        const double fretsPerSec = static_cast<double>(steps) / seconds;
        const double zipHz = wound ? clampd(700.0 + 22.0 * fretsPerSec, 900.0, 3200.0)
                                   : clampd(2600.0 + 15.0 * fretsPerSec, 2800.0, 5200.0);
        zipFilter.reset();
        zipFilter.setBandpass(zipHz, wound ? 3.5 : 1.4, sampleRate);
        zipLevel = (wound ? 0.022 : 0.009) * (0.55 + 0.45 * static_cast<double>(velocity));
        tickEnv = 0.0;

        lastVelocity = velocity;
        gateOpen = true;
        ageSamples = 0;
        releaseDamp = 1.0;
        lastLoopHash = -1;
    }

    void noteOff() noexcept
    {
        gateOpen = false;
        pendingSlide = false;
        pendingSlideDelay = 0;
        if (muting)
            pendingNoteOff = true;
    }

    void killFast() noexcept
    {
        gateOpen = false;
        pendingSlide = false;
        pendingSlideDelay = 0;
        if (muting)
            commitMuteGain();
        muting = false;
        pendingNoteOff = false;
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

        if (muting)
            advanceMute();

        // Fretting-hand slide: advance the quantized fret steps and the zip noise
        if (pendingSlide && !muting && pendingSlideDelay > 0)
        {
            --pendingSlideDelay;
            if (pendingSlideDelay == 0)
            {
                pendingSlide = false;
                slideTo(pendingSlideMidi, pendingSlideVelocity, pendingSlideMode, 0.0f, pendingSlideSeconds);
            }
        }

        double zip = 0.0;
        double slideLoss = 1.0;
        if (sliding)
            zip = advanceSlide(slideLoss);

        // Smooth pitch slide (legato) & apply pitch bend + vibrato (hoisted midiToHz when static!)
        const double pitchArg = static_cast<double>(targetMidi) + slideOffsetSemis + pitchBendSemis + vibratoSemis;
        if (std::abs(pitchArg - lastPitchArg) > 1.0e-7)
        {
            lastPitchArg = pitchArg;
            cachedTargetHz = midiToHz(pitchArg);
        }
        smoothedFreqHz += (cachedTargetHz - smoothedFreqHz) * glideCoeff;
        const double f0 = clampd(smoothedFreqHz, 42.0, sampleRate * 0.22);

        // Effective palm-mute amount (either from PlayMode::PalmMute or continuous palmMute knob)
        const double pmAmt = clampd(
            static_cast<double>(params.palmMute) + (params.playMode == static_cast<int>(PlayMode::PalmMute) ? 0.72 : 0.0),
            0.0, 1.0);

        // Hoist loop filter, allpass dispersion, phase-delay, and T60 decay math when pitch & params are unchanged!
        const int pmQuant = static_cast<int>(std::lround(pmAmt * 256.0));
        const int loopHash = static_cast<int>(
                             (static_cast<unsigned>(params.guitarBody) << 16u)
                           ^ (static_cast<unsigned>(params.playMode) << 12u)
                           ^ (static_cast<unsigned>(pmQuant) << 3u)
                           ^ (gateOpen ? 1u : 0u)
                           ^ (static_cast<unsigned>(currentFret) << 20u));
        if (loopHash != lastLoopHash || std::abs(f0 - lastLoopFreq) > (lastLoopFreq * 0.0004))
        {
            lastLoopHash = loopHash;
            lastLoopFreq = f0;
            updateLoopModel(f0, pmAmt, params);
        }

        const double periodSamples = sampleRate / f0;
        const double delayLenV = clampd(periodSamples - cachedFilterDelayV, 3.0, sampleRate / 42.0);
        // Subtle 0.05% polarization detuning for lush organic electric-guitar beating!
        const double delayLenH = clampd(periodSamples * 1.0005 - cachedFilterDelayH, 3.0, sampleRate / 42.0);

        // Read waveguide outputs with 3rd-order Lagrange interpolation
        // During a re-pluck mute the stored samples are scaled by muteGainPrev: read through it
        double outV = delayV.readLagrange3(delayLenV) * muteGainPrev;
        double outH = delayH.readLagrange3(delayLenH) * muteGainPrev;

        const double gainV = cachedGainV * releaseDamp * slideLoss;
        const double gainH = cachedGainH * releaseDamp * slideLoss;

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

        // Soft ceiling inside the loop guarantees zero blow-up even at 100% feedback.
        // Linear for normal string levels (a real string does not compress), soft knee above.
        const double writeV = loopCeiling(nextV + exc.vertical + sympIn + buzz + zip * 0.35);
        const double writeH = loopCeiling(nextH + exc.horizontal + sympIn * 0.5 + zip * 0.2);

        delayV.push(flushDenormal(writeV * muteGainInv));
        delayH.push(flushDenormal(writeH * muteGainInv));

        // --- Authentic Spatial Pickup Tapping along speaking length (cached per fret!) ---
        auto tapPickup = [&](double beta, double norm) noexcept -> double
        {
            // A pickup at relative distance beta from the bridge hears the bridge reflection beta * P later
            // (P = round-trip period). 2 * beta put a notch on the neck pickup's 2nd harmonic and cancelled
            // the fundamental as frets shortened the string toward beta = 0.5.
            const double tapDelayV = clampd(beta * delayLenV, 1.0, std::max(1.5, delayLenV - 1.0));
            const double tapDelayH = clampd(beta * delayLenH, 1.0, std::max(1.5, delayLenH - 1.0));
            const double tapV = delayV.readLinear(tapDelayV) * muteGainPrev;
            const double tapH = delayH.readLinear(tapDelayH) * muteGainPrev;
            const double vDiff = (writeV - tapV);
            const double hDiff = (writeH - tapH);
            return (0.78 * vDiff + 0.22 * hDiff) * norm * 0.48;
        };

        // Pickup tap positions follow fret changes smoothly (~1 ms), so hammer-ons and slides do not
        // step the taps; a fresh pluck snaps them (see startNote)
        tapBetaNeck   += (cachedBetaNeck   - tapBetaNeck)   * tapSmoothCoeff;
        tapBetaMid    += (cachedBetaMid    - tapBetaMid)    * tapSmoothCoeff;
        tapBetaBridge += (cachedBetaBridge - tapBetaBridge) * tapSmoothCoeff;
        tapNormNeck   += (cachedNormNeck   - tapNormNeck)   * tapSmoothCoeff;
        tapNormMid    += (cachedNormMid    - tapNormMid)    * tapSmoothCoeff;
        tapNormBridge += (cachedNormBridge - tapNormBridge) * tapSmoothCoeff;

        const double swellGain = exc.swellGain;
        const double zipOut = zip * 0.65;   // part of the zip reaches the pickup directly
        out.neck         = (tapPickup(tapBetaNeck, tapNormNeck)       + zipOut) * swellGain;
        out.middle       = (tapPickup(tapBetaMid, tapNormMid)         + zipOut) * swellGain;
        out.bridge       = (tapPickup(tapBetaBridge, tapNormBridge)   + zipOut) * swellGain;
        out.acousticBody = (outV * 0.7 + outH * 0.3) * swellGain;

        lastBridgeForce = out.acousticBody;

        // Track live energy & visual vibration phase (SR-invariant envelope smoothing)
        const double instMag = std::abs(outV) + 0.5 * std::abs(outH);
        const double envCoeff = (instMag > energyEnv) ? envAtkCoeff : envRelCoeff;
        energyEnv = flushDenormal(energyEnv + (instMag * swellGain - energyEnv) * envCoeff);

        visualPhase += kTwoPi * (f0 * 0.08) / sampleRate;
        if (visualPhase >= kTwoPi) visualPhase -= kTwoPi;

        // Auto-sleep when silent after release
        if (!gateOpen && energyEnv < 1.0e-5 && ageSamples > sleepMinAgeSamples)
        {
            active = false;
            energyEnv = 0.0;
        }

        return out;
    }

private:
    static constexpr double kMuteEnergyThreshold = 0.002;

    void setPitchTarget(int midiNote) noexcept
    {
        sliding = false;
        slideOffsetSemis = 0.0;
        targetMidi = midiNote;
        currentMidi = midiNote;
        const int newFret = std::max(0, midiNote - openMidiNote);
        if (newFret != currentFret)
        {
            currentFret = newFret;
            updateFretCache(currentFret);
        }
        currentFreqHz = midiToHz(static_cast<double>(midiNote));
        lastPitchArg = -9999.0;
    }

    void markNoteStarted(float velocity) noexcept
    {
        lastVelocity = velocity;
        active = true;
        gateOpen = true;
        ageSamples = 0;
        releaseDamp = 1.0;
        lastLoopHash = -1;
    }

    // Fresh pluck: jump to the new pitch and excite the string
    void startNote(int midiNote, float velocity, PlayMode mode, float swellMs) noexcept
    {
        setPitchTarget(midiNote);
        smoothedFreqHz = currentFreqHz;
        snapPickupTaps();
        exciter.trigger(velocity, mode, stringIndex, currentFreqHz, swellMs, false, pluckPositionFor(mode));
        markNoteStarted(velocity);
        if (pendingSlide)
            pendingSlideDelay = pickSlideDelaySamples;   // the finger starts moving just after the pick
    }

    void snapPickupTaps() noexcept
    {
        tapBetaNeck = cachedBetaNeck;
        tapBetaMid = cachedBetaMid;
        tapBetaBridge = cachedBetaBridge;
        tapNormNeck = cachedNormNeck;
        tapNormMid = cachedNormMid;
        tapNormBridge = cachedNormBridge;
    }

    // One sample of a slide. Returns the zip-noise sample; sets the per-pass loop loss.
    double advanceSlide(double& slideLoss) noexcept
    {
        slidePos += 1.0;
        const double u = std::min(1.0, slidePos / slideLen);
        // Fret k sounds while the finger is between fret wires k-1/2 .. k+1/2 of the path
        const int k = std::min(slideSteps, static_cast<int>(std::floor(u * slideSteps + 0.5)));
        if (k != slideStep)
        {
            slideStep = k;
            const int fretMidi = slideFromMidi + slideDir * k;
            const int fret = std::max(0, fretMidi - openMidiNote);
            if (fret != currentFret)
            {
                currentFret = fret;
                updateFretCache(currentFret);
            }
            tickEnv = 1.0;   // the finger crosses a fret wire
        }
        slideOffsetSemis = static_cast<double>(slideFromMidi + slideDir * slideStep - targetMidi);

        // ~2.5 dB total loss over the slide, spread over the loop passes
        const double passes = std::max(1.0, (slideLen / sampleRate) * smoothedFreqHz);
        slideLoss = std::pow(10.0, -2.5 / (20.0 * passes));

        const double env = std::sqrt(std::sin(kPi * u));
        const double noise = static_cast<double>(rng.nextBipolar());
        double zip = zipFilter.process(noise) * env * zipLevel;
        zip += noise * tickEnv * zipLevel * 0.6;
        tickEnv *= tickDecay;

        if (u >= 1.0)
        {
            sliding = false;
            slideOffsetSemis = 0.0;
        }
        return zip;
    }

    void setPendingNote(int midiNote, float velocity, PlayMode mode, float swellMs) noexcept
    {
        pendingMidi = midiNote;
        pendingVelocity = velocity;
        pendingMode = mode;
        pendingSwellMs = swellMs;
        pendingNoteOff = false;
    }

    // Writes the deferred mute gain into the delay buffers once and returns to unity gain.
    void commitMuteGain() noexcept
    {
        if (muteGainPrev != 1.0)
        {
            delayV.scale(muteGainPrev);
            delayH.scale(muteGainPrev);
        }
        muteGainPrev = 1.0;
        muteGainInv = 1.0;
    }

    // One sample of the re-pluck mute: the waveguide's cumulative gain follows a raised-cosine
    // fade from 1 to 0.005. The gain is applied lazily (reads multiply by it, writes divide by
    // it), so no per-sample buffer rescale. The buffers are scaled once when the fade ends.
    // Starts the pending note when done.
    void advanceMute() noexcept
    {
        ++mutePos;
        const double u = static_cast<double>(mutePos) / static_cast<double>(muteTotal);
        const double shaped = (u >= 1.0) ? 1.0 : (0.5 - 0.5 * std::cos(kPi * u));
        const double g = 1.0 - 0.995 * shaped;
        muteGainPrev = g;
        muteGainInv = 1.0 / g;
        if (mutePos < muteTotal)
            return;

        commitMuteGain();
        muting = false;
        lpV.reset();
        lpH.reset();
        for (auto& ap : apV)
            ap.reset();
        for (auto& ap : apH)
            ap.reset();
        startNote(pendingMidi, pendingVelocity, pendingMode, pendingSwellMs);
        if (pendingNoteOff)
        {
            pendingNoteOff = false;
            gateOpen = false;
        }
    }

    // Exactly linear up to 0.55, then a C1-smooth tanh knee to the same +-1.18 maximum as before
    static double loopCeiling(double x) noexcept
    {
        constexpr double kKnee = 0.55;
        constexpr double kSpan = 0.63;
        const double ax = std::abs(x);
        if (ax <= kKnee)
            return x;
        const double y = kKnee + kSpan * fastTanh((ax - kKnee) / kSpan);
        return (x < 0.0) ? -y : y;
    }

    // Pluck point as a fraction of the speaking length from the bridge. The hand stays near the
    // bridge pickup, so beta grows as the fretted length shrinks (partly: players also move the
    // hand toward the bridge for high notes). Small per-note variation keeps repeated notes alive.
    double pluckPositionFor(PlayMode mode) noexcept
    {
        double base = 0.115;                       // pick between the bridge and middle pickups
        if (mode == PlayMode::Finger)   base = 0.20;  // fingers over the neck-pickup side
        if (mode == PlayMode::PalmMute) base = 0.09;  // pick right next to the palm at the bridge
        const double fretRatio = std::exp2(static_cast<double>(currentFret) / 12.0);
        const double jitter = 0.018 * static_cast<double>(rng.nextBipolar());
        return clampd((base + jitter) * std::pow(fretRatio, 0.4), 0.06, 0.30);
    }

    void updateFretCache(int fret) noexcept
    {
        const double fretRatio = std::exp2(static_cast<double>(fret) * (1.0 / 12.0));
        cachedBetaNeck   = clampd(0.250 * fretRatio, 0.08, 0.48);
        cachedBetaMid    = clampd(0.160 * fretRatio, 0.06, 0.44);
        cachedBetaBridge = clampd(0.065 * fretRatio, 0.035, 0.36);

        cachedNormNeck   = 1.0 / (0.38 + 0.62 * std::sin(kPi * clampd(cachedBetaNeck * 1.4, 0.06, 0.5)));
        cachedNormMid    = 1.0 / (0.38 + 0.62 * std::sin(kPi * clampd(cachedBetaMid * 1.4, 0.06, 0.5)));
        cachedNormBridge = 1.0 / (0.38 + 0.62 * std::sin(kPi * clampd(cachedBetaBridge * 1.4, 0.06, 0.5)));
    }

    void updateLoopModel(double f0, double pmAmt, const GuitarParameters& params) noexcept
    {
        const double omega0 = kTwoPi * f0 / sampleRate;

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

        const double pitchBrightScale = std::sqrt(f0 / 110.0);
        double cutoffV = (11500.0 + 3200.0 * (1.0 - 0.10 * stringIndex)) * pitchBrightScale * bodyBrightMul;
        double cutoffH = cutoffV * 1.25;

        if (pmAmt > 0.001)
        {
            const double pmScale = std::pow(0.09, pmAmt);
            cutoffV *= pmScale;
            cutoffH *= pmScale * 1.1;
        }

        if (!gateOpen)
        {
            cutoffV *= 0.42;
            cutoffH *= 0.48;
        }

        lpV.setLowpass(clampd(cutoffV, 240.0, sampleRate * 0.44), sampleRate);
        lpH.setLowpass(clampd(cutoffH, 280.0, sampleRate * 0.44), sampleRate);

        // SR-invariant stiffness dispersion allpass coefficient
        const double gaugeStiff = (stringIndex <= 2 ? 0.048 : 0.022) * scaleTensionMul;
        const double fretStiff = 1.0 + 0.035 * static_cast<double>(currentFret);
        const double disp48 = clampd(-0.14 * gaugeStiff * fretStiff, -0.35, -0.005);
        const double srScale = 48000.0 / sampleRate;
        const double t48 = (1.0 + disp48) / (1.0 - disp48);
        const double tSr = std::tan(std::atan(t48) * srScale);
        const double dispC = clampd((tSr - 1.0) / (tSr + 1.0), -0.82, -0.002);

        for (int i = 0; i < kDispersionStages; ++i)
        {
            apV[i].setCoefficient(dispC);
            apH[i].setCoefficient(dispC * 0.85);
        }

        cachedFilterDelayV = lpV.phaseDelaySamples(omega0)
                           + static_cast<double>(kDispersionStages) * apV[0].phaseDelaySamples(omega0);
        cachedFilterDelayH = lpH.phaseDelaySamples(omega0)
                           + static_cast<double>(kDispersionStages) * apH[0].phaseDelaySamples(omega0);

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

        cachedGainV = clampd(std::pow(10.0, -3.0 / std::max(0.02, targetT60V * f0)), 0.80, 0.9993);
        cachedGainH = clampd(std::pow(10.0, -3.0 / std::max(0.02, targetT60H * f0)), 0.82, 0.9995);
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
    FastRng rng;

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

    // Precomputed SR-invariant constants & cached loop/pickup parameters
    double glideCoeff = 0.008;
    double envAtkCoeff = 0.02;
    double envRelCoeff = 0.0005;
    // Slide state (quantized glissando) + fret-noise zip
    bool sliding = false;
    double slideOffsetSemis = 0.0;
    int slideFromMidi = 40;
    int slideDir = 1;
    int slideSteps = 0;
    int slideStep = 0;
    double slidePos = 0.0;
    double slideLen = 1.0;
    Biquad zipFilter;
    double zipLevel = 0.0;
    double tickEnv = 0.0;
    double tickDecay = 0.95;

    // Smoothed pickup tap positions and gains
    double tapSmoothCoeff = 0.02;
    double tapBetaNeck = 0.250, tapBetaMid = 0.160, tapBetaBridge = 0.065;
    double tapNormNeck = 1.0, tapNormMid = 1.0, tapNormBridge = 1.0;

    // Re-pluck mute state and the note that starts when the mute ends
    bool muting = false;
    int mutePos = 0;
    int muteTotal = 72;
    double muteGainPrev = 1.0;   // current mute gain (1 when not muting)
    double muteGainInv = 1.0;
    int pendingMidi = 40;
    float pendingVelocity = 0.8f;
    PlayMode pendingMode = PlayMode::Pick;
    float pendingSwellMs = 400.0f;
    bool pendingNoteOff = false;

    // Pick-and-slide: the slide that starts once the re-picked start note has sounded
    bool pendingSlide = false;
    int pendingSlideMidi = 40;
    float pendingSlideVelocity = 0.8f;
    double pendingSlideSeconds = 0.06;
    PlayMode pendingSlideMode = PlayMode::Pick;
    int pendingSlideDelay = 0;
    uint64_t repickAgeSamples = 7200;      // 150 ms
    int pickSlideDelaySamples = 1200;      // 25 ms
    uint64_t sleepMinAgeSamples = 2880;

    double lastPitchArg = -9999.0;
    double cachedTargetHz = 82.41;
    double lastLoopFreq = -1.0;
    int lastLoopHash = -1;
    double cachedFilterDelayV = 1.0;
    double cachedFilterDelayH = 1.0;
    double cachedGainV = 0.995;
    double cachedGainH = 0.996;

    double cachedBetaNeck = 0.250, cachedBetaMid = 0.160, cachedBetaBridge = 0.065;
    double cachedNormNeck = 1.0, cachedNormMid = 1.0, cachedNormBridge = 1.0;
};

} // namespace guitarx
