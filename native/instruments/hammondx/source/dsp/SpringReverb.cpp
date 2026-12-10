#include "SpringReverb.h"
#include <algorithm>
#include <cmath>

namespace hammondx {

namespace {
inline float flushDenormal(float x) noexcept {
    return (std::abs(x) < 1.0e-20f) ? 0.0f : x;
}
} // namespace

SpringReverb::SpringReverb() {
    prepare(44100.0);
}

void SpringReverb::prepare(double sampleRate) {
    sampleRate_ = std::max(8000.0, sampleRate);

    smoothCoeff_ = static_cast<float>(1.0 - std::exp(-1.0 / (sampleRate_ * 0.015)));
    hpCoeff_     = static_cast<float>(std::exp(-kTwoPi * 175.0 / sampleRate_));
    inLpCoeff_   = static_cast<float>(1.0 - std::exp(-kTwoPi * 4200.0 / sampleRate_));
    dampCoeff_   = static_cast<float>(1.0 - std::exp(-kTwoPi * 3100.0 / sampleRate_));

    // SR-invariant dispersive allpass stages (base delays in ms scaled cleanly across 44.1..192 kHz)
    static constexpr std::array<float, 6> kApCoeffs = { 0.68f, -0.64f, 0.71f, -0.59f, 0.66f, -0.62f };
    static constexpr std::array<double, 6> kApDelayMs = { 0.045, 0.068, 0.091, 0.054, 0.079, 0.104 };
    for (size_t i = 0; i < dispersion_.size(); ++i) {
        const int dSamp = std::max(1, static_cast<int>(std::lround(kApDelayMs[i] * 0.001 * sampleRate_)));
        dispersion_[i].init(dSamp, kApCoeffs[i]);
    }

    // 3 mutually prime spring lengths (~31.7 ms, ~39.3 ms, ~46.1 ms)
    springs_[0].init(static_cast<int>(std::lround(0.0317 * sampleRate_)));
    springs_[1].init(static_cast<int>(std::lround(0.0393 * sampleRate_)));
    springs_[2].init(static_cast<int>(std::lround(0.0461 * sampleRate_)));

    reset();
}

void SpringReverb::reset() {
    smMix_ = targetMix_;
    smDecay_ = targetDecay_;
    hpX1_ = hpY1_ = 0.0f;
    inLp_ = 0.0f;
    for (auto& ap : dispersion_) ap.reset();
    for (auto& s : springs_) s.reset();
}

void SpringReverb::setMix(float mix01) {
    targetMix_ = std::clamp(mix01, 0.0f, 1.0f);
}

void SpringReverb::setDecay(float decay01) {
    targetDecay_ = std::clamp(decay01, 0.0f, 1.0f);
}

StereoFrame SpringReverb::processSample(StereoFrame input) noexcept {
    smMix_   += smoothCoeff_ * (targetMix_ - smMix_);
    smDecay_ += smoothCoeff_ * (targetDecay_ - smDecay_);

    if (smMix_ <= 1.0e-5f && targetMix_ <= 1.0e-5f) {
        return input;
    }

    const float mono = 0.5f * (input.left + input.right);
    const float hp = flushDenormal(mono - hpX1_ + hpCoeff_ * hpY1_);
    hpX1_ = mono;
    hpY1_ = hp;

    inLp_ = flushDenormal(inLp_ + inLpCoeff_ * (hp - inLp_));

    float disp = inLp_;
    for (auto& ap : dispersion_) {
        disp = ap.process(disp);
    }

    const float r0 = springs_[0].read();
    const float r1 = springs_[1].read();
    const float r2 = springs_[2].read();

    const float fb = 0.42f + 0.41f * smDecay_;

    const float sum = (r0 + r1 + r2) * 0.6666667f;
    const float f0 = (sum - r0) * fb + disp * 0.42f;
    const float f1 = (sum - r1) * fb - disp * 0.38f;
    const float f2 = (sum - r2) * fb + disp * 0.36f;

    springs_[0].lpState = flushDenormal(springs_[0].lpState + dampCoeff_ * (f0 - springs_[0].lpState));
    springs_[1].lpState = flushDenormal(springs_[1].lpState + dampCoeff_ * (f1 - springs_[1].lpState));
    springs_[2].lpState = flushDenormal(springs_[2].lpState + dampCoeff_ * (f2 - springs_[2].lpState));

    springs_[0].write(springs_[0].lpState);
    springs_[1].write(springs_[1].lpState);
    springs_[2].write(springs_[2].lpState);

    const float wetL = (r0 * 0.52f + r1 * 0.34f - r2 * 0.28f);
    const float wetR = (-r0 * 0.28f + r1 * 0.38f + r2 * 0.52f);

    const float wetGain = smMix_ * 0.72f;
    return {
        input.left + wetL * wetGain,
        input.right + wetR * wetGain
    };
}

} // namespace hammondx
