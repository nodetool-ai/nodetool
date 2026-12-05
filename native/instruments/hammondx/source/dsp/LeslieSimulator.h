#pragma once

#include "HammondConstants.h"
#include <array>
#include <cmath>

namespace hammondx {

struct LeslieParams {
    bool bypass = false;
    LeslieSpeed speed = LeslieSpeed::Slow;
    float hornLevel = 0.52f;     // 0..1 balance between Bass Drum and Treble Horn
    float micDistance = 0.35f;   // 0=close-miked dramatic Doppler, 1=roomy studio distance
    float stereoWidth = 0.85f;   // 0=mono, 1=wide dual-mic stereo
    float cabinetRes = 0.50f;    // 0..1 wooden louvered cabinet resonance & early reflections
};

struct StereoFrame {
    float left = 0.0f;
    float right = 0.0f;
};

// Physical Leslie 122 / 147 Rotary Speaker & Louvered Wooden Cabinet Simulator
class LeslieSimulator {
public:
    LeslieSimulator();

    void prepare(double sampleRate);
    void reset();
    void setParams(const LeslieParams& params);

    StereoFrame processSample(float monoInput) noexcept;

    // Telemetry for GUI spinning rotor visualizer
    float getHornAngle() const noexcept { return static_cast<float>(hornPhase_ * kTwoPi); }
    float getDrumAngle() const noexcept { return static_cast<float>(drumPhase_ * kTwoPi); }
    float getHornRpm() const noexcept { return static_cast<float>(hornFreq_ * 60.0); }
    float getDrumRpm() const noexcept { return static_cast<float>(drumFreq_ * 60.0); }

    // Verification helper: max cabinet tap delay in samples (must not clamp at 192 kHz!)
    static constexpr int getCabinetDelayCapacity() noexcept { return kCabDelaySize; }
    int getMaxCabinetTapSamples() const noexcept { return cabTapR_[3]; }

private:
    static constexpr int kDelaySize = 1024;
    static constexpr int kDelayMask = kDelaySize - 1;
    // Sized to 2048 so 6.73 ms @ 192 kHz (1292 samples) fits with generous margin
    static constexpr int kCabDelaySize = 2048;
    static constexpr int kCabDelayMask = kCabDelaySize - 1;

    struct Biquad {
        float b0 = 1.0f, b1 = 0.0f, b2 = 0.0f, a1 = 0.0f, a2 = 0.0f;
        float z1 = 0.0f, z2 = 0.0f;

        void reset() { z1 = z2 = 0.0f; }

        void setLowpass(double sr, double fc, double q);
        void setHighpass(double sr, double fc, double q);
        void setPeaking(double sr, double fc, double q, double gainDb);

        inline float process(float x) noexcept {
            const float y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            if (std::abs(z1) < 1.0e-20f) z1 = 0.0f;
            if (std::abs(z2) < 1.0e-20f) z2 = 0.0f;
            return y;
        }
    };

    static float readHermite(const std::array<float, kDelaySize>& buf, int writePos, float delaySamples) noexcept;

    double sampleRate_ = 44100.0;
    LeslieParams params_{};

    // 800 Hz 2nd-order crossover filters
    Biquad xoverLow1_, xoverLow2_;
    Biquad xoverHigh1_, xoverHigh2_;

    // Driver acoustic voicing (Jensen V21 horn & C15L 15" woofer)
    Biquad hornPeak1_;
    Biquad hornPeak2_;
    Biquad hornRolloff_;
    Biquad drumThump_;

    // Wooden cabinet box resonances
    Biquad cabBoxRes1_;
    Biquad cabBoxRes2_;

    // Physical rotor state (Hz and normalized angle 0..1)
    double hornFreq_ = 0.81;
    double drumFreq_ = 0.69;
    double hornPhase_ = 0.12;
    double drumPhase_ = 0.67;

    // Acceleration / deceleration inertia coefficients
    double hornAccelCoeff_ = 0.0;
    double hornDecelCoeff_ = 0.0;
    double drumAccelCoeff_ = 0.0;
    double drumDecelCoeff_ = 0.0;

    // Doppler delay lines for Horn and Drum
    std::array<float, kDelaySize> hornDelayBuf_{};
    std::array<float, kDelaySize> drumDelayBuf_{};
    int dopplerWritePos_ = 0;

    // Directional HF dispersion 1-pole filters (Left & Right for Horn and Drum)
    float hornDispL_ = 0.0f, hornDispR_ = 0.0f;
    float drumDispL_ = 0.0f, drumDispR_ = 0.0f;

    // Louvered wooden cabinet early-reflection tapped delay lines (stereo)
    std::array<float, kCabDelaySize> cabBufL_{};
    std::array<float, kCabDelaySize> cabBufR_{};
    int cabWritePos_ = 0;
    std::array<int, 4> cabTapL_{};
    std::array<int, 4> cabTapR_{};

    // Per-sample smoothed parameters & bypass crossfade
    float wetMix_ = 1.0f;
    float smHornLevel_ = 0.52f;
    float smMicDistance_ = 0.35f;
    float smStereoWidth_ = 0.85f;
    float smCabinetRes_ = 0.50f;
    float smoothCoeff_ = 0.002f;
};

} // namespace hammondx
