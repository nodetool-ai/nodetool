#pragma once

#include "dsp/CathedralReverb.h"
#include "synth/ChoirParams.h"
#include "synth/ChoirVoice.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>

namespace choirx
{

class ChoirSynth
{
public:
    static constexpr int kMaxVoices = 12;
    static constexpr int kScopeSize = 256;
    static constexpr int kMaxNotes = 128;

    void prepare(double sampleRate)
    {
        sr = std::max(8000.0, sampleRate);
        invSr = 1.0 / sr;
        dynAlpha = 1.0f - static_cast<float>(std::exp(-35.0 * invSr));
        paramSmoothAlpha = 1.0f - static_cast<float>(std::exp(-1.0 / (0.015 * sr)));
        pitchBendAlpha = 1.0f - static_cast<float>(std::exp(-1.0 / (0.008 * sr)));
        meterDecay = static_cast<float>(std::exp(-1.0 / (0.035 * sr)));
        for (int i = 0; i < kMaxVoices; ++i)
            voices[static_cast<size_t>(i)].prepare(sr, i);
        reverb.prepare(sr);
        reset();
    }

    void reset() noexcept
    {
        for (auto& v : voices)
            v.reset();
        reverb.reset();
        heldCount = 0;
        sustainedCount = 0;
        sustainPedalDown = false;
        pitchBendTargetSemitones = 0.0f;
        smoothedPitchBendSemitones = 0.0f;
        cc1Active = false;
        cc1Target = 0.74f;
        cc11Target = 1.0f;
        smoothedDynamics = params.dynamics;
        smoothedVowelX = params.vowelX;
        smoothedVowelY = params.vowelY;
        smoothedTractShift = params.tractShift;
        smoothedReverbSize = params.reverbSize;
        smoothedReverbMix = params.reverbMix;
        smoothedMasterVol = params.masterVol;
        paramsInitialized = false;
        pendingClearModWheel.store(false, std::memory_order_relaxed);
        vowelLfoPhase = 0.0;
        sampleClock = 0;
        telemetryDecim = 0;
        scopeWriteIdx.store(0, std::memory_order_relaxed);
        for (auto& s : scopeL) s.store(0.0f, std::memory_order_relaxed);
        for (auto& s : scopeR) s.store(0.0f, std::memory_order_relaxed);
        telemetryActiveVoices.store(0, std::memory_order_relaxed);
        telemetryPeakL.store(0.0f, std::memory_order_relaxed);
        telemetryPeakR.store(0.0f, std::memory_order_relaxed);
        activeNotesLo.store(0, std::memory_order_relaxed);
        activeNotesHi.store(0, std::memory_order_relaxed);
    }

    void setParams(const SynthParams& newParams) noexcept
    {
        params = newParams;
        if (!paramsInitialized)
        {
            smoothedDynamics = params.dynamics;
            smoothedVowelX = params.vowelX;
            smoothedVowelY = params.vowelY;
            smoothedTractShift = params.tractShift;
            smoothedReverbSize = params.reverbSize;
            smoothedReverbMix = params.reverbMix;
            smoothedMasterVol = params.masterVol;
            paramsInitialized = true;
        }
    }

    const SynthParams& getParams() const noexcept { return params; }

    void noteOn(int midiNote, float velocity) noexcept
    {
        if (midiNote < 0 || midiNote > 127)
            return;

        if (velocity <= 0.0f)
        {
            noteOff(midiNote);
            return;
        }

        // Remove duplicate in held stack and push to back (most recent), zero heap allocations
        removeNote(heldNotes, heldCount, midiNote);
        pushNoteUnique(heldNotes, heldCount, midiNote);
        removeNote(sustainedNotes, sustainedCount, midiNote);

        ++sampleClock;
        telemetryLastMidiNote.store(static_cast<float>(midiNote), std::memory_order_relaxed);

        // Expressive Legato / Portamento mode (single voice glides smoothly between overlapping notes)
        if (params.legato)
        {
            const bool shouldGlide = (heldCount > 1) && voices[0].isActive();
            for (int i = 1; i < kMaxVoices; ++i)
                if (voices[static_cast<size_t>(i)].isActive())
                    voices[static_cast<size_t>(i)].forceReleaseQuick();

            voices[0].noteOn(midiNote, velocity, sampleClock, shouldGlide, params);
            updateActiveNoteMasks();
            return;
        }

        // Polyphonic mode: retrigger same note if already sounding, otherwise find free / steal voice
        int targetIdx = -1;
        for (int i = 0; i < kMaxVoices; ++i)
        {
            if (voices[static_cast<size_t>(i)].isActive() && voices[static_cast<size_t>(i)].getMidiNote() == midiNote)
            {
                targetIdx = i;
                break;
            }
        }

        if (targetIdx < 0)
        {
            for (int i = 0; i < kMaxVoices; ++i)
            {
                if (!voices[static_cast<size_t>(i)].isActive())
                {
                    targetIdx = i;
                    break;
                }
            }
        }

        if (targetIdx < 0)
        {
            // Steal quietest releasing voice, or quietest/oldest active voice
            float bestScore = 1.0e9f;
            for (int i = 0; i < kMaxVoices; ++i)
            {
                const auto& v = voices[static_cast<size_t>(i)];
                const float score = (v.isReleasing() ? 0.0f : 100.0f) + v.getEnvValue();
                if (score < bestScore)
                {
                    bestScore = score;
                    targetIdx = i;
                }
            }
        }

        voices[static_cast<size_t>(targetIdx)].noteOn(midiNote, velocity, sampleClock, false, params);
        updateActiveNoteMasks();
    }

    void noteOff(int midiNote) noexcept
    {
        if (midiNote < 0 || midiNote > 127)
            return;

        removeNote(heldNotes, heldCount, midiNote);

        if (sustainPedalDown)
        {
            pushNoteUnique(sustainedNotes, sustainedCount, midiNote);
            return;
        }

        if (params.legato)
        {
            if (heldCount > 0)
            {
                const int prevNote = heldNotes[static_cast<size_t>(heldCount - 1)];
                telemetryLastMidiNote.store(static_cast<float>(prevNote), std::memory_order_relaxed);
                voices[0].noteOn(prevNote, 0.8f, ++sampleClock, true, params);
            }
            else
            {
                voices[0].noteOff();
            }
            updateActiveNoteMasks();
            return;
        }

        for (auto& v : voices)
        {
            if (v.isActive() && !v.isReleasing() && v.getMidiNote() == midiNote)
                v.noteOff();
        }
        updateActiveNoteMasks();
    }

    void allNotesOff() noexcept
    {
        heldCount = 0;
        sustainedCount = 0;
        sustainPedalDown = false;
        for (auto& v : voices)
            v.noteOff();
        updateActiveNoteMasks();
    }

    // All Sound Off: silence voices and the reverb tail at once.
    void allSoundOff() noexcept
    {
        allNotesOff();
        for (auto& v : voices)
            v.reset();
        reverb.reset();
        updateActiveNoteMasks();
    }

    void setPitchBend(float normMinus1To1) noexcept
    {
        pitchBendTargetSemitones = std::clamp(normMinus1To1, -1.0f, 1.0f) * 2.0f;
    }

    // CC1 Mod Wheel / Dynamics (standard film-scoring expression controller!)
    void setModWheel(float norm0To1) noexcept
    {
        cc1Active = true;
        cc1Target = std::clamp(norm0To1, 0.0f, 1.0f);
    }

    // Audio-thread only
    void clearModWheelOverride() noexcept
    {
        cc1Active = false;
    }

    // Thread-safe request from UI/host thread (consumed on audio thread)
    void requestClearModWheelOverride() noexcept
    {
        pendingClearModWheel.store(true, std::memory_order_release);
    }

    // CC11 Expression multiplier
    void setExpression(float norm0To1) noexcept
    {
        cc11Target = std::clamp(norm0To1, 0.05f, 1.0f);
    }

    void setSustainPedal(bool down) noexcept
    {
        if (sustainPedalDown && !down)
        {
            sustainPedalDown = false;
            std::array<int, kMaxNotes> copy {};
            const int count = sustainedCount;
            for (int i = 0; i < count; ++i)
                copy[static_cast<size_t>(i)] = sustainedNotes[static_cast<size_t>(i)];
            sustainedCount = 0;

            for (int i = 0; i < count; ++i)
            {
                const int n = copy[static_cast<size_t>(i)];
                if (!containsNote(heldNotes, heldCount, n))
                {
                    for (auto& v : voices)
                        if (v.isActive() && !v.isReleasing() && v.getMidiNote() == n)
                            v.noteOff();
                }
            }
            updateActiveNoteMasks();
        }
        else
        {
            sustainPedalDown = down;
        }
    }

    // Process a single stereo sample (hard real-time safe, zero allocations, SR-invariant)
    inline void processSample(float& outL, float& outR) noexcept
    {
        if (pendingClearModWheel.exchange(false, std::memory_order_acquire))
            cc1Active = false;

        // Per-sample SR-invariant parameter smoothing (zero zipper noise, block-size invariant)
        const float targetDyn = (cc1Active ? cc1Target : params.dynamics) * cc11Target;
        smoothedDynamics += dynAlpha * (targetDyn - smoothedDynamics);
        smoothedVowelX += paramSmoothAlpha * (params.vowelX - smoothedVowelX);
        smoothedVowelY += paramSmoothAlpha * (params.vowelY - smoothedVowelY);
        smoothedTractShift += paramSmoothAlpha * (params.tractShift - smoothedTractShift);
        smoothedReverbSize += paramSmoothAlpha * (params.reverbSize - smoothedReverbSize);
        smoothedReverbMix += paramSmoothAlpha * (params.reverbMix - smoothedReverbMix);
        smoothedMasterVol += paramSmoothAlpha * (params.masterVol - smoothedMasterVol);
        smoothedPitchBendSemitones += pitchBendAlpha * (pitchBendTargetSemitones - smoothedPitchBendSemitones);

        // Global slow Vowel Morph LFO
        vowelLfoPhase += static_cast<double>(params.vowelModRate) * 6.283185307179586 * invSr;
        if (vowelLfoPhase >= 6.283185307179586)
            vowelLfoPhase -= 6.283185307179586;
        const float lfoSin = static_cast<float>(std::sin(vowelLfoPhase));

        float mixL = 0.0f;
        float mixR = 0.0f;
        float lastVX = smoothedVowelX;
        float lastVY = smoothedVowelY;
        float midiWeightedSum = 0.0f;
        float envWeightSum = 0.0f;
        int activeCount = 0;

        for (auto& v : voices)
        {
            float vx = smoothedVowelX;
            float vy = smoothedVowelY;
            v.processSample(params, smoothedVowelX, smoothedVowelY, smoothedTractShift,
                            smoothedDynamics, smoothedPitchBendSemitones, lfoSin, mixL, mixR, vx, vy);
            if (v.isActive())
            {
                ++activeCount;
                const float w = v.getEnvValue() + 0.01f;
                midiWeightedSum += v.getCurrentMidiNote() * w;
                envWeightSum += w;
                lastVX = vx;
                lastVY = vy;
            }
        }

        // If no voice is active, still compute theoretical effective vowel for live UI preview
        if (activeCount == 0)
        {
            float modVal = 0.0f;
            if (params.vowelModSource == VowelModSource::Dynamics) modVal = smoothedDynamics;
            else if (params.vowelModSource == VowelModSource::Lfo) modVal = 0.5f * (1.0f + lfoSin);
            else if (params.vowelModSource == VowelModSource::ModAndEnv) modVal = 0.55f * smoothedDynamics;
            lastVX = std::clamp(smoothedVowelX + params.vowelModDepth * 0.44f * modVal, 0.0f, 1.0f);
            lastVY = std::clamp(smoothedVowelY + params.vowelModDepth * 0.86f * modVal, 0.0f, 1.0f);
        }

        // Scoring Stage & Cathedral Space Reverb + Shimmer
        float revL = 0.0f;
        float revR = 0.0f;
        reverb.processSample(mixL, mixR, params.spaceMode, smoothedReverbSize, params.reverbDamp,
                             params.shimmer, smoothedReverbMix, revL, revR);

        // Master volume + transparent soft-knee mastering limiter
        const float masterG = smoothedMasterVol * 1.15f;
        auto softLimit = [](float x) noexcept -> float {
            const float ax = std::abs(x);
            if (ax <= 0.72f) return x;
            const float sign = (x >= 0.0f) ? 1.0f : -1.0f;
            return sign * (0.72f + 0.25f * std::tanh((ax - 0.72f) * 3.4f));
        };

        outL = softLimit(revL * masterG);
        outR = softLimit(revR * masterG);

        // Flush tiny denormals and scrub non-finite values
        if (std::abs(outL) < 1.0e-18f || !std::isfinite(outL)) outL = 0.0f;
        if (std::abs(outR) < 1.0e-18f || !std::isfinite(outR)) outR = 0.0f;

        // Lock-free atomic UI telemetry & waveform ring buffer
        const int wIdx = scopeWriteIdx.load(std::memory_order_relaxed);
        scopeL[static_cast<size_t>(wIdx)].store(outL, std::memory_order_relaxed);
        scopeR[static_cast<size_t>(wIdx)].store(outR, std::memory_order_relaxed);
        const int nextIdx = static_cast<int>(static_cast<unsigned>(wIdx + 1) & static_cast<unsigned>(kScopeSize - 1));
        scopeWriteIdx.store(nextIdx, std::memory_order_release);

        if ((++telemetryDecim & 63) == 0)
        {
            telemetryActiveVoices.store(activeCount, std::memory_order_relaxed);
            telemetryEffVowelX.store(lastVX, std::memory_order_relaxed);
            telemetryEffVowelY.store(lastVY, std::memory_order_relaxed);
            telemetryLiveDynamics.store(smoothedDynamics, std::memory_order_relaxed);
            if (envWeightSum > 0.0f)
                telemetryLastMidiNote.store(midiWeightedSum / envWeightSum, std::memory_order_relaxed);
        }

        const float pL = std::abs(outL);
        const float pR = std::abs(outR);
        const float curL = telemetryPeakL.load(std::memory_order_relaxed);
        const float curR = telemetryPeakR.load(std::memory_order_relaxed);
        telemetryPeakL.store(std::max(pL, curL * meterDecay), std::memory_order_relaxed);
        telemetryPeakR.store(std::max(pR, curR * meterDecay), std::memory_order_relaxed);
    }

    void processBlock(float* outL, float* outR, int numSamples) noexcept
    {
        if (numSamples <= 0 || outL == nullptr)
            return;
        for (int i = 0; i < numSamples; ++i)
        {
            float sL = 0.0f;
            float sR = 0.0f;
            processSample(sL, sR);
            if (outR != nullptr)
            {
                outL[i] = sL;
                outR[i] = sR;
            }
            else
            {
                outL[i] = 0.5f * (sL + sR);
            }
        }
    }

    // UI Telemetry getters
    int getActiveVoiceCount() const noexcept { return telemetryActiveVoices.load(std::memory_order_relaxed); }
    float getEffVowelX() const noexcept { return telemetryEffVowelX.load(std::memory_order_relaxed); }
    float getEffVowelY() const noexcept { return telemetryEffVowelY.load(std::memory_order_relaxed); }
    float getLiveDynamics() const noexcept { return telemetryLiveDynamics.load(std::memory_order_relaxed); }
    float getLastMidiNote() const noexcept { return telemetryLastMidiNote.load(std::memory_order_relaxed); }
    float getPeakL() const noexcept { return telemetryPeakL.load(std::memory_order_relaxed); }
    float getPeakR() const noexcept { return telemetryPeakR.load(std::memory_order_relaxed); }

    bool isNoteActive(int midiNote) const noexcept
    {
        if (midiNote < 0 || midiNote > 127) return false;
        if (midiNote < 64)
            return ((activeNotesLo.load(std::memory_order_relaxed) >> midiNote) & 1ull) != 0ull;
        return ((activeNotesHi.load(std::memory_order_relaxed) >> (midiNote - 64)) & 1ull) != 0ull;
    }

    void copyScope(std::array<float, kScopeSize>& dstL, std::array<float, kScopeSize>& dstR) const noexcept
    {
        const int start = scopeWriteIdx.load(std::memory_order_acquire);
        for (int i = 0; i < kScopeSize; ++i)
        {
            const int idx = static_cast<int>(static_cast<unsigned>(start + i) & static_cast<unsigned>(kScopeSize - 1));
            dstL[static_cast<size_t>(i)] = scopeL[static_cast<size_t>(idx)].load(std::memory_order_relaxed);
            dstR[static_cast<size_t>(i)] = scopeR[static_cast<size_t>(idx)].load(std::memory_order_relaxed);
        }
    }

private:
    static bool containsNote(const std::array<int, kMaxNotes>& arr, int count, int note) noexcept
    {
        for (int i = 0; i < count; ++i)
            if (arr[static_cast<size_t>(i)] == note)
                return true;
        return false;
    }

    static void pushNoteUnique(std::array<int, kMaxNotes>& arr, int& count, int note) noexcept
    {
        if (containsNote(arr, count, note))
            return;
        if (count < kMaxNotes)
            arr[static_cast<size_t>(count++)] = note;
    }

    static void removeNote(std::array<int, kMaxNotes>& arr, int& count, int note) noexcept
    {
        int dst = 0;
        for (int i = 0; i < count; ++i)
        {
            if (arr[static_cast<size_t>(i)] != note)
                arr[static_cast<size_t>(dst++)] = arr[static_cast<size_t>(i)];
        }
        count = dst;
    }

    void updateActiveNoteMasks() noexcept
    {
        uint64_t lo = 0;
        uint64_t hi = 0;
        for (int i = 0; i < heldCount; ++i)
        {
            const int n = heldNotes[static_cast<size_t>(i)];
            if (n >= 0 && n < 64) lo |= (1ull << n);
            else if (n >= 64 && n < 128) hi |= (1ull << (n - 64));
        }
        activeNotesLo.store(lo, std::memory_order_relaxed);
        activeNotesHi.store(hi, std::memory_order_relaxed);
    }

    double sr = 48000.0;
    double invSr = 1.0 / 48000.0;
    float dynAlpha = 0.00073f;
    float paramSmoothAlpha = 0.00139f;
    float pitchBendAlpha = 0.00260f;
    float meterDecay = 0.9994f;

    SynthParams params;
    std::array<ChoirVoice, kMaxVoices> voices;
    CathedralReverb reverb;

    std::array<int, kMaxNotes> heldNotes {};
    int heldCount = 0;
    std::array<int, kMaxNotes> sustainedNotes {};
    int sustainedCount = 0;
    bool sustainPedalDown = false;
    float pitchBendTargetSemitones = 0.0f;
    float smoothedPitchBendSemitones = 0.0f;
    bool cc1Active = false;
    float cc1Target = 0.74f;
    float cc11Target = 1.0f;
    float smoothedDynamics = 0.74f;
    float smoothedVowelX = 0.50f;
    float smoothedVowelY = 0.96f;
    float smoothedTractShift = 0.0f;
    float smoothedReverbSize = 0.74f;
    float smoothedReverbMix = 0.44f;
    float smoothedMasterVol = 0.82f;
    bool paramsInitialized = false;
    double vowelLfoPhase = 0.0;
    uint64_t sampleClock = 0;
    int telemetryDecim = 0;

    std::atomic<bool> pendingClearModWheel { false };

    std::array<std::atomic<float>, kScopeSize> scopeL {};
    std::array<std::atomic<float>, kScopeSize> scopeR {};
    std::atomic<int> scopeWriteIdx { 0 };

    std::atomic<int> telemetryActiveVoices { 0 };
    std::atomic<float> telemetryEffVowelX { 0.50f };
    std::atomic<float> telemetryEffVowelY { 0.95f };
    std::atomic<float> telemetryLiveDynamics { 0.74f };
    std::atomic<float> telemetryLastMidiNote { 60.0f };
    std::atomic<float> telemetryPeakL { 0.0f };
    std::atomic<float> telemetryPeakR { 0.0f };
    std::atomic<uint64_t> activeNotesLo { 0 };
    std::atomic<uint64_t> activeNotesHi { 0 };
};

} // namespace choirx
