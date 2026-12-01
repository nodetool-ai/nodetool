#pragma once

#include "DX7Patch.h"
#include "DX7Voice.h"
#include "DX7LFO.h"
#include "EffectsChain.h"
#include <array>
#include <atomic>
#include <cstdint>

namespace dxxx {

/**
 * Pure 24-Voice Polyphonic Yamaha DX7 6-Operator FM Synthesizer Engine.
 *
 * Implements:
 *  - Authentic 6-operator YM21280 OPS / EGS FM synthesis (all 32 algorithms)
 *  - Authentic DX7 MkI 12-bit YM3012 DAC, MkII 16-bit, and Pure 32-bit modes
 *  - Subtle TX816/MkII stereo voice spread
 *  - Sustain pedal (CC64), Pitch Bend, Mod Wheel (CC1), All Notes Off
 *  - Vintage Analog Studio FX Rack (Autopan Tremolo, Tube EQ, BBD Chorus, 8-line FDN Reverb)
 *  - Lock-free telemetry for live backlit LCD oscilloscope & stereo VU meters
 */
class SynthEngine {
public:
    static constexpr int kMaxVoices = 24;
    static constexpr int kScopeSize = 512;

    SynthEngine();

    void prepare(double sampleRate, int maxBlockSize);
    void reset();

    void setPatch(const DXXXPatch& patch);
    DXXXPatch& getPatch() { return patch_; }
    const DXXXPatch& getPatch() const { return patch_; }

    void noteOn(int midiNote, int velocity);
    void noteOff(int midiNote);
    void setSustainPedal(bool down);
    void setPitchBend(float normalizedMinus1To1);
    void setModWheel(float normalized0To1);
    void allNotesOff();

    void processBlock(float* outL, float* outR, int numSamples);

    int   getActiveVoiceCount() const { return activeVoices_.load(std::memory_order_relaxed); }
    float getPeakLevelL() const { return peakL_.load(std::memory_order_relaxed); }
    float getPeakLevelR() const { return peakR_.load(std::memory_order_relaxed); }
    float getVibratoLampL() const { return fx_.getVibratoLampL(); }
    float getVibratoLampR() const { return fx_.getVibratoLampR(); }
    void  copyScopeBuffer(std::array<float, kScopeSize>& dest) const;

private:
    struct VoiceSlot {
        DX7Voice fm;
        int midiNote = -1;
        bool heldByKey = false;
        bool sustainedByPedal = false;
        uint64_t ageCounter = 0;
        bool active = false;
    };

    int allocateVoice(int midiNote);

    double sampleRate_ = 44100.0;
    DXXXPatch patch_;

    std::array<VoiceSlot, kMaxVoices> voices_{};
    uint64_t voiceAgeTick_ = 0;

    DX7LFO globalLfo_;
    EffectsChain fx_;

    bool sustainPedal_ = false;
    float pitchBendSemi_ = 0.0f;
    float modWheel_ = 0.0f;

    std::atomic<int>   activeVoices_{0};
    std::atomic<float> peakL_{0.0f};
    std::atomic<float> peakR_{0.0f};
    std::array<float, kScopeSize> scopeBuf_{};
    std::atomic<int> scopeWritePos_{0};
};

} // namespace dxxx
