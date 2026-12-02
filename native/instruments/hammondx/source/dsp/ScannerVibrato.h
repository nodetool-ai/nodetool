#pragma once

#include "HammondConstants.h"
#include <array>

namespace hammondx {

// Authentic Hammond B-3 Mechanical Capacitive Scanner Vibrato & Chorus
// Models the 18-section LC delay line + 6.89 Hz rotating capacitive scanner
// across V1/V2/V3 (pure vibrato) and C1/C2/C3 (dry + LC-filtered scanned chorus).
class ScannerVibrato {
public:
    ScannerVibrato();

    void prepare(double sampleRate);
    void reset();
    void setMode(VibratoMode mode);

    float processSample(float input) noexcept;

private:
    static constexpr int kBufferSize = 512;
    static constexpr int kBufferMask = kBufferSize - 1;

    float readHermite(float delaySamples) const noexcept;

    double sampleRate_ = 44100.0;
    VibratoMode mode_ = VibratoMode::C3;

    // 6.89 Hz mechanical scanner shaft phase
    double scannerPhase_ = 0.0;
    double scannerInc_ = 0.0;

    // Delay line buffer
    std::array<float, kBufferSize> buffer_{};
    int writePos_ = 0;

    // LC delay line resonant coloration filter (models the 18-stage LC line box!)
    // Gives the wet scanned signal its signature warm mid-bump & gentle HF rolloff
    float lcZ1_ = 0.0f;
    float lcZ2_ = 0.0f;
    float lcB0_ = 1.0f, lcB1_ = 0.0f, lcB2_ = 0.0f;
    float lcA1_ = 0.0f, lcA2_ = 0.0f;

    // Smoothed modulation parameters
    float targetDepthSamples_ = 0.0f;
    float currentDepthSamples_ = 0.0f;
    float targetDryMix_ = 1.0f;
    float targetWetMix_ = 0.0f;
    float currentDryMix_ = 1.0f;
    float currentWetMix_ = 0.0f;
    float smoothCoeff_ = 0.002f;
};

} // namespace hammondx
