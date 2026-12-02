#include "LeslieSimulator.h"
#include <algorithm>
#include <cmath>

namespace hammondx {

void LeslieSimulator::Biquad::setLowpass(double sr, double fc, double q) {
    const double clampedFc = std::clamp(fc, 20.0, sr * 0.45);
    const double w0 = kTwoPi * clampedFc / sr;
    const double cosW = std::cos(w0);
    const double alpha = std::sin(w0) / (2.0 * q);
    const double a0 = 1.0 + alpha;
    b0 = static_cast<float>(((1.0 - cosW) * 0.5) / a0);
    b1 = static_cast<float>((1.0 - cosW) / a0);
    b2 = static_cast<float>(((1.0 - cosW) * 0.5) / a0);
    a1 = static_cast<float>((-2.0 * cosW) / a0);
    a2 = static_cast<float>((1.0 - alpha) / a0);
}

void LeslieSimulator::Biquad::setHighpass(double sr, double fc, double q) {
    const double clampedFc = std::clamp(fc, 20.0, sr * 0.45);
    const double w0 = kTwoPi * clampedFc / sr;
    const double cosW = std::cos(w0);
    const double alpha = std::sin(w0) / (2.0 * q);
    const double a0 = 1.0 + alpha;
    b0 = static_cast<float>(((1.0 + cosW) * 0.5) / a0);
    b1 = static_cast<float>(-(1.0 + cosW) / a0);
    b2 = static_cast<float>(((1.0 + cosW) * 0.5) / a0);
    a1 = static_cast<float>((-2.0 * cosW) / a0);
    a2 = static_cast<float>((1.0 - alpha) / a0);
}

void LeslieSimulator::Biquad::setPeaking(double sr, double fc, double q, double gainDb) {
    const double clampedFc = std::clamp(fc, 20.0, sr * 0.45);
    const double A = std::pow(10.0, gainDb / 40.0);
    const double w0 = kTwoPi * clampedFc / sr;
    const double cosW = std::cos(w0);
    const double alpha = std::sin(w0) / (2.0 * q);
    const double a0 = 1.0 + alpha / A;
    b0 = static_cast<float>((1.0 + alpha * A) / a0);
    b1 = static_cast<float>((-2.0 * cosW) / a0);
    b2 = static_cast<float>((1.0 - alpha * A) / a0);
    a1 = static_cast<float>((-2.0 * cosW) / a0);
    a2 = static_cast<float>((1.0 - alpha / A) / a0);
}

LeslieSimulator::LeslieSimulator() {
    prepare(44100.0);
}

void LeslieSimulator::prepare(double sampleRate) {
    sampleRate_ = std::max(8000.0, sampleRate);
    smoothCoeff_ = 1.0f - std::exp(-1.0f / static_cast<float>(sampleRate_ * 0.015));

    // True 800 Hz Linkwitz-Riley 4th-order (cascaded 2nd-order Butterworth) crossover
    // Keeps horn and bass drum phase-coherent and clean!
    xoverLow1_.setLowpass(sampleRate_, 800.0, 0.70710678);
    xoverLow2_.setLowpass(sampleRate_, 800.0, 0.70710678);
    xoverHigh1_.setHighpass(sampleRate_, 800.0, 0.70710678);
    xoverHigh2_.setHighpass(sampleRate_, 800.0, 0.70710678);

    // Jensen V21 Horn Driver & Exponential Bell Voicing
    // Singing, vocal, crystal-clear Leslie 122 upper presence without harsh fizz
    hornPeak1_.setPeaking(sampleRate_, 1850.0, 1.25, 2.8);
    hornPeak2_.setPeaking(sampleRate_, 3600.0, 1.45, 2.2);
    hornRolloff_.setLowpass(sampleRate_, 7200.0, 0.72);

    // Jensen C15L 15" Bass Woofer in Plywood Enclosure (tight, punchy, never boomy!)
    drumThump_.setPeaking(sampleRate_, 98.0, 1.25, 1.8);

    // Wooden Louvered Cabinet Resonances
    cabBoxRes1_.setPeaking(sampleRate_, 235.0, 2.4, 2.2);
    cabBoxRes2_.setPeaking(sampleRate_, 540.0, 2.8, 1.6);

    // Physical dual-motor rotor inertia time constants:
    // Horn: lightweight Bakelite dual horn -> snappy spin-up (0.58s), natural coast-down (1.05s)
    // Drum: heavy wooden 15" bass rotor -> lush slow spin-up (1.65s), majestic coast-down (2.85s)
    hornAccelCoeff_ = 1.0 - std::exp(-1.0 / (sampleRate_ * 0.58));
    hornDecelCoeff_ = 1.0 - std::exp(-1.0 / (sampleRate_ * 1.05));
    drumAccelCoeff_ = 1.0 - std::exp(-1.0 / (sampleRate_ * 1.65));
    drumDecelCoeff_ = 1.0 - std::exp(-1.0 / (sampleRate_ * 2.85));

    // Louvered cabinet early reflection tap delays (1.3ms .. 6.8ms, prime-spaced asymmetric stereo)
    auto msToSamp = [this](double ms) {
        return std::clamp(static_cast<int>(ms * 0.001 * sampleRate_), 4, kCabDelaySize - 4);
    };
    cabTapL_ = { msToSamp(1.37), msToSamp(2.83), msToSamp(4.41), msToSamp(6.19) };
    cabTapR_ = { msToSamp(1.61), msToSamp(3.11), msToSamp(4.87), msToSamp(6.73) };

    reset();
}

void LeslieSimulator::reset() {
    xoverLow1_.reset();
    xoverLow2_.reset();
    xoverHigh1_.reset();
    xoverHigh2_.reset();
    hornPeak1_.reset();
    hornPeak2_.reset();
    hornRolloff_.reset();
    drumThump_.reset();
    cabBoxRes1_.reset();
    cabBoxRes2_.reset();

    hornDelayBuf_.fill(0.0f);
    drumDelayBuf_.fill(0.0f);
    cabBufL_.fill(0.0f);
    cabBufR_.fill(0.0f);
    dopplerWritePos_ = 0;
    cabWritePos_ = 0;

    hornDispL_ = hornDispR_ = 0.0f;
    drumDispL_ = drumDispR_ = 0.0f;
}

void LeslieSimulator::setParams(const LeslieParams& params) {
    params_ = params;
}

inline float LeslieSimulator::readHermite(const std::array<float, kDelaySize>& buf, int writePos, float delaySamples) noexcept {
    const float clamped = std::clamp(delaySamples, 1.0f, static_cast<float>(kDelaySize - 4));
    const float readPos = static_cast<float>(writePos) - clamped;
    const int iPos = static_cast<int>(std::floor(readPos));
    const float frac = readPos - static_cast<float>(iPos);

    const float xm1 = buf[(iPos - 1) & kDelayMask];
    const float x0  = buf[ iPos      & kDelayMask];
    const float x1  = buf[(iPos + 1) & kDelayMask];
    const float x2  = buf[(iPos + 2) & kDelayMask];

    const float c = (x1 - xm1) * 0.5f;
    const float v = x0 - x1;
    const float w = c + v;
    const float a = w + v + (x2 - x0) * 0.5f;
    const float bNeg = w + a;

    return (((a * frac - bNeg) * frac + c) * frac + x0);
}

StereoFrame LeslieSimulator::processSample(float monoInput) noexcept {
    const float targetWet = params_.bypass ? 0.0f : 1.0f;
    wetMix_ += smoothCoeff_ * (targetWet - wetMix_);

    // 1. Update dual-inertia Horn & Bass Drum rotor physics
    double hornTargetHz = 0.0;
    double drumTargetHz = 0.0;
    switch (params_.speed) {
        case LeslieSpeed::Stop:
            hornTargetHz = 0.0;
            drumTargetHz = 0.0;
            break;
        case LeslieSpeed::Slow: // Chorale
            hornTargetHz = 0.81;
            drumTargetHz = 0.69;
            break;
        case LeslieSpeed::Fast: // Tremolo
            hornTargetHz = 6.82;
            drumTargetHz = 5.92;
            break;
    }

    const double hornCoeff = (hornTargetHz > hornFreq_) ? hornAccelCoeff_ : hornDecelCoeff_;
    const double drumCoeff = (drumTargetHz > drumFreq_) ? drumAccelCoeff_ : drumDecelCoeff_;
    hornFreq_ += hornCoeff * (hornTargetHz - hornFreq_);
    drumFreq_ += drumCoeff * (drumTargetHz - drumFreq_);

    // Horn rotates forward, Bass Drum rotates in opposite direction for lush stereo counter-swirl!
    hornPhase_ += hornFreq_ / sampleRate_;
    if (hornPhase_ >= 1.0) hornPhase_ -= 1.0;

    drumPhase_ -= drumFreq_ / sampleRate_;
    if (drumPhase_ < 0.0) drumPhase_ += 1.0;

    // 2. 800 Hz Linkwitz-Riley Crossover + Driver Voicing
    float lowBand = xoverLow2_.process(xoverLow1_.process(monoInput));
    float highBand = xoverHigh2_.process(xoverHigh1_.process(monoInput));

    // Apply Jensen V21 horn voicing and C15L 15" bass woofer thump
    lowBand = drumThump_.process(lowBand);
    highBand = hornRolloff_.process(hornPeak2_.process(hornPeak1_.process(highBand)));

    // Write into Doppler delay buffers
    hornDelayBuf_[dopplerWritePos_] = highBand;
    drumDelayBuf_[dopplerWritePos_] = lowBand;

    // 3. Physical Dual-Mic Geometry (Doppler Delay + Directional AM + HF Acoustic Dispersion)
    // Mic angle spread: stereoWidth 0 -> 0 deg (mono), stereoWidth 1 -> +/- 65 deg around front of cabinet
    const double micHalfAngle = 0.15 + 1.05 * static_cast<double>(params_.stereoWidth); // radians
    const double hornAngle = hornPhase_ * kTwoPi;
    const double drumAngle = drumPhase_ * kTwoPi;

    // Physical radii & mic distance (meters)
    // Closer mics -> stronger Doppler & AM; farther mics -> smoother roomier swirl
    const double micDistM = 0.42 + 0.95 * static_cast<double>(params_.micDistance);
    constexpr double kHornRadiusM = 0.185;
    constexpr double kDrumRadiusM = 0.215;
    constexpr double kSpeedOfSound = 343.0;
    const double metersToSamples = sampleRate_ / kSpeedOfSound;

    // Helper for physical path-length delay + directional radiation lobe + HF dispersion cutoff
    auto computeMic = [&](double rotorAngle, double micAngle, double radiusM, double minDistBase) {
        const double relAngle = rotorAngle - micAngle;
        const double cosA = std::cos(relAngle);
        // Exact Euclidean distance from spinning horn/drum mouth to virtual studio microphone
        const double distM = std::sqrt(micDistM * micDistM + radiusM * radiusM - 2.0 * micDistM * radiusM * cosA);
        const float delaySamp = static_cast<float>((distM - minDistBase) * metersToSamples) + 4.0f;
        // On-axis factor 0 (pointing away) .. 1 (pointing straight at mic)
        const float onAxis = static_cast<float>(0.5 + 0.5 * cosA);
        return std::pair<float, float>{delaySamp, onAxis};
    };

    const double hornBaseDist = micDistM - kHornRadiusM;
    const double drumBaseDist = micDistM - kDrumRadiusM;

    const auto [hornDelL, hornOnL] = computeMic(hornAngle, -micHalfAngle, kHornRadiusM, hornBaseDist);
    const auto [hornDelR, hornOnR] = computeMic(hornAngle, +micHalfAngle, kHornRadiusM, hornBaseDist);

    const auto [drumDelL, drumOnL] = computeMic(drumAngle, -micHalfAngle * 0.85, kDrumRadiusM, drumBaseDist);
    const auto [drumDelR, drumOnR] = computeMic(drumAngle, +micHalfAngle * 0.85, kDrumRadiusM, drumBaseDist);

    // Read Doppler-shifted signals with cubic Hermite interpolation
    float hL = readHermite(hornDelayBuf_, dopplerWritePos_, hornDelL);
    float hR = readHermite(hornDelayBuf_, dopplerWritePos_, hornDelR);
    float dL = readHermite(drumDelayBuf_, dopplerWritePos_, drumDelL);
    float dR = readHermite(drumDelayBuf_, dopplerWritePos_, drumDelR);

    dopplerWritePos_ = (dopplerWritePos_ + 1) & kDelayMask;

    // Apply realistic directional radiation patterns + angle-dependent HF dispersion filter!
    // Close mics have deeper AM modulation; distant mics hear more diffuse cabinet bounce.
    const float amDepth = 1.0f - 0.42f * params_.micDistance;

    // Horn radiation lobe: strong forward bell + subtle rear louver bounce when pointing away
    const float hornLobeL = (1.0f - 0.62f * amDepth) + (0.62f * amDepth) * (hornOnL * hornOnL * 0.82f + 0.18f * (1.0f - hornOnL));
    const float hornLobeR = (1.0f - 0.62f * amDepth) + (0.62f * amDepth) * (hornOnR * hornOnR * 0.82f + 0.18f * (1.0f - hornOnR));

    // Horn dynamic angle-dependent lowpass: sweeps smoothly from ~2.0 kHz off-axis to ~10.5 kHz on-axis!
    const float hornCutL = 2000.0f + 8500.0f * (hornOnL * hornOnL);
    const float hornCutR = 2000.0f + 8500.0f * (hornOnR * hornOnR);
    const float hornCoeffL = 1.0f - std::exp(-static_cast<float>(kTwoPi) * std::min(hornCutL, static_cast<float>(sampleRate_ * 0.42)) / static_cast<float>(sampleRate_));
    const float hornCoeffR = 1.0f - std::exp(-static_cast<float>(kTwoPi) * std::min(hornCutR, static_cast<float>(sampleRate_ * 0.42)) / static_cast<float>(sampleRate_));

    hornDispL_ += hornCoeffL * (hL - hornDispL_);
    hornDispR_ += hornCoeffR * (hR - hornDispR_);

    hL = hornDispL_ * hornLobeL;
    hR = hornDispR_ * hornLobeR;

    // Bass Drum radiation: gentler omnidirectional-leaning lobe + warm off-axis damping (420..1100 Hz)
    const float drumLobeL = (1.0f - 0.34f * amDepth) + (0.34f * amDepth) * drumOnL;
    const float drumLobeR = (1.0f - 0.34f * amDepth) + (0.34f * amDepth) * drumOnR;

    const float drumCutL = 420.0f + 720.0f * drumOnL;
    const float drumCutR = 420.0f + 720.0f * drumOnR;
    const float drumCoeffL = 1.0f - std::exp(-static_cast<float>(kTwoPi) * drumCutL / static_cast<float>(sampleRate_));
    const float drumCoeffR = 1.0f - std::exp(-static_cast<float>(kTwoPi) * drumCutR / static_cast<float>(sampleRate_));

    drumDispL_ += drumCoeffL * (dL - drumDispL_);
    drumDispR_ += drumCoeffR * (dR - drumDispR_);

    dL = drumDispL_ * drumLobeL;
    dR = drumDispR_ * drumLobeR;

    // Balance Horn & Bass Drum so low (100Hz) and high (1.6kHz) acoustic output match naturally!
    const float hornGain = (0.72f + 1.35f * params_.hornLevel) * 0.88f;
    const float drumGain = (1.18f - 0.52f * params_.hornLevel) * 0.78f;

    float rotL = dL * drumGain + hL * hornGain;
    float rotR = dR * drumGain + hR * hornGain;

    // 4. Wooden Louvered Cabinet Early Reflections & Box Body Resonance
    cabBufL_[cabWritePos_] = rotL;
    cabBufR_[cabWritePos_] = rotR;

    const float reflL =
        0.34f * cabBufL_[(cabWritePos_ - cabTapL_[0]) & kCabDelayMask]
      - 0.25f * cabBufR_[(cabWritePos_ - cabTapL_[1]) & kCabDelayMask]
      + 0.20f * cabBufL_[(cabWritePos_ - cabTapL_[2]) & kCabDelayMask]
      - 0.14f * cabBufR_[(cabWritePos_ - cabTapL_[3]) & kCabDelayMask];

    const float reflR =
        0.34f * cabBufR_[(cabWritePos_ - cabTapR_[0]) & kCabDelayMask]
      - 0.25f * cabBufL_[(cabWritePos_ - cabTapR_[1]) & kCabDelayMask]
      + 0.20f * cabBufR_[(cabWritePos_ - cabTapR_[2]) & kCabDelayMask]
      - 0.14f * cabBufL_[(cabWritePos_ - cabTapR_[3]) & kCabDelayMask];

    cabWritePos_ = (cabWritePos_ + 1) & kCabDelayMask;

    const float cabAmt = params_.cabinetRes * (0.28f + 0.22f * params_.micDistance);
    // Subtle wooden box body resonance blended cleanly into stereo sum
    const float midMono = 0.5f * (rotL + rotR);
    const float boxBody = cabBoxRes2_.process(cabBoxRes1_.process(midMono)) - midMono;

    float wetL = rotL + cabAmt * reflL + (params_.cabinetRes * 0.45f) * boxBody;
    float wetR = rotR + cabAmt * reflR + (params_.cabinetRes * 0.45f) * boxBody;

    // Subtle stereo width collapse if user dials stereoWidth toward mono
    const float mid = 0.5f * (wetL + wetR);
    const float side = 0.5f * (wetL - wetR) * (0.15f + 0.95f * params_.stereoWidth);
    wetL = mid + side;
    wetR = mid - side;

    StereoFrame out;
    out.left = monoInput * (1.0f - wetMix_) + wetL * wetMix_;
    out.right = monoInput * (1.0f - wetMix_) + wetR * wetMix_;
    return out;
}

} // namespace hammondx
