#include "ScannerVibrato.h"
#include <algorithm>
#include <cmath>

namespace hammondx {

ScannerVibrato::ScannerVibrato() {
    prepare(44100.0);
}

void ScannerVibrato::prepare(double sampleRate) {
    sampleRate_ = std::max(8000.0, sampleRate);

    // Real Hammond B-3 scanner rotates at 413.4 RPM = 6.89 Hz
    scannerInc_ = 6.89 / sampleRate_;
    smoothCoeff_ = 1.0f - std::exp(-1.0f / static_cast<float>(sampleRate_ * 0.015));

    // LC line box 2nd-order lowpass with gentle resonant peak (~3.6 kHz, Q = 0.85)
    // Authentic Hammond line boxes roll off above ~4.5-5 kHz with a slight warm resonant shoulder!
    const double fc = std::min(3800.0, sampleRate_ * 0.36);
    const double q = 0.85;
    const double w0 = kTwoPi * fc / sampleRate_;
    const double cosW = std::cos(w0);
    const double sinW = std::sin(w0);
    const double alpha = sinW / (2.0 * q);
    const double a0 = 1.0 + alpha;

    lcB0_ = static_cast<float>(((1.0 - cosW) * 0.5) / a0);
    lcB1_ = static_cast<float>((1.0 - cosW) / a0);
    lcB2_ = static_cast<float>(((1.0 - cosW) * 0.5) / a0);
    lcA1_ = static_cast<float>((-2.0 * cosW) / a0);
    lcA2_ = static_cast<float>((1.0 - alpha) / a0);

    reset();
    setMode(mode_);
}

void ScannerVibrato::reset() {
    buffer_.fill(0.0f);
    writePos_ = 0;
    scannerPhase_ = 0.0;
    lcZ1_ = 0.0f;
    lcZ2_ = 0.0f;
    currentDepthSamples_ = targetDepthSamples_;
    currentDryMix_ = targetDryMix_;
    currentWetMix_ = targetWetMix_;
}

void ScannerVibrato::setMode(VibratoMode mode) {
    mode_ = mode;

    // Authentic peak-to-peak LC delay sweep depths (in milliseconds)
    float depthMs = 0.0f;
    bool isChorus = false;

    switch (mode_) {
        case VibratoMode::Off: depthMs = 0.0f;  isChorus = false; break;
        case VibratoMode::V1:  depthMs = 0.42f; isChorus = false; break;
        case VibratoMode::C1:  depthMs = 0.48f; isChorus = true;  break;
        case VibratoMode::V2:  depthMs = 0.82f; isChorus = false; break;
        case VibratoMode::C2:  depthMs = 0.90f; isChorus = true;  break;
        case VibratoMode::V3:  depthMs = 1.38f; isChorus = false; break;
        case VibratoMode::C3:  depthMs = 1.48f; isChorus = true;  break;
    }

    targetDepthSamples_ = depthMs * 0.001f * static_cast<float>(sampleRate_);
    if (mode_ == VibratoMode::Off) {
        targetDryMix_ = 1.0f;
        targetWetMix_ = 0.0f;
    } else if (isChorus) {
        // Classic C1/C2/C3 50/50 blend with slight makeup for lush full-bodied swirl
        targetDryMix_ = 0.56f;
        targetWetMix_ = 0.56f;
    } else {
        targetDryMix_ = 0.0f;
        targetWetMix_ = 1.0f;
    }
}

inline float ScannerVibrato::readHermite(float delaySamples) const noexcept {
    const float clamped = std::clamp(delaySamples, 1.0f, static_cast<float>(kBufferSize - 4));
    const float readPos = static_cast<float>(writePos_) - clamped;
    const int iPos = static_cast<int>(std::floor(readPos));
    const float frac = readPos - static_cast<float>(iPos);

    const float xm1 = buffer_[(iPos - 1) & kBufferMask];
    const float x0  = buffer_[ iPos      & kBufferMask];
    const float x1  = buffer_[(iPos + 1) & kBufferMask];
    const float x2  = buffer_[(iPos + 2) & kBufferMask];

    const float c = (x1 - xm1) * 0.5f;
    const float v = x0 - x1;
    const float w = c + v;
    const float a = w + v + (x2 - x0) * 0.5f;
    const float bNeg = w + a;

    return (((a * frac - bNeg) * frac + c) * frac + x0);
}

float ScannerVibrato::processSample(float input) noexcept {
    // Smooth transitions when turning the B-3 vibrato knob
    currentDepthSamples_ += smoothCoeff_ * (targetDepthSamples_ - currentDepthSamples_);
    currentDryMix_ += smoothCoeff_ * (targetDryMix_ - currentDryMix_);
    currentWetMix_ += smoothCoeff_ * (targetWetMix_ - currentWetMix_);

    // Write LC-line-filtered signal into the delay line
    const float lcOut = lcB0_ * input + lcZ1_;
    lcZ1_ = lcB1_ * input - lcA1_ * lcOut + lcZ2_;
    lcZ2_ = lcB2_ * input - lcA2_ * lcOut;
    if (std::abs(lcZ1_) < 1.0e-20f) lcZ1_ = 0.0f;
    if (std::abs(lcZ2_) < 1.0e-20f) lcZ2_ = 0.0f;

    buffer_[writePos_] = lcOut;

    // Advance capacitive scanner rotor
    scannerPhase_ += scannerInc_;
    if (scannerPhase_ >= 1.0) scannerPhase_ -= 1.0;

    // Authentic mechanical capacitive plate sweep waveform:
    // Smoothly rounded triangular sweep with subtle 3rd harmonic curvature from circular rotor plates
    const double theta = kTwoPi * scannerPhase_;
    const float lfo = static_cast<float>(
        0.5 - 0.465 * std::cos(theta) - 0.035 * std::cos(3.0 * theta)
    );

    // Base delay ~0.18ms + scanned sweep
    const float baseDelay = 0.00018f * static_cast<float>(sampleRate_) + 1.5f;
    const float delaySamples = baseDelay + lfo * currentDepthSamples_;

    const float wet = readHermite(delaySamples);

    writePos_ = (writePos_ + 1) & kBufferMask;

    return input * currentDryMix_ + wet * currentWetMix_;
}

} // namespace hammondx
