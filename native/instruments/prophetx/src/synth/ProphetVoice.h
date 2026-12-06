#pragma once

#include "../dsp/DspUtils.h"
#include "../dsp/ProphetEnv.h"
#include "../dsp/ProphetFilter.h"
#include "../dsp/ProphetVco.h"
#include "ProphetParams.h"

#include <cmath>
#include <cstdint>

namespace prophetx
{

// Per-voice factory calibration tolerances (scaled by the VINTAGE knob)
struct VoiceCalibration
{
    float oscASemis    = 0.0f; // ±0.12 semitones (±12 cents) at Vintage = 1.0
    float oscBSemis    = 0.0f; // ±0.14 semitones (±14 cents)
    float cutoffSemis  = 0.0f; // ±1.6 semitones (~±9.5% Hz)
    float resOffset    = 0.0f; // ±0.045 resonance variance
    float filtEnvScale = 0.0f; // ±0.14 envelope speed offset
    float ampEnvScale  = 0.0f; // ±0.11 envelope speed offset
    float driftRateHz  = 0.1f; // Slow thermal analog drift rate
    float driftPhase   = 0.0f; // Initial thermal phase
    float vintagePan   = 0.0f; // Subtle stereo pan (-1..+1) scaled softly by Vintage
};

class ProphetVoice
{
public:
    void prepare(double sampleRate, int voiceIdx, const VoiceCalibration& calibration) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        invSr = 1.0 / sr;
        voiceIndex = voiceIdx;
        cal = calibration;

        vco.prepare(sr);
        filtEnv.prepare(sr);
        ampEnv.prepare(sr);
        filter.prepare(sr, 0x19780001u + static_cast<uint32_t>(voiceIdx) * 0x9E3779B9u);
        dcBlocker.prepare(sr);
        stealFadeCoeff = static_cast<float>(std::exp(-4.60517 / (0.003 * sr))); // ~3 ms anti-click steal fadeout
        driftPhase = cal.driftPhase;

        reset();
    }

    void reset() noexcept
    {
        active = false;
        held = false;
        sustained = false;
        midiNote = -1;
        targetNote = 60.0f;
        currentNote = 60.0f;
        velocity = 1.0f;
        noteAge = 0;
        unisonDetuneSemis = 0.0f;
        unisonPan = 0.0f;
        prevOscBMod = 0.0f;
        driftPhase = cal.driftPhase;
        lastVcaOut = 0.0f;
        stealFadeResidual = 0.0f;

        vco.reset(0.0, 0.0);
        filtEnv.reset();
        ampEnv.reset();
        filter.reset();
        dcBlocker.reset();
    }

    void noteOn(int note,
                float vel,
                uint64_t ageStamp,
                float startGlideFromNote,
                bool hasPriorNote,
                float uniDetuneSemis,
                float uniPan,
                bool resetPhases) noexcept
    {
        const bool isSteal = (active && midiNote != note);
        if (isSteal)
        {
            stealFadeResidual = dsp::clampf(stealFadeResidual + lastVcaOut, -1.5f, 1.5f);
            filtEnv.reset();
            ampEnv.reset();
            filter.reset();
            dcBlocker.reset();
        }

        midiNote = note;
        targetNote = static_cast<float>(note);
        if (!hasPriorNote)
            currentNote = targetNote;
        else
            currentNote = startGlideFromNote;

        velocity = dsp::clampf(vel, 0.01f, 1.0f);
        noteAge = ageStamp;
        unisonDetuneSemis = uniDetuneSemis;
        unisonPan = uniPan;
        active = true;
        held = true;
        sustained = false;

        if (resetPhases)
        {
            // Slight deterministic analog phase offset per voice for natural chorus richness in Unison
            const double pOff = static_cast<double>(voiceIndex) * 0.137;
            vco.reset(pOff, pOff * 0.73);
        }

        filtEnv.noteOn(false);
        ampEnv.noteOn(false);
    }

    // Legato pitch retarget in Unison mode (glides without clicking envelopes)
    void legatoRetarget(int note, float vel, uint64_t ageStamp) noexcept
    {
        midiNote = note;
        targetNote = static_cast<float>(note);
        velocity = dsp::clampf(vel, 0.01f, 1.0f);
        noteAge = ageStamp;
        held = true;
        sustained = false;
    }

    void noteOff(bool sustainPedalDown) noexcept
    {
        held = false;
        if (sustainPedalDown)
        {
            sustained = true;
            return;
        }
        sustained = false;
        filtEnv.noteOff();
        ampEnv.noteOff();
    }

    void releaseSustain() noexcept
    {
        if (sustained)
        {
            sustained = false;
            if (!held)
            {
                filtEnv.noteOff();
                ampEnv.noteOff();
            }
        }
    }

    bool isActive() const noexcept { return active; }
    bool isHeld() const noexcept { return held; }
    bool isSustained() const noexcept { return sustained; }
    int getMidiNote() const noexcept { return midiNote; }
    uint64_t getAge() const noexcept { return noteAge; }
    float getEnvLevel() const noexcept { return ampEnv.getLevel(); }

    struct StereoSample
    {
        float left = 0.0f;
        float right = 0.0f;
    };

    StereoSample process(const ProphetParams& p,
                         float pitchBendSemis,
                         float wheelModSignal,
                         float globalNoise) noexcept
    {
        if (!active)
            return { 0.0f, 0.0f };

        const float vint = dsp::clampf(p.vintage, 0.0f, 1.0f);

        // 1. Slow analog thermal pitch drift (only active when Vintage > 0)
        driftPhase += static_cast<double>(cal.driftRateHz) * invSr;
        if (driftPhase >= 1.0) driftPhase -= 1.0;
        const float thermalSemis = (vint > 1.0e-4f)
            ? static_cast<float>(std::sin(dsp::kTwoPi * driftPhase)) * 0.035f * vint
            : 0.0f;

        // 2. Portamento / Glide
        if (p.glide <= 0.001f)
        {
            currentNote = targetNote;
        }
        else
        {
            // 4 ms .. 1.8 s exponential glide time
            const float glideSec = 0.004f * std::pow(450.0f, dsp::clampf(p.glide, 0.0f, 1.0f));
            const float gCoeff = static_cast<float>(1.0 - std::exp(-1.0 / (static_cast<double>(glideSec) * sr)));
            currentNote += gCoeff * (targetNote - currentNote);
        }

        // 3. Dual Analog Envelopes (CEM3310 exponential RC)
        const float fScale = 1.0f + cal.filtEnvScale * vint;
        const float aScale = 1.0f + cal.ampEnvScale * vint;

        const float filtEnvVal = filtEnv.process(p.filterAttack, p.filterDecay, p.filterSustain, p.filterRelease, fScale);
        const float ampEnvVal  = ampEnv.process(p.ampAttack, p.ampDecay, p.ampSustain, p.ampRelease, aScale);

        if (!ampEnv.isActive() && std::abs(stealFadeResidual) < 1.0e-6f)
        {
            active = false;
            lastVcaOut = 0.0f;
            stealFadeResidual = 0.0f;
            return { 0.0f, 0.0f };
        }

        // 4. POLY-MOD Modulation Signal (per-voice!)
        //    Sources: Filter Envelope (unipolar 0..1 * bipolar knob) + OSC B (bipolar -1..+1 * bipolar knob)
        const float polyModSig = p.polyFiltEnv * filtEnvVal + p.polyOscB * prevOscBMod;

        // 5. Compute OSC B frequency
        const float wheelFreqB = p.wheelDestFreqB ? (wheelModSignal * 7.0f) : 0.0f; // ±7 semitones max vibrato/mod
        double freqBHz = 0.0;
        if (p.oscBLoFreq)
        {
            // Sub-audio LFO range (~0.08 Hz .. 35 Hz) controlled by Osc B Freq + Fine
            const float normB = dsp::clampf((p.oscBFreq + 24.0f) / 48.0f + p.oscBFine * 0.04f, 0.0f, 1.0f);
            double baseLo = 0.08 * std::pow(35.0 / 0.08, static_cast<double>(normB));
            if (p.oscBKbd)
                baseLo *= dsp::semitonesToRatioD(static_cast<double>(currentNote - 60.0f) * 0.5);
            freqBHz = baseLo * dsp::semitonesToRatioD(static_cast<double>(wheelFreqB));
        }
        else
        {
            const float baseNoteB = p.oscBKbd ? currentNote : 60.0f;
            const float noteB = baseNoteB
                              + p.oscBFreq
                              + p.oscBFine
                              + (p.oscBKbd ? (pitchBendSemis + unisonDetuneSemis) : 0.0f)
                              + cal.oscBSemis * vint
                              + thermalSemis * 1.15f
                              + wheelFreqB;
            freqBHz = dsp::midiToHzD(static_cast<double>(noteB));
        }

        // 6. Compute OSC A frequency (with Poly-Mod FREQ A & Wheel-Mod FREQ A)
        const float polyFreqA  = p.polyDestFreqA  ? (polyModSig * 36.0f) : 0.0f; // ±3 octaves FM / Sync sweeps!
        const float wheelFreqA = p.wheelDestFreqA ? (wheelModSignal * 7.0f) : 0.0f;
        const float noteA = currentNote
                          + p.oscAFreq
                          + pitchBendSemis
                          + unisonDetuneSemis
                          + cal.oscASemis * vint
                          + thermalSemis
                          + wheelFreqA
                          + polyFreqA;
        const double freqAHz = dsp::midiToHzD(static_cast<double>(dsp::clampf(noteA, -24.0f, 148.0f)));

        // 7. Pulse Widths (with Poly-Mod PW A & Wheel-Mod PW A/B)
        const float pwA = dsp::clampf(p.oscAPw
                                      + (p.polyDestPwA  ? (polyModSig * 0.42f) : 0.0f)
                                      + (p.wheelDestPwA ? (wheelModSignal * 0.38f) : 0.0f),
                                      0.04f, 0.96f);

        const float pwB = dsp::clampf(p.oscBPw
                                      + (p.wheelDestPwB ? (wheelModSignal * 0.38f) : 0.0f),
                                      0.04f, 0.96f);

        // 8. Dual VCO synthesis (OSC B syncs OSC A when oscASync is active)
        const auto vcoOut = vco.process(freqAHz, freqBHz,
                                        p.oscASaw, p.oscAPulse, static_cast<double>(pwA), p.oscASync,
                                        p.oscBSaw, p.oscBTri, p.oscBPulse, static_cast<double>(pwB));
        prevOscBMod = vcoOut.oscBMod;

        // 9. Mixer with subtle analog summing warmth
        const float rawMix = vcoOut.oscA * p.mixOscA
                           + vcoOut.oscB * p.mixOscB
                           + globalNoise * p.mixNoise * 0.85f;
        const float mixerOut = dsp::fastTanh(rawMix * 0.65f) * 1.15f;

        // 10. Filter Cutoff & Resonance (REV 2 SSM2040 / REV 3 CEM3320)
        // Base cutoff: 20 Hz .. 20 kHz exponential
        const float baseCutoffHz = 20.0f * std::pow(1000.0f, dsp::clampf(p.filterCutoff, 0.0f, 1.0f));

        // Velocity scaling (optional subtle expressiveness)
        const float velSens = dsp::clampf(p.velocitySens, 0.0f, 1.0f);
        const float filtVel = 1.0f - velSens * 0.55f + velSens * 0.55f * velocity;
        const float ampVel  = 1.0f - velSens * 0.65f + velSens * 0.65f * velocity;

        // Keyboard tracking: 0 = OFF, 1 = HALF (0.5), 2 = FULL (1.0)
        const float kbdFactor = (p.filterKbd == 2) ? 1.0f : ((p.filterKbd == 1) ? 0.5f : 0.0f);
        const float kbdSemis = (currentNote - 60.0f) * kbdFactor;

        // Envelope amount (+7 octaves max), Poly-Mod Filter (±4 octaves audio-rate FM!), Wheel-Mod (±2 octaves)
        const float envSemis   = p.filterEnvAmt * filtEnvVal * filtVel * 84.0f;
        const float polyFilt   = p.polyDestFilter  ? (polyModSig * 48.0f) : 0.0f;
        const float wheelFilt  = p.wheelDestFilter ? (wheelModSignal * 24.0f) : 0.0f;
        const float vintCutoff = cal.cutoffSemis * vint;

        const float totalCutoffSemis = kbdSemis + envSemis + polyFilt + wheelFilt + vintCutoff;
        const float cutoffHz = dsp::clampf(baseCutoffHz * dsp::semitonesToRatio(totalCutoffSemis), 18.0f, 20000.0f);

        const float res = dsp::clampf(p.filterRes + cal.resOffset * vint, 0.0f, 1.0f);
        const auto rev = (p.filterRev == 0) ? dsp::ProphetFilter::Revision::Rev2_SSM2040
                                            : dsp::ProphetFilter::Revision::Rev3_CEM3320;

        const float filtOut = filter.process(mixerOut, cutoffHz, res, rev);

        // 11. DC Blocker immediately after asymmetric Rev2/Rev3 filter (before VCA so DC never modulates envelope!)
        const float filtClean = dcBlocker.process(filtOut);
        float vcaOut = filtClean * ampEnvVal * ampVel;
        if (stealFadeResidual != 0.0f)
        {
            vcaOut += stealFadeResidual;
            stealFadeResidual = dsp::flushDenormal(stealFadeResidual * stealFadeCoeff);
        }
        lastVcaOut = vcaOut;

        // 12. Stereo Placement (subtle Unison pan spread + gentle Vintage card stereo aura)
        const float pan = dsp::clampf(unisonPan + cal.vintagePan * vint * 0.22f, -0.85f, 0.85f);
        const float angle = (pan * 0.5f + 0.5f) * (dsp::kPiF * 0.5f);
        const float gainL = std::cos(angle) * 1.41421356f;
        const float gainR = std::sin(angle) * 1.41421356f;

        return { vcaOut * gainL, vcaOut * gainR };
    }

private:
    double sr = 48000.0;
    double invSr = 1.0 / 48000.0;
    int voiceIndex = 0;
    VoiceCalibration cal;

    bool active = false;
    bool held = false;
    bool sustained = false;
    int midiNote = -1;
    float targetNote = 60.0f;
    float currentNote = 60.0f;
    float velocity = 1.0f;
    uint64_t noteAge = 0;
    float unisonDetuneSemis = 0.0f;
    float unisonPan = 0.0f;
    float prevOscBMod = 0.0f;
    double driftPhase = 0.0;
    float lastVcaOut = 0.0f;
    float stealFadeResidual = 0.0f;
    float stealFadeCoeff = 0.96f;

    dsp::ProphetVcoPair vco;
    dsp::ProphetEnv filtEnv;
    dsp::ProphetEnv ampEnv;
    dsp::ProphetFilter filter;
    dsp::DcBlocker dcBlocker;
};

} // namespace prophetx
