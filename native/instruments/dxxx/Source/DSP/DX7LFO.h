#pragma once

#include "DX7Tables.h"
#include <cstdint>
#include <cmath>
#include <algorithm>

namespace dxxx {

/**
 * Authentic Yamaha DX7 LFO.
 * 6 Waveforms: 0=Triangle, 1=Saw Down, 2=Saw Up, 3=Square, 4=Sine, 5=Sample & Hold.
 * Includes authentic delay ramp-in and key-sync support.
 */
class DX7LFO {
public:
    enum Waveform {
        Triangle = 0,
        SawDown  = 1,
        SawUp    = 2,
        Square   = 3,
        Sine     = 4,
        SampleHold = 5
    };

    void prepare(double sampleRate) {
        sampleRate_ = sampleRate;
        reset();
    }

    void reset() {
        phase_ = 0.0f;
        delayCounter_ = 0.0f;
        delayGain_ = (delaySamples_ <= 0.0f && delayRampInc_ >= 1.0f) ? 1.0f : 0.0f;
        rngState_ = 0x12345678u;
        shValue_ = 0.0f;
        lastVal_ = 0.0f;
    }

    void setParameters(int wave, int speed, int delay, int pmd, int amd, bool sync) {
        wave_ = std::clamp(wave, 0, 5);
        freqHz_ = DX7Tables::lfoSpeedToHz(speed);
        // Delay 0 = instant, 99 = ~5 seconds ramp-in
        if (delay <= 0) {
            delayRampInc_ = 1.0f;
            delaySamples_ = 0.0f;
        } else {
            double delaySec = 0.015 * std::pow(1.06, static_cast<double>(delay));
            delaySamples_ = static_cast<float>(delaySec * sampleRate_ * 0.4);
            delayRampInc_ = static_cast<float>(1.0 / (delaySec * sampleRate_ * 0.6 + 1.0));
        }
        pmd_ = static_cast<float>(std::clamp(pmd, 0, 99)) / 99.0f;
        amd_ = static_cast<float>(std::clamp(amd, 0, 99)) / 99.0f;
        sync_ = sync;
    }

    void triggerKeySync() {
        if (sync_) {
            phase_ = 0.0f;
        }
        delayCounter_ = 0.0f;
        delayGain_ = (delaySamples_ <= 0.0f && delayRampInc_ >= 1.0f) ? 1.0f : 0.0f;
    }

    // Returns bipolar value in [-1, 1] scaled by delay envelope
    float process() {
        float prevPhase = phase_;
        phase_ += static_cast<float>(freqHz_ / sampleRate_);
        if (phase_ >= 1.0f) {
            phase_ -= 1.0f;
            // New S&H value
            rngState_ = rngState_ * 1664525u + 1013904223u;
            shValue_ = (static_cast<float>(rngState_ >> 16) / 32768.0f) - 1.0f;
        }
        (void)prevPhase;

        if (delayCounter_ < delaySamples_) {
            delayCounter_ += 1.0f;
            delayGain_ = 0.0f;
        } else if (delayGain_ < 1.0f) {
            delayGain_ = std::min(1.0f, delayGain_ + delayRampInc_);
        }

        float raw = 0.0f;
        switch (wave_) {
            case Triangle:
                raw = (phase_ < 0.25f) ? (phase_ * 4.0f)
                    : (phase_ < 0.75f) ? (2.0f - phase_ * 4.0f)
                    : (phase_ * 4.0f - 4.0f);
                break;
            case SawDown:
                raw = 1.0f - 2.0f * phase_;
                break;
            case SawUp:
                raw = 2.0f * phase_ - 1.0f;
                break;
            case Square:
                raw = (phase_ < 0.5f) ? 1.0f : -1.0f;
                break;
            case Sine:
                raw = std::sin(phase_ * 6.283185307f);
                break;
            case SampleHold:
            default:
                raw = shValue_;
                break;
        }

        lastVal_ = raw * delayGain_;
        return lastVal_;
    }

    float getPitchModDepth() const { return pmd_; }
    float getAmpModDepth() const { return amd_; }
    float getLastValue() const { return lastVal_; }

private:
    double sampleRate_ = 44100.0;
    int wave_ = Triangle;
    float freqHz_ = 5.0f;
    float phase_ = 0.0f;
    float delaySamples_ = 0.0f;
    float delayCounter_ = 0.0f;
    float delayRampInc_ = 1.0f;
    float delayGain_ = 1.0f;
    float pmd_ = 0.0f;
    float amd_ = 0.0f;
    bool sync_ = true;
    uint32_t rngState_ = 0x12345678u;
    float shValue_ = 0.0f;
    float lastVal_ = 0.0f;
};

} // namespace dxxx
