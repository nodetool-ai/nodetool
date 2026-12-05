#include "TubePreamp.h"
#include <algorithm>
#include <cmath>

namespace hammondx {

namespace {
inline float flushDenormal(float x) noexcept {
    return (std::abs(x) < 1.0e-20f) ? 0.0f : x;
}
} // namespace

TubePreamp::TubePreamp() {
    prepare(44100.0);
}

void TubePreamp::prepare(double sampleRate) {
    sampleRate_ = std::max(8000.0, sampleRate);
    const double sr4x = sampleRate_ * 4.0;

    smoothCoeff_ = static_cast<float>(1.0 - std::exp(-1.0 / (sampleRate_ * 0.012)));

    // Swell pedal loudness network corner frequencies (~155 Hz bass shelf, ~2.8 kHz treble shelf)
    swellBassCoeff_ = static_cast<float>(1.0 - std::exp(-kTwoPi * 155.0 / sampleRate_));
    swellTrebleCoeff_ = static_cast<float>(1.0 - std::exp(-kTwoPi * 2800.0 / sampleRate_));

    // Transformer iron low-end saturation band (~240 Hz at 4x rate)
    ironLpCoeff4x_ = static_cast<float>(1.0 - std::exp(-kTwoPi * 240.0 / sr4x));

    // Tube power-supply sag (~12 ms attack, ~130 ms recovery at 4x rate)
    sagAttack4x_ = static_cast<float>(1.0 - std::exp(-1.0 / (sr4x * 0.012)));
    sagRelease4x_ = static_cast<float>(1.0 - std::exp(-1.0 / (sr4x * 0.130)));

    // Inter-stage coupling capacitor DC blocker (~14 Hz at 4x rate)
    dcCoeff4x_ = static_cast<float>(std::exp(-kTwoPi * 14.0 / sr4x));

    // Output transformer gentle top polish (~8.5 kHz) and subsonic rumble blocker (~24 Hz)
    postPresenceCoeff_ = static_cast<float>(1.0 - std::exp(-kTwoPi * 8500.0 / sampleRate_));
    postSubHpCoeff_ = static_cast<float>(std::exp(-kTwoPi * 24.0 / sampleRate_));

    reset();
}

void TubePreamp::reset() {
    currentSwell_ = targetSwell_;
    currentDrive_ = targetDrive_;
    currentWarmth_ = targetWarmth_;
    swellBassLp_ = 0.0f;
    swellTrebleLp_ = 0.0f;
    ironLp4x_ = 0.0f;
    sagEnv4x_ = 0.0f;
    dcX1_ = dcY1_ = 0.0f;
    postPresenceLp_ = 0.0f;
    postSubHpX_ = postSubHpY_ = 0.0f;
    upStage1_.reset();
    upStage2_.reset();
    downStage1_.reset();
    downStage2_.reset();
}

void TubePreamp::setSwell(float swell01) {
    targetSwell_ = std::clamp(swell01, 0.0f, 1.0f);
}

void TubePreamp::setDrive(float drive01) {
    targetDrive_ = std::clamp(drive01, 0.0f, 1.0f);
}

void TubePreamp::setBodyWarmth(float warmth01) {
    targetWarmth_ = std::clamp(warmth01, 0.0f, 1.0f);
}

inline float TubePreamp::processTubeCore4x(float x, float biasShift, float tanhBias) noexcept {
    const float driveShape = currentDrive_ * currentDrive_;

    ironLp4x_ = flushDenormal(ironLp4x_ + ironLpCoeff4x_ * (x - ironLp4x_));
    const float lowBand = ironLp4x_;
    const float midHighBand = x - lowBand;

    const float ironDrive = 0.85f + 0.65f * currentWarmth_ + 0.55f * currentDrive_;
    const float warmLow = std::tanh(lowBand * ironDrive) / std::max(0.85f, ironDrive * 0.92f);

    const float bassIntoTubes = 1.0f - 0.55f * currentDrive_;
    const float tubeIn = midHighBand + lowBand * bassIntoTubes;

    const float preGain = 0.78f + 1.10f * currentDrive_ + 3.90f * driveShape;
    const float sagFactor = 1.0f / (1.0f + 0.28f * sagEnv4x_ * currentDrive_);
    const float sig = tubeIn * preGain * sagFactor;

    // Stage 1: AO-28 Asymmetric Triode (hoisted tanh(biasShift))
    const float triode1 = std::tanh(sig + biasShift) - tanhBias;

    // Inter-stage coupling capacitor DC block
    const float coupled = flushDenormal(triode1 - dcX1_ + dcCoeff4x_ * dcY1_);
    dcX1_ = triode1;
    dcY1_ = coupled;

    // Stage 2: Leslie 122/147 6550 Push-Pull Power Stage
    const float powerDrive = 0.92f + 1.15f * driveShape;
    const float powerOut = std::tanh(coupled * powerDrive) / (0.92f + 0.42f * currentDrive_ + 0.35f * driveShape);

    // Update power-supply sag envelope
    const float absOut = std::abs(powerOut);
    const float envCoeff = (absOut > sagEnv4x_) ? sagAttack4x_ : sagRelease4x_;
    sagEnv4x_ = flushDenormal(sagEnv4x_ + envCoeff * (absOut - sagEnv4x_));

    const float cleanLowBlend = (0.35f + 0.55f * currentDrive_) * (0.65f + 0.45f * currentWarmth_);
    const float combined = powerOut + warmLow * cleanLowBlend;
    return combined * 0.95f;
}

float TubePreamp::processSample(float input) noexcept {
    currentSwell_ += smoothCoeff_ * (targetSwell_ - currentSwell_);
    currentDrive_ += smoothCoeff_ * (targetDrive_ - currentDrive_);
    currentWarmth_ += smoothCoeff_ * (targetWarmth_ - currentWarmth_);

    swellBassLp_ = flushDenormal(swellBassLp_ + swellBassCoeff_ * (input - swellBassLp_));
    swellTrebleLp_ = flushDenormal(swellTrebleLp_ + swellTrebleCoeff_ * (input - swellTrebleLp_));
    const float trebleBand = input - swellTrebleLp_;

    float swellGain = 0.0f;
    if (currentSwell_ > 0.002f) {
        const float dB = -34.0f + 36.0f * std::pow(currentSwell_, 0.62f);
        swellGain = std::pow(10.0f, dB / 20.0f);
    }

    const float contourAmt = (1.0f - currentSwell_) * (1.0f - currentSwell_);
    const float contoured = input
                          + swellBassLp_ * (0.28f * contourAmt + 0.12f * currentWarmth_)
                          + trebleBand * (0.24f * contourAmt);
    const float preIn = contoured * swellGain;

    // Hoist triode bias tanh outside the 4x inner loop
    const float biasShift = 0.04f + 0.16f * currentDrive_;
    const float tanhBias = std::tanh(biasShift);

    float u0, u1;
    upStage1_.upsample(preIn, u0, u1);

    float s0, s1, s2, s3;
    upStage2_.upsample(u0, s0, s1);
    upStage2_.upsample(u1, s2, s3);

    s0 = processTubeCore4x(s0, biasShift, tanhBias);
    s1 = processTubeCore4x(s1, biasShift, tanhBias);
    s2 = processTubeCore4x(s2, biasShift, tanhBias);
    s3 = processTubeCore4x(s3, biasShift, tanhBias);

    const float d0 = downStage1_.downsample(s0, s1);
    const float d1 = downStage1_.downsample(s2, s3);
    float out = downStage2_.downsample(d0, d1);

    const float hpOut = flushDenormal(out - postSubHpX_ + postSubHpCoeff_ * postSubHpY_);
    postSubHpX_ = out;
    postSubHpY_ = hpOut;

    postPresenceLp_ = flushDenormal(postPresenceLp_ + postPresenceCoeff_ * (hpOut - postPresenceLp_));
    return postPresenceLp_;
}

} // namespace hammondx
