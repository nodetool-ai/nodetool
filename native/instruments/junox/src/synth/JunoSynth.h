#pragma once

#include "../dsp/AnalogMath.h"
#include "../dsp/JunoChorus.h"
#include "../dsp/JunoLfo.h"
#include "JunoArpeggiator.h"
#include "JunoParams.h"
#include "JunoVoice.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>

namespace junox
{

/**
 * Complete 6-Voice Roland Juno-60 Synthesizer Engine.
 *
 * Pure analog circuit modelling — ZERO samples!
 * - 6 polyphonic voice cards with per-voice analog component calibration spread
 * - Optional 6-voice stacked Unison mode with classic analog detune spread
 * - Shared global analog triangle LFO with Delay ramp & AUTO/MAN trigger
 * - Authentic Juno-60 Hardware Arpeggiator (UP / UP&DOWN / DOWN, 1-3 oct, HOLD)
 * - Iconic Panasonic MN3009 Dual-BBD Stereo Chorus (OFF / I / II / I+II)
 * - Lock-free scope ring buffer & live telemetry for the hardware UI
 */
class JunoSynth
{
public:
    static constexpr int kNumVoices = 6;
    static constexpr int kScopeSize = 512;
    static constexpr size_t kMaxUnisonStack = 64;

    void prepare(double newSampleRate) noexcept
    {
        sampleRate = std::max(8000.0, newSampleRate);

        for (int i = 0; i < kNumVoices; ++i)
            voices[static_cast<size_t>(i)].prepare(sampleRate, i);

        lfo.prepare(sampleRate);
        arp.prepare(sampleRate);
        chorus.prepare(sampleRate);

        // Smooth key real-time continuous controls to prevent zipper noise
        pitchBendSmooth.prepare(sampleRate, 0.008);
        modWheelSmooth.prepare(sampleRate, 0.008);
        masterVolSmooth.prepare(sampleRate, 0.012);
        vcfFreqSmooth.prepare(sampleRate, 0.012);
        vcfResSmooth.prepare(sampleRate, 0.012);
        dcoPwmSmooth.prepare(sampleRate, 0.010);
        dcoSubSmooth.prepare(sampleRate, 0.010);
        dcoNoiseSmooth.prepare(sampleRate, 0.010);
        dcoLfoSmooth.prepare(sampleRate, 0.010);
        vcfEnvSmooth.prepare(sampleRate, 0.010);
        vcfLfoSmooth.prepare(sampleRate, 0.010);
        vcfKybdSmooth.prepare(sampleRate, 0.010);
        vcaLevelSmooth.prepare(sampleRate, 0.010);
        lfoRateSmooth.prepare(sampleRate, 0.010);
        lfoDelaySmooth.prepare(sampleRate, 0.010);
        masterTuneSmooth.prepare(sampleRate, 0.010);
        chorusNoiseSmooth.prepare(sampleRate, 0.010);

        paramsInitialized = false;
        outDcCoeff = std::exp(-dsp::kTwoPi * 10.0 / sampleRate);
        peakDecayCoeff = static_cast<float>(std::exp(-1.0 / (0.035 * sampleRate)));
        reset();
    }

    void reset() noexcept
    {
        for (auto& v : voices)
        {
            v.reset();
            v.setHpfMode(params.hpfFreq, true);
        }
        lfo.reset();
        arp.reset();
        chorus.reset();

        dcInL = dcOutL = dcInR = dcOutR = 0.0;

        pitchBendSmooth.reset(0.0);
        modWheelSmooth.reset(0.0);
        masterVolSmooth.reset(params.masterVol);
        vcfFreqSmooth.reset(params.vcfFreq);
        vcfResSmooth.reset(params.vcfRes);
        dcoPwmSmooth.reset(params.dcoPwm);
        dcoSubSmooth.reset(params.dcoSubLevel);
        dcoNoiseSmooth.reset(params.dcoNoiseLevel);
        dcoLfoSmooth.reset(params.dcoLfo);
        vcfEnvSmooth.reset(params.vcfEnv);
        vcfLfoSmooth.reset(params.vcfLfo);
        vcfKybdSmooth.reset(params.vcfKybd);
        vcaLevelSmooth.reset(params.vcaLevel);
        lfoRateSmooth.reset(params.lfoRate);
        lfoDelaySmooth.reset(params.lfoDelay);
        masterTuneSmooth.reset(params.masterTune);
        chorusNoiseSmooth.reset(params.chorusNoise);

        sustainPedalDown = false;
        heldKeyCount = 0;
        lastNotePitch = 60.0;
        hasLastNotePitch = false;
        nextVoiceRoundRobin = 0;
        noteTimestamp = 0;
        unisonNoteCount = 0;

        for (auto& s : scopeBuffer)
            s.store(0.0f, std::memory_order_relaxed);
        scopeWritePos.store(0, std::memory_order_release);
        activeVoiceCount.store(0, std::memory_order_relaxed);
        peakLevelL.store(0.0f, std::memory_order_relaxed);
        peakLevelR.store(0.0f, std::memory_order_relaxed);
    }

    void setParameters(const JunoParamValues& newParams) noexcept
    {
        // Handle Arp ON/OFF and HOLD transitions safely
        const bool prevArpOn = params.arpOn;
        const bool prevHold = params.arpHold;
        params = newParams;

        auto voiceOffCb = [this](int note, float) noexcept { triggerVoiceOff(note); };

        if (params.arpOn != prevArpOn)
        {
            arp.setEnabled(params.arpOn, voiceOffCb);
            if (!params.arpOn)
                allNotesOff();
        }

        if (params.arpHold != prevHold)
        {
            if (params.arpOn)
            {
                arp.setHold(params.arpHold, voiceOffCb);
            }
            else if (!params.arpHold)
            {
                // Releasing HOLD in non-arp mode acts like releasing sustain latch
                releaseAllSustainedVoices();
            }
        }

        arp.setModeAndRange(params.arpMode, params.arpRange);

        lfo.setTriggerMode(params.lfoTrigMode == 0 ? dsp::JunoLfo::TriggerMode::Auto
                                                   : dsp::JunoLfo::TriggerMode::Manual);
        lfo.setManualTrigger(params.lfoTrig);

        chorus.setMode(static_cast<dsp::JunoChorus::Mode>(std::clamp(params.chorusMode, 0, 3)));
        for (auto& v : voices)
            v.setHpfMode(params.hpfFreq, false);

        masterVolSmooth.setTarget(params.masterVol);
        vcfFreqSmooth.setTarget(params.vcfFreq);
        vcfResSmooth.setTarget(params.vcfRes);
        dcoPwmSmooth.setTarget(params.dcoPwm);
        dcoSubSmooth.setTarget(params.dcoSubLevel);
        dcoNoiseSmooth.setTarget(params.dcoNoiseLevel);
        dcoLfoSmooth.setTarget(params.dcoLfo);
        vcfEnvSmooth.setTarget(params.vcfEnv);
        vcfLfoSmooth.setTarget(params.vcfLfo);
        vcfKybdSmooth.setTarget(params.vcfKybd);
        vcaLevelSmooth.setTarget(params.vcaLevel);
        lfoRateSmooth.setTarget(params.lfoRate);
        lfoDelaySmooth.setTarget(params.lfoDelay);
        masterTuneSmooth.setTarget(params.masterTune);
        chorusNoiseSmooth.setTarget(params.chorusNoise);

        if (!paramsInitialized)
        {
            // First real parameter set after prepare(): snap, do not glide from defaults.
            masterVolSmooth.reset(params.masterVol);
            vcfFreqSmooth.reset(params.vcfFreq);
            vcfResSmooth.reset(params.vcfRes);
            dcoPwmSmooth.reset(params.dcoPwm);
            dcoSubSmooth.reset(params.dcoSubLevel);
            dcoNoiseSmooth.reset(params.dcoNoiseLevel);
            dcoLfoSmooth.reset(params.dcoLfo);
            vcfEnvSmooth.reset(params.vcfEnv);
            vcfLfoSmooth.reset(params.vcfLfo);
            vcfKybdSmooth.reset(params.vcfKybd);
            vcaLevelSmooth.reset(params.vcaLevel);
            lfoRateSmooth.reset(params.lfoRate);
            lfoDelaySmooth.reset(params.lfoDelay);
            masterTuneSmooth.reset(params.masterTune);
            chorusNoiseSmooth.reset(params.chorusNoise);
            for (auto& v : voices)
                v.setHpfMode(params.hpfFreq, true);
            paramsInitialized = true;
        }
    }

    void setHostBpm(double bpm) noexcept
    {
        if (bpm > 20.0 && bpm < 400.0)
            hostBpm = bpm;
    }

    // MIDI / UI Note Input
    void handleNoteOn(int midiNote, float velocity) noexcept
    {
        if (midiNote < 0 || midiNote > 127)
            return;

        if (velocity <= 0.0f)
        {
            handleNoteOff(midiNote);
            return;
        }

        if (params.arpOn)
        {
            arp.noteOn(midiNote, velocity);
        }
        else
        {
            triggerVoiceOn(midiNote, velocity);
        }
    }

    void handleNoteOff(int midiNote) noexcept
    {
        if (midiNote < 0 || midiNote > 127)
            return;

        if (params.arpOn)
        {
            arp.noteOff(midiNote, [this](int n, float) noexcept { triggerVoiceOff(n); });
        }
        else
        {
            triggerVoiceOff(midiNote);
        }
    }

    // Pitch bend in [-1.0, +1.0]
    void handlePitchBend(double normalized) noexcept
    {
        pitchBendSmooth.setTarget(std::clamp(normalized, -1.0, 1.0));
    }

    // Mod wheel / Bender-Up in [0.0, 1.0]
    void handleModWheel(double normalized) noexcept
    {
        modWheelSmooth.setTarget(std::clamp(normalized, 0.0, 1.0));
    }

    void handleSustainPedal(bool isDown) noexcept
    {
        sustainPedalDown = isDown;
        if (!isDown && !params.arpHold)
            releaseAllSustainedVoices();
    }

    void allNotesOff() noexcept
    {
        arp.clearAll([this](int n, float) noexcept { triggerVoiceOff(n); });
        unisonNoteCount = 0;
        heldKeyCount = 0;
        for (auto& v : voices)
            v.forceRelease();
        lfo.setKeysHeld(false);
    }

    // All Sound Off: silence voices and tails (chorus, DC filter) at once.
    void allSoundOff() noexcept
    {
        allNotesOff();
        for (auto& v : voices)
        {
            v.reset();
            v.setHpfMode(params.hpfFreq, true);
        }
        chorus.reset();
        dcInL = dcOutL = dcInR = dcOutR = 0.0;
        sustainPedalDown = false;
        activeVoiceCount.store(0, std::memory_order_relaxed);
    }

    // Render one stereo sample
    inline void processSample(float& outL, float& outR) noexcept
    {
        // Step arpeggiator if enabled
        if (params.arpOn)
        {
            arp.processSample(
                params.arpRate,
                params.arpSync,
                hostBpm,
                [this](int n, float vel) noexcept { triggerVoiceOn(n, vel); },
                [this](int n, float) noexcept { triggerVoiceOff(n); });
        }

        // Smooth live continuous parameters
        JunoParamValues smoothed = params;
        smoothed.vcfFreq       = static_cast<float>(vcfFreqSmooth.process());
        smoothed.vcfRes        = static_cast<float>(vcfResSmooth.process());
        smoothed.dcoPwm        = static_cast<float>(dcoPwmSmooth.process());
        smoothed.dcoSubLevel   = static_cast<float>(dcoSubSmooth.process());
        smoothed.dcoNoiseLevel = static_cast<float>(dcoNoiseSmooth.process());
        smoothed.dcoLfo        = static_cast<float>(dcoLfoSmooth.process());
        smoothed.vcfEnv        = static_cast<float>(vcfEnvSmooth.process());
        smoothed.vcfLfo        = static_cast<float>(vcfLfoSmooth.process());
        smoothed.vcfKybd       = static_cast<float>(vcfKybdSmooth.process());
        smoothed.vcaLevel      = static_cast<float>(vcaLevelSmooth.process());
        smoothed.lfoRate       = static_cast<float>(lfoRateSmooth.process());
        smoothed.lfoDelay      = static_cast<float>(lfoDelaySmooth.process());
        smoothed.masterTune    = static_cast<float>(masterTuneSmooth.process());
        smoothed.chorusNoise   = static_cast<float>(chorusNoiseSmooth.process());

        const double bendVal = pitchBendSmooth.process();
        const double modVal = modWheelSmooth.process();
        const double masterGain = masterVolSmooth.process();

        // Advance shared global analog LFO
        const double lfoVal = lfo.process(smoothed.lfoRate, smoothed.lfoDelay);

        // Sum all 6 analog voice cards
        float monoSum = 0.0f;
        int activeCount = 0;
        for (auto& v : voices)
        {
            if (v.isActive())
            {
                monoSum += v.processSample(smoothed, lfoVal, bendVal, modVal);
                if (v.isActive())
                    ++activeCount;
            }
        }

        // Authentic 6-voice ±15V summing bus headroom: clean and silky even on full 6-note chords!
        const float busScale = smoothed.unison ? 0.27f : 0.46f;
        const float preChorus = dsp::softKneeLimit(monoSum * busScale, 0.95f, 1.45f);

        // Process iconic Panasonic MN3009 Dual-BBD Stereo Chorus
        float chL = 0.0f;
        float chR = 0.0f;
        chorus.processSample(preChorus, chL, chR, smoothed.chorusNoise);

        // Master output stage: 10 Hz output coupling DC-blocker + transparent soft-knee ceiling
        // Strictly linear below 0.78 (-2.16 dBFS), smoothly asymptotes to 0.98 (-0.18 dBFS) -> ZERO hard clipping!
        const double rawL = static_cast<double>(chL) * masterGain;
        const double rawR = static_cast<double>(chR) * masterGain;
        const double cleanL = dsp::flushDenormal(rawL - dcInL + outDcCoeff * dcOutL);
        dcInL = rawL;
        dcOutL = cleanL;
        const double cleanR = dsp::flushDenormal(rawR - dcInR + outDcCoeff * dcOutR);
        dcInR = rawR;
        dcOutR = cleanR;

        outL = dsp::softKneeLimit(static_cast<float>(cleanL), 0.78f, 0.98f);
        outR = dsp::softKneeLimit(static_cast<float>(cleanR), 0.78f, 0.98f);

        // Lock-free telemetry for UI
        activeVoiceCount.store(activeCount, std::memory_order_relaxed);
        const float monoScope = 0.5f * (outL + outR);
        const int wp = scopeWritePos.load(std::memory_order_relaxed);
        scopeBuffer[static_cast<size_t>(wp)].store(monoScope, std::memory_order_relaxed);
        scopeWritePos.store((wp + 1) % kScopeSize, std::memory_order_release);

        // SR-invariant peak meter decay
        const float curL = peakLevelL.load(std::memory_order_relaxed);
        const float curR = peakLevelR.load(std::memory_order_relaxed);
        peakLevelL.store(dsp::flushDenormal(std::max(std::abs(outL), curL * peakDecayCoeff)), std::memory_order_relaxed);
        peakLevelR.store(dsp::flushDenormal(std::max(std::abs(outR), curR * peakDecayCoeff)), std::memory_order_relaxed);
    }

    // UI Telemetry Accessors
    int getActiveVoiceCount() const noexcept { return activeVoiceCount.load(std::memory_order_relaxed); }
    float getPeakL() const noexcept { return peakLevelL.load(std::memory_order_relaxed); }
    float getPeakR() const noexcept { return peakLevelR.load(std::memory_order_relaxed); }
    double getLfoValue() const noexcept { return lfo.getCurrentValue(); }

    void copyScopeData(float* dest, int numSamples) const noexcept
    {
        const int count = std::min(numSamples, kScopeSize);
        const int wp = scopeWritePos.load(std::memory_order_acquire);
        for (int i = 0; i < count; ++i)
        {
            const int idx = (wp - count + i + kScopeSize) % kScopeSize;
            dest[i] = scopeBuffer[static_cast<size_t>(idx)].load(std::memory_order_relaxed);
        }
    }

private:
    void triggerVoiceOn(int midiNote, float velocity) noexcept
    {
        ++noteTimestamp;

        if (params.unison)
        {
            // 6-voice stacked mono unison with musical stereo-like analog detune spread
            static constexpr std::array<double, 6> kUnisonDetune{ -11.5, -6.5, -2.2, +2.2, +6.5, +11.5 };
            const double detuneScale = 0.45 + 0.85 * static_cast<double>(params.analogAge);

            // Track note stack for smooth mono last-note priority (fixed-capacity, allocation-free)
            removeUnisonNote(midiNote);
            if (unisonNoteCount < kMaxUnisonStack)
                unisonNoteStack[unisonNoteCount++] = midiNote;
            else
            {
                // Drop oldest note to keep stack bounded
                for (size_t i = 1; i < kMaxUnisonStack; ++i)
                    unisonNoteStack[i - 1] = unisonNoteStack[i];
                unisonNoteStack[kMaxUnisonStack - 1] = midiNote;
            }

            const bool hadPrev = hasLastNotePitch;
            for (int i = 0; i < kNumVoices; ++i)
            {
                voices[static_cast<size_t>(i)].startNote(
                    midiNote, velocity, noteTimestamp,
                    kUnisonDetune[static_cast<size_t>(i)] * detuneScale,
                    hadPrev, lastNotePitch);
            }
            lastNotePitch = static_cast<double>(midiNote);
            hasLastNotePitch = true;
            lfo.setKeysHeld(true);
            return;
        }

        // Standard 6-voice Roland Juno-60 polyphonic voice allocation:
        // 1. Reuse voice already playing the exact same note (prevents double-stacking)
        // 2. Otherwise pick next free voice in circular round-robin order (authentic Roland rotate!)
        // 3. Otherwise steal the oldest released voice
        // 4. Otherwise steal the oldest held voice
        int chosen = -1;

        for (int i = 0; i < kNumVoices; ++i)
        {
            if (voices[static_cast<size_t>(i)].isActive() &&
                voices[static_cast<size_t>(i)].getMidiNote() == midiNote)
            {
                chosen = i;
                break;
            }
        }

        if (chosen < 0)
        {
            for (int offset = 0; offset < kNumVoices; ++offset)
            {
                const int idx = (nextVoiceRoundRobin + offset) % kNumVoices;
                if (!voices[static_cast<size_t>(idx)].isActive())
                {
                    chosen = idx;
                    nextVoiceRoundRobin = (idx + 1) % kNumVoices;
                    break;
                }
            }
        }

        if (chosen < 0)
        {
            uint64_t oldestAge = UINT64_MAX;
            for (int i = 0; i < kNumVoices; ++i)
            {
                const auto& v = voices[static_cast<size_t>(i)];
                if (!v.isKeyHeld() && v.getAge() < oldestAge)
                {
                    oldestAge = v.getAge();
                    chosen = i;
                }
            }
        }

        if (chosen < 0)
        {
            uint64_t oldestAge = UINT64_MAX;
            for (int i = 0; i < kNumVoices; ++i)
            {
                const auto& v = voices[static_cast<size_t>(i)];
                if (v.getAge() < oldestAge)
                {
                    oldestAge = v.getAge();
                    chosen = i;
                }
            }
        }

        if (chosen >= 0)
        {
            const bool anyPreviouslyHeld = (heldKeyCount > 0);
            voices[static_cast<size_t>(chosen)].startNote(
                midiNote, velocity, noteTimestamp, 0.0,
                hasLastNotePitch, lastNotePitch);
            lastNotePitch = static_cast<double>(midiNote);
            hasLastNotePitch = true;

            recountHeldKeys();
            if (!anyPreviouslyHeld)
                lfo.setKeysHeld(true);
        }
    }

    void triggerVoiceOff(int midiNote) noexcept
    {
        const bool latchActive = sustainPedalDown || (params.arpHold && !params.arpOn);

        if (params.unison)
        {
            removeUnisonNote(midiNote);

            if (unisonNoteCount > 0)
            {
                // Return to previous held note in mono stack
                const int prevNote = unisonNoteStack[unisonNoteCount - 1];
                const double detuneScale = 0.45 + 0.85 * static_cast<double>(params.analogAge);
                static constexpr std::array<double, 6> kUnisonDetune{ -11.5, -6.5, -2.2, +2.2, +6.5, +11.5 };
                for (int i = 0; i < kNumVoices; ++i)
                {
                    voices[static_cast<size_t>(i)].startNote(
                        prevNote, 0.85f, ++noteTimestamp,
                        kUnisonDetune[static_cast<size_t>(i)] * detuneScale,
                        true, lastNotePitch);
                }
                lastNotePitch = static_cast<double>(prevNote);
            }
            else
            {
                for (auto& v : voices)
                    v.stopNote(latchActive);
                lfo.setKeysHeld(false);
            }
            return;
        }

        for (auto& v : voices)
        {
            if (v.isActive() && v.isKeyHeld() && v.getMidiNote() == midiNote)
                v.stopNote(latchActive);
        }

        recountHeldKeys();
        if (heldKeyCount == 0)
            lfo.setKeysHeld(false);
    }

    void releaseAllSustainedVoices() noexcept
    {
        for (auto& v : voices)
            v.releaseSustain();
        recountHeldKeys();
        if (heldKeyCount == 0)
            lfo.setKeysHeld(false);
    }

    void recountHeldKeys() noexcept
    {
        int count = 0;
        for (const auto& v : voices)
            if (v.isActive() && v.isKeyHeld())
                ++count;
        heldKeyCount = count;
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

    double sampleRate = 44100.0;
    double hostBpm = 120.0;
    bool paramsInitialized = false;
    JunoParamValues params;

    std::array<JunoVoice, kNumVoices> voices;
    dsp::JunoLfo lfo;
    JunoArpeggiator arp;
    dsp::JunoChorus chorus;

    dsp::OnePoleSmoother pitchBendSmooth;
    dsp::OnePoleSmoother modWheelSmooth;
    dsp::OnePoleSmoother masterVolSmooth;
    dsp::OnePoleSmoother vcfFreqSmooth;
    dsp::OnePoleSmoother vcfResSmooth;
    dsp::OnePoleSmoother dcoPwmSmooth;
    dsp::OnePoleSmoother dcoSubSmooth;
    dsp::OnePoleSmoother dcoNoiseSmooth;
    dsp::OnePoleSmoother dcoLfoSmooth;
    dsp::OnePoleSmoother vcfEnvSmooth;
    dsp::OnePoleSmoother vcfLfoSmooth;
    dsp::OnePoleSmoother vcfKybdSmooth;
    dsp::OnePoleSmoother vcaLevelSmooth;
    dsp::OnePoleSmoother lfoRateSmooth;
    dsp::OnePoleSmoother lfoDelaySmooth;
    dsp::OnePoleSmoother masterTuneSmooth;
    dsp::OnePoleSmoother chorusNoiseSmooth;

    double outDcCoeff = 0.9985;
    float peakDecayCoeff = 0.9994f;
    double dcInL = 0.0;
    double dcOutL = 0.0;
    double dcInR = 0.0;
    double dcOutR = 0.0;

    bool sustainPedalDown = false;
    int heldKeyCount = 0;
    double lastNotePitch = 60.0;
    bool hasLastNotePitch = false;
    int nextVoiceRoundRobin = 0;
    uint64_t noteTimestamp = 0;
    std::array<int, kMaxUnisonStack> unisonNoteStack{};
    size_t unisonNoteCount = 0;

    static_assert(std::atomic<float>::is_always_lock_free, "scopeBuffer atomics must be lock-free");
    std::array<std::atomic<float>, kScopeSize> scopeBuffer{};
    std::atomic<int> scopeWritePos{ 0 };
    std::atomic<int> activeVoiceCount{ 0 };
    std::atomic<float> peakLevelL{ 0.0f };
    std::atomic<float> peakLevelR{ 0.0f };
};

} // namespace junox
