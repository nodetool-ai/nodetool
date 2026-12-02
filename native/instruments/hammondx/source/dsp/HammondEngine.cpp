#include "HammondEngine.h"
#include <algorithm>
#include <cmath>

namespace hammondx {

HammondEngine::HammondEngine() {
    prepare(44100.0);
}

void HammondEngine::prepare(double sampleRate) {
    const double sr = std::max(8000.0, sampleRate);
    smoothCoeff_ = 1.0f - std::exp(-1.0f / static_cast<float>(sr * 0.015));

    generator_.prepare(sr);
    vibrato_.prepare(sr);
    preamp_.prepare(sr);
    leslie_.prepare(sr);
    reverb_.prepare(sr);
}

void HammondEngine::reset() {
    generator_.reset();
    vibrato_.reset();
    preamp_.reset();
    leslie_.reset();
    reverb_.reset();
}

void HammondEngine::setParams(const HammondEngineParams& params) {
    params_ = params;
    generator_.setParams(params.tonewheel);
    vibrato_.setMode(params.vibratoMode);
    preamp_.setSwell(params.swell);
    preamp_.setDrive(params.drive);
    preamp_.setBodyWarmth(params.bodyWarmth);
    leslie_.setParams(params.leslie);
    reverb_.setMix(params.reverbMix);
    reverb_.setDecay(params.reverbDecay);
}

void HammondEngine::handleMidiNoteOn(int midiChannel, int midiNote, float velocity) {
    if (midiChannel == 2) {
        generator_.noteOn(1, midiNote, velocity);
    } else if (midiChannel == 3) {
        generator_.noteOn(2, midiNote, velocity);
    } else {
        // Channel 1 (or omni): support full 61-key Upper + automatic bass pedal extension below C2,
        // or configurable Upper/Lower split!
        if (params_.splitEnabled && midiNote <= params_.splitNote) {
            if (midiNote < kManualMinNote) {
                generator_.noteOn(2, midiNote, velocity);
            } else {
                generator_.noteOn(1, midiNote, velocity);
            }
        } else {
            if (midiNote < kManualMinNote && midiNote >= kPedalMinNote) {
                // Playing below C2 on an 88-key controller naturally plays the 25-note Pedalboard!
                generator_.noteOn(2, midiNote, velocity);
            } else {
                // Clamp/wrap notes above C7 (96) into top octave if played on an 88-key controller
                int note = midiNote;
                while (note > kManualMaxNote) note -= 12;
                generator_.noteOn(0, note, velocity);
            }
        }
    }
}

void HammondEngine::handleMidiNoteOff(int midiChannel, int midiNote) {
    if (midiChannel == 2) {
        generator_.noteOff(1, midiNote);
    } else if (midiChannel == 3) {
        generator_.noteOff(2, midiNote);
    } else {
        // Release across all possible routed targets cleanly so toggling split never causes stuck notes!
        if (midiNote >= kPedalMinNote && midiNote <= kPedalMaxNote) {
            generator_.noteOff(2, midiNote);
        }
        int note = midiNote;
        while (note > kManualMaxNote) note -= 12;
        if (note >= kManualMinNote && note <= kManualMaxNote) {
            generator_.noteOff(0, note);
            generator_.noteOff(1, note);
        }
    }
}

void HammondEngine::allNotesOff() {
    generator_.allNotesOff();
}

StereoFrame HammondEngine::processSample() noexcept {
    masterGainSmoothed_ += smoothCoeff_ * (params_.masterGain - masterGainSmoothed_);

    // 1. 91-Tonewheel Electro-Mechanical Generator + 9-Contact Keybed + Percussion
    const TonewheelOutput tw = generator_.processSample();

    // 2. Authentic B-3 Vibrato / Chorus Busbar Routing:
    // Upper and Lower manuals independently switch into the Scanner Vibrato/Chorus line;
    // Percussion and Pedalboard bypass the vibrato scanner just like a real Hammond B-3!
    float toVibrato = 0.0f;
    float bypassVibrato = tw.pedalSignal + tw.percussionSignal;

    if (params_.vibratoUpper) {
        toVibrato += tw.upperSignal;
    } else {
        bypassVibrato += tw.upperSignal;
    }

    if (params_.vibratoLower) {
        toVibrato += tw.lowerSignal;
    } else {
        bypassVibrato += tw.lowerSignal;
    }

    const float scanned = vibrato_.processSample(toVibrato);
    const float preampInput = scanned + bypassVibrato;

    // 3. AO-28 Tube Preamp + Swell Loudness Contour + 4x Oversampled 6550 Saturation
    const float tubeOut = preamp_.processSample(preampInput);

    // 4. Physical Leslie 122 / 147 Dual-Rotor Speaker & Louvered Wooden Cabinet
    StereoFrame stereo = leslie_.processSample(tubeOut);

    // 5. Vintage 3-Spring Reverb Tank
    stereo = reverb_.processSample(stereo);

    // 6. Master Gain + Transparent Analog Soft-Ceiling Limiter (prevents hard digital overs)
    const float g = masterGainSmoothed_ * 0.96f;
    auto softCeiling = [](float x) noexcept {
        if (x > 0.92f)  return 0.92f + 0.08f * std::tanh((x - 0.92f) * 8.0f);
        if (x < -0.92f) return -0.92f + 0.08f * std::tanh((x + 0.92f) * 8.0f);
        return x;
    };

    return {
        softCeiling(stereo.left * g),
        softCeiling(stereo.right * g)
    };
}

} // namespace hammondx
