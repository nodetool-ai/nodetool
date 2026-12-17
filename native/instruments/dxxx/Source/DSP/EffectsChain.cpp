#include "EffectsChain.h"
#include <algorithm>
#include <cmath>

namespace dxxx {

namespace {
constexpr double kPi    = 3.14159265358979323846;
constexpr double kTwoPi = 6.28318530717958647692;
constexpr double kLn2   = 0.69314718055994530942;

inline float flushDenormal(float x) noexcept {
    return (std::abs(x) < 1.0e-20f) ? 0.0f : x;
}

inline uint32_t nextPowerOfTwo(uint32_t n) noexcept {
    uint32_t p = 64;
    while (p < n && p < (1u << 24u)) p <<= 1u;
    return p;
}

// Overflow-proof first antiderivative of tanh(x): F1(x) = ln(cosh(x)) = |x| + log1p(exp(-2|x|)) - ln(2)
// Satisfies F1(0) = 0, F1'(x) = tanh(x), and never overflows for arbitrary |x|.
inline double tanhF1(double x) noexcept {
    const double ax = std::abs(x);
    return ax + std::log1p(std::exp(-2.0 * ax)) - kLn2;
}

// 1st-order Anti-Derivative Antialiasing (ADAA1) for tanh(x)
inline double adaa1Tanh(double x, double& prevX, double& prevF1) noexcept {
    const double f1 = tanhF1(x);
    const double dx = x - prevX;
    double y;
    if (std::abs(dx) < 1.0e-5) {
        y = std::tanh(0.5 * (x + prevX));
    } else {
        y = (f1 - prevF1) / dx;
    }
    prevX = x;
    prevF1 = f1;
    return y;
}

// 4-point Cubic Hermite fractional delay read with unsigned power-of-two bitmasking
inline float readHermiteDelay(const std::vector<float>& buf, uint32_t mask,
                              uint32_t writePos, float delaySamples) noexcept {
    const float maxDelay = static_cast<float>(mask) - 3.0f;
    const float clamped = std::clamp(delaySamples, 1.0f, maxDelay);
    const uint32_t intDelay = static_cast<uint32_t>(clamped);
    const float frac = clamped - static_cast<float>(intDelay);

    // Note: larger delay looks further back in time, so fractional step moves backward
    const uint32_t i0 = (writePos - intDelay) & mask;
    const uint32_t im1 = (i0 + 1u) & mask;
    const uint32_t i1 = (i0 - 1u) & mask;
    const uint32_t i2 = (i0 - 2u) & mask;

    const float ym1 = buf[im1];
    const float y0  = buf[i0];
    const float y1  = buf[i1];
    const float y2  = buf[i2];

    const float c0 = y0;
    const float c1 = 0.5f * (y1 - ym1);
    const float c2 = ym1 - 2.5f * y0 + 2.0f * y1 - 0.5f * y2;
    const float c3 = 0.5f * (y2 - ym1) + 1.5f * (y0 - y1);
    return ((c3 * frac + c2) * frac + c1) * frac + c0;
}
} // namespace

void EffectsChain::Biquad::setLowShelf(double sr, double freq, double gainDb) {
    double A = std::pow(10.0, gainDb / 40.0);
    double w0 = kTwoPi * std::clamp(freq, 20.0, sr * 0.45) / sr;
    double cosW = std::cos(w0);
    double sinW = std::sin(w0);
    double alpha = sinW / 2.0 * std::sqrt(2.0);
    double twoSqrtAAlpha = 2.0 * std::sqrt(A) * alpha;

    double a0 = (A + 1.0) + (A - 1.0) * cosW + twoSqrtAAlpha;
    b0 = static_cast<float>((A * ((A + 1.0) - (A - 1.0) * cosW + twoSqrtAAlpha)) / a0);
    b1 = static_cast<float>((2.0 * A * ((A - 1.0) - (A + 1.0) * cosW)) / a0);
    b2 = static_cast<float>((A * ((A + 1.0) - (A - 1.0) * cosW - twoSqrtAAlpha)) / a0);
    a1 = static_cast<float>((-2.0 * ((A - 1.0) + (A + 1.0) * cosW)) / a0);
    a2 = static_cast<float>(((A + 1.0) + (A - 1.0) * cosW - twoSqrtAAlpha) / a0);
}

void EffectsChain::Biquad::setHighShelf(double sr, double freq, double gainDb) {
    double A = std::pow(10.0, gainDb / 40.0);
    double w0 = kTwoPi * std::clamp(freq, 20.0, sr * 0.45) / sr;
    double cosW = std::cos(w0);
    double sinW = std::sin(w0);
    double alpha = sinW / 2.0 * std::sqrt(2.0);
    double twoSqrtAAlpha = 2.0 * std::sqrt(A) * alpha;

    double a0 = (A + 1.0) - (A - 1.0) * cosW + twoSqrtAAlpha;
    b0 = static_cast<float>((A * ((A + 1.0) + (A - 1.0) * cosW + twoSqrtAAlpha)) / a0);
    b1 = static_cast<float>((-2.0 * A * ((A - 1.0) + (A + 1.0) * cosW)) / a0);
    b2 = static_cast<float>((A * ((A + 1.0) + (A - 1.0) * cosW - twoSqrtAAlpha)) / a0);
    a1 = static_cast<float>((2.0 * ((A - 1.0) - (A + 1.0) * cosW)) / a0);
    a2 = static_cast<float>(((A + 1.0) - (A - 1.0) * cosW - twoSqrtAAlpha) / a0);
}

void EffectsChain::Biquad::setPeaking(double sr, double freq, double q, double gainDb) {
    double A = std::pow(10.0, gainDb / 40.0);
    double w0 = kTwoPi * std::clamp(freq, 20.0, sr * 0.45) / sr;
    double cosW = std::cos(w0);
    double alpha = std::sin(w0) / (2.0 * q);
    double a0 = 1.0 + alpha / A;
    b0 = static_cast<float>((1.0 + alpha * A) / a0);
    b1 = static_cast<float>((-2.0 * cosW) / a0);
    b2 = static_cast<float>((1.0 - alpha * A) / a0);
    a1 = static_cast<float>((-2.0 * cosW) / a0);
    a2 = static_cast<float>((1.0 - alpha / A) / a0);
}

void EffectsChain::Biquad::setLowPass(double sr, double freq, double q) {
    double w0 = kTwoPi * std::clamp(freq, 20.0, sr * 0.45) / sr;
    double cosW = std::cos(w0);
    double alpha = std::sin(w0) / (2.0 * q);
    double a0 = 1.0 + alpha;
    b0 = static_cast<float>(((1.0 - cosW) * 0.5) / a0);
    b1 = static_cast<float>((1.0 - cosW) / a0);
    b2 = b0;
    a1 = static_cast<float>((-2.0 * cosW) / a0);
    a2 = static_cast<float>((1.0 - alpha) / a0);
}

void EffectsChain::Biquad::setHighPass(double sr, double freq, double q) {
    double w0 = kTwoPi * std::clamp(freq, 20.0, sr * 0.45) / sr;
    double cosW = std::cos(w0);
    double alpha = std::sin(w0) / (2.0 * q);
    double a0 = 1.0 + alpha;
    b0 = static_cast<float>(((1.0 + cosW) * 0.5) / a0);
    b1 = static_cast<float>(-(1.0 + cosW) / a0);
    b2 = b0;
    a1 = static_cast<float>((-2.0 * cosW) / a0);
    a2 = static_cast<float>((1.0 - alpha) / a0);
}

void EffectsChain::prepare(double sampleRate) {
    sampleRate_ = std::max(8000.0, sampleRate);

    // Exact SR-invariant exponential coefficients
    smoothAlpha_      = static_cast<float>(1.0 - std::exp(-1.0 / (0.010 * sampleRate_)));
    dcPole_           = static_cast<float>(std::exp(-kTwoPi * 12.0 / sampleRate_));
    bbdAlpha_         = static_cast<float>(1.0 - std::exp(-kTwoPi * 7500.0 / sampleRate_));
    ldrAttackAlpha_   = static_cast<float>(1.0 - std::exp(-1.0 / (0.012 * sampleRate_)));
    ldrReleaseAlpha_  = static_cast<float>(1.0 - std::exp(-1.0 / (0.024 * sampleRate_)));
    fdnModDepthSamples_ = static_cast<float>(0.00014739 * sampleRate_); // 0.1474 ms (~6.5 samples @ 44.1 kHz)

    // Vintage Fender Suitcase / Twin Reverb 2x12 Jensen Speaker Cabinet Voicing
    cabLowPunchL_.setPeaking(sampleRate_, 115.0, 0.85, 2.2);
    cabLowPunchR_.setPeaking(sampleRate_, 115.0, 0.85, 2.2);
    cabMidDipL_.setPeaking(sampleRate_, 620.0, 1.1, -1.6);
    cabMidDipR_.setPeaking(sampleRate_, 620.0, 1.1, -1.6);
    cabPresenceL_.setPeaking(sampleRate_, 2250.0, 1.25, 2.1);
    cabPresenceR_.setPeaking(sampleRate_, 2250.0, 1.25, 2.1);
    cabRollOffL_.setLowPass(sampleRate_, 5400.0, 0.72);
    cabRollOffR_.setLowPass(sampleRate_, 5400.0, 0.72);

    // Reverb input HPF
    reverbHpfL_.setHighPass(sampleRate_, 170.0, 0.707);
    reverbHpfR_.setHighPass(sampleRate_, 170.0, 0.707);

    // Power-of-two chorus delay buffers (~55 ms capacity up to 192 kHz)
    uint32_t chorusPow2 = nextPowerOfTwo(static_cast<uint32_t>(std::ceil(sampleRate_ * 0.055)) + 16u);
    chorusMask_ = chorusPow2 - 1u;
    chorusBufL_.assign(chorusPow2, 0.0f);
    chorusBufR_.assign(chorusPow2, 0.0f);

    // 8-Line FDN Reverb prime delay times (in ms) with power-of-two ring buffers
    static constexpr double kBaseMs[kFdnLines] = {
        29.7, 34.3, 41.1, 47.9, 53.3, 61.7, 68.9, 77.3
    };
    for (int i = 0; i < kFdnLines; ++i) {
        const float baseSamples = std::max(64.0f, static_cast<float>(kBaseMs[i] * 0.001 * sampleRate_));
        fdnBaseSamples_[i] = baseSamples;
        const uint32_t req = static_cast<uint32_t>(std::ceil(baseSamples + fdnModDepthSamples_ + 16.0f));
        const uint32_t pow2 = nextPowerOfTwo(req);
        fdnMasks_[i] = pow2 - 1u;
        fdnBufs_[i].assign(pow2, 0.0f);
    }

    lastBass_ = -99.0f;
    lastTreble_ = -99.0f;
    cachedRevDampParam_ = -1.0f;
    updatePreampEQ(0.0f, 0.0f);
    reset();
}

void EffectsChain::reset() {
    smoothersInitialized_ = false;
    vibPhase_ = 0.0f;
    lampLState_ = 1.0f;
    lampRState_ = 1.0f;
    lampL_.store(1.0f, std::memory_order_relaxed);
    lampR_.store(1.0f, std::memory_order_relaxed);

    lowShelfL_.reset(); lowShelfR_.reset();
    highShelfL_.reset(); highShelfR_.reset();
    cabLowPunchL_.reset(); cabLowPunchR_.reset();
    cabMidDipL_.reset(); cabMidDipR_.reset();
    cabPresenceL_.reset(); cabPresenceR_.reset();
    cabRollOffL_.reset(); cabRollOffR_.reset();
    reverbHpfL_.reset(); reverbHpfR_.reset();

    tubeDcPrevXL_ = tubeDcPrevYL_ = 0.0f;
    tubeDcPrevXR_ = tubeDcPrevYR_ = 0.0f;
    preampAdaaInit_ = false;
    preampPrevXL_ = preampPrevF1L_ = 0.0;
    preampPrevXR_ = preampPrevF1R_ = 0.0;

    std::fill(chorusBufL_.begin(), chorusBufL_.end(), 0.0f);
    std::fill(chorusBufR_.begin(), chorusBufR_.end(), 0.0f);
    chorusWritePos_ = 0;
    chorusPhase_ = 0.0f;
    bbdLpfL_ = bbdLpfR_ = 0.0f;

    for (int i = 0; i < kFdnLines; ++i) {
        std::fill(fdnBufs_[i].begin(), fdnBufs_[i].end(), 0.0f);
        fdnPos_[i] = 0;
        fdnDampState_[i] = 0.0f;
    }
    reverbModPhase_ = 0.0f;
    limPrevExcess_ = 0.0;
    limPrevF1_ = 0.0;
}

void EffectsChain::snapSmoothers(const FxChainParams& params) {
    smVibRate_      = std::clamp(params.vibRate, 0.3f, 14.0f);
    smVibDepth_     = std::clamp(params.vibDepth, 0.0f, 1.0f);
    smVibStereo_    = std::clamp(params.vibStereo, 0.0f, 1.0f);
    smPreampDrive_  = std::clamp(params.preampDrive, 0.0f, 1.0f);
    smPreampBass_   = std::clamp(params.preampBass, -1.0f, 1.0f);
    smPreampTreble_ = std::clamp(params.preampTreble, -1.0f, 1.0f);
    smCabMix_       = params.cabSimEnabled ? 1.0f : 0.0f;
    smChorusRate_   = std::clamp(params.chorusRate, 0.08f, 6.0f);
    smChorusDepth_  = std::clamp(params.chorusDepth, 0.0f, 1.0f);
    smChorusMix_    = std::clamp(params.chorusMix, 0.0f, 1.0f);
    smReverbSize_   = std::clamp(params.reverbSize, 0.05f, 0.98f);
    smReverbDamp_   = std::clamp(params.reverbDamp, 0.0f, 1.0f);
    smReverbMix_    = std::clamp(params.reverbMix, 0.0f, 1.0f);
    smMasterVolume_ = std::clamp(params.masterVolume, 0.0f, 1.5f);
    smoothersInitialized_ = true;
}

void EffectsChain::updatePreampEQ(float bass, float treble) {
    if (std::abs(bass - lastBass_) > 0.001f) {
        lastBass_ = bass;
        double bassDb = std::clamp(static_cast<double>(bass), -1.0, 1.0) * 10.5;
        lowShelfL_.setLowShelf(sampleRate_, 135.0, bassDb);
        lowShelfR_.setLowShelf(sampleRate_, 135.0, bassDb);
    }
    if (std::abs(treble - lastTreble_) > 0.001f) {
        lastTreble_ = treble;
        double trebDb = std::clamp(static_cast<double>(treble), -1.0, 1.0) * 10.5;
        highShelfL_.setHighShelf(sampleRate_, 3100.0, trebDb);
        highShelfR_.setHighShelf(sampleRate_, 3100.0, trebDb);
    }
}

void EffectsChain::processStereoSample(const FxChainParams& params, float& left, float& right) {
    if (!smoothersInitialized_) {
        snapSmoothers(params);
    } else {
        const float a = smoothAlpha_;
        smVibRate_      += a * (std::clamp(params.vibRate, 0.3f, 14.0f) - smVibRate_);
        smVibDepth_     += a * (std::clamp(params.vibDepth, 0.0f, 1.0f) - smVibDepth_);
        smVibStereo_    += a * (std::clamp(params.vibStereo, 0.0f, 1.0f) - smVibStereo_);
        smPreampDrive_  += a * (std::clamp(params.preampDrive, 0.0f, 1.0f) - smPreampDrive_);
        smPreampBass_   += a * (std::clamp(params.preampBass, -1.0f, 1.0f) - smPreampBass_);
        smPreampTreble_ += a * (std::clamp(params.preampTreble, -1.0f, 1.0f) - smPreampTreble_);
        smCabMix_       += a * ((params.cabSimEnabled ? 1.0f : 0.0f) - smCabMix_);
        smChorusRate_   += a * (std::clamp(params.chorusRate, 0.08f, 6.0f) - smChorusRate_);
        smChorusDepth_  += a * (std::clamp(params.chorusDepth, 0.0f, 1.0f) - smChorusDepth_);
        smChorusMix_    += a * (std::clamp(params.chorusMix, 0.0f, 1.0f) - smChorusMix_);
        smReverbSize_   += a * (std::clamp(params.reverbSize, 0.05f, 0.98f) - smReverbSize_);
        smReverbDamp_   += a * (std::clamp(params.reverbDamp, 0.0f, 1.0f) - smReverbDamp_);
        smReverbMix_    += a * (std::clamp(params.reverbMix, 0.0f, 1.0f) - smReverbMix_);
        smMasterVolume_ += a * (std::clamp(params.masterVolume, 0.0f, 1.5f) - smMasterVolume_);
    }

    updatePreampEQ(smPreampBass_, smPreampTreble_);

    // =========================================================================
    // 1. SUITCASE PREAMP: Baxandall EQ + ADAA1 Asymmetric 12AX7 Tube Warmth + 2x12 Cab
    // =========================================================================
    left  = highShelfL_.process(lowShelfL_.process(left));
    right = highShelfR_.process(lowShelfR_.process(right));

    if (smPreampDrive_ > 1.0e-4f) {
        const double drive = 1.0 + static_cast<double>(smPreampDrive_) * 1.65;
        const double bias  = 0.06 * static_cast<double>(smPreampDrive_);
        const double dcBias = std::tanh(drive * bias);
        const double invNorm = 1.0 / drive;

        if (!preampAdaaInit_) {
            const double biasIn = drive * bias;
            const double biasF1 = tanhF1(biasIn);
            preampPrevXL_ = preampPrevXR_ = biasIn;
            preampPrevF1L_ = preampPrevF1R_ = biasF1;
            preampAdaaInit_ = true;
        }

        const double inL = drive * (static_cast<double>(left) + bias);
        const double inR = drive * (static_cast<double>(right) + bias);
        const float satL = static_cast<float>((adaa1Tanh(inL, preampPrevXL_, preampPrevF1L_) - dcBias) * invNorm);
        const float satR = static_cast<float>((adaa1Tanh(inR, preampPrevXR_, preampPrevF1R_) - dcBias) * invNorm);

        // Exact SR-invariant DC blocker after asymmetric warmth
        float dL = flushDenormal(satL - tubeDcPrevXL_ + dcPole_ * tubeDcPrevYL_);
        tubeDcPrevXL_ = satL; tubeDcPrevYL_ = dL;
        float dR = flushDenormal(satR - tubeDcPrevXR_ + dcPole_ * tubeDcPrevYR_);
        tubeDcPrevXR_ = satR; tubeDcPrevYR_ = dR;

        // Smooth blend at very low drive so enabling/disabling drive never pops
        const float driveBlend = std::min(1.0f, smPreampDrive_ * 50.0f);
        left  = left  + driveBlend * (dL - left);
        right = right + driveBlend * (dR - right);
    } else {
        // Keep ADAA1 & DC blocker states cleanly zeroed when completely bypassed
        preampAdaaInit_ = false;
        preampPrevXL_ = preampPrevF1L_ = 0.0;
        preampPrevXR_ = preampPrevF1R_ = 0.0;
        tubeDcPrevXL_ = tubeDcPrevYL_ = 0.0f;
        tubeDcPrevXR_ = tubeDcPrevYR_ = 0.0f;
    }

    if (smCabMix_ > 1.0e-4f) {
        const float cabL = cabRollOffL_.process(cabPresenceL_.process(cabMidDipL_.process(cabLowPunchL_.process(left))));
        const float cabR = cabRollOffR_.process(cabPresenceR_.process(cabMidDipR_.process(cabLowPunchR_.process(right))));
        left  += smCabMix_ * (cabL - left);
        right += smCabMix_ * (cabR - right);
    }

    // =========================================================================
    // 2. SUITCASE STEREO VIBRATO (Peterson / Janus Optical Bulb-LDR Autopan)
    // =========================================================================
    vibPhase_ += static_cast<float>(smVibRate_ / sampleRate_);
    if (vibPhase_ >= 1.0f) vibPhase_ -= 1.0f;

    if (smVibDepth_ > 1.0e-4f) {
        float sL = std::sin(vibPhase_ * static_cast<float>(kTwoPi));
        float sR = std::sin((vibPhase_ + 0.5f * smVibStereo_) * static_cast<float>(kTwoPi));
        constexpr float kInvTanh135 = 1.0f / 0.87405327f; // 1 / tanh(1.35)
        float shapeL = std::tanh(sL * 1.35f) * kInvTanh135;
        float shapeR = std::tanh(sR * 1.35f) * kInvTanh135;

        float targetL = 1.0f - smVibDepth_ * (0.46f * (1.0f - shapeL));
        float targetR = 1.0f - smVibDepth_ * (0.46f * (1.0f - shapeR));

        // Exact SR-invariant optical LDR slew smoothing (~12 ms rise, ~24 ms release)
        float alphaL = (targetL > lampLState_) ? ldrAttackAlpha_ : ldrReleaseAlpha_;
        float alphaR = (targetR > lampRState_) ? ldrAttackAlpha_ : ldrReleaseAlpha_;
        lampLState_ += (targetL - lampLState_) * alphaL;
        lampRState_ += (targetR - lampRState_) * alphaR;

        float comp = 1.0f + 0.25f * smVibDepth_;
        left  *= lampLState_ * comp;
        right *= lampRState_ * comp;
    } else {
        lampLState_ += (1.0f - lampLState_) * ldrAttackAlpha_;
        lampRState_ += (1.0f - lampRState_) * ldrAttackAlpha_;
    }
    lampL_.store(lampLState_, std::memory_order_relaxed);
    lampR_.store(lampRState_, std::memory_order_relaxed);

    // =========================================================================
    // 3. ANALOG BBD STEREO CHORUS (Cubic Hermite + Power-of-Two Bitmask)
    // =========================================================================
    chorusBufL_[chorusWritePos_] = left;
    chorusBufR_[chorusWritePos_] = right;

    if (smChorusMix_ > 1.0e-4f) {
        chorusPhase_ += static_cast<float>(smChorusRate_ / sampleRate_);
        if (chorusPhase_ >= 1.0f) chorusPhase_ -= 1.0f;

        const float ang = chorusPhase_ * static_cast<float>(kTwoPi);
        const float lfo1 = std::sin(ang);
        const float lfo2 = std::cos(ang);

        const float delayMsL = 9.5f + 5.5f * smChorusDepth_ * lfo1;
        const float delayMsR = 11.2f + 5.5f * smChorusDepth_ * lfo2;

        const float srMs = 0.001f * static_cast<float>(sampleRate_);
        const float wetL = readHermiteDelay(chorusBufL_, chorusMask_, chorusWritePos_, delayMsL * srMs);
        const float wetR = readHermiteDelay(chorusBufR_, chorusMask_, chorusWritePos_, delayMsR * srMs);

        bbdLpfL_ = flushDenormal(bbdLpfL_ + bbdAlpha_ * (wetL - bbdLpfL_));
        bbdLpfR_ = flushDenormal(bbdLpfR_ + bbdAlpha_ * (wetR - bbdLpfR_));

        left  = left  * (1.0f - 0.35f * smChorusMix_) + (0.85f * bbdLpfL_ + 0.15f * bbdLpfR_) * smChorusMix_ * 0.72f;
        right = right * (1.0f - 0.35f * smChorusMix_) + (0.85f * bbdLpfR_ + 0.15f * bbdLpfL_) * smChorusMix_ * 0.72f;
    }

    chorusWritePos_ = (chorusWritePos_ + 1u) & chorusMask_;

    // =========================================================================
    // 4. 8-LINE HADAMARD FDN STUDIO PLATE REVERB (SR-invariant & Cubic Hermite)
    // =========================================================================
    if (smReverbMix_ > 1.0e-4f) {
        const float inL = reverbHpfL_.process(left);
        const float inR = reverbHpfR_.process(right);

        reverbModPhase_ += static_cast<float>(0.65 / sampleRate_);
        if (reverbModPhase_ >= 1.0f) reverbModPhase_ -= 1.0f;
        const float revAng = reverbModPhase_ * static_cast<float>(kTwoPi);
        const float modSin = std::sin(revAng);
        const float modCos = std::cos(revAng);

        const float fbGain = 0.56f + 0.37f * smReverbSize_;

        // Exact SR-invariant damping lowpass cutoff (14 kHz bright -> 1.2 kHz dark)
        if (std::abs(smReverbDamp_ - cachedRevDampParam_) > 1.0e-4f) {
            cachedRevDampParam_ = smReverbDamp_;
            const double fc = 14000.0 * std::pow(1200.0 / 14000.0, static_cast<double>(smReverbDamp_));
            cachedRevDampAlpha_ = static_cast<float>(1.0 - std::exp(-kTwoPi * fc / sampleRate_));
        }
        const float dampAlpha = cachedRevDampAlpha_;

        std::array<float, kFdnLines> x{};
        const float sizeScale = 0.65f + 0.35f * smReverbSize_;
        for (int i = 0; i < kFdnLines; ++i) {
            const float modOffset = ((i % 2 != 0) ? modSin : modCos) * fdnModDepthSamples_;
            const float tapDelay = fdnBaseSamples_[i] * sizeScale + modOffset;
            const float tap = readHermiteDelay(fdnBufs_[i], fdnMasks_[i], fdnPos_[i], tapDelay);
            fdnDampState_[i] = flushDenormal(fdnDampState_[i] + dampAlpha * (tap - fdnDampState_[i]));
            x[i] = fdnDampState_[i];
        }

        // Fast 8x8 normalized Walsh-Hadamard orthogonal mixing matrix (1/sqrt(8))
        const float a0 = x[0] + x[1], a1 = x[0] - x[1];
        const float a2 = x[2] + x[3], a3 = x[2] - x[3];
        const float a4 = x[4] + x[5], a5 = x[4] - x[5];
        const float a6 = x[6] + x[7], a7 = x[6] - x[7];

        const float b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
        const float b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;

        constexpr float kNorm8 = 0.35355339f;
        const std::array<float, kFdnLines> mixed = {
            (b0 + b4) * kNorm8, (b1 + b5) * kNorm8, (b2 + b6) * kNorm8, (b3 + b7) * kNorm8,
            (b0 - b4) * kNorm8, (b1 - b5) * kNorm8, (b2 - b6) * kNorm8, (b3 - b7) * kNorm8
        };

        float wetL = 0.0f;
        float wetR = 0.0f;
        for (int i = 0; i < kFdnLines; ++i) {
            const float inject = (i % 2 == 0) ? inL : inR;
            fdnBufs_[i][fdnPos_[i]] = flushDenormal(inject * 0.32f + mixed[i] * fbGain);
            fdnPos_[i] = (fdnPos_[i] + 1u) & fdnMasks_[i];
            if ((i & 1) == 0) wetL += x[i];
            else              wetR += x[i];
        }

        left  += wetL * smReverbMix_ * 0.36f;
        right += wetR * smReverbMix_ * 0.36f;
    }

    // =========================================================================
    // 5. MASTER VOLUME & STEREO-LINKED ADAA1 C1 SOFT LIMITER
    // =========================================================================
    left  *= smMasterVolume_;
    right *= smMasterVolume_;

    // Exact C1-continuous threshold at 0.78 with 0.21 knee -> asymptotic ceiling 0.99
    constexpr double kThresh = 0.78;
    constexpr double kKnee   = 0.21;
    const double peak = static_cast<double>(std::max(std::abs(left), std::abs(right)));
    const double excess = (peak > kThresh) ? ((peak - kThresh) / kKnee) : 0.0;
    const double shaped = adaa1Tanh(excess, limPrevExcess_, limPrevF1_);

    if (peak > kThresh) {
        const double limitedPeak = kThresh + kKnee * std::clamp(shaped, 0.0, 1.0);
        const float gain = static_cast<float>(std::min(1.0, limitedPeak / peak));
        left  *= gain;
        right *= gain;
    }
}

} // namespace dxxx
