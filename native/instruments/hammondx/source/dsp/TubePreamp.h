#pragma once

#include "HammondConstants.h"
#include <array>

namespace hammondx {

// AO-28 Dual-Triode Preamp + Expression Swell Loudness Network +
// 4x Oversampled 12AX7 / 6550 Push-Pull Tube Overdrive & Matching Transformer Iron Saturation.
class TubePreamp {
public:
    TubePreamp();

    void prepare(double sampleRate);
    void reset();

    void setSwell(float swell01);          // 0..1 Expression pedal
    void setDrive(float drive01);          // 0..1 Preamp & power amp saturation
    void setBodyWarmth(float warmth01);    // 0..1 Low-end transformer iron fatness

    float processSample(float input) noexcept;
    static constexpr int getLatencySamples() noexcept { return 4; }

private:
    // 2x polyphase halfband IIR allpass filter (used twice for clean 4x oversampling!)
    struct HalfbandStage {
        // 2-branch allpass coefficients (6th-order elliptic halfband, >65dB stopband rejection)
        static constexpr float a0 = 0.16175849836770106f;
        static constexpr float a1 = 0.7330289323414905f;
        static constexpr float b0 = 0.04114578028612247f;
        static constexpr float b1 = 0.4494359751751621f;

        float za0 = 0.0f, za1 = 0.0f, za2 = 0.0f, za3 = 0.0f;
        float zb0 = 0.0f, zb1 = 0.0f, zb2 = 0.0f, zb3 = 0.0f;

        void reset() {
            za0 = za1 = za2 = za3 = 0.0f;
            zb0 = zb1 = zb2 = zb3 = 0.0f;
        }

        static inline float allpass(float x, float coeff, float& zIn, float& zOut) noexcept {
            const float y = coeff * (x - zOut) + zIn;
            zIn = x;
            zOut = y;
            return y;
        }

        // Upsample 1 sample -> 2 samples
        inline void upsample(float x, float& out0, float& out1) noexcept {
            float yA = allpass(x, a0, za0, za1);
            yA = allpass(yA, a1, za2, za3);
            float yB = allpass(x, b0, zb0, zb1);
            yB = allpass(yB, b1, zb2, zb3);
            out0 = yB;
            out1 = yA;
        }

        // Downsample 2 samples -> 1 sample
        // in0 (earlier by 0.5 samp) takes the larger-delay branch (a0/a1);
        // in1 (later by 0.5 samp) takes the smaller-delay branch (b0/b1) so they sum in phase!
        inline float downsample(float in0, float in1) noexcept {
            float yA = allpass(in0, a0, za0, za1);
            yA = allpass(yA, a1, za2, za3);
            float yB = allpass(in1, b0, zb0, zb1);
            yB = allpass(yB, b1, zb2, zb3);
            return 0.5f * (yA + yB);
        }
    };

    float processTubeCore4x(float x, float biasShift, float tanhBias) noexcept;

    double sampleRate_ = 44100.0;

    float targetSwell_ = 0.85f;
    float currentSwell_ = 0.85f;
    float targetDrive_ = 0.35f;
    float currentDrive_ = 0.35f;
    float targetWarmth_ = 0.55f;
    float currentWarmth_ = 0.55f;
    float smoothCoeff_ = 0.002f;

    // Expression pedal loudness contour filter states
    float swellBassLp_ = 0.0f;
    float swellTrebleLp_ = 0.0f;
    float swellBassCoeff_ = 0.02f;
    float swellTrebleCoeff_ = 0.25f;

    // Iron transformer warmth lowpass state (inside 4x core)
    float ironLp4x_ = 0.0f;
    float ironLpCoeff4x_ = 0.01f;

    // Power supply sag & triode cathode-bias envelope followers (inside 4x core)
    float sagEnv4x_ = 0.0f;
    float sagAttack4x_ = 0.001f;
    float sagRelease4x_ = 0.0001f;

    // Inter-stage coupling DC blocker (inside 4x core)
    float dcX1_ = 0.0f;
    float dcY1_ = 0.0f;
    float dcCoeff4x_ = 0.9995f;

    // Post-saturation sweetening (models AO-28 output transformer & Leslie input coupling)
    float postPresenceLp_ = 0.0f;
    float postSubHpX_ = 0.0f;
    float postSubHpY_ = 0.0f;
    float postPresenceCoeff_ = 0.35f;
    float postSubHpCoeff_ = 0.996f;

    // 4x oversampling stages (2x -> 4x up, 4x -> 2x -> 1x down)
    HalfbandStage upStage1_;
    HalfbandStage upStage2_;
    HalfbandStage downStage1_;
    HalfbandStage downStage2_;
};

} // namespace hammondx
