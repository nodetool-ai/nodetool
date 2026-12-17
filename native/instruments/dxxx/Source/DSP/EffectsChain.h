#pragma once

#include "DX7Patch.h"
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <vector>

namespace dxxx {

/**
 * Vintage Suitcase Preamp (ADAA1 asymmetric triode + Baxandall EQ + smooth 2x12 Cab crossfade),
 * Optical Stereo Vibrato, Analog BBD Stereo Chorus (Cubic Hermite + power-of-two bitmask),
 * 8-Line Hadamard FDN Studio Reverb (SR-invariant damping & ms-based modulation),
 * and Stereo-Linked ADAA1 Master Soft Limiter.
 */
class EffectsChain {
public:
    void prepare(double sampleRate);
    void reset();

    void processStereoSample(const FxChainParams& params, float& left, float& right);

    // Lock-free UI telemetry (0..1 optical tremolo lamp brightness L/R)
    float getVibratoLampL() const { return lampL_.load(std::memory_order_relaxed); }
    float getVibratoLampR() const { return lampR_.load(std::memory_order_relaxed); }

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
            if (std::abs(z1) < 1.0e-20f) z1 = 0.0f;
            if (std::abs(z2) < 1.0e-20f) z2 = 0.0f;
            return y;
        }
    };

    void updatePreampEQ(float bass, float treble);
    void snapSmoothers(const FxChainParams& params);

    double sampleRate_ = 44100.0;

    // SR-invariant cached filter/smoothing coefficients
    float smoothAlpha_ = 0.002f;       // ~10 ms continuous param smoother
    float dcPole_ = 0.998f;            // exact exp(-2*pi*12 / sr)
    float bbdAlpha_ = 0.65f;           // exact 1 - exp(-2*pi*7500 / sr)
    float ldrAttackAlpha_ = 0.002f;    // exact 1 - exp(-1 / (0.012 * sr))
    float ldrReleaseAlpha_ = 0.001f;   // exact 1 - exp(-1 / (0.024 * sr))
    float fdnModDepthSamples_ = 6.5f;  // 0.147 ms * sr

    // Per-sample smoothed FX parameters
    bool smoothersInitialized_ = false;
    float smVibRate_ = 4.6f;
    float smVibDepth_ = 0.0f;
    float smVibStereo_ = 1.0f;
    float smPreampDrive_ = 0.0f;
    float smPreampBass_ = 0.0f;
    float smPreampTreble_ = 0.0f;
    float smCabMix_ = 0.0f;
    float smChorusRate_ = 0.52f;
    float smChorusDepth_ = 0.48f;
    float smChorusMix_ = 0.30f;
    float smReverbSize_ = 0.58f;
    float smReverbDamp_ = 0.42f;
    float smReverbMix_ = 0.22f;
    float smMasterVolume_ = 0.85f;

    // 1. Optical Suitcase Stereo Vibrato
    float vibPhase_ = 0.0f;
    float lampLState_ = 1.0f;
    float lampRState_ = 1.0f;
    std::atomic<float> lampL_{1.0f};
    std::atomic<float> lampR_{1.0f};

    // 2. Baxandall EQ + ADAA1 Tube Preamp + 2x12 Cabinet Sim (L & R)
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
    bool preampAdaaInit_ = false;
    double preampPrevXL_ = 0.0, preampPrevF1L_ = 0.0;
    double preampPrevXR_ = 0.0, preampPrevF1R_ = 0.0;

    // 3. Analog BBD Stereo Chorus (power-of-two buffer + Cubic Hermite)
    std::vector<float> chorusBufL_;
    std::vector<float> chorusBufR_;
    uint32_t chorusMask_ = 0;
    uint32_t chorusWritePos_ = 0;
    float chorusPhase_ = 0.0f;
    float bbdLpfL_ = 0.0f;
    float bbdLpfR_ = 0.0f;

    // 4. 8-Line Hadamard FDN Studio Reverb (power-of-two buffers + Cubic Hermite)
    static constexpr int kFdnLines = 8;
    std::array<std::vector<float>, kFdnLines> fdnBufs_;
    std::array<uint32_t, kFdnLines> fdnMasks_{};
    std::array<uint32_t, kFdnLines> fdnPos_{};
    std::array<float, kFdnLines> fdnBaseSamples_{};
    std::array<float, kFdnLines> fdnDampState_{};
    float reverbModPhase_ = 0.0f;
    float cachedRevDampParam_ = -1.0f;
    float cachedRevDampAlpha_ = 0.5f;
    Biquad reverbHpfL_, reverbHpfR_;

    // 5. Stereo-linked ADAA1 soft limiter state
    double limPrevExcess_ = 0.0;
    double limPrevF1_ = 0.0;
};

} // namespace dxxx
