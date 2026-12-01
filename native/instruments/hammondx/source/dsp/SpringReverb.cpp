#include "SpringReverb.h"
#include <algorithm>
#include <cmath>

namespace hammondx {

SpringReverb::SpringReverb() {
    prepare(44100.0);
}

void SpringReverb::prepare(double sampleRate) {
    sampleRate_ = std::max(8000.0, sampleRate);

    hpCoeff_ = std::exp(-static_cast<float>(kTwoPi * 175.0 / sampleRate_));
    inLpCoeff_ = 1.0f - std::exp(-static_cast<float>(kTwoPi * 4200.0 / sampleRate_));
    dampCoeff_ = 1.0f - std::exp(-static_cast<float>(kTwoPi * 3100.0 / sampleRate_));

    // Dispersive allpass coefficients tuned for vintage Accutronics spring chirp
    const std::array<float, 6> apCoeffs = { 0.68f, -0.64f, 0.71f, -0.59f, 0.66f, -0.62f };
    for (size_t i = 0; i < dispersion_.size(); ++i) {
        dispersion_[i].coeff = apCoeffs[i];
    }

    // 3 mutually prime spring lengths (~31.7 ms, ~39.3 ms, ~46.1 ms)
    springs_[0].init(static_cast<int>(0.0317 * sampleRate_));
    springs_[1].init(static_cast<int>(0.0393 * sampleRate_));
    springs_[2].init(static_cast<int>(0.0461 * sampleRate_));

    reset();
}

void SpringReverb::reset() {
    hpX1_ = hpY1_ = 0.0f;
    inLp_ = 0.0f;
    for (auto& ap : dispersion_) ap.reset();
    for (auto& s : springs_) s.reset();
}

void SpringReverb::setMix(float mix01) {
    mix_ = std::clamp(mix01, 0.0f, 1.0f);
}

void SpringReverb::setDecay(float decay01) {
    decay_ = std::clamp(decay01, 0.0f, 1.0f);
}

StereoFrame SpringReverb::processSample(StereoFrame input) noexcept {
    if (mix_ <= 0.0005f) {
        return input;
    }

    // Sum to mono drive coil -> HPF + LPF -> dispersive spring coil chain
    const float mono = 0.5f * (input.left + input.right);
    const float hp = mono - hpX1_ + hpCoeff_ * hpY1_;
    hpX1_ = mono;
    hpY1_ = hp;

    inLp_ += inLpCoeff_ * (hp - inLp_);

    float disp = inLp_;
    for (auto& ap : dispersion_) {
        disp = ap.process(disp);
    }

    // Read 3 cross-coupled springs
    const float r0 = springs_[0].read();
    const float r1 = springs_[1].read();
    const float r2 = springs_[2].read();

    // Feedback scaling: stays cleanly below unity (max ~0.82) for musical, stable tail
    const float fb = 0.42f + 0.41f * decay_;

    // Householder-like unitary 3x3 cross-coupling so the 3 springs bounce richly off each other!
    const float sum = (r0 + r1 + r2) * 0.6666667f;
    float f0 = (sum - r0) * fb + disp * 0.42f;
    float f1 = (sum - r1) * fb - disp * 0.38f;
    float f2 = (sum - r2) * fb + disp * 0.36f;

    // Damping inside each spring loop
    springs_[0].lpState += dampCoeff_ * (f0 - springs_[0].lpState);
    springs_[1].lpState += dampCoeff_ * (f1 - springs_[1].lpState);
    springs_[2].lpState += dampCoeff_ * (f2 - springs_[2].lpState);

    springs_[0].write(springs_[0].lpState);
    springs_[1].write(springs_[1].lpState);
    springs_[2].write(springs_[2].lpState);

    // Stereo pickup from opposite ends of the 3-spring tank
    const float wetL = (r0 * 0.52f + r1 * 0.34f - r2 * 0.28f);
    const float wetR = (-r0 * 0.28f + r1 * 0.38f + r2 * 0.52f);

    const float wetGain = mix_ * 0.72f;
    return {
        input.left + wetL * wetGain,
        input.right + wetR * wetGain
    };
}

} // namespace hammondx
