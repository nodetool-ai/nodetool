#pragma once

#include "DspUtils.h"
#include "RhodesParameters.h"
#include "RhodesVoice.h"

#include <array>
#include <cstdint>

namespace rhodex::dsp {

// ==============================================================================
// 32-Voice Polyphonic Rhodes Harp Engine
// Features:
//   - True restrike superposition on same key (vibrating tine struck again!)
//   - Smart quietest-oldest voice stealing with click-free 8ms fade
//   - Sustain pedal (CC64) with subtle open-harp sympathetic wood/aluminum resonance
//   - Pitch bend (±2 semitones) smoothed click-free
// ==============================================================================
class RhodesHarp {
public:
    static constexpr int kMaxVoices = 32;

    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        for (auto& voice : voices) {
            voice.prepare(sr);
        }
        pitchBendSmoother.setTimeMs(8.0f, static_cast<float>(sr));
        pitchBendSmoother.reset(1.0f);
        sustainGlowSmoother.setTimeMs(45.0f, static_cast<float>(sr));
        sustainGlowSmoother.reset(0.0f);

        // Sympathetic wooden harp case & aluminum frame body resonances
        // Gives big sustained chords that authentic warm, woody acoustic weight!
        harpBody1.setBandpass(sr, 138.0, 4.2);
        harpBody2.setBandpass(sr, 285.0, 5.0);
        harpBody3.setBandpass(sr, 520.0, 5.5);
        reset();
    }

    void reset() noexcept {
        for (auto& voice : voices) {
            voice.reset();
        }
        sustainPedal = false;
        targetPitchBendRatio = 1.0f;
        pitchBendSmoother.reset(1.0f);
        sustainGlowSmoother.reset(0.0f);
        harpBody1.reset();
        harpBody2.reset();
        harpBody3.reset();
        voiceOrderCounter = 0;
    }

    void noteOn(int midiNote, float velocity, const RhodesParams& params) noexcept {
        if (velocity <= 0.0f) {
            noteOff(midiNote, params);
            return;
        }
        ++voiceOrderCounter;

        // 1. If the exact same key is already active and not stealing, restrike that physical tine!
        for (auto& voice : voices) {
            if (voice.isActive() && !voice.isStealing() && voice.getMidiNote() == midiNote) {
                voice.noteOn(midiNote, velocity, params, voiceOrderCounter);
                return;
            }
        }

        // 2. Find an inactive voice
        for (auto& voice : voices) {
            if (!voice.isActive()) {
                voice.noteOn(midiNote, velocity, params, voiceOrderCounter);
                return;
            }
        }

        // 3. Steal best candidate (prefer released/sustained quietest voice, else oldest quietest)
        int victim = 0;
        float bestScore = -1e9f;
        for (int i = 0; i < kMaxVoices; ++i) {
            float score = 0.0f;
            if (voices[i].isStealing()) score += 100.0f;
            if (!voices[i].isKeyDown()) score += 10.0f;
            score -= voices[i].getEnergy() * 50.0f;
            score += static_cast<float>(voiceOrderCounter - voices[i].getOrder()) * 0.001f;
            if (score > bestScore) {
                bestScore = score;
                victim = i;
            }
        }
        voices[victim].noteOn(midiNote, velocity, params, voiceOrderCounter);
    }

    void noteOff(int midiNote, const RhodesParams& params) noexcept {
        for (auto& voice : voices) {
            if (voice.isActive() && voice.getMidiNote() == midiNote && voice.isKeyDown()) {
                voice.noteOff(sustainPedal, params);
            }
        }
    }

    void setSustainPedal(bool down, const RhodesParams& params) noexcept {
        if (sustainPedal == down) return;
        sustainPedal = down;
        if (!sustainPedal) {
            for (auto& voice : voices) {
                if (voice.isActive() && voice.isSustained()) {
                    voice.releaseSustain(params);
                }
            }
        }
    }

    void setPitchBend(float semitones) noexcept {
        targetPitchBendRatio = std::pow(2.0f, clampf(semitones, -12.0f, 12.0f) / 12.0f);
    }

    void allNotesOff(const RhodesParams& params) noexcept {
        sustainPedal = false;
        for (auto& voice : voices) {
            if (voice.isActive()) {
                voice.noteOff(false, params);
            }
        }
    }

    int getActiveVoiceCount() const noexcept {
        int count = 0;
        for (const auto& v : voices) {
            if (v.isActive()) ++count;
        }
        return count;
    }

    bool isSustainDown() const noexcept { return sustainPedal; }

    void processSample(const RhodesParams& params, float& outL, float& outR) noexcept {
        const float bend = pitchBendSmoother.process(targetPitchBendRatio);
        float sumL = 0.0f;
        float sumR = 0.0f;

        for (auto& voice : voices) {
            if (voice.isActive()) {
                voice.processSample(params, bend, sumL, sumR);
            }
        }

        // Subtle sympathetic wooden case / open-harp body resonance
        const float mono = 0.5f * (sumL + sumR);
        const float susBoost = 1.0f + 0.85f * sustainGlowSmoother.process(sustainPedal ? 1.0f : 0.0f);
        const float body = (harpBody1.process(mono) * 0.045f
                          + harpBody2.process(mono) * 0.032f
                          + harpBody3.process(mono) * 0.018f) * susBoost;

        outL = sumL + body;
        outR = sumR + body;
    }

private:
    double sr = 44100.0;
    std::array<RhodesVoice, kMaxVoices> voices;
    bool sustainPedal = false;
    float targetPitchBendRatio = 1.0f;
    OnePole pitchBendSmoother;
    OnePole sustainGlowSmoother;
    Biquad harpBody1, harpBody2, harpBody3;
    uint64_t voiceOrderCounter = 0;
};

} // namespace rhodex::dsp
