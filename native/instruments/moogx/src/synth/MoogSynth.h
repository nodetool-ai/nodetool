#pragma once

#include "MoogParams.h"
#include "MoogVoice.h"
#include "../dsp/MoogFx.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>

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
    static constexpr size_t kMaxHeldNotes = 64;

    void prepare(double sampleRate) noexcept
    {
        sampleRate_ = std::max(1.0, sampleRate);
        invSampleRate_ = 1.0 / sampleRate_;
        for (int i = 0; i < kMaxPolyVoices; ++i)
            voices_[static_cast<size_t>(i)].prepare(sampleRate_, static_cast<uint32_t>(i));

        delay_.prepare(sampleRate_);
        reverb_.prepare(sampleRate_);
        outDcL_.prepare(sampleRate_, 8.0);
        outDcR_.prepare(sampleRate_, 8.0);

        volSmoother_.prepare(sampleRate_, 0.008);
        pitchBendSmoother_.prepare(sampleRate_, 0.008);
        modWheelSmoother_.prepare(sampleRate_, 0.008);
        emphasisSmoother_.prepare(sampleRate_, 0.010);
        contourSmoother_.prepare(sampleRate_, 0.010);
        mix1Smoother_.prepare(sampleRate_, 0.010);
        mix2Smoother_.prepare(sampleRate_, 0.010);
        mix3Smoother_.prepare(sampleRate_, 0.010);
        mixNoiseSmoother_.prepare(sampleRate_, 0.010);
        mixOverloadSmoother_.prepare(sampleRate_, 0.010);
        delayMixSmoother_.prepare(sampleRate_, 0.015);
        delayFbSmoother_.prepare(sampleRate_, 0.012);
        reverbMixSmoother_.prepare(sampleRate_, 0.015);

        paramsInitialized_ = false;
        reset();
    }

    void reset() noexcept
    {
        for (auto& v : voices_)
            v.reset(static_cast<double>(params_.filterCutoff));
        heldCount_ = 0;
        sustainPedalDown_ = false;
        hasPlayedAnyNote_ = false;
        delay_.reset(static_cast<double>(params_.delayTime));
        reverb_.reset();
        outDcL_.reset();
        outDcR_.reset();

        pitchBendTargetSemitones_ = 0.0;
        midiModWheelActive_ = false;
        midiModWheelValue_ = 0.0f;

        volSmoother_.reset(static_cast<double>(params_.mainVolume));
        pitchBendSmoother_.reset(0.0);
        modWheelSmoother_.reset(static_cast<double>(params_.modWheel));
        emphasisSmoother_.reset(static_cast<double>(params_.filterEmphasis));
        contourSmoother_.reset(static_cast<double>(params_.filterContour));
        mix1Smoother_.reset(static_cast<double>(params_.mixOsc1Vol));
        mix2Smoother_.reset(static_cast<double>(params_.mixOsc2Vol));
        mix3Smoother_.reset(static_cast<double>(params_.mixOsc3Vol));
        mixNoiseSmoother_.reset(static_cast<double>(params_.mixNoiseVol));
        mixOverloadSmoother_.reset(static_cast<double>(params_.mixOverloadVol));
        delayMixSmoother_.reset(static_cast<double>(params_.delayMix));
        delayFbSmoother_.reset(static_cast<double>(params_.delayFeedback));
        reverbMixSmoother_.reset(static_cast<double>(params_.reverbMix));

        a440Phase_ = 0.0;
        noteAgeCounter_ = 0;
        activeNoteBitsLow_.store(0, std::memory_order_relaxed);
        activeNoteBitsHigh_.store(0, std::memory_order_relaxed);
        overloadMeter_.store(0.0f, std::memory_order_relaxed);
        for (auto& s : scopeRing_)
            s.store(0.0f, std::memory_order_relaxed);
        scopeWritePos_.store(0, std::memory_order_release);
    }

    void setParams(const SynthParams& params) noexcept
    {
        if (params.voiceMode != params_.voiceMode)
        {
            // Clean transition between Mono / Poly / Para without stuck notes
            allNotesOff();
        }
        if (std::fabs(params.modWheel - params_.modWheel) > 1.0e-6f)
            midiModWheelActive_ = false;
        params_ = params;
        if (!paramsInitialized_)
        {
            // First real parameter set after prepare(): snap, do not glide from defaults.
            for (auto& v : voices_)
                v.snapCutoff(static_cast<double>(params_.filterCutoff));
            delay_.reset(static_cast<double>(params_.delayTime));
            volSmoother_.reset(static_cast<double>(params_.mainVolume));
            modWheelSmoother_.reset(static_cast<double>(params_.modWheel));
            emphasisSmoother_.reset(static_cast<double>(params_.filterEmphasis));
            contourSmoother_.reset(static_cast<double>(params_.filterContour));
            mix1Smoother_.reset(static_cast<double>(params_.mixOsc1Vol));
            mix2Smoother_.reset(static_cast<double>(params_.mixOsc2Vol));
            mix3Smoother_.reset(static_cast<double>(params_.mixOsc3Vol));
            mixNoiseSmoother_.reset(static_cast<double>(params_.mixNoiseVol));
            mixOverloadSmoother_.reset(static_cast<double>(params_.mixOverloadVol));
            delayMixSmoother_.reset(static_cast<double>(params_.delayMix));
            delayFbSmoother_.reset(static_cast<double>(params_.delayFeedback));
            reverbMixSmoother_.reset(static_cast<double>(params_.reverbMix));
            paramsInitialized_ = true;
        }
    }

    const SynthParams& getParams() const noexcept { return params_; }

    void setPitchBend(double normalizedMinus1ToPlus1, double rangeSemitones = 2.0) noexcept
    {
        pitchBendTargetSemitones_ = dsp::clampd(normalizedMinus1ToPlus1, -1.0, 1.0) * rangeSemitones;
    }

    // Direct RT-safe audio-thread MIDI CC#1 update (no APVTS/host notification on audio thread!)
    void setMidiModWheel(float normalized0To1) noexcept
    {
        midiModWheelValue_ = dsp::clampf(normalized0To1, 0.0f, 1.0f);
        midiModWheelActive_ = true;
    }

    void setSustainPedal(bool isDown) noexcept
    {
        sustainPedalDown_ = isDown;
        if (!isDown)
        {
            const auto mode = static_cast<VoiceMode>(params_.voiceMode);
            if (mode == VoiceMode::Poly4)
            {
                for (auto& v : voices_)
                    v.releaseSustain();
            }
            else if (heldCount_ == 0)
            {
                voices_[0].releaseSustain();
            }
        }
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
            const bool wasHeld = (heldCount_ > 0);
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
            const bool wasHeld = (heldCount_ > 0);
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
            if (heldCount_ == 0)
            {
                voices_[0].stopNote(sustainPedalDown_);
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
            if (heldCount_ == 0)
            {
                voices_[0].stopNote(sustainPedalDown_);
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
                    v.stopNote(sustainPedalDown_);
            }
        }
    }

    void allNotesOff() noexcept
    {
        heldCount_ = 0;
        sustainPedalDown_ = false;
        for (auto& v : voices_)
            v.stopNote(false);
        activeNoteBitsLow_.store(0, std::memory_order_relaxed);
        activeNoteBitsHigh_.store(0, std::memory_order_relaxed);
    }

    // All Sound Off: silence voices and tails (delay, reverb, output DC filter) at once.
    void allSoundOff() noexcept
    {
        allNotesOff();
        for (auto& v : voices_)
            v.reset(static_cast<double>(params_.filterCutoff));
        delay_.reset(static_cast<double>(params_.delayTime));
        reverb_.reset();
        outDcL_.reset();
        outDcR_.reset();
        overloadMeter_.store(0.0f, std::memory_order_relaxed);
    }

    // Render stereo pair (mono Model D core -> subtle stereo studio FX when enabled)
    inline void processSample(float& outL, float& outR) noexcept
    {
        // Smooth live continuous parameters per sample (zipper-free + prime-block invariant)
        SynthParams smoothed = params_;
        const double bendSemi = pitchBendSmoother_.process(pitchBendTargetSemitones_);
        const double targetMw = static_cast<double>(midiModWheelActive_ ? midiModWheelValue_ : params_.modWheel);
        smoothed.modWheel       = static_cast<float>(modWheelSmoother_.process(targetMw));
        smoothed.filterEmphasis = static_cast<float>(emphasisSmoother_.process(static_cast<double>(params_.filterEmphasis)));
        smoothed.filterContour  = static_cast<float>(contourSmoother_.process(static_cast<double>(params_.filterContour)));
        smoothed.mixOsc1Vol     = static_cast<float>(mix1Smoother_.process(static_cast<double>(params_.mixOsc1Vol)));
        smoothed.mixOsc2Vol     = static_cast<float>(mix2Smoother_.process(static_cast<double>(params_.mixOsc2Vol)));
        smoothed.mixOsc3Vol     = static_cast<float>(mix3Smoother_.process(static_cast<double>(params_.mixOsc3Vol)));
        smoothed.mixNoiseVol    = static_cast<float>(mixNoiseSmoother_.process(static_cast<double>(params_.mixNoiseVol)));
        smoothed.mixOverloadVol = static_cast<float>(mixOverloadSmoother_.process(static_cast<double>(params_.mixOverloadVol)));

        const float smoothDelayMix = static_cast<float>(delayMixSmoother_.process(static_cast<double>(params_.delayMix)));
        const float smoothDelayFb  = static_cast<float>(delayFbSmoother_.process(static_cast<double>(params_.delayFeedback)));
        const float smoothReverbMix = static_cast<float>(reverbMixSmoother_.process(static_cast<double>(params_.reverbMix)));

        const auto mode = static_cast<VoiceMode>(smoothed.voiceMode);
        float synthMono = 0.0f;
        float maxOverload = 0.0f;

        if (mode == VoiceMode::Poly4)
        {
            for (int i = 0; i < kMaxPolyVoices; ++i)
            {
                auto& v = voices_[static_cast<size_t>(i)];
                synthMono += v.processSample(smoothed, bendSemi, false) * 0.52f;
                maxOverload = std::max(maxOverload, v.getOverloadLed());
            }
        }
        else
        {
            const bool isPara = (mode == VoiceMode::Para3);
            synthMono = voices_[0].processSample(smoothed, bendSemi, isPara);
            maxOverload = voices_[0].getOverloadLed();
        }

        // Authentic A-440 tuning reference oscillator (pure 440 Hz sine wave)
        if (smoothed.a440On)
        {
            a440Phase_ += 440.0 * invSampleRate_;
            if (a440Phase_ >= 1.0) a440Phase_ -= 1.0;
            synthMono += static_cast<float>(std::sin(dsp::kTwoPi * a440Phase_)) * 0.28f;
        }

        float l = synthMono;
        float r = synthMono;

        // Subtle studio companion FX with click-free smoothed mix bypass
        if (smoothDelayMix > 1.0e-5f)
            delay_.process(l, r, smoothDelayMix, smoothed.delayTime, smoothDelayFb);

        if (smoothReverbMix > 1.0e-5f)
            reverb_.process(l, r, smoothReverbMix, 0.74f);

        // Master output stage: smooth volume + DC block + gentle analog output headroom protection
        const float masterGain = static_cast<float>(volSmoother_.process(static_cast<double>(smoothed.mainVolume))) * 1.12f;
        l = dsp::fastTanh(outDcL_.process(l * masterGain));
        r = dsp::fastTanh(outDcR_.process(r * masterGain));

        // Guard against any NaN/Inf from extreme host modulation
        if (!std::isfinite(l)) l = 0.0f;
        if (!std::isfinite(r)) r = 0.0f;

        outL = l;
        outR = r;

        // Update UI telemetry (lock-free with release/acquire on scopeWritePos_)
        overloadMeter_.store(maxOverload, std::memory_order_relaxed);
        const int pos = scopeWritePos_.load(std::memory_order_relaxed);
        scopeRing_[static_cast<size_t>(pos)].store((l + r) * 0.5f, std::memory_order_relaxed);
        scopeWritePos_.store(static_cast<int>(static_cast<unsigned>(pos + 1) & static_cast<unsigned>(kScopeSize - 1)), std::memory_order_release);
    }

    float getOverloadLevel() const noexcept
    {
        return overloadMeter_.load(std::memory_order_relaxed);
    }

    void copyScopeData(float* dest, int numSamples) const noexcept
    {
        const int count = std::min(numSamples, kScopeSize);
        const int head = scopeWritePos_.load(std::memory_order_acquire);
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
        if (heldCount_ >= kMaxHeldNotes)
        {
            for (size_t i = 1; i < kMaxHeldNotes; ++i)
                heldNotes_[i - 1] = heldNotes_[i];
            heldCount_ = kMaxHeldNotes - 1;
        }
        heldNotes_[heldCount_++] = { note, vel };
    }

    void removeHeldNote(int note) noexcept
    {
        size_t out = 0;
        for (size_t i = 0; i < heldCount_; ++i)
        {
            if (heldNotes_[i].note != note)
                heldNotes_[out++] = heldNotes_[i];
        }
        heldCount_ = out;
    }

    HeldNote pickMonoNote() const noexcept
    {
        if (heldCount_ == 0)
            return { -1, 0.0f };

        const auto prio = static_cast<NotePriority>(params_.notePriority);
        if (prio == NotePriority::Last)
            return heldNotes_[heldCount_ - 1];

        HeldNote best = heldNotes_[0];
        for (size_t i = 1; i < heldCount_; ++i)
        {
            const auto& h = heldNotes_[i];
            if (prio == NotePriority::Low && h.note < best.note)
                best = h;
            else if (prio == NotePriority::High && h.note > best.note)
                best = h;
        }
        return best;
    }

    void updateParaphonicPitches() noexcept
    {
        if (heldCount_ == 0)
            return;
        // Sort held pitches low -> high and distribute across Osc 1, Osc 2, Osc 3
        std::array<int, kMaxHeldNotes> sorted {};
        const size_t n = std::min(heldCount_, sorted.size());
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
    std::array<HeldNote, kMaxHeldNotes> heldNotes_{};
    size_t heldCount_ = 0;
    bool paramsInitialized_ = false;
    bool sustainPedalDown_ = false;
    bool hasPlayedAnyNote_ = false;
    double pitchBendTargetSemitones_ = 0.0;
    bool midiModWheelActive_ = false;
    float midiModWheelValue_ = 0.0f;
    double a440Phase_ = 0.0;
    uint64_t noteAgeCounter_ = 0;

    dsp::WarmTapeDelay delay_;
    dsp::StudioPlateReverb reverb_;
    dsp::DcBlocker outDcL_;
    dsp::DcBlocker outDcR_;
    dsp::OnePoleSmoother volSmoother_;
    dsp::OnePoleSmoother pitchBendSmoother_;
    dsp::OnePoleSmoother modWheelSmoother_;
    dsp::OnePoleSmoother emphasisSmoother_;
    dsp::OnePoleSmoother contourSmoother_;
    dsp::OnePoleSmoother mix1Smoother_;
    dsp::OnePoleSmoother mix2Smoother_;
    dsp::OnePoleSmoother mix3Smoother_;
    dsp::OnePoleSmoother mixNoiseSmoother_;
    dsp::OnePoleSmoother mixOverloadSmoother_;
    dsp::OnePoleSmoother delayMixSmoother_;
    dsp::OnePoleSmoother delayFbSmoother_;
    dsp::OnePoleSmoother reverbMixSmoother_;

    std::atomic<uint64_t> activeNoteBitsLow_ { 0 };
    std::atomic<uint64_t> activeNoteBitsHigh_ { 0 };
    std::atomic<float> overloadMeter_ { 0.0f };
    std::array<std::atomic<float>, kScopeSize> scopeRing_ {};
    std::atomic<int> scopeWritePos_ { 0 };
};

} // namespace moogx
