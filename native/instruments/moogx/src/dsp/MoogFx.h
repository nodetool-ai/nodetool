#pragma once

#include "MoogMath.h"

#include <array>
#include <cmath>
#include <vector>

namespace moogx::dsp {

// Subtle Warm Analog Stereo Tape Delay (Companion Studio FX)
// Uses power-of-two unsigned bitmask ring buffer, 4-point Cubic Hermite interpolation,
// and smoothed delay time for click-free analog tape modulation.
class WarmTapeDelay
{
public:
    void prepare(double sampleRate) noexcept
    {
        sampleRate_ = std::max(1.0, sampleRate);
        const size_t minSamples = static_cast<size_t>(std::ceil(sampleRate_ * 1.5)) + 16;
        size_t pow2 = 64;
        while (pow2 < minSamples)
            pow2 <<= 1;
        bufL_.assign(pow2, 0.0f);
        bufR_.assign(pow2, 0.0f);
        mask_ = pow2 - 1;
        writeIdx_ = 0;

        lpCoeff_ = 1.0f - std::exp(static_cast<float>(-kTwoPi * 3600.0 / sampleRate_));
        hpCoeff_ = 1.0f - std::exp(static_cast<float>(-kTwoPi * 110.0 / sampleRate_));
        timeSmoother_.prepare(sampleRate_, 0.035);
        timeSmoother_.reset(0.35);
        reset();
    }

    void reset(double initialTimeSec = 0.35) noexcept
    {
        std::fill(bufL_.begin(), bufL_.end(), 0.0f);
        std::fill(bufR_.begin(), bufR_.end(), 0.0f);
        writeIdx_ = 0;
        lpL_ = lpR_ = hpL_ = hpR_ = 0.0f;
        lfoPhase_ = 0.0;
        timeSmoother_.reset(clampd(initialTimeSec, 0.01, 1.4));
    }

    inline void process(float& left, float& right, float mix, float timeSec, float feedback) noexcept
    {
        if (mix <= 1.0e-5f || bufL_.empty())
            return;

        const double smoothTime = timeSmoother_.process(clampd(static_cast<double>(timeSec), 0.01, 1.4));

        // Gentle analog tape wow/flutter (~0.55 Hz, +/- 0.35 ms)
        lfoPhase_ += 0.55 / sampleRate_;
        if (lfoPhase_ >= 1.0) lfoPhase_ -= 1.0;
        const double modSamples = std::sin(kTwoPi * lfoPhase_) * 0.00035 * sampleRate_;

        // Slight stereo ping-pong offset (L = 1.0x, R = 0.745x) for wide analog space
        const double maxDelay = static_cast<double>(mask_ - 4);
        const double delaySamplesL = clampd(smoothTime * sampleRate_ + modSamples, 4.0, maxDelay);
        const double delaySamplesR = clampd(smoothTime * 0.745 * sampleRate_ - modSamples, 4.0, maxDelay);

        const float tapL = readHermite(bufL_, delaySamplesL);
        const float tapR = readHermite(bufR_, delaySamplesR);

        // Warm tape coloration (LP + HP + soft saturation) in feedback path
        lpL_ = flushDenormal(lpL_ + lpCoeff_ * (tapL - lpL_));
        lpR_ = flushDenormal(lpR_ + lpCoeff_ * (tapR - lpR_));
        hpL_ = flushDenormal(hpL_ + hpCoeff_ * (lpL_ - hpL_));
        hpR_ = flushDenormal(hpR_ + hpCoeff_ * (lpR_ - hpR_));

        const float fbL = fastTanh((lpL_ - hpL_) * 1.15f);
        const float fbR = fastTanh((lpR_ - hpR_) * 1.15f);

        const float fb = clampf(feedback, 0.0f, 0.78f);
        // Cross-feed slightly for organic stereo tape bloom
        bufL_[writeIdx_] = flushDenormal(left  + (fbL * 0.72f + fbR * 0.28f) * fb);
        bufR_[writeIdx_] = flushDenormal(right + (fbR * 0.72f + fbL * 0.28f) * fb);

        writeIdx_ = (writeIdx_ + 1) & mask_;

        const float wet = clampf(mix, 0.0f, 1.0f);
        left  = left  + tapL * wet * 0.65f;
        right = right + tapR * wet * 0.65f;
    }

private:
    inline float readHermite(const std::vector<float>& buf, double delaySamples) const noexcept
    {
        const double readPos = static_cast<double>(writeIdx_) - delaySamples;
        const auto idxInt = static_cast<int64_t>(std::floor(readPos));
        const double frac = readPos - static_cast<double>(idxInt);

        const size_t i0 = static_cast<size_t>(idxInt - 1) & mask_;
        const size_t i1 = static_cast<size_t>(idxInt) & mask_;
        const size_t i2 = static_cast<size_t>(idxInt + 1) & mask_;
        const size_t i3 = static_cast<size_t>(idxInt + 2) & mask_;

        const double y0 = static_cast<double>(buf[i0]);
        const double y1 = static_cast<double>(buf[i1]);
        const double y2 = static_cast<double>(buf[i2]);
        const double y3 = static_cast<double>(buf[i3]);

        const double c0 = y1;
        const double c1 = 0.5 * (y2 - y0);
        const double c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
        const double c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);

        return static_cast<float>(((c3 * frac + c2) * frac + c1) * frac + c0);
    }

    double sampleRate_ = 48000.0;
    std::vector<float> bufL_, bufR_;
    size_t mask_ = 0;
    size_t writeIdx_ = 0;
    float lpCoeff_ = 0.3f, hpCoeff_ = 0.01f;
    float lpL_ = 0.0f, lpR_ = 0.0f, hpL_ = 0.0f, hpR_ = 0.0f;
    double lfoPhase_ = 0.0;
    OnePoleSmoother timeSmoother_;
};

// Lush Studio Plate Reverb (4-channel Hadamard FDN + input allpass diffusers)
class StudioPlateReverb
{
public:
    void prepare(double sampleRate) noexcept
    {
        sampleRate_ = std::max(1.0, sampleRate);
        const double scale = sampleRate_ / 48000.0;

        // Prime-spaced delay lengths for smooth, non-metallic plate tail
        const int fdnLens[4] = {
            std::max(64, static_cast<int>(1487 * scale)),
            std::max(64, static_cast<int>(1933 * scale)),
            std::max(64, static_cast<int>(2389 * scale)),
            std::max(64, static_cast<int>(2903 * scale))
        };
        const int apLens[2] = {
            std::max(32, static_cast<int>(227 * scale)),
            std::max(32, static_cast<int>(359 * scale))
        };

        for (size_t i = 0; i < 4; ++i)
        {
            fdnBuf_[i].assign(static_cast<size_t>(fdnLens[i]), 0.0f);
            fdnIdx_[i] = 0;
            dampState_[i] = 0.0f;
        }
        for (size_t i = 0; i < 2; ++i)
        {
            apBuf_[i].assign(static_cast<size_t>(apLens[i]), 0.0f);
            apIdx_[i] = 0;
        }

        dampCoeff_ = 1.0f - std::exp(static_cast<float>(-kTwoPi * 4800.0 / sampleRate_));
        reset();
    }

    void reset() noexcept
    {
        for (size_t i = 0; i < 4; ++i)
        {
            std::fill(fdnBuf_[i].begin(), fdnBuf_[i].end(), 0.0f);
            fdnIdx_[i] = 0;
            dampState_[i] = 0.0f;
        }
        for (size_t i = 0; i < 2; ++i)
        {
            std::fill(apBuf_[i].begin(), apBuf_[i].end(), 0.0f);
            apIdx_[i] = 0;
        }
    }

    inline void process(float& left, float& right, float mix, float decay = 0.72f) noexcept
    {
        if (mix <= 0.0005f || fdnBuf_[0].empty())
            return;

        // Input mono sum diffused through 2 cascaded Schroeder allpasses
        float in = (left + right) * 0.5f;
        for (size_t a = 0; a < 2; ++a)
        {
            auto& buf = apBuf_[a];
            const int idx = apIdx_[a];
            const float delayed = buf[static_cast<size_t>(idx)];
            constexpr float g = 0.52f;
            const float v = in + g * delayed;
            buf[static_cast<size_t>(idx)] = flushDenormal(v);
            in = delayed - g * v;
            apIdx_[a] = (idx + 1) % static_cast<int>(buf.size());
        }

        // Read 4 FDN delay lines + apply HF plate damping
        float x[4];
        for (size_t i = 0; i < 4; ++i)
        {
            const float raw = fdnBuf_[i][static_cast<size_t>(fdnIdx_[i])];
            dampState_[i] += dampCoeff_ * (raw - dampState_[i]);
            dampState_[i] = flushDenormal(dampState_[i]);
            x[i] = dampState_[i];
        }

        // Orthogonal 4x4 Hadamard mixing matrix (normalized by 0.5)
        const float fb = clampf(decay, 0.25f, 0.88f) * 0.5f;
        const float m0 = ( x[0] + x[1] + x[2] + x[3]) * fb;
        const float m1 = ( x[0] - x[1] + x[2] - x[3]) * fb;
        const float m2 = ( x[0] + x[1] - x[2] - x[3]) * fb;
        const float m3 = ( x[0] - x[1] - x[2] + x[3]) * fb;

        const float inject[4] = { in * 0.55f, -in * 0.55f, in * 0.55f, -in * 0.55f };
        const float mixed[4] = { m0, m1, m2, m3 };

        for (size_t i = 0; i < 4; ++i)
        {
            fdnBuf_[i][static_cast<size_t>(fdnIdx_[i])] = flushDenormal(mixed[i] + inject[i]);
            fdnIdx_[i] = (fdnIdx_[i] + 1) % static_cast<int>(fdnBuf_[i].size());
        }

        const float wetL = (x[0] + x[2]) * 0.65f;
        const float wetR = (x[1] + x[3]) * 0.65f;

        const float w = clampf(mix, 0.0f, 1.0f);
        left  = left  + wetL * w * 0.65f;
        right = right + wetR * w * 0.65f;
    }

private:
    double sampleRate_ = 48000.0;
    std::array<std::vector<float>, 4> fdnBuf_;
    std::array<int, 4> fdnIdx_ { 0, 0, 0, 0 };
    std::array<float, 4> dampState_ { 0.0f, 0.0f, 0.0f, 0.0f };
    std::array<std::vector<float>, 2> apBuf_;
    std::array<int, 2> apIdx_ { 0, 0 };
    float dampCoeff_ = 0.4f;
};

} // namespace moogx::dsp
