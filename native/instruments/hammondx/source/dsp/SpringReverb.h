#pragma once

#include "HammondConstants.h"
#include "LeslieSimulator.h"
#include <array>
#include <vector>

namespace hammondx {

// Vintage Hammond A-100 / Accutronics 3-Spring Reverb Tank
// Uses a dispersive allpass chain (creating authentic spring chirp/dispersion)
// feeding 3 cross-coupled damped stereo spring delay lines.
class SpringReverb {
public:
    SpringReverb();

    void prepare(double sampleRate);
    void reset();

    void setMix(float mix01);
    void setDecay(float decay01);

    StereoFrame processSample(StereoFrame input) noexcept;

private:
    struct Allpass1 {
        float z1 = 0.0f;
        float coeff = 0.62f;

        void reset() { z1 = 0.0f; }

        inline float process(float x) noexcept {
            const float y = -coeff * x + z1;
            z1 = x + coeff * y;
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
    float mix_ = 0.18f;
    float decay_ = 0.45f;

    // Input conditioning (HP ~170 Hz to keep bass pedals tight, LP ~4.2 kHz vintage tank ceiling)
    float hpX1_ = 0.0f, hpY1_ = 0.0f;
    float hpCoeff_ = 0.98f;
    float inLp_ = 0.0f;
    float inLpCoeff_ = 0.35f;

    // 6-stage dispersive allpass chain (authentic spring coil dispersion)
    std::array<Allpass1, 6> dispersion_{};

    // 3 vintage springs + subtle diffuser taps
    std::array<SpringLine, 3> springs_{};
    float dampCoeff_ = 0.25f;
};

} // namespace hammondx
