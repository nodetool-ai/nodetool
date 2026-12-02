#include "EffectsChain.h"
#include <algorithm>
#include <cmath>

namespace dxxx {

namespace {
constexpr double kPi    = 3.14159265358979323846;
constexpr double kTwoPi = 6.28318530717958647692;

inline float readFracDelay(const std::vector<float>& buf, int writePos, float delaySamples) {
    int sz = static_cast<int>(buf.size());
    float readPos = static_cast<float>(writePos) - delaySamples;
    while (readPos < 0.0f) readPos += static_cast<float>(sz);
    while (readPos >= static_cast<float>(sz)) readPos -= static_cast<float>(sz);
    int idx0 = static_cast<int>(readPos);
    int idx1 = (idx0 + 1) % sz;
    float frac = readPos - static_cast<float>(idx0);
    return buf[idx0] + frac * (buf[idx1] - buf[idx0]);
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
    sampleRate_ = sampleRate;

    // Vintage Fender Suitcase / Twin Reverb 2x12 Jensen Speaker Cabinet Voicing
    cabLowPunchL_.setPeaking(sampleRate_, 115.0, 0.85, 2.2);
    cabLowPunchR_.setPeaking(sampleRate_, 115.0, 0.85, 2.2);
    cabMidDipL_.setPeaking(sampleRate_, 620.0, 1.1, -1.6);
    cabMidDipR_.setPeaking(sampleRate_, 620.0, 1.1, -1.6);
    cabPresenceL_.setPeaking(sampleRate_, 2250.0, 1.25, 2.1);
    cabPresenceR_.setPeaking(sampleRate_, 2250.0, 1.25, 2.1);
    cabRollOffL_.setLowPass(sampleRate_, 5400.0, 0.72);
    cabRollOffR_.setLowPass(sampleRate_, 5400.0, 0.72);

    // Reverb input HPF (keeps Rhodes bass chords tight & crystal clear)
    reverbHpfL_.setHighPass(sampleRate_, 170.0, 0.707);
    reverbHpfR_.setHighPass(sampleRate_, 170.0, 0.707);

    // Chorus delay buffers (~50 ms capacity)
    int chorusLen = static_cast<int>(sampleRate_ * 0.055) + 16;
    chorusBufL_.assign(chorusLen, 0.0f);
    chorusBufR_.assign(chorusLen, 0.0f);

    // 8-Line FDN Reverb prime delay times (in ms) -> dense, silky plate tail
    static constexpr double kBaseMs[kFdnLines] = {
        29.7, 34.3, 41.1, 47.9, 53.3, 61.7, 68.9, 77.3
    };
    for (int i = 0; i < kFdnLines; ++i) {
        int len = std::max(64, static_cast<int>(std::round(kBaseMs[i] * 0.001 * sampleRate_)));
        fdnLengths_[i] = len;
        fdnBufs_[i].assign(len + 32, 0.0f);
    }

    lastBass_ = -99.0f;
    lastTreble_ = -99.0f;
    updatePreampEQ(0.0f, 0.0f);
    reset();
}

void EffectsChain::reset() {
    vibPhase_ = 0.0f;
    lampL_ = 1.0f;
    lampR_ = 1.0f;

    lowShelfL_.reset(); lowShelfR_.reset();
    highShelfL_.reset(); highShelfR_.reset();
    cabLowPunchL_.reset(); cabLowPunchR_.reset();
    cabMidDipL_.reset(); cabMidDipR_.reset();
    cabPresenceL_.reset(); cabPresenceR_.reset();
    cabRollOffL_.reset(); cabRollOffR_.reset();
    reverbHpfL_.reset(); reverbHpfR_.reset();

    tubeDcPrevXL_ = tubeDcPrevYL_ = 0.0f;
    tubeDcPrevXR_ = tubeDcPrevYR_ = 0.0f;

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
}

void EffectsChain::updatePreampEQ(float bass, float treble) {
    if (std::abs(bass - lastBass_) > 0.002f) {
        lastBass_ = bass;
        double bassDb = std::clamp(static_cast<double>(bass), -1.0, 1.0) * 10.5;
        lowShelfL_.setLowShelf(sampleRate_, 135.0, bassDb);
        lowShelfR_.setLowShelf(sampleRate_, 135.0, bassDb);
    }
    if (std::abs(treble - lastTreble_) > 0.002f) {
        lastTreble_ = treble;
        double trebDb = std::clamp(static_cast<double>(treble), -1.0, 1.0) * 10.5;
        highShelfL_.setHighShelf(sampleRate_, 3100.0, trebDb);
        highShelfR_.setHighShelf(sampleRate_, 3100.0, trebDb);
    }
}

void EffectsChain::processStereoSample(const FxChainParams& params, float& left, float& right) {
    updatePreampEQ(params.preampBass, params.preampTreble);

    // =========================================================================
    // 1. SUITCASE PREAMP: Baxandall EQ + Asymmetric 12AX7 Triode Tube Warmth + 2x12 Cab
    // =========================================================================
    left  = highShelfL_.process(lowShelfL_.process(left));
    right = highShelfR_.process(lowShelfR_.process(right));

    if (params.preampDrive > 0.005f) {
        // Gentle, clean analog warmth stage (unity small-signal gain, zero fuzz on clean patches!)
        float drive = 1.0f + params.preampDrive * 1.65f;
        float bias  = 0.06f * params.preampDrive;
        float dcBias = std::tanh(drive * bias);
        float invNorm = 1.0f / drive;

        float satL = (std::tanh(drive * (left + bias)) - dcBias) * invNorm;
        float satR = (std::tanh(drive * (right + bias)) - dcBias) * invNorm;

        // Subtle DC blocker after asymmetric warmth
        float dL = satL - tubeDcPrevXL_ + 0.9985f * tubeDcPrevYL_;
        tubeDcPrevXL_ = satL; tubeDcPrevYL_ = dL;
        float dR = satR - tubeDcPrevXR_ + 0.9985f * tubeDcPrevYR_;
        tubeDcPrevXR_ = satR; tubeDcPrevYR_ = dR;

        left = dL;
        right = dR;
    }

    if (params.cabSimEnabled) {
        left  = cabRollOffL_.process(cabPresenceL_.process(cabMidDipL_.process(cabLowPunchL_.process(left))));
        right = cabRollOffR_.process(cabPresenceR_.process(cabMidDipR_.process(cabLowPunchR_.process(right))));
    }

    // =========================================================================
    // 2. SUITCASE STEREO VIBRATO (Peterson / Janus Optical Bulb-LDR Autopan)
    // =========================================================================
    float vibRate = std::clamp(params.vibRate, 0.3f, 14.0f);
    vibPhase_ += static_cast<float>(vibRate / sampleRate_);
    if (vibPhase_ >= 1.0f) vibPhase_ -= 1.0f;

    float depth = std::clamp(params.vibDepth, 0.0f, 1.0f);
    if (depth > 0.002f) {
        // Slightly rounded trapezoid-sine characteristic of incandescent suitcase lamp + CdS LDR
        float sL = std::sin(vibPhase_ * static_cast<float>(kTwoPi));
        float sR = std::sin((vibPhase_ + 0.5f * std::clamp(params.vibStereo, 0.0f, 1.0f)) * static_cast<float>(kTwoPi));
        float shapeL = std::tanh(sL * 1.35f) / std::tanh(1.35f); // soft flat-top optical curve
        float shapeR = std::tanh(sR * 1.35f) / std::tanh(1.35f);

        float targetL = 1.0f - depth * (0.46f * (1.0f - shapeL));
        float targetR = 1.0f - depth * (0.46f * (1.0f - shapeR));

        // Optical LDR slew smoothing (~12 ms rise, ~24 ms release)
        float alphaL = (targetL > lampL_) ? static_cast<float>(1.0 / (0.012 * sampleRate_))
                                          : static_cast<float>(1.0 / (0.024 * sampleRate_));
        float alphaR = (targetR > lampR_) ? static_cast<float>(1.0 / (0.012 * sampleRate_))
                                          : static_cast<float>(1.0 / (0.024 * sampleRate_));
        lampL_ += (targetL - lampL_) * std::min(1.0f, alphaL);
        lampR_ += (targetR - lampR_) * std::min(1.0f, alphaR);

        // Compensate average perceived loudness gently when deep tremolo is engaged
        float comp = 1.0f + 0.25f * depth;
        left  *= lampL_ * comp;
        right *= lampR_ * comp;
    } else {
        lampL_ = 1.0f;
        lampR_ = 1.0f;
    }

    // =========================================================================
    // 3. ANALOG BBD STEREO CHORUS (Roland JC-120 / Dyno-My-Piano)
    // =========================================================================
    chorusBufL_[chorusWritePos_] = left;
    chorusBufR_[chorusWritePos_] = right;

    float chorusMix = std::clamp(params.chorusMix, 0.0f, 1.0f);
    if (chorusMix > 0.002f) {
        float cRate = std::clamp(params.chorusRate, 0.08f, 6.0f);
        chorusPhase_ += static_cast<float>(cRate / sampleRate_);
        if (chorusPhase_ >= 1.0f) chorusPhase_ -= 1.0f;

        float lfo1 = std::sin(chorusPhase_ * static_cast<float>(kTwoPi));
        float lfo2 = std::cos(chorusPhase_ * static_cast<float>(kTwoPi)); // Quadrature 90 deg stereo width!

        float cDepth = std::clamp(params.chorusDepth, 0.0f, 1.0f);
        float delayMsL = 9.5f + 5.5f * cDepth * lfo1;
        float delayMsR = 11.2f + 5.5f * cDepth * lfo2;

        float wetL = readFracDelay(chorusBufL_, chorusWritePos_, delayMsL * 0.001f * static_cast<float>(sampleRate_));
        float wetR = readFracDelay(chorusBufR_, chorusWritePos_, delayMsR * 0.001f * static_cast<float>(sampleRate_));

        // Gentle BBD low-pass warmth (~7.5 kHz)
        float bbdAlpha = std::clamp(static_cast<float>(kTwoPi * 7500.0 / (sampleRate_ + kTwoPi * 7500.0)), 0.05f, 0.98f);
        bbdLpfL_ += bbdAlpha * (wetL - bbdLpfL_);
        bbdLpfR_ += bbdAlpha * (wetR - bbdLpfR_);

        // Cross-blend slightly for lush stereo dimension
        left  = left  * (1.0f - 0.35f * chorusMix) + (0.85f * bbdLpfL_ + 0.15f * bbdLpfR_) * chorusMix * 0.72f;
        right = right * (1.0f - 0.35f * chorusMix) + (0.85f * bbdLpfR_ + 0.15f * bbdLpfL_) * chorusMix * 0.72f;
    }

    chorusWritePos_ = (chorusWritePos_ + 1) % static_cast<int>(chorusBufL_.size());

    // =========================================================================
    // 4. 8-LINE HADAMARD FDN STUDIO PLATE REVERB
    // =========================================================================
    float revMix = std::clamp(params.reverbMix, 0.0f, 1.0f);
    if (revMix > 0.002f) {
        float inL = reverbHpfL_.process(left);
        float inR = reverbHpfR_.process(right);

        reverbModPhase_ += static_cast<float>(0.65 / sampleRate_);
        if (reverbModPhase_ >= 1.0f) reverbModPhase_ -= 1.0f;
        float modSin = std::sin(reverbModPhase_ * static_cast<float>(kTwoPi));
        float modCos = std::cos(reverbModPhase_ * static_cast<float>(kTwoPi));

        float size = std::clamp(params.reverbSize, 0.05f, 0.98f);
        float fbGain = 0.56f + 0.37f * size; // 0.58 .. 0.92 (unconditionally stable since Hadamard norm = 1!)
        float dampCoeff = 0.12f + 0.74f * std::clamp(params.reverbDamp, 0.0f, 1.0f);

        std::array<float, kFdnLines> x{};
        for (int i = 0; i < kFdnLines; ++i) {
            float modOffset = ((i & 1) ? modSin : modCos) * 6.5f;
            float tapDelay = static_cast<float>(fdnLengths_[i]) * (0.65f + 0.35f * size) + modOffset;
            float tap = readFracDelay(fdnBufs_[i], fdnPos_[i], tapDelay);
            // One-pole low-pass damping inside reverb tank
            fdnDampState_[i] += (1.0f - dampCoeff) * (tap - fdnDampState_[i]);
            x[i] = fdnDampState_[i];
        }

        // Fast 8x8 normalized Walsh-Hadamard orthogonal mixing matrix (O(N log N), factor 1/sqrt(8) = 0.353553)
        float a0 = x[0] + x[1], a1 = x[0] - x[1];
        float a2 = x[2] + x[3], a3 = x[2] - x[3];
        float a4 = x[4] + x[5], a5 = x[4] - x[5];
        float a6 = x[6] + x[7], a7 = x[6] - x[7];

        float b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
        float b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;

        constexpr float kNorm8 = 0.35355339f;
        std::array<float, kFdnLines> mixed = {
            (b0 + b4) * kNorm8, (b1 + b5) * kNorm8, (b2 + b6) * kNorm8, (b3 + b7) * kNorm8,
            (b0 - b4) * kNorm8, (b1 - b5) * kNorm8, (b2 - b6) * kNorm8, (b3 - b7) * kNorm8
        };

        float wetL = 0.0f;
        float wetR = 0.0f;
        for (int i = 0; i < kFdnLines; ++i) {
            float inject = ((i & 1) == 0) ? inL : inR;
            fdnBufs_[i][fdnPos_[i]] = inject * 0.32f + mixed[i] * fbGain;
            fdnPos_[i] = (fdnPos_[i] + 1) % static_cast<int>(fdnBufs_[i].size());
            if ((i & 1) == 0) wetL += x[i];
            else              wetR += x[i];
        }

        left  += wetL * revMix * 0.36f;
        right += wetR * revMix * 0.36f;
    }

    // =========================================================================
    // 5. MASTER VOLUME & TRANSPARENT SOFT LIMITER
    // =========================================================================
    float vol = std::clamp(params.masterVolume, 0.0f, 1.5f);
    left  *= vol;
    right *= vol;

    // Gentle transparent limiter above 0.78 to preserve dynamics while preventing harsh digital clipping
    auto softLimit = [](float s) -> float {
        float ax = std::abs(s);
        if (ax <= 0.78f) return s;
        float excess = (ax - 0.78f) / 0.22f;
        float limited = 0.78f + 0.21f * std::tanh(excess);
        return (s < 0.0f) ? -limited : limited;
    };

    left  = softLimit(left);
    right = softLimit(right);
}

} // namespace dxxx
