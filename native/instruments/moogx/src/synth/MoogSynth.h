#pragma once

#include "MoogParams.h"
#include "MoogVoice.h"
#include "../dsp/MoogFx.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <vector>

namespace moogx {

// Complete Minimoog Model D Synthesizer Engine
// Supports:
//   - Authentic Monophonic mode (Low / Last / High note priority + Single/Multi retrigger + Legato glide)
//   - Bonus 4-Voice Polyphonic mode
//   - Bonus 3-Voice Paraphonic mode (3 oscillators pitched independently through shared CP3 + Ladder)
//   - A-440 calibration tone generator
//   - Subtle studio companion FX (Warm Tape Delay + Studio Plate Reverb)
//   - Lock-free oscilloscope & overload LED telemetry for UI
class MoogSynth
{
public:
    static constexpr int kMaxPolyVoices = 4;
    static constexpr int kScopeSize = 512;

    void prepare(double sampleRate) noexcept
    {
        heldNotes_.reserve(16);
        sampleRate_ = std::max(1.0, sampleRate);
        invSampleRate_ = 1.0 / sampleRate_;
        for (int i = 0; i < kMaxPolyVoices; ++i)
            voices_[static_cast<size_t>(i)].prepare(sampleRate_, static_cast<uint32_t>(i));

        delay_.prepare(sampleRate_);
        reverb_.prepare(sampleRate_);
        outDcL_.prepare(sampleRate_, 8.0);
        outDcR_.prepare(sampleRate_, 8.0);
        volSmoother_.prepare(sampleRate_, 0.008);
        volSmoother_.reset(0.78);
        reset();
    }

    void reset() noexcept
    {
        for (auto& v : voices_)
            v.reset();
        heldNotes_.clear();
        delay_.reset();
        reverb_.reset();
        outDcL_.reset();
        outDcR_.reset();
        pitchBendSemitones_ = 0.0;
        a440Phase_ = 0.0;
        noteAgeCounter_ = 0;
        activeNoteBitsLow_.store(0, std::memory_order_relaxed);
        activeNoteBitsHigh_.store(0, std::memory_order_relaxed);
        overloadMeter_.store(0.0f, std::memory_order_relaxed);
        scopeWritePos_.store(0, std::memory_order_relaxed);
        for (auto& s : scopeRing_)
            s.store(0.0f, std::memory_order_relaxed);
    }

    void setParams(const SynthParams& params) noexcept
    {
        if (params.voiceMode != params_.voiceMode)
        {
            // Clean transition between Mono / Poly / Para without stuck notes
            allNotesOff();
        }
        params_ = params;
    }

    const SynthParams& getParams() const noexcept { return params_; }

    void setPitchBend(double normalizedMinus1ToPlus1, double rangeSemitones = 2.0) noexcept
    {
        pitchBendSemitones_ = dsp::clampd(normalizedMinus1ToPlus1, -1.0, 1.0) * rangeSemitones;
    }

    void noteOn(int midiNote, float velocity) noexcept
    {
        if (midiNote < 0 || midiNote > 127)
            return;

        if (velocity <= 0.0f)
        {
            noteOff(midiNote);
            return;
        }

        setNoteBit(midiNote, true);
        ++noteAgeCounter_;

        const auto mode = static_cast<VoiceMode>(params_.voiceMode);

        if (mode == VoiceMode::Mono)
        {
            const bool wasHeld = !heldNotes_.empty();
            pushHeldNote(midiNote, velocity);
            const auto chosen = pickMonoNote();
            if (chosen.note >= 0)
            {
                if (!wasHeld)
                {
                    // First note pressed: jump pitch unless glide is enabled & a note was previously played
                    const bool jumpPitch = !params_.glideOn || !hasPlayedAnyNote_;
                    voices_[0].startNote(chosen.note, chosen.velocity, true, jumpPitch);
                    hasPlayedAnyNote_ = true;
                }
                else
                {
                    voices_[0].glideToNote(chosen.note, chosen.velocity, params_.multiRetrigger);
                }
            }
        }
        else if (mode == VoiceMode::Para3)
        {
            const bool wasHeld = !heldNotes_.empty();
            pushHeldNote(midiNote, velocity);
            updateParaphonicPitches();
            const auto chosen = pickMonoNote();
            if (chosen.note >= 0)
            {
                if (!wasHeld)
                {
                    voices_[0].startNote(chosen.note, chosen.velocity, true, !params_.glideOn || !hasPlayedAnyNote_);
                    hasPlayedAnyNote_ = true;
                }
                else if (params_.multiRetrigger)
                {
                    voices_[0].glideToNote(chosen.note, chosen.velocity, true);
                }
            }
        }
        else // VoiceMode::Poly4
        {
            // Reuse same-note voice if present, else pick idle, else steal oldest released, else oldest held
            int targetIdx = -1;
            for (int i = 0; i < kMaxPolyVoices; ++i)
            {
                if (voices_[static_cast<size_t>(i)].getActiveNote() == midiNote && voices_[static_cast<size_t>(i)].isActive())
                {
                    targetIdx = i;
                    break;
                }
            }
            if (targetIdx < 0)
            {
                for (int i = 0; i < kMaxPolyVoices; ++i)
                {
                    if (!voices_[static_cast<size_t>(i)].isActive())
                    {
                        targetIdx = i;
                        break;
                    }
                }
            }
            if (targetIdx < 0)
            {
                // Prefer stealing a releasing voice with lowest age
                uint64_t oldestAge = UINT64_MAX;
                for (int i = 0; i < kMaxPolyVoices; ++i)
                {
                    const auto& v = voices_[static_cast<size_t>(i)];
                    if (!v.isHeld() && v.getAge() < oldestAge)
                    {
                        oldestAge = v.getAge();
                        targetIdx = i;
                    }
                }
            }
            if (targetIdx < 0)
            {
                uint64_t oldestAge = UINT64_MAX;
                for (int i = 0; i < kMaxPolyVoices; ++i)
                {
                    const auto& v = voices_[static_cast<size_t>(i)];
                    if (v.getAge() < oldestAge)
                    {
                        oldestAge = v.getAge();
                        targetIdx = i;
                    }
                }
            }

            if (targetIdx >= 0)
            {
                auto& v = voices_[static_cast<size_t>(targetIdx)];
                v.setAge(noteAgeCounter_);
                v.startNote(midiNote, velocity, true, !params_.glideOn);
            }
        }
    }

    void noteOff(int midiNote) noexcept
    {
        if (midiNote < 0 || midiNote > 127)
            return;

        setNoteBit(midiNote, false);
        const auto mode = static_cast<VoiceMode>(params_.voiceMode);

        if (mode == VoiceMode::Mono)
        {
            removeHeldNote(midiNote);
            if (heldNotes_.empty())
            {
                voices_[0].stopNote();
            }
            else
            {
                const auto chosen = pickMonoNote();
                if (chosen.note >= 0 && chosen.note != voices_[0].getActiveNote())
                {
                    voices_[0].glideToNote(chosen.note, chosen.velocity, params_.multiRetrigger);
                }
            }
        }
        else if (mode == VoiceMode::Para3)
        {
            removeHeldNote(midiNote);
            if (heldNotes_.empty())
            {
                voices_[0].stopNote();
            }
            else
            {
                updateParaphonicPitches();
            }
        }
        else // VoiceMode::Poly4
        {
            for (int i = 0; i < kMaxPolyVoices; ++i)
            {
                auto& v = voices_[static_cast<size_t>(i)];
                if (v.isHeld() && v.getActiveNote() == midiNote)
                    v.stopNote();
            }
        }
    }

    void allNotesOff() noexcept
    {
        heldNotes_.clear();
        for (auto& v : voices_)
            v.stopNote();
        activeNoteBitsLow_.store(0, std::memory_order_relaxed);
        activeNoteBitsHigh_.store(0, std::memory_order_relaxed);
    }

    // Render stereo pair (mono Model D core -> subtle stereo studio FX when enabled)
    inline void processSample(float& outL, float& outR) noexcept
    {
        const auto mode = static_cast<VoiceMode>(params_.voiceMode);
        float synthMono = 0.0f;
        float maxOverload = 0.0f;

        if (mode == VoiceMode::Poly4)
        {
            for (int i = 0; i < kMaxPolyVoices; ++i)
            {
                auto& v = voices_[static_cast<size_t>(i)];
                synthMono += v.processSample(params_, pitchBendSemitones_, false) * 0.52f;
                maxOverload = std::max(maxOverload, v.getOverloadLed());
            }
        }
        else
        {
            const bool isPara = (mode == VoiceMode::Para3);
            synthMono = voices_[0].processSample(params_, pitchBendSemitones_, isPara);
            maxOverload = voices_[0].getOverloadLed();
        }

        // Authentic A-440 tuning reference oscillator (pure 440 Hz sine wave)
        if (params_.a440On)
        {
            a440Phase_ += 440.0 * invSampleRate_;
            if (a440Phase_ >= 1.0) a440Phase_ -= 1.0;
            synthMono += static_cast<float>(std::sin(dsp::kTwoPi * a440Phase_)) * 0.28f;
        }

        float l = synthMono;
        float r = synthMono;

        // Subtle studio companion FX (completely bypassed when mixes are 0)
        if (params_.delayMix > 0.0005f)
            delay_.process(l, r, params_.delayMix, params_.delayTime, params_.delayFeedback);

        if (params_.reverbMix > 0.0005f)
            reverb_.process(l, r, params_.reverbMix, 0.74f);

        // Master output stage: smooth volume + DC block + gentle analog output headroom protection
        const float masterGain = static_cast<float>(volSmoother_.process(static_cast<double>(params_.mainVolume))) * 1.12f;
        l = dsp::fastTanh(outDcL_.process(l * masterGain));
        r = dsp::fastTanh(outDcR_.process(r * masterGain));

        // Guard against any NaN/Inf from extreme host modulation
        if (!std::isfinite(l)) l = 0.0f;
        if (!std::isfinite(r)) r = 0.0f;

        outL = l;
        outR = r;

        // Update UI telemetry (lock-free)
        overloadMeter_.store(maxOverload, std::memory_order_relaxed);
        const int pos = scopeWritePos_.load(std::memory_order_relaxed);
        scopeRing_[static_cast<size_t>(pos)].store((l + r) * 0.5f, std::memory_order_relaxed);
        scopeWritePos_.store((pos + 1) & (kScopeSize - 1), std::memory_order_relaxed);
    }

    float getOverloadLevel() const noexcept
    {
        return overloadMeter_.load(std::memory_order_relaxed);
    }

    void copyScopeData(float* dest, int numSamples) const noexcept
    {
        const int count = std::min(numSamples, kScopeSize);
        const int head = scopeWritePos_.load(std::memory_order_relaxed);
        const int start = (head - count + kScopeSize) & (kScopeSize - 1);
        for (int i = 0; i < count; ++i)
            dest[i] = scopeRing_[static_cast<size_t>((start + i) & (kScopeSize - 1))].load(std::memory_order_relaxed);
    }

    bool isMidiNoteHeld(int midiNote) const noexcept
    {
        if (midiNote < 0 || midiNote > 127)
            return false;
        if (midiNote < 64)
            return (activeNoteBitsLow_.load(std::memory_order_relaxed) & (uint64_t(1) << midiNote)) != 0;
        return (activeNoteBitsHigh_.load(std::memory_order_relaxed) & (uint64_t(1) << (midiNote - 64))) != 0;
    }

private:
    struct HeldNote
    {
        int note = -1;
        float velocity = 1.0f;
    };

    void pushHeldNote(int note, float vel) noexcept
    {
        removeHeldNote(note);
        if (heldNotes_.size() >= 16)
            heldNotes_.erase(heldNotes_.begin());
        heldNotes_.push_back({ note, vel });
    }

    void removeHeldNote(int note) noexcept
    {
        heldNotes_.erase(
            std::remove_if(heldNotes_.begin(), heldNotes_.end(),
                           [note](const HeldNote& h) { return h.note == note; }),
            heldNotes_.end());
    }

    HeldNote pickMonoNote() const noexcept
    {
        if (heldNotes_.empty())
            return { -1, 0.0f };

        const auto prio = static_cast<NotePriority>(params_.notePriority);
        if (prio == NotePriority::Last)
            return heldNotes_.back();

        HeldNote best = heldNotes_.front();
        for (const auto& h : heldNotes_)
        {
            if (prio == NotePriority::Low && h.note < best.note)
                best = h;
            else if (prio == NotePriority::High && h.note > best.note)
                best = h;
        }
        return best;
    }

    void updateParaphonicPitches() noexcept
    {
        if (heldNotes_.empty())
            return;
        // Sort held pitches low -> high and distribute across Osc 1, Osc 2, Osc 3
        std::array<int, 16> sorted {};
        const size_t n = std::min(heldNotes_.size(), sorted.size());
        for (size_t i = 0; i < n; ++i)
            sorted[i] = heldNotes_[i].note;
        std::sort(sorted.begin(), sorted.begin() + static_cast<ptrdiff_t>(n));

        const double p1 = static_cast<double>(sorted[0]);
        const double p2 = static_cast<double>(sorted[n >= 2 ? 1 : 0]);
        const double p3 = static_cast<double>(sorted[n >= 3 ? n - 1 : (n >= 2 ? 1 : 0)]);
        voices_[0].setParaphonicNotes(p1, p2, p3);
    }

    void setNoteBit(int midiNote, bool on) noexcept
    {
        if (midiNote < 64)
        {
            const uint64_t mask = uint64_t(1) << midiNote;
            if (on) activeNoteBitsLow_.fetch_or(mask, std::memory_order_relaxed);
            else    activeNoteBitsLow_.fetch_and(~mask, std::memory_order_relaxed);
        }
        else
        {
            const uint64_t mask = uint64_t(1) << (midiNote - 64);
            if (on) activeNoteBitsHigh_.fetch_or(mask, std::memory_order_relaxed);
            else    activeNoteBitsHigh_.fetch_and(~mask, std::memory_order_relaxed);
        }
    }

    double sampleRate_ = 48000.0;
    double invSampleRate_ = 1.0 / 48000.0;
    SynthParams params_;
    std::array<MoogVoice, kMaxPolyVoices> voices_;
    std::vector<HeldNote> heldNotes_;
    bool hasPlayedAnyNote_ = false;
    double pitchBendSemitones_ = 0.0;
    double a440Phase_ = 0.0;
    uint64_t noteAgeCounter_ = 0;

    dsp::WarmTapeDelay delay_;
    dsp::StudioPlateReverb reverb_;
    dsp::DcBlocker outDcL_;
    dsp::DcBlocker outDcR_;
    dsp::OnePoleSmoother volSmoother_;

    std::atomic<uint64_t> activeNoteBitsLow_ { 0 };
    std::atomic<uint64_t> activeNoteBitsHigh_ { 0 };
    std::atomic<float> overloadMeter_ { 0.0f };
    std::array<std::atomic<float>, kScopeSize> scopeRing_ {};
    std::atomic<int> scopeWritePos_ { 0 };
};

} // namespace moogx
