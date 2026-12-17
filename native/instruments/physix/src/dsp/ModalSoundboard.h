#pragma once

#include "DspSafety.h"
#include "PianoParameters.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace physix
{

// Realistic Concert Grand Piano Soundboard & Rim/Lid Enclosure
// Combines:
//  1. 24 Low/Mid Spruce Plate Eigenmodes (TPT-SVF, warm wooden Q = 6..18)
//  2. 8-Channel Hadamard Feedback Delay Network (FDN) modeling dense high-frequency
//     spruce board modes, wooden rim reflections, and open-lid stereo air radiation
//  3. Woody hammer-shank / keybed mechanical thump resonator for authentic piano attack
class ModalSoundboard
{
public:
    static constexpr int kNumModes   = 24;
    static constexpr int kFdnOrder   = 8;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        dcPole_ = physix_rt::dcPoleFromCutoff(30.6, fs_);
        initModes();
        initFdn();
        updateDecay(decayScale_); // keep the decay the synth set, so a re-prepare does not drop it
        reset();
    }

    void reset()
    {
        for (auto& m : modes_)
        {
            m.s1 = 0.0;
            m.s2 = 0.0;
        }
        for (int i = 0; i < kFdnOrder; ++i)
        {
            std::fill(fdnBuf_[static_cast<size_t>(i)].begin(), fdnBuf_[static_cast<size_t>(i)].end(), 0.0);
            fdnWrite_[static_cast<size_t>(i)] = 0;
            fdnLp_[static_cast<size_t>(i)]    = 0.0;
        }
        thumpS1_ = 0.0;
        thumpS2_ = 0.0;
        thumpPhase_ = 0;
        thumpLen_   = 0;
        thumpAmp_   = 0.0;
        dcX_     = 0.0;
        dcY_     = 0.0;
        warmLpL_ = 0.0;
        warmLpR_ = 0.0;
    }

    void updateDecay(double decayScale)
    {
        decayScale_ = std::clamp(decayScale, 0.25, 2.5);
        for (int i = 0; i < kNumModes; ++i)
        {
            auto& m = modes_[static_cast<size_t>(i)];
            if (m.freq >= 0.42 * fs_)
            {
                m.active = false;
                continue;
            }
            m.active = true;
            const double g = std::tan(kPi * m.freq / fs_);
            // Realistic spruce wood Q (not ringing metal!)
            const double q = std::clamp(m.baseQ * decayScale_, 3.5, 32.0);
            const double r = 1.0 / q;
            m.a1 = 1.0 / (1.0 + g * (g + r));
            m.a2 = g * m.a1;
            m.a3 = g * m.a2;
        }

        // FDN feedback gain for natural wooden cabinet + open-lid bloom (~0.25s..0.95s RT60)
        const double targetRt60 = 0.32 * decayScale_;
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            const double delaySec = static_cast<double>(fdnDelays_[i]) / fs_;
            fdnGain_[i] = std::clamp(std::pow(10.0, -3.0 * delaySec / std::max(0.08, targetRt60)), 0.15, 0.91);
        }

        // Low woody keybed/soundboard thump resonator (~125 Hz, Q = 1.8 — warm wool/wood, no metallic tick!)
        const double gt = std::tan(kPi * 125.0 / fs_);
        const double rt = 1.0 / 1.8;
        thumpA1_ = 1.0 / (1.0 + gt * (gt + rt));
        thumpA2_ = gt * thumpA1_;
        thumpA3_ = gt * thumpA2_;

        // Open-lid concert grand brilliance (~14.5 kHz)
        warmAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(14500.0, 0.45 * fs_) / fs_);
    }

    // Trigger smooth 6 ms raised-cosine woody hammer/keybed thump (no single-sample Dirac click!)
    void triggerHammerThump(double velocity01, int midiNote) noexcept
    {
        const double v = std::clamp(velocity01, 0.0, 1.0);
        const double keyNorm = std::clamp((static_cast<double>(midiNote) - 21.0) / 87.0, 0.0, 1.0);
        thumpAmp_   = 0.028 * (v * v) * (1.2 - 0.65 * keyNorm);
        thumpLen_   = std::max(16, static_cast<int>((0.008 - 0.0045 * keyNorm) * fs_));
        thumpPhase_ = 0;
    }

    // Process mono bridge force into rich stereo spruce soundboard + lid enclosure radiation
    void process(double bridgeForce, double& outL, double& outR) noexcept
    {
        // High-pass DC blocker (SR-invariant ~30.6 Hz)
        const double hp = physix_rt::flushDenormal(bridgeForce - dcX_ + dcPole_ * dcY_);
        dcX_ = bridgeForce;
        dcY_ = hp;

        // 1. Smooth raised-cosine woody keybed thump (~125 Hz, 3.5..8 ms felt-compression swell)
        double thumpIn = 0.0;
        if (thumpPhase_ < thumpLen_)
        {
            const double t = static_cast<double>(thumpPhase_) / static_cast<double>(thumpLen_);
            thumpIn = thumpAmp_ * 0.5 * (1.0 - std::cos(kTwoPi * t));
            ++thumpPhase_;
        }
        const double tv3 = thumpIn - thumpS2_;
        const double tv1 = thumpA1_ * thumpS1_ + thumpA2_ * tv3;
        const double tv2 = thumpS2_ + thumpA2_ * thumpS1_ + thumpA3_ * tv3;
        thumpS1_ = physix_rt::flushDenormal(2.0 * tv1 - thumpS1_);
        thumpS2_ = physix_rt::flushDenormal(2.0 * tv2 - thumpS2_);

        // 2. Low/Mid spruce plate eigenmodes (warm body resonance 68 Hz - 1.4 kHz)
        double modalL = 0.0;
        double modalR = 0.0;
        for (int i = 0; i < kNumModes; ++i)
        {
            auto& m = modes_[static_cast<size_t>(i)];
            if (!m.active)
                continue;

            const double v3 = hp - m.s2;
            const double v1 = m.a1 * m.s1 + m.a2 * v3;
            const double v2 = m.s2 + m.a2 * m.s1 + m.a3 * v3;

            m.s1 = physix_rt::flushDenormal(2.0 * v1 - m.s1);
            m.s2 = physix_rt::flushDenormal(2.0 * v2 - m.s2);

            const double rad = v1 * m.gain;
            modalL += rad * m.panL;
            modalR += rad * m.panR;
        }

        // 3. 8-Channel Hadamard FDN (dense spruce modes + wooden rim/lid reflections)
        std::array<double, kFdnOrder> x{};
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            const int delay = fdnDelays_[i];
            const int size  = static_cast<int>(fdnBuf_[i].size());
            int readIdx = fdnWrite_[i] - delay;
            if (readIdx < 0) readIdx += size;
            const double d = fdnBuf_[i][static_cast<size_t>(readIdx)];

            // Frequency-dependent wood absorption (SR-invariant 1-pole lowpass in feedback path)
            fdnLp_[i] = physix_rt::flushDenormal((1.0 - fdnLpCoeff_[i]) * d + fdnLpCoeff_[i] * fdnLp_[i]);
            x[i] = fdnLp_[i] * fdnGain_[i];
        }

        // Orthogonal 8x8 Walsh-Hadamard mixing matrix (1/sqrt(8) = 0.35355339)
        auto butterfly = [](double& a, double& b) noexcept
        {
            const double s = a + b;
            const double d = a - b;
            a = s;
            b = d;
        };
        for (size_t i = 0; i < 8; i += 2) butterfly(x[i], x[i + 1]);
        for (size_t i = 0; i < 8; i += 4) { butterfly(x[i], x[i + 2]); butterfly(x[i + 1], x[i + 3]); }
        for (size_t i = 0; i < 4; ++i)    butterfly(x[i], x[i + 4]);

        constexpr double kNorm = 0.35355339059327376; // 1 / sqrt(8)
        const double fdnIn = (hp + tv1 * 0.65) * 0.38;

        double fdnL = 0.0;
        double fdnR = 0.0;
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            const double mixed = x[i] * kNorm;
            const double sign  = (i & 1) ? -1.0 : 1.0;
            fdnBuf_[i][static_cast<size_t>(fdnWrite_[i])] = mixed + fdnIn * sign;
            if (++fdnWrite_[i] >= static_cast<int>(fdnBuf_[i].size()))
                fdnWrite_[i] = 0;

            if (i < 4) fdnL += mixed * sign;
            else       fdnR += mixed * sign;
        }

        // Combine spruce plate body modes + FDN lid/rim enclosure + smooth woody thump
        const double rawL = modalL * 0.14 + fdnL * 0.30 + tv1 * 0.20;
        const double rawR = modalR * 0.14 + fdnR * 0.30 + tv1 * 0.20;

        warmLpL_ = physix_rt::flushDenormal(warmLpL_ + warmAlpha_ * (rawL - warmLpL_));
        warmLpR_ = physix_rt::flushDenormal(warmLpR_ + warmAlpha_ * (rawR - warmLpR_));

        outL = warmLpL_;
        outR = warmLpR_;
    }

private:
    struct BoardMode
    {
        double freq   = 100.0;
        double baseQ  = 12.0;
        double gain   = 0.1;
        double panL   = 0.707;
        double panR   = 0.707;
        double a1     = 0.0;
        double a2     = 0.0;
        double a3     = 0.0;
        double s1     = 0.0;
        double s2     = 0.0;
        bool   active = true;
    };

    void initModes()
    {
        // Warm low-to-mid spruce grand piano soundboard resonances (Hz)
        static constexpr std::array<double, kNumModes> kFreqs = {
            64.0,  86.0,  108.0, 134.0, 162.0, 194.0, 228.0, 265.0,
            306.0, 352.0, 405.0, 464.0, 528.0, 602.0, 684.0, 775.0,
            880.0, 995.0, 1125.0, 1270.0, 1440.0, 1630.0, 1850.0, 2120.0
        };

        for (int i = 0; i < kNumModes; ++i)
        {
            auto& m = modes_[static_cast<size_t>(i)];
            m.freq = kFreqs[static_cast<size_t>(i)];

            const double t = static_cast<double>(i) / static_cast<double>(kNumModes - 1);
            // Warm wooden Q: broad enough to blend seamlessly without metallic ringing
            m.baseQ = 14.0 * std::pow(0.45, t) + 4.5;
            m.gain  = (1.1 - 0.55 * t) * 0.24;

            const double pan = 0.5 + 0.34 * std::sin(static_cast<double>(i) * 1.9);
            m.panL = std::cos(pan * 0.5 * kPi);
            m.panR = std::sin(pan * 0.5 * kPi);
        }
    }

    void initFdn()
    {
        // Mutually prime-like short acoustic reflection delays in ms (spruce plate + rim + open lid)
        static constexpr std::array<double, kFdnOrder> kDelayMs = {
            2.31, 3.47, 5.13, 7.19, 9.67, 12.83, 16.57, 21.11
        };
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            const int samples = std::max(16, static_cast<int>(std::round(kDelayMs[i] * 0.001 * fs_)));
            fdnDelays_[i] = samples;
            fdnBuf_[i].assign(static_cast<size_t>(samples + 8), 0.0);
            fdnWrite_[i]   = 0;
            fdnLp_[i]      = 0.0;
            // Open-lid reflection absorption (SR-invariant cutoff calibrated to 48 kHz)
            fdnLpCoeff_[i] = physix_rt::fdnLpFromRef48k(0.16 + 0.032 * static_cast<double>(i), fs_);
        }
    }

    double fs_         = 48000.0;
    double decayScale_ = 1.0;
    double dcPole_     = 0.996;
    double dcX_        = 0.0;
    double dcY_        = 0.0;

    // Smooth raised-cosine woody hammer thump SVF
    double thumpAmp_   = 0.0;
    int    thumpPhase_ = 0;
    int    thumpLen_   = 0;
    double thumpA1_ = 0.0, thumpA2_ = 0.0, thumpA3_ = 0.0;
    double thumpS1_ = 0.0, thumpS2_ = 0.0;

    // Output warmth filter
    double warmAlpha_ = 0.5;
    double warmLpL_   = 0.0;
    double warmLpR_   = 0.0;

    std::array<BoardMode, kNumModes>         modes_{};
    std::array<std::vector<double>, kFdnOrder> fdnBuf_{};
    std::array<int, kFdnOrder>               fdnDelays_{};
    std::array<int, kFdnOrder>               fdnWrite_{};
    std::array<double, kFdnOrder>            fdnGain_{};
    std::array<double, kFdnOrder>            fdnLp_{};
    std::array<double, kFdnOrder>            fdnLpCoeff_{};
};

} // namespace physix
