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
//   - Smart quietest-oldest voice stealing with live 8 ms anti-click steal pool
//   - Sustain pedal (CC64) with subtle open-harp sympathetic wood/aluminum resonance
//   - Pitch bend (±2 semitones) smoothed click-free
// ==============================================================================
class RhodesHarp {
public:
    static constexpr int kMaxVoices = 32;
    static constexpr int kStealPoolSize = 8;
    // Sympathetic tine resonator bank (MIDI 45 A2 .. MIDI 76 E5, 32 undamped harp tines)
    static constexpr int kNumSympTines = 32;
    static constexpr int kSympBaseMidi = 45;

    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        for (auto& voice : voices) {
            voice.prepare(sr);
        }
        for (auto& sv : stealPool) {
            sv.prepare(sr);
        }
        pitchBendSmoother.setTimeMs(8.0f, static_cast<float>(sr));
        pitchBendSmoother.reset(1.0f);
        sustainGlowSmoother.setTimeMs(18.0f, static_cast<float>(sr));
        sustainGlowSmoother.reset(0.0f);

        // Precompute SR-invariant high-Q rotation resonators for sympathetic harp tines
        for (int i = 0; i < kNumSympTines; ++i) {
            const int note = kSympBaseMidi + i;
            const double f = static_cast<double>(midiToFreq(static_cast<float>(note)));
            const double w = kTwoPi * std::min(f, 0.44 * sr) / sr;
            sympCos[i] = std::cos(w);
            sympSin[i] = std::sin(w);

            const float reg = clampf((static_cast<float>(note) - 28.0f) / 72.0f, 0.0f, 1.0f);
            // High-Q sympathetic ring when pedal is down (T60 ~ 4.2s low -> 1.8s upper)
            const double susT60 = static_cast<double>(lerpf(4.2f, 1.8f, reg));
            const double dmpT60 = static_cast<double>(lerpf(0.095f, 0.045f, reg));
            sympSusR[i]  = std::exp(-6.907755278982137 / (susT60 * sr));
            sympDampR[i] = std::exp(-6.907755278982137 / (dmpT60 * sr));
            // Normalize drive by (1 - r_sus) so resonant peak gain is strictly SR-invariant across 44.1..192 kHz!
            // Subtle coupling weight (gentle high-register taper so treble never rings harsh)
            const double regWeight = static_cast<double>(lerpf(1.0f, 0.72f, reg));
            sympDrive[i] = (1.0 - sympSusR[i]) * 0.18 * regWeight;
            sympPanPos[i] = reg * 2.0f - 1.0f;
        }
        reset();
    }

    void reset() noexcept {
        for (auto& voice : voices) {
            voice.reset();
        }
        for (auto& sv : stealPool) {
            sv.reset();
        }
        stealWriteIdx = 0;
        sustainPedal = false;
        targetPitchBendRatio = 1.0f;
        pitchBendSmoother.reset(1.0f);
        sustainGlowSmoother.reset(0.0f);
        sympU.fill(0.0);
        sympV.fill(0.0);
        sympActive = false;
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

        // 3. Steal best candidate & hand off active voice to parallel 8ms anti-click fade pool!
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

        if (voices[victim].isActive()) {
            auto& fader = stealPool[stealWriteIdx & (kStealPoolSize - 1u)];
            stealWriteIdx = (stealWriteIdx + 1u) & (kStealPoolSize - 1u);
            fader = voices[victim];
            fader.startSteal();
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
        for (auto& sv : stealPool) {
            if (sv.isActive()) {
                sv.processSample(params, bend, sumL, sumR);
            }
        }

        // Sympathetic tine resonance: when sustain pedal is down, undamped harp tines whose
        // natural frequencies match partials of sounding notes absorb subtle mechanical energy
        // through the harp frame and ring softly across the stereo field.
        const float pedalAmt = sustainGlowSmoother.process(sustainPedal ? 1.0f : 0.0f);
        if (pedalAmt > 1.0e-4f || sympActive) {
            const double monoIn = 0.5 * static_cast<double>(sumL + sumR) * static_cast<double>(pedalAmt);
            const double dampBlend = 1.0 - static_cast<double>(pedalAmt);
            const float widthScale = 0.55f * params.stereoWidth;

            double sympL = 0.0;
            double sympR = 0.0;
            double energy = 0.0;

            for (int i = 0; i < kNumSympTines; ++i) {
                const double r = sympSusR[i] + dampBlend * (sympDampR[i] - sympSusR[i]);
                const double ui = sympU[i];
                const double vi = sympV[i];
                const double nu = flushDenormalD(r * (sympCos[i] * ui - sympSin[i] * vi) + sympDrive[i] * monoIn);
                const double nv = flushDenormalD(r * (sympSin[i] * ui + sympCos[i] * vi));
                sympU[i] = nu;
                sympV[i] = nv;
                energy += nu * nu + nv * nv;

                const double p = static_cast<double>(sympPanPos[i] * widthScale);
                sympL += nu * (0.5 - 0.5 * p);
                sympR += nu * (0.5 + 0.5 * p);
            }

            sympActive = (pedalAmt > 1.0e-4f) || (energy > 1.0e-12);
            outL = sumL + static_cast<float>(sympL);
            outR = sumR + static_cast<float>(sympR);
        } else {
            outL = sumL;
            outR = sumR;
        }
    }

private:
    double sr = 44100.0;
    std::array<RhodesVoice, kMaxVoices> voices;
    std::array<RhodesVoice, kStealPoolSize> stealPool;
    uint32_t stealWriteIdx = 0;
    bool sustainPedal = false;
    float targetPitchBendRatio = 1.0f;
    OnePole pitchBendSmoother;
    OnePole sustainGlowSmoother;

    std::array<double, kNumSympTines> sympCos{};
    std::array<double, kNumSympTines> sympSin{};
    std::array<double, kNumSympTines> sympSusR{};
    std::array<double, kNumSympTines> sympDampR{};
    std::array<double, kNumSympTines> sympDrive{};
    std::array<float,  kNumSympTines> sympPanPos{};
    std::array<double, kNumSympTines> sympU{};
    std::array<double, kNumSympTines> sympV{};
    bool sympActive = false;
    uint64_t voiceOrderCounter = 0;
};

} // namespace rhodex::dsp
