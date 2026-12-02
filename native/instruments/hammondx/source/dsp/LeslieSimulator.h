#pragma once

#include "HammondConstants.h"
#include <array>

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
// Features:
//  - True 800 Hz Linkwitz-Riley 2nd-order crossover
//  - Independent dual-inertia Horn (fast) and Bass Drum (heavy slow) physical motors
//  - Jensen V21 horn & C15L 15" woofer driver voicing
//  - Physical stereo dual-mic Doppler pitch shift (4-point Hermite cubic delay)
//  - Directional radiation lobe AM + angle-dependent HF acoustic dispersion filter
//  - Louvered wooden cabinet early reflections & box resonances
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

private:
    static constexpr int kDelaySize = 1024;
    static constexpr int kDelayMask = kDelaySize - 1;
    static constexpr int kCabDelaySize = 1024;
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
    Biquad hornPeak1_;   // ~1.75 kHz horn throat bite
    Biquad hornPeak2_;   // ~3.5 kHz horn bell sparkle
    Biquad hornRolloff_; // ~6.4 kHz natural compression driver ceiling
    Biquad drumThump_;   // ~98 Hz 15" plywood enclosure punch

    // Wooden cabinet box resonances
    Biquad cabBoxRes1_;  // ~235 Hz lower cabinet cavity
    Biquad cabBoxRes2_;  // ~540 Hz upper louvered chamber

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

    // Smoothed bypass crossfade
    float wetMix_ = 1.0f;
    float smoothCoeff_ = 0.002f;
};

} // namespace hammondx
