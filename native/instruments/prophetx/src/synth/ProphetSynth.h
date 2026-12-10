#pragma once

#include "../dsp/DspUtils.h"
#include "../dsp/ProphetFx.h"
#include "../dsp/ProphetLfo.h"
#include "ProphetParams.h"
#include "ProphetVoice.h"

#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>

namespace prophetx
{

// Complete PROPHET-X 5 Polyphonic Synthesizer Engine (5-Voice Authentic / 10-Voice Prophet-10 Mode)
//
// Features:
//   - Authentic 5-voice polyphony (default) + selectable 10-voice Prophet-10 mode
//   - Classic Unison mode with controllable detune spread, stereo width, and last-note priority
//   - Per-voice Vintage calibration tolerances (VCO tuning, VCF cutoff/res, ADSR timing, slow drift)
//   - Global LFO & White Noise -> WHEEL-MOD matrix (CC1 Mod Wheel + initial amount)
//   - Pitch Bend (±2 semitones classic Prophet wheel), Sustain Pedal (CC64), All Notes Off
//   - Companion bypassable BBD Chorus + Tape Delay + Vintage Plate Reverb
class ProphetSynth
{
public:
    static constexpr int kMaxVoices = 10;
    static constexpr size_t kMaxUnisonStack = 64;

    ProphetSynth() noexcept
    {
        initCalibrations();
    }

    void prepare(double sampleRate) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        lfo.prepare(sr);
        fx.prepare(sr);

        for (int i = 0; i < kMaxVoices; ++i)
            voices[static_cast<size_t>(i)].prepare(sr, i, calibrations[static_cast<size_t>(i)]);

        cutoffSmoother.prepare(sr, 6.0);
        resSmoother.prepare(sr, 6.0);
        volSmoother.prepare(sr, 10.0);
        modWheelSmoother.prepare(sr, 8.0);
        pitchBendSmoother.prepare(sr, 6.0);
        mixOscASmoother.prepare(sr, 10.0);
        mixOscBSmoother.prepare(sr, 10.0);
        mixNoiseSmoother.prepare(sr, 10.0);
        filtEnvAmtSmoother.prepare(sr, 10.0);
        oscAPwSmoother.prepare(sr, 10.0);
        oscBPwSmoother.prepare(sr, 10.0);
        unisonDetuneSmoother.prepare(sr, 10.0);

        paramsInitialized = false;
        reset();
    }

    void reset() noexcept
    {
        lfo.reset();
        dsp::ProphetFx::Settings fxSet;
        fxSet.chorusOn      = params.fxChorusOn;
        fxSet.chorusMix     = params.fxChorusMix;
        fxSet.delayOn       = params.fxDelayOn;
        fxSet.delayTime     = params.fxDelayTime;
        fxSet.delayFeedback = params.fxDelayFeedback;
        fxSet.delayMix      = params.fxDelayMix;
        fxSet.reverbOn      = params.fxReverbOn;
        fxSet.reverbSize    = params.fxReverbSize;
        fxSet.reverbMix     = params.fxReverbMix;
        fx.reset(&fxSet);

        for (auto& v : voices)
            v.reset();

        sustainPedal = false;
        pitchBendNorm = 0.0f;
        modWheelNorm = 0.0f;
        lastPlayedNote = 60.0f;
        hasPlayedAnyNote = false;
        noteCounter = 0;
        roundRobinCursor = 0;
        unisonNoteCount = 0;

        cutoffSmoother.reset(params.filterCutoff);
        resSmoother.reset(params.filterRes);
        volSmoother.reset(params.masterVolume);
        modWheelSmoother.reset(0.0f);
        pitchBendSmoother.reset(0.0f);
        mixOscASmoother.reset(params.mixOscA);
        mixOscBSmoother.reset(params.mixOscB);
        mixNoiseSmoother.reset(params.mixNoise);
        filtEnvAmtSmoother.reset(params.filterEnvAmt);
        oscAPwSmoother.reset(params.oscAPw);
        oscBPwSmoother.reset(params.oscBPw);
        unisonDetuneSmoother.reset(params.unisonDetune);
        activeVoiceMask.store(0u, std::memory_order_relaxed);
        activeVoiceLimitAtomic.store((params.voiceMode == 1) ? 10 : 5, std::memory_order_relaxed);
    }

    void setParams(const ProphetParams& newParams) noexcept
    {
        const bool wasUnison = params.unison;
        const int oldMaxV = (params.voiceMode == 1) ? 10 : 5;
        params = newParams;
        if (!paramsInitialized)
        {
            // First real parameter set after prepare(): snap, do not glide from defaults.
            cutoffSmoother.reset(params.filterCutoff);
            resSmoother.reset(params.filterRes);
            volSmoother.reset(params.masterVolume);
            mixOscASmoother.reset(params.mixOscA);
            mixOscBSmoother.reset(params.mixOscB);
            mixNoiseSmoother.reset(params.mixNoise);
            filtEnvAmtSmoother.reset(params.filterEnvAmt);
            oscAPwSmoother.reset(params.oscAPw);
            oscBPwSmoother.reset(params.oscBPw);
            unisonDetuneSmoother.reset(params.unisonDetune);
            paramsInitialized = true;
        }
        const int newMaxV = (params.voiceMode == 1) ? 10 : 5;
        activeVoiceLimitAtomic.store(newMaxV, std::memory_order_relaxed);

        // If switching between Unison and Poly, or shrinking 10V -> 5V, cleanly release extra voices (zero click)
        if (wasUnison != params.unison)
        {
            allNotesOff();
        }
        else if (newMaxV < oldMaxV)
        {
            for (int i = newMaxV; i < kMaxVoices; ++i)
                voices[static_cast<size_t>(i)].noteOff(false);
        }
    }

    const ProphetParams& getParams() const noexcept { return params; }

    int getActiveVoiceLimit() const noexcept
    {
        return activeVoiceLimitAtomic.load(std::memory_order_relaxed);
    }

    // MIDI / Performance inputs
    void noteOn(int midiNote, float velocity) noexcept
    {
        if (velocity <= 0.0f)
        {
            noteOff(midiNote);
            return;
        }

        const int vCount = getActiveVoiceLimit();
        ++noteCounter;

        if (params.unison)
        {
            // Push note onto fixed-capacity mono unison stack (zero allocation)
            removeUnisonNote(midiNote);
            if (unisonNoteCount < kMaxUnisonStack)
                unisonNoteStack[unisonNoteCount++] = midiNote;
            else
            {
                for (size_t i = 1; i < kMaxUnisonStack; ++i)
                    unisonNoteStack[i - 1] = unisonNoteStack[i];
                unisonNoteStack[kMaxUnisonStack - 1] = midiNote;
            }

            const bool anyHeld = hasAnyHeldVoice(vCount);
            const float maxDetuneSemis = 0.35f * dsp::clampf(params.unisonDetune, 0.0f, 1.0f); // up to ±35 cents

            for (int i = 0; i < vCount; ++i)
            {
                auto& v = voices[static_cast<size_t>(i)];
                // Symmetric detune & stereo spread across stacked voices
                const float norm = (vCount > 1)
                    ? (2.0f * static_cast<float>(i) / static_cast<float>(vCount - 1) - 1.0f)
                    : 0.0f;
                const float detune = norm * maxDetuneSemis;
                const float pan = norm * 0.65f * dsp::clampf(params.unisonDetune + 0.25f, 0.0f, 1.0f);

                if (anyHeld && params.glide > 0.01f)
                    v.legatoRetarget(midiNote, velocity, noteCounter);
                else
                    v.noteOn(midiNote, velocity, noteCounter, lastPlayedNote, hasPlayedAnyNote, detune, pan, !anyHeld);
            }
        }
        else
        {
            // Check if same note is already sounding -> retrigger that voice cleanly
            int chosen = -1;
            for (int i = 0; i < vCount; ++i)
            {
                if (voices[static_cast<size_t>(i)].isActive() && voices[static_cast<size_t>(i)].getMidiNote() == midiNote)
                {
                    chosen = i;
                    break;
                }
            }

            // Otherwise find an inactive voice using classic Prophet-5 round-robin allocation
            if (chosen < 0)
            {
                for (int offset = 0; offset < vCount; ++offset)
                {
                    const int idx = (roundRobinCursor + offset) % vCount;
                    if (!voices[static_cast<size_t>(idx)].isActive())
                    {
                        chosen = idx;
                        roundRobinCursor = (idx + 1) % vCount;
                        break;
                    }
                }
            }

            // Otherwise steal the oldest released voice, or oldest held voice if all are held
            if (chosen < 0)
            {
                uint64_t oldestReleasedAge = UINT64_MAX;
                int oldestReleasedIdx = -1;
                uint64_t oldestAnyAge = UINT64_MAX;
                int oldestAnyIdx = 0;

                for (int i = 0; i < vCount; ++i)
                {
                    const auto& v = voices[static_cast<size_t>(i)];
                    if (!v.isHeld() && v.getAge() < oldestReleasedAge)
                    {
                        oldestReleasedAge = v.getAge();
                        oldestReleasedIdx = i;
                    }
                    if (v.getAge() < oldestAnyAge)
                    {
                        oldestAnyAge = v.getAge();
                        oldestAnyIdx = i;
                    }
                }
                chosen = (oldestReleasedIdx >= 0) ? oldestReleasedIdx : oldestAnyIdx;
                roundRobinCursor = (chosen + 1) % vCount;
            }

            voices[static_cast<size_t>(chosen)].noteOn(midiNote,
                                                       velocity,
                                                       noteCounter,
                                                       lastPlayedNote,
                                                       hasPlayedAnyNote,
                                                       0.0f,
                                                       0.0f,
                                                       false);
        }

        lastPlayedNote = static_cast<float>(midiNote);
        hasPlayedAnyNote = true;
    }

    void noteOff(int midiNote) noexcept
    {
        const int vCount = getActiveVoiceLimit();

        if (params.unison)
        {
            removeUnisonNote(midiNote);

            if (unisonNoteCount > 0)
            {
                // Return to previously held note (classic mono unison last-note priority)
                const int prevNote = unisonNoteStack[unisonNoteCount - 1];
                for (int i = 0; i < vCount; ++i)
                    voices[static_cast<size_t>(i)].legatoRetarget(prevNote, 0.85f, ++noteCounter);
                lastPlayedNote = static_cast<float>(prevNote);
            }
            else
            {
                for (int i = 0; i < vCount; ++i)
                    voices[static_cast<size_t>(i)].noteOff(sustainPedal);
            }
        }
        else
        {
            for (int i = 0; i < vCount; ++i)
            {
                auto& v = voices[static_cast<size_t>(i)];
                if (v.isActive() && v.getMidiNote() == midiNote && v.isHeld())
                    v.noteOff(sustainPedal);
            }
        }
    }

    void setSustainPedal(bool down) noexcept
    {
        sustainPedal = down;
        if (!down)
        {
            for (auto& v : voices)
                v.releaseSustain();
        }
    }

    void setPitchBend(float normalizedMinus1To1) noexcept
    {
        pitchBendNorm = dsp::clampf(normalizedMinus1To1, -1.0f, 1.0f);
    }

    void setModWheel(float normalized0To1) noexcept
    {
        modWheelNorm = dsp::clampf(normalized0To1, 0.0f, 1.0f);
    }

    float getPitchBend() const noexcept { return pitchBendNorm; }
    float getModWheel() const noexcept { return modWheelNorm; }

    void allNotesOff() noexcept
    {
        sustainPedal = false;
        unisonNoteCount = 0;
        for (auto& v : voices)
            v.noteOff(false);
    }

    // All Sound Off: silence voices and FX tails (chorus, delay, reverb) at once.
    void allSoundOff() noexcept
    {
        allNotesOff();
        for (auto& v : voices)
            v.reset();
        dsp::ProphetFx::Settings fxSet;
        fxSet.chorusOn      = params.fxChorusOn;
        fxSet.chorusMix     = params.fxChorusMix;
        fxSet.delayOn       = params.fxDelayOn;
        fxSet.delayTime     = params.fxDelayTime;
        fxSet.delayFeedback = params.fxDelayFeedback;
        fxSet.delayMix      = params.fxDelayMix;
        fxSet.reverbOn      = params.fxReverbOn;
        fxSet.reverbSize    = params.fxReverbSize;
        fxSet.reverbMix     = params.fxReverbMix;
        fx.reset(&fxSet);
        activeVoiceMask.store(0u, std::memory_order_relaxed);
    }

    void renderSample(float& outLeft, float& outRight) noexcept
    {
        // Smooth key continuous performance & filter controls
        ProphetParams p = params;
        p.filterCutoff = cutoffSmoother.process(params.filterCutoff);
        p.filterRes    = resSmoother.process(params.filterRes);
        p.mixOscA      = mixOscASmoother.process(params.mixOscA);
        p.mixOscB      = mixOscBSmoother.process(params.mixOscB);
        p.mixNoise     = mixNoiseSmoother.process(params.mixNoise);
        p.filterEnvAmt = filtEnvAmtSmoother.process(params.filterEnvAmt);
        p.oscAPw       = oscAPwSmoother.process(params.oscAPw);
        p.oscBPw       = oscBPwSmoother.process(params.oscBPw);
        p.unisonDetune = unisonDetuneSmoother.process(params.unisonDetune);

        const float pitchBendSemis = pitchBendSmoother.process(pitchBendNorm) * 2.0f; // Classic ±2 semitone Prophet wheel
        const float modWheelVal    = modWheelSmoother.process(modWheelNorm);

        // Global LFO & White Noise
        const auto lfoOut = lfo.process(p.lfoFreq, p.lfoSaw, p.lfoTri, p.lfoSqr);

        // WHEEL-MOD source blend (LFO <-> Noise), scaled by (ModWheel + Initial)
        const float srcBlend = lfoOut.lfo * (1.0f - p.wheelSourceMix) + lfoOut.noise * p.wheelSourceMix;
        const float wheelDepth = dsp::clampf(modWheelVal + p.wheelInitial, 0.0f, 1.0f);
        const float wheelModSignal = srcBlend * wheelDepth;

        // Sum all active voices (including voices fading out after 10->5 switch)
        const int vCount = getActiveVoiceLimit();
        float sumL = 0.0f;
        float sumR = 0.0f;
        uint32_t mask = 0u;

        for (int i = 0; i < kMaxVoices; ++i)
        {
            auto& v = voices[static_cast<size_t>(i)];
            if (v.isActive())
            {
                const auto s = v.process(p, pitchBendSemis, wheelModSignal, lfoOut.noise);
                sumL += s.left;
                sumR += s.right;
                if (v.isActive())
                    mask |= (1u << static_cast<uint32_t>(i));
            }
        }
        activeVoiceMask.store(mask, std::memory_order_relaxed);

        // Headroom scaling: 5-voice vs 10-voice & Unison gain compensation
        const float voiceGain = params.unison
            ? (1.28f / std::sqrt(static_cast<float>(vCount) * 1.55f))
            : ((vCount == 10) ? 0.42f : 0.54f);

        float sigL = sumL * voiceGain;
        float sigR = sumR * voiceGain;

        // Companion Vintage Studio FX
        dsp::ProphetFx::Settings fxSet;
        fxSet.chorusOn      = p.fxChorusOn;
        fxSet.chorusMix     = p.fxChorusMix;
        fxSet.delayOn       = p.fxDelayOn;
        fxSet.delayTime     = p.fxDelayTime;
        fxSet.delayFeedback = p.fxDelayFeedback;
        fxSet.delayMix      = p.fxDelayMix;
        fxSet.reverbOn      = p.fxReverbOn;
        fxSet.reverbSize    = p.fxReverbSize;
        fxSet.reverbMix     = p.fxReverbMix;
        fx.processStereo(sigL, sigR, fxSet);

        // Master Volume + warm analog output stage soft limiter
        const float masterGain = volSmoother.process(params.masterVolume) * 1.15f;
        outLeft  = dsp::fastTanh(sigL * masterGain * 0.92f) * 1.02f;
        outRight = dsp::fastTanh(sigR * masterGain * 0.92f) * 1.02f;
    }

    uint32_t getActiveVoiceMask() const noexcept
    {
        return activeVoiceMask.load(std::memory_order_relaxed);
    }

    int getActiveVoiceCount() const noexcept
    {
        uint32_t m = activeVoiceMask.load(std::memory_order_relaxed);
        int c = 0;
        while (m) { c += static_cast<int>(m & 1u); m >>= 1u; }
        return c;
    }

private:
    bool hasAnyHeldVoice(int vCount) const noexcept
    {
        for (int i = 0; i < vCount; ++i)
            if (voices[static_cast<size_t>(i)].isHeld())
                return true;
        return false;
    }

    void initCalibrations() noexcept
    {
        // Deterministic per-voice analog component spreads modeled after real vintage voice cards
        constexpr std::array<VoiceCalibration, kMaxVoices> kTable = {{
            // oscA,    oscB,    cutoff,  res,     fEnv,    aEnv,    driftHz, dPhase, pan
            { -0.075f, +0.095f, -1.10f, +0.025f, -0.09f, +0.06f, 0.083f, 0.11f, -0.55f },
            { +0.062f, -0.080f, +0.95f, -0.030f, +0.08f, -0.07f, 0.117f, 0.37f, +0.48f },
            { -0.038f, -0.055f, +0.45f, +0.038f, -0.05f, +0.09f, 0.069f, 0.64f, -0.18f },
            { +0.098f, +0.042f, -1.35f, -0.020f, +0.12f, -0.04f, 0.141f, 0.82f, +0.62f },
            { -0.025f, +0.115f, +0.72f, +0.015f, -0.03f, -0.08f, 0.097f, 0.25f, -0.35f },
            { +0.048f, -0.105f, -0.65f, +0.032f, +0.07f, +0.05f, 0.129f, 0.51f, +0.28f },
            { -0.092f, +0.030f, +1.28f, -0.036f, -0.11f, +0.08f, 0.077f, 0.73f, -0.68f },
            { +0.081f, +0.088f, -0.82f, +0.018f, +0.04f, -0.09f, 0.153f, 0.09f, +0.72f },
            { -0.054f, -0.068f, +0.58f, -0.024f, +0.10f, +0.04f, 0.109f, 0.44f, -0.12f },
            { +0.033f, -0.045f, -0.40f, +0.028f, -0.07f, -0.05f, 0.091f, 0.91f, +0.15f }
        }};
        calibrations = kTable;
    }

    void removeUnisonNote(int midiNote) noexcept
    {
        size_t out = 0;
        for (size_t i = 0; i < unisonNoteCount; ++i)
        {
            if (unisonNoteStack[i] != midiNote)
                unisonNoteStack[out++] = unisonNoteStack[i];
        }
        unisonNoteCount = out;
    }

    double sr = 48000.0;
    bool paramsInitialized = false;
    ProphetParams params;
    dsp::ProphetLfo lfo;
    dsp::ProphetFx fx;
    std::array<ProphetVoice, kMaxVoices> voices;
    std::array<VoiceCalibration, kMaxVoices> calibrations;

    dsp::OnePoleSmoother cutoffSmoother;
    dsp::OnePoleSmoother resSmoother;
    dsp::OnePoleSmoother volSmoother;
    dsp::OnePoleSmoother modWheelSmoother;
    dsp::OnePoleSmoother pitchBendSmoother;
    dsp::OnePoleSmoother mixOscASmoother;
    dsp::OnePoleSmoother mixOscBSmoother;
    dsp::OnePoleSmoother mixNoiseSmoother;
    dsp::OnePoleSmoother filtEnvAmtSmoother;
    dsp::OnePoleSmoother oscAPwSmoother;
    dsp::OnePoleSmoother oscBPwSmoother;
    dsp::OnePoleSmoother unisonDetuneSmoother;

    bool sustainPedal = false;
    float pitchBendNorm = 0.0f;
    float modWheelNorm = 0.0f;
    float lastPlayedNote = 60.0f;
    bool hasPlayedAnyNote = false;
    uint64_t noteCounter = 0;
    int roundRobinCursor = 0;
    std::array<int, kMaxUnisonStack> unisonNoteStack{};
    size_t unisonNoteCount = 0;

    std::atomic<uint32_t> activeVoiceMask{ 0u };
    std::atomic<int> activeVoiceLimitAtomic{ 5 };
};

} // namespace prophetx
