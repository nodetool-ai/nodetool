#pragma once

#include "DX7Patch.h"
#include <array>
#include <vector>

namespace dxxx {

/**
 * Vintage Suitcase Preamp, Optical Stereo Vibrato, 2x12 Cabinet,
 * Analog BBD Stereo Chorus, 8-Line FDN Studio Reverb, and Master Limiter.
 */
class EffectsChain {
public:
    void prepare(double sampleRate);
    void reset();

    void processStereoSample(const FxChainParams& params, float& left, float& right);

    // For UI visualization (0..1 optical tremolo lamp brightness L/R)
    float getVibratoLampL() const { return lampL_; }
    float getVibratoLampR() const { return lampR_; }

private:
    struct Biquad {
        float b0 = 1.f, b1 = 0.f, b2 = 0.f, a1 = 0.f, a2 = 0.f;
        float z1 = 0.f, z2 = 0.f;

        void reset() { z1 = 0.f; z2 = 0.f; }
        void setLowShelf(double sr, double freq, double gainDb);
        void setHighShelf(double sr, double freq, double gainDb);
        void setPeaking(double sr, double freq, double q, double gainDb);
        void setLowPass(double sr, double freq, double q);
        void setHighPass(double sr, double freq, double q);
        float process(float x) {
            float y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            return y;
        }
    };

    void updatePreampEQ(float bass, float treble);

    double sampleRate_ = 44100.0;

    // 1. Optical Suitcase Stereo Vibrato
    float vibPhase_ = 0.0f;
    float lampL_ = 1.0f;
    float lampR_ = 1.0f;

    // 2. Baxandall EQ + 2x12 Cabinet Sim (L & R)
    float lastBass_ = -99.0f;
    float lastTreble_ = -99.0f;
    Biquad lowShelfL_, lowShelfR_;
    Biquad highShelfL_, highShelfR_;
    Biquad cabLowPunchL_, cabLowPunchR_;
    Biquad cabMidDipL_, cabMidDipR_;
    Biquad cabPresenceL_, cabPresenceR_;
    Biquad cabRollOffL_, cabRollOffR_;
    float tubeDcPrevXL_ = 0.f, tubeDcPrevYL_ = 0.f;
    float tubeDcPrevXR_ = 0.f, tubeDcPrevYR_ = 0.f;

    // 3. Analog BBD Stereo Chorus
    std::vector<float> chorusBufL_;
    std::vector<float> chorusBufR_;
    int chorusWritePos_ = 0;
    float chorusPhase_ = 0.0f;
    float bbdLpfL_ = 0.0f;
    float bbdLpfR_ = 0.0f;

    // 4. 8-Line Hadamard FDN Studio Reverb
    static constexpr int kFdnLines = 8;
    std::array<std::vector<float>, kFdnLines> fdnBufs_;
    std::array<int, kFdnLines> fdnPos_{};
    std::array<int, kFdnLines> fdnLengths_{};
    std::array<float, kFdnLines> fdnDampState_{};
    float reverbModPhase_ = 0.0f;
    Biquad reverbHpfL_, reverbHpfR_;
};

} // namespace dxxx
