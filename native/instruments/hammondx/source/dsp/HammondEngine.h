#pragma once

#include "HammondConstants.h"
#include "TonewheelGenerator.h"
#include "ScannerVibrato.h"
#include "TubePreamp.h"
#include "LeslieSimulator.h"
#include "SpringReverb.h"
#include <cmath>

namespace hammondx {

struct HammondEngineParams {
    TonewheelParams tonewheel;

    VibratoMode vibratoMode = VibratoMode::C3;
    bool vibratoUpper = true;
    bool vibratoLower = false;

    float swell = 0.85f;
    float drive = 0.35f;
    float bodyWarmth = 0.55f;

    LeslieParams leslie;

    float reverbMix = 0.18f;
    float reverbDecay = 0.45f;

    float masterGain = 0.82f;

    // Optional single-keyboard split mode:
    // When enabled, Channel 1 notes below splitNote route to Lower Manual (and bottom octave to Pedals)
    bool splitEnabled = false;
    int splitNote = 59; // B3
};

// Complete end-to-end sample-accurate Hammond B-3 + AO-28 + Leslie 122/147 + Spring Reverb Engine
class HammondEngine {
public:
    HammondEngine();

    void prepare(double sampleRate);
    void reset();
    void setParams(const HammondEngineParams& params);

    // Direct manual MIDI routing (channel 1=Upper, 2=Lower, 3=Pedals, or auto-split on ch 1)
    // Velocity <= 0 is treated as Note-Off.
    void handleMidiNoteOn(int midiChannel, int midiNote, float velocity);
    void handleMidiNoteOff(int midiChannel, int midiNote);
    void allNotesOff();

    // Process one stereo output frame or block
    StereoFrame processSample() noexcept;
    void processBlock(float* outL, float* outR, int numSamples) noexcept;

    // Exact C1-continuous master ceiling curve (slope = 1.0 on both sides of +/- 0.92, ceiling = 1.0)
    static inline float softCeilingCurve(float x) noexcept {
        constexpr float kThresh = 0.92f;
        constexpr float kKnee = 0.08f;
        if (x > kThresh)  return  kThresh + kKnee * std::tanh((x - kThresh) / kKnee);
        if (x < -kThresh) return -kThresh + kKnee * std::tanh((x + kThresh) / kKnee);
        return x;
    }

    // Latency & verification helpers
    static constexpr int getLatencySamples() noexcept { return TubePreamp::getLatencySamples(); }
    int getLeslieMaxCabinetTapSamples() const noexcept { return leslie_.getMaxCabinetTapSamples(); }

    // Telemetry for UI
    float getHornAngle() const noexcept { return leslie_.getHornAngle(); }
    float getDrumAngle() const noexcept { return leslie_.getDrumAngle(); }
    float getHornRpm() const noexcept { return leslie_.getHornRpm(); }
    float getDrumRpm() const noexcept { return leslie_.getDrumRpm(); }
    int getActiveKeyCount() const noexcept { return generator_.getActiveKeyCount(); }

private:
    TonewheelGenerator generator_;
    ScannerVibrato vibrato_;
    TubePreamp preamp_;
    LeslieSimulator leslie_;
    SpringReverb reverb_;

    HammondEngineParams params_{};

    float masterGainSmoothed_ = 0.82f;
    float smoothCoeff_ = 0.002f;

    // Stereo-linked ADAA1 soft-ceiling state
    double limPrevExcess_ = 0.0;
    double limPrevF1_ = 0.0;
};

} // namespace hammondx
