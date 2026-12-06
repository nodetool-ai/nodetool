#pragma once

#include "MoogParams.h"
#include "../dsp/MoogContour.h"
#include "../dsp/MoogLadderFilter.h"
#include "../dsp/MoogMath.h"
#include "../dsp/MoogMixer.h"
#include "../dsp/MoogVco.h"

#include <cmath>
#include <cstdint>

namespace moogx {

// Complete circuit-modeled Minimoog Model D voice:
// 3 discrete VCOs -> CP3 Transistor Mixer (+ Post-VCA Overload Feedback) ->
// 4x Oversampled ZDF 24 dB/oct Transistor Ladder Filter -> VCA + Dual ADS Contours
class MoogVoice
{
public:
    void prepare(double sampleRate, uint32_t voiceIndex) noexcept
    {
        sampleRate_ = std::max(1.0, sampleRate);
        invSampleRate_ = 1.0 / sampleRate_;
        voiceIndex_ = voiceIndex;

        const uint32_t seedBase = 0x19701001u + voiceIndex * 7919u;
        osc1_.prepare(sampleRate_, false, seedBase + 11u);
        osc2_.prepare(sampleRate_, false, seedBase + 37u);
        osc3_.prepare(sampleRate_, true,  seedBase + 73u);
        noise_.prepare(seedBase + 131u);
        mixer_.prepare(sampleRate_);
        filter_.prepare(sampleRate_);
        filterEnv_.prepare(sampleRate_);
        ampEnv_.prepare(sampleRate_);
        glideSmoother_.prepare(sampleRate_, 0.0005);
        cutoffLogSmoother_.prepare(sampleRate_, 0.006);
        lastGlideOn_ = false;
        lastGlideTime_ = -1.0f;
        reset();
    }

    void reset(double initialCutoffHz = 1200.0) noexcept
    {
        osc1_.reset(0.0);
        osc2_.reset(0.17);
        osc3_.reset(0.31);
        noise_.reset();
        mixer_.reset();
        filter_.reset();
        filterEnv_.reset();
        ampEnv_.reset();
        lfoPhase_ = 0.0;
        lastVcaOut_ = 0.0f;
        activeNote_ = -1;
        held_ = false;
        sustained_ = false;
        velocity_ = 1.0f;
        targetPitch_ = 60.0;
        glideSmoother_.setTimeConstant(0.0005);
        glideSmoother_.reset(60.0);
        lastGlideOn_ = false;
        lastGlideTime_ = -1.0f;
        cutoffLogSmoother_.reset(std::log2(dsp::clampd(initialCutoffHz, 20.0, 20000.0)));
        age_ = 0;
        paraNote1_ = paraNote2_ = paraNote3_ = 60.0;
    }

    void snapCutoff(double cutoffHz) noexcept
    {
        cutoffLogSmoother_.reset(std::log2(dsp::clampd(cutoffHz, 20.0, 20000.0)));
    }

    void startNote(int midiNote, float velocity, bool retriggerEnvelopes, bool jumpPitchImmediately) noexcept
    {
        activeNote_ = midiNote;
        held_ = true;
        sustained_ = false;
        // Authentic Minimoog keyboard wasn't velocity-sensitive, so apply a very gentle, musical
        // dynamic range (0.72 .. 1.0) so MIDI controllers still feel expressive without losing Model D punch!
        velocity_ = 0.72f + 0.28f * dsp::clampf(velocity, 0.0f, 1.0f);
        targetPitch_ = static_cast<double>(midiNote);
        paraNote1_ = paraNote2_ = paraNote3_ = targetPitch_;

        if (jumpPitchImmediately)
            glideSmoother_.reset(targetPitch_);

        if (retriggerEnvelopes || !ampEnv_.isActive())
        {
            filterEnv_.noteOn(false);
            ampEnv_.noteOn(false);
        }
    }

    void setParaphonicNotes(double n1, double n2, double n3) noexcept
    {
        paraNote1_ = n1;
        paraNote2_ = n2;
        paraNote3_ = n3;
    }

    void glideToNote(int midiNote, float velocity, bool retriggerEnvelopes) noexcept
    {
        activeNote_ = midiNote;
        held_ = true;
        sustained_ = false;
        velocity_ = 0.72f + 0.28f * dsp::clampf(velocity, 0.0f, 1.0f);
        targetPitch_ = static_cast<double>(midiNote);
        if (retriggerEnvelopes)
        {
            filterEnv_.noteOn(false);
            ampEnv_.noteOn(false);
        }
    }

    void stopNote(bool sustainPedalDown = false) noexcept
    {
        held_ = false;
        if (sustainPedalDown)
        {
            sustained_ = true;
        }
        else
        {
            sustained_ = false;
            filterEnv_.noteOff();
            ampEnv_.noteOff();
        }
    }

    void releaseSustain() noexcept
    {
        if (sustained_)
        {
            sustained_ = false;
            if (!held_)
            {
                filterEnv_.noteOff();
                ampEnv_.noteOff();
            }
        }
    }

    bool isActive() const noexcept { return ampEnv_.isActive() || held_ || sustained_; }
    bool isHeld() const noexcept { return held_; }
    bool isSustained() const noexcept { return sustained_; }
    int  getActiveNote() const noexcept { return activeNote_; }
    uint64_t getAge() const noexcept { return age_; }
    void setAge(uint64_t a) noexcept { age_ = a; }
    float getOverloadLed() const noexcept { return mixer_.getOverloadLed(); }

    // Render one mono sample for this voice
    inline float processSample(const SynthParams& p,
                               double pitchBendSemitones,
                               bool paraphonicMode) noexcept
    {
        if (!ampEnv_.isActive() && !held_ && !sustained_)
        {
            lastVcaOut_ = 0.0f;
            return 0.0f;
        }

        // Exponential RC glide (portamento) — only recompute std::exp when glide params change!
        const bool glideActive = (p.glideOn && p.glideTime > 0.001f);
        if (glideActive != lastGlideOn_ || (glideActive && std::fabs(p.glideTime - lastGlideTime_) > 1.0e-6f))
        {
            lastGlideOn_ = glideActive;
            lastGlideTime_ = p.glideTime;
            if (glideActive)
            {
                const double glideSec = 0.004 * std::pow(450.0, static_cast<double>(p.glideTime));
                glideSmoother_.setTimeConstant(glideSec);
            }
            else
            {
                glideSmoother_.setTimeConstant(0.0005); // Crisp instant pitch without zipper click
            }
        }

        const double glidedMidi = glideSmoother_.process(targetPitch_);
        const double totalGlobalSemi = static_cast<double>(p.masterTune) + pitchBendSemitones;

        // Dedicated triangle LFO for optional non-Osc3 vibrato/filter-mod
        const double lfoFreq = dsp::clampd(static_cast<double>(p.lfoRate), 0.1, 25.0);
        lfoPhase_ += lfoFreq * invSampleRate_;
        if (lfoPhase_ >= 1.0) lfoPhase_ -= 1.0;
        const float lfoTri = (lfoPhase_ < 0.5)
                                 ? static_cast<float>(4.0 * lfoPhase_ - 1.0)
                                 : static_cast<float>(3.0 - 4.0 * lfoPhase_);

        // Noise generator (always runs so it can feed both Mixer and Mod Mix)
        const float noiseSample = noise_.process(p.noisePink);

        // Compute base frequencies (Paraphonic mode routes 3 distinct notes to Osc 1/2/3!)
        const double midi1 = paraphonicMode ? paraNote1_ : glidedMidi;
        const double midi2 = paraphonicMode ? paraNote2_ : glidedMidi;
        const double midi3 = paraphonicMode ? paraNote3_ : glidedMidi;

        const double baseHz1 = 440.0 * std::pow(2.0, (midi1 - 69.0 + totalGlobalSemi) / 12.0);
        const double baseHz2 = 440.0 * std::pow(2.0, (midi2 - 69.0 + totalGlobalSemi) / 12.0);
        const double baseHz3 = 440.0 * std::pow(2.0, (midi3 - 69.0 + totalGlobalSemi) / 12.0);

        // Osc 3 runs first so its instantaneous signal can modulate Osc 1 & 2 Pitch and Filter Cutoff!
        const double driftAmt = static_cast<double>(p.analogDrift);
        const double f3 = osc3_.computeFrequency(baseHz3,
                                                 static_cast<dsp::VcoRange>(p.osc3Range),
                                                 static_cast<double>(p.osc3Freq),
                                                 0.0,
                                                 p.osc3KbdCtrl,
                                                 driftAmt);
        const float s3 = osc3_.process(f3, static_cast<dsp::VcoWaveform>(p.osc3Wave));

        // Mod Mix blends Osc 3 (0.0) and Noise or Dedicated LFO (1.0)
        const float altMod = p.modAltNoise ? noiseSample : lfoTri;
        const float modSource = s3 * (1.0f - p.modMix) + altMod * p.modMix;
        const double modDepth = static_cast<double>(dsp::clampf(p.modWheel, 0.0f, 1.0f));

        // Oscillator pitch modulation (up to +/- 3.5 semitones at full mod wheel; subtle vibrato at 0.15-0.35)
        const double oscModSemi = p.oscModOn ? (static_cast<double>(modSource) * modDepth * 3.5) : 0.0;

        const double f1 = osc1_.computeFrequency(baseHz1,
                                                 static_cast<dsp::VcoRange>(p.osc1Range),
                                                 0.0,
                                                 oscModSemi,
                                                 true,
                                                 driftAmt);
        const double f2 = osc2_.computeFrequency(baseHz2,
                                                 static_cast<dsp::VcoRange>(p.osc2Range),
                                                 static_cast<double>(p.osc2Freq),
                                                 oscModSemi,
                                                 true,
                                                 driftAmt);

        const float s1 = osc1_.process(f1, static_cast<dsp::VcoWaveform>(p.osc1Wave));
        const float s2 = osc2_.process(f2, static_cast<dsp::VcoWaveform>(p.osc2Wave));

        // CP3 Discrete Transistor Mixer + Post-VCA Overload Feedback Loop
        dsp::MoogMixer::Inputs mixIn;
        mixIn.osc1 = s1;
        mixIn.osc2 = s2;
        mixIn.osc3 = s3;
        mixIn.noise = noiseSample;
        mixIn.feedback = lastVcaOut_;

        dsp::MoogMixer::Settings mixSet;
        mixSet.osc1Level = p.mixOsc1Vol;
        mixSet.osc1On = p.mixOsc1On;
        mixSet.osc2Level = p.mixOsc2Vol;
        mixSet.osc2On = p.mixOsc2On;
        mixSet.osc3Level = p.mixOsc3Vol;
        mixSet.osc3On = p.mixOsc3On;
        mixSet.noiseLevel = p.mixNoiseVol;
        mixSet.noiseOn = p.mixNoiseOn;
        mixSet.overloadLevel = p.mixOverloadVol;
        mixSet.overloadOn = p.mixOverloadOn;

        const float mixerOut = mixer_.process(mixIn, mixSet);

        // Dual Authentic Minimoog ADS Contours
        const double fEnv = filterEnv_.process(p.fEnvAttack, p.fEnvDecay, p.fEnvSustain, p.decaySwitchOn);
        const double aEnv = ampEnv_.process(p.aEnvAttack, p.aEnvDecay, p.aEnvSustain, p.decaySwitchOn);

        // Smooth base cutoff in log2/octave space to eliminate zipper noise with perceptually uniform sweeps
        const double targetLog2Cut = std::log2(dsp::clampd(static_cast<double>(p.filterCutoff), 20.0, 20000.0));
        const double baseLog2Cut = cutoffLogSmoother_.process(targetLog2Cut);

        // Keyboard Tracking: KBD CTRL 1 = 1/3, KBD CTRL 2 = 2/3, both = 1.0 (exact 12-TET pitch tracking!)
        const double kbdTrack = (p.filterKbd1 ? (1.0 / 3.0) : 0.0)
                                + (p.filterKbd2 ? (2.0 / 3.0) : 0.0);
        const double kbdOctaves = kbdTrack * (glidedMidi - 69.0) / 12.0;

        // Filter Contour opens cutoff up to +6.5 octaves
        const double envOctaves = fEnv * static_cast<double>(p.filterContour) * 6.5;

        // Audio-rate / LFO Filter FM when FILTER MOD switch is ON (up to +/- 3.8 octaves!)
        const double fmOctaves = p.filterModOn
                                     ? (static_cast<double>(modSource) * modDepth * 3.8)
                                     : 0.0;

        const double modCutoffHz = std::exp2(baseLog2Cut + kbdOctaves + envOctaves + fmOctaves);

        // 4x Oversampled ZDF Nonlinear 24 dB/oct Transistor Ladder Filter
        const double bassComp = p.filterBassComp ? 0.32 : 0.0;
        const float filtered = filter_.process(mixerOut, modCutoffHz, static_cast<double>(p.filterEmphasis), bassComp);

        // Final discrete VCA (gentle analog saturation on peaks + contour amplitude)
        const float vcaOut = dsp::fastTanh(filtered * static_cast<float>(aEnv) * velocity_ * 1.15f);
        lastVcaOut_ = vcaOut;
        return vcaOut;
    }

private:
    double sampleRate_ = 48000.0;
    double invSampleRate_ = 1.0 / 48000.0;
    uint32_t voiceIndex_ = 0;

    dsp::MoogVco osc1_;
    dsp::MoogVco osc2_;
    dsp::MoogVco osc3_;
    dsp::MoogNoise noise_;
    dsp::MoogMixer mixer_;
    dsp::MoogLadderFilter filter_;
    dsp::MoogContour filterEnv_;
    dsp::MoogContour ampEnv_;
    dsp::OnePoleSmoother glideSmoother_;
    dsp::OnePoleSmoother cutoffLogSmoother_;
    bool lastGlideOn_ = false;
    float lastGlideTime_ = -1.0f;

    double lfoPhase_ = 0.0;
    float lastVcaOut_ = 0.0f;
    int activeNote_ = -1;
    bool held_ = false;
    bool sustained_ = false;
    float velocity_ = 1.0f;
    double targetPitch_ = 60.0;
    double paraNote1_ = 60.0, paraNote2_ = 60.0, paraNote3_ = 60.0;
    uint64_t age_ = 0;
};

} // namespace moogx
