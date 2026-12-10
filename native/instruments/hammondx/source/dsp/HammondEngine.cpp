#include "HammondEngine.h"
#include <algorithm>
#include <cmath>

namespace hammondx {

namespace {
constexpr double kLn2 = 0.69314718055994530942;

inline double tanhF1(double x) noexcept {
    const double ax = std::abs(x);
    return ax + std::log1p(std::exp(-2.0 * ax)) - kLn2;
}

inline double adaa1Tanh(double x, double& prevX, double& prevF1) noexcept {
    const double f1 = tanhF1(x);
    const double dx = x - prevX;
    double y;
    if (std::abs(dx) < 1.0e-5) {
        y = std::tanh(0.5 * (x + prevX));
    } else {
        y = (f1 - prevF1) / dx;
    }
    prevX = x;
    prevF1 = f1;
    return y;
}
} // namespace

HammondEngine::HammondEngine() {
    prepare(44100.0);
}

void HammondEngine::prepare(double sampleRate) {
    const double sr = std::max(8000.0, sampleRate);
    smoothCoeff_ = static_cast<float>(1.0 - std::exp(-1.0 / (sr * 0.015)));

    generator_.prepare(sr);
    vibrato_.prepare(sr);
    preamp_.prepare(sr);
    leslie_.prepare(sr);
    reverb_.prepare(sr);

    masterGainSmoothed_ = params_.masterGain;
    limPrevExcess_ = 0.0;
    limPrevF1_ = 0.0;
}

void HammondEngine::reset() {
    generator_.reset();
    vibrato_.reset();
    preamp_.reset();
    leslie_.reset();
    reverb_.reset();
    masterGainSmoothed_ = params_.masterGain;
    limPrevExcess_ = 0.0;
    limPrevF1_ = 0.0;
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
    if (velocity <= 0.0f) {
        handleMidiNoteOff(midiChannel, midiNote);
        return;
    }
    if (midiChannel == 2) {
        generator_.noteOn(1, midiNote, velocity);
    } else if (midiChannel == 3) {
        generator_.noteOn(2, midiNote, velocity);
    } else {
        if (params_.splitEnabled && midiNote <= params_.splitNote) {
            if (midiNote < kManualMinNote) {
                generator_.noteOn(2, midiNote, velocity);
            } else {
                generator_.noteOn(1, midiNote, velocity);
            }
        } else {
            if (midiNote < kManualMinNote && midiNote >= kPedalMinNote) {
                generator_.noteOn(2, midiNote, velocity);
            } else {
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

    // 2. Authentic B-3 Vibrato / Chorus Busbar Routing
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

    // 6. Master Gain + Stereo-Linked C1-Continuous ADAA1 Soft-Ceiling Limiter (0.92 + 0.08*tanh((x-0.92)/0.08))
    const float g = masterGainSmoothed_ * 0.96f;
    float outL = stereo.left * g;
    float outR = stereo.right * g;

    constexpr double kThresh = 0.92;
    constexpr double kKnee   = 0.08;
    const double peak = static_cast<double>(std::max(std::abs(outL), std::abs(outR)));
    const double excess = (peak > kThresh) ? ((peak - kThresh) / kKnee) : 0.0;
    const double shaped = adaa1Tanh(excess, limPrevExcess_, limPrevF1_);

    if (peak > kThresh) {
        const double limitedPeak = kThresh + kKnee * std::clamp(shaped, 0.0, 1.0);
        const float limGain = static_cast<float>(std::min(1.0, limitedPeak / peak));
        outL *= limGain;
        outR *= limGain;
    }

    return { outL, outR };
}

void HammondEngine::processBlock(float* outL, float* outR, int numSamples) noexcept {
    if (numSamples <= 0 || outL == nullptr || outR == nullptr) return;
    for (int i = 0; i < numSamples; ++i) {
        const StereoFrame f = processSample();
        outL[i] = f.left;
        outR[i] = f.right;
    }
}

} // namespace hammondx
