#pragma once

#include "dsp/CathedralReverb.h"
#include "synth/ChoirParams.h"
#include "synth/ChoirVoice.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <vector>

namespace choirx
{

class ChoirSynth
{
public:
    static constexpr int kMaxVoices = 12;
    static constexpr int kScopeSize = 256;

    void prepare(double sampleRate) noexcept
    {
        heldNotes.reserve(128);
        sustainedNotes.reserve(128);
        sr = std::max(8000.0, sampleRate);
        invSr = 1.0 / sr;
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
        heldNotes.clear();
        sustainPedalDown = false;
        sustainedNotes.clear();
        pitchBendSemitones = 0.0f;
        cc1Active = false;
        cc1Target = 0.74f;
        cc11Target = 1.0f;
        smoothedDynamics = 0.74f;
        vowelLfoPhase = 0.0;
        sampleClock = 0;
        scopeWriteIdx = 0;
        std::fill(scopeL.begin(), scopeL.end(), 0.0f);
        std::fill(scopeR.begin(), scopeR.end(), 0.0f);
        telemetryActiveVoices.store(0, std::memory_order_relaxed);
        telemetryPeakL.store(0.0f, std::memory_order_relaxed);
        telemetryPeakR.store(0.0f, std::memory_order_relaxed);
        activeNotesLo.store(0, std::memory_order_relaxed);
        activeNotesHi.store(0, std::memory_order_relaxed);
    }

    void setParams(const SynthParams& newParams) noexcept
    {
        params = newParams;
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

        // Remove duplicate in held stack and push to back (most recent)
        heldNotes.erase(std::remove(heldNotes.begin(), heldNotes.end(), midiNote), heldNotes.end());
        heldNotes.push_back(midiNote);
        sustainedNotes.erase(std::remove(sustainedNotes.begin(), sustainedNotes.end(), midiNote), sustainedNotes.end());

        ++sampleClock;
        telemetryLastMidiNote.store(static_cast<float>(midiNote), std::memory_order_relaxed);

        // Expressive Legato / Portamento mode (single voice glides smoothly between overlapping notes)
        if (params.legato)
        {
            const bool shouldGlide = (heldNotes.size() > 1) && voices[0].isActive();
            // Quiet any extra polyphonic voices smoothly if user just switched into Legato mode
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
            // Steal quietest releasing voice, or oldest active voice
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

        heldNotes.erase(std::remove(heldNotes.begin(), heldNotes.end(), midiNote), heldNotes.end());

        if (sustainPedalDown)
        {
            if (std::find(sustainedNotes.begin(), sustainedNotes.end(), midiNote) == sustainedNotes.end())
                sustainedNotes.push_back(midiNote);
            return;
        }

        if (params.legato)
        {
            if (!heldNotes.empty())
            {
                const int prevNote = heldNotes.back();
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
        heldNotes.clear();
        sustainedNotes.clear();
        sustainPedalDown = false;
        for (auto& v : voices)
            v.noteOff();
        updateActiveNoteMasks();
    }

    void setPitchBend(float normMinus1To1) noexcept
    {
        pitchBendSemitones = std::clamp(normMinus1To1, -1.0f, 1.0f) * 2.0f;
    }

    // CC1 Mod Wheel / Dynamics (standard film-scoring expression controller!)
    void setModWheel(float norm0To1) noexcept
    {
        cc1Active = true;
        cc1Target = std::clamp(norm0To1, 0.0f, 1.0f);
    }

    void clearModWheelOverride() noexcept
    {
        cc1Active = false;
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
            std::array<int, 128> copy{};
            const auto count = sustainedNotes.size();
            std::copy(sustainedNotes.begin(), sustainedNotes.end(), copy.begin());
            sustainedNotes.clear();
            for (std::size_t i = 0; i < count; ++i)
            {
                const int n = copy[i];
                if (std::find(heldNotes.begin(), heldNotes.end(), n) == heldNotes.end())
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

    // Process a single stereo sample
    inline void processSample(float& outL, float& outR) noexcept
    {
        // Smooth live dynamics (~28 ms response for liquid-smooth film swells)
        const float targetDyn = (cc1Active ? cc1Target : params.dynamics) * cc11Target;
        const float dynAlpha = 1.0f - std::exp(-35.0f * static_cast<float>(invSr));
        smoothedDynamics += dynAlpha * (targetDyn - smoothedDynamics);

        // Global slow Vowel Morph LFO
        vowelLfoPhase += static_cast<double>(params.vowelModRate) * 6.283185307179586 * invSr;
        if (vowelLfoPhase >= 6.283185307179586)
            vowelLfoPhase -= 6.283185307179586;
        const float lfoSin = static_cast<float>(std::sin(vowelLfoPhase));

        float mixL = 0.0f;
        float mixR = 0.0f;
        float lastVX = params.vowelX;
        float lastVY = params.vowelY;
        float midiWeightedSum = 0.0f;
        float envWeightSum = 0.0f;
        int activeCount = 0;

        for (auto& v : voices)
        {
            if (v.isActive())
            {
                float vx = params.vowelX;
                float vy = params.vowelY;
                v.processSample(params, smoothedDynamics, pitchBendSemitones, lfoSin, mixL, mixR, vx, vy);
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
        }

        // If no voice is active, still compute theoretical effective vowel for live UI preview
        if (activeCount == 0)
        {
            float modVal = 0.0f;
            if (params.vowelModSource == VowelModSource::Dynamics) modVal = smoothedDynamics;
            else if (params.vowelModSource == VowelModSource::Lfo) modVal = 0.5f * (1.0f + lfoSin);
            else if (params.vowelModSource == VowelModSource::ModAndEnv) modVal = 0.55f * smoothedDynamics;
            lastVX = std::clamp(params.vowelX + params.vowelModDepth * 0.44f * modVal, 0.0f, 1.0f);
            lastVY = std::clamp(params.vowelY + params.vowelModDepth * 0.86f * modVal, 0.0f, 1.0f);
        }

        // Scoring Stage & Cathedral Space Reverb + Shimmer
        float revL = 0.0f;
        float revR = 0.0f;
        reverb.processSample(mixL, mixR, params.spaceMode, params.reverbSize, params.reverbDamp,
                             params.shimmer, params.reverbMix, revL, revR);

        // Master volume + transparent soft-knee mastering limiter
        const float masterG = params.masterVol * 1.15f;
        auto softLimit = [](float x) noexcept -> float {
            const float ax = std::abs(x);
            if (ax <= 0.72f) return x;
            const float sign = (x >= 0.0f) ? 1.0f : -1.0f;
            return sign * (0.72f + 0.25f * std::tanh((ax - 0.72f) * 3.4f));
        };

        outL = softLimit(revL * masterG);
        outR = softLimit(revR * masterG);

        // Flush tiny denormals
        if (std::abs(outL) < 1.0e-18f) outL = 0.0f;
        if (std::abs(outR) < 1.0e-18f) outR = 0.0f;

        // Update UI telemetry & waveform ring buffer
        scopeL[static_cast<size_t>(scopeWriteIdx)] = outL;
        scopeR[static_cast<size_t>(scopeWriteIdx)] = outR;
        if (++scopeWriteIdx >= kScopeSize)
            scopeWriteIdx = 0;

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
        float curL = telemetryPeakL.load(std::memory_order_relaxed);
        float curR = telemetryPeakR.load(std::memory_order_relaxed);
        telemetryPeakL.store(std::max(pL, curL * 0.9994f), std::memory_order_relaxed);
        telemetryPeakR.store(std::max(pR, curR * 0.9994f), std::memory_order_relaxed);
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
        const int start = scopeWriteIdx;
        for (int i = 0; i < kScopeSize; ++i)
        {
            const int idx = (start + i) % kScopeSize;
            dstL[static_cast<size_t>(i)] = scopeL[static_cast<size_t>(idx)];
            dstR[static_cast<size_t>(i)] = scopeR[static_cast<size_t>(idx)];
        }
    }

private:
    void updateActiveNoteMasks() noexcept
    {
        uint64_t lo = 0;
        uint64_t hi = 0;
        for (int n : heldNotes)
        {
            if (n >= 0 && n < 64) lo |= (1ull << n);
            else if (n >= 64 && n < 128) hi |= (1ull << (n - 64));
        }
        activeNotesLo.store(lo, std::memory_order_relaxed);
        activeNotesHi.store(hi, std::memory_order_relaxed);
    }

    double sr = 48000.0;
    double invSr = 1.0 / 48000.0;

    SynthParams params;
    std::array<ChoirVoice, kMaxVoices> voices;
    CathedralReverb reverb;

    std::vector<int> heldNotes;
    std::vector<int> sustainedNotes;
    bool sustainPedalDown = false;
    float pitchBendSemitones = 0.0f;
    bool cc1Active = false;
    float cc1Target = 0.74f;
    float cc11Target = 1.0f;
    float smoothedDynamics = 0.74f;
    double vowelLfoPhase = 0.0;
    uint64_t sampleClock = 0;
    int telemetryDecim = 0;

    std::array<float, kScopeSize> scopeL {};
    std::array<float, kScopeSize> scopeR {};
    int scopeWriteIdx = 0;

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
