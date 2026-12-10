#pragma once

#include "DX7Patch.h"
#include "DX7Algorithms.h"
#include "DX7Envelope.h"
#include "DX7Tables.h"
#include <array>
#include <cstdint>

namespace dxxx {

/**
 * Hardware-faithful 6-Operator Yamaha DX7 Voice.
 *
 * Implements:
 * - Exact 32 DX7 algorithms evaluated OP6 -> OP1
 * - Authentic YM21280 2-sample averaged feedback path (prevents chaotic Nyquist noise)
 * - Exact DX7 modulation index scaling (output level 99 -> ~4*pi peak phase modulation)
 * - Authentic 4-rate/4-level operator EGs + 4-rate/4-level Pitch EG
 * - Keyboard level scaling, keyboard rate scaling, velocity sensitivity, AMS/PMS LFO
 * - Selectable DAC emulation (32-bit Pure, DX7 MkI 12-bit YM3012, DX7 MkII Warm)
 * - Click-free steal / quick-release cosine fade-out ramp
 */
class DX7Voice {
public:
    void prepare(double sampleRate);
    void noteOn(int midiNote, int velocity, const DXXXPatch& patch);
    void noteOff();
    void forceQuickRelease();
    void startStealFade(double fadeMs = 4.0);
    void reset();

    // Renders one sample of 6-operator FM output
    float processSample(const DXXXPatch& patch,
                        float lfoVal,
                        float pitchBendSemitones,
                        float modWheel0to1);

    bool isActive() const { return active_; }
    bool isReleased() const { return released_; }
    bool isStealing() const { return stealing_; }
    int  getMidiNote() const { return midiNote_; }
    float getCurrentEnvelopeEnergy() const { return lastEnergy_; }

private:
    double sampleRate_ = 44100.0;
    bool active_ = false;
    bool released_ = false;
    bool stealing_ = false;
    float stealGain_ = 1.0f;
    float stealStep_ = 0.0f;
    int midiNote_ = 60;
    int velocity_ = 100;

    std::array<uint32_t, 6> phase24_{};
    std::array<double, 6>   baseFreqs_{};
    std::array<float, 6>    opStaticLevel_{}; // outputLevel + KLS + velocity (internal 0..4064 units)
    std::array<float, 6>    opOut_{};
    std::array<DX7Envelope, 6> opEg_{};
    DX7PitchEnvelope pitchEg_;

    // Authentic DX7 2-sample feedback history
    float fbPrev1_ = 0.0f;
    float fbPrev2_ = 0.0f;

    // SR-invariant DAC reconstruction LPF states & cached coefficients
    float dacLpfState_ = 0.0f;
    float dacAlphaMkI_ = 0.85f;
    float dacAlphaMkII_ = 0.90f;
    float lastEnergy_ = 0.0f;
};

} // namespace dxxx
