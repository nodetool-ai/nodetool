#pragma once

#include "HammondConstants.h"
#include "LeslieSimulator.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace hammondx {

// Vintage Hammond A-100 / Accutronics 3-Spring Reverb Tank
// Features SR-invariant dispersive allpass chain and smoothed mix/decay parameters.
class SpringReverb {
public:
    SpringReverb();

    void prepare(double sampleRate);
    void reset();

    void setMix(float mix01);
    void setDecay(float decay01);

    StereoFrame processSample(StereoFrame input) noexcept;

private:
    // SR-invariant Schroeder allpass stage with sample-rate-scaled delay line
    struct DispersiveAllpass {
        static constexpr int kMaxDelay = 32;
        std::array<float, kMaxDelay> buf{};
        int delayLen = 1;
        int idx = 0;
        float coeff = 0.62f;

        void init(int samples, float c) {
            delayLen = std::clamp(samples, 1, kMaxDelay);
            coeff = c;
            reset();
        }

        void reset() {
            buf.fill(0.0f);
            idx = 0;
        }

        inline float process(float x) noexcept {
            const float delayed = buf[static_cast<size_t>(idx)];
            const float y = -coeff * x + delayed;
            float next = x + coeff * y;
            if (std::abs(next) < 1.0e-20f) next = 0.0f;
            buf[static_cast<size_t>(idx)] = next;
            if (++idx >= delayLen) idx = 0;
            return y;
        }
    };

    struct SpringLine {
        std::vector<float> buf;
        int writePos = 0;
        int length = 1024;
        float lpState = 0.0f;

        void init(int len) {
            length = std::max(32, len);
            buf.assign(static_cast<size_t>(length), 0.0f);
            writePos = 0;
            lpState = 0.0f;
        }

        void reset() {
            std::fill(buf.begin(), buf.end(), 0.0f);
            writePos = 0;
            lpState = 0.0f;
        }

        inline float read() const noexcept {
            return buf[static_cast<size_t>(writePos)];
        }

        inline void write(float v) noexcept {
            buf[static_cast<size_t>(writePos)] = v;
            if (++writePos >= length) writePos = 0;
        }
    };

    double sampleRate_ = 44100.0;
    float targetMix_ = 0.18f;
    float targetDecay_ = 0.45f;
    float smMix_ = 0.18f;
    float smDecay_ = 0.45f;
    float smoothCoeff_ = 0.002f;

    // Input conditioning (HP ~175 Hz, LP ~4.2 kHz)
    float hpX1_ = 0.0f, hpY1_ = 0.0f;
    float hpCoeff_ = 0.98f;
    float inLp_ = 0.0f;
    float inLpCoeff_ = 0.35f;

    // 6-stage SR-invariant dispersive allpass chain
    std::array<DispersiveAllpass, 6> dispersion_{};

    // 3 vintage springs
    std::array<SpringLine, 3> springs_{};
    float dampCoeff_ = 0.25f;
};

} // namespace hammondx
