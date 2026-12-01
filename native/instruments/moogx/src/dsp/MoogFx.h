#pragma once

#include "MoogMath.h"

#include <array>
#include <cmath>
#include <vector>

namespace moogx::dsp {

// Subtle Warm Analog Stereo Tape Delay (Companion Studio FX)
class WarmTapeDelay
{
public:
    void prepare(double sampleRate) noexcept
    {
        sampleRate_ = std::max(1.0, sampleRate);
        const int maxSamples = static_cast<int>(sampleRate_ * 1.5) + 16;
        bufL_.assign(static_cast<size_t>(maxSamples), 0.0f);
        bufR_.assign(static_cast<size_t>(maxSamples), 0.0f);
        writeIdx_ = 0;

        lpCoeff_ = 1.0f - std::exp(static_cast<float>(-kTwoPi * 3600.0 / sampleRate_));
        hpCoeff_ = 1.0f - std::exp(static_cast<float>(-kTwoPi * 110.0 / sampleRate_));
        reset();
    }

    void reset() noexcept
    {
        std::fill(bufL_.begin(), bufL_.end(), 0.0f);
        std::fill(bufR_.begin(), bufR_.end(), 0.0f);
        lpL_ = lpR_ = hpL_ = hpR_ = 0.0f;
        lfoPhase_ = 0.0;
    }

    inline void process(float& left, float& right, float mix, float timeSec, float feedback) noexcept
    {
        if (mix <= 0.0005f || bufL_.empty())
            return;

        const int bufSize = static_cast<int>(bufL_.size());
        // Gentle analog tape wow/flutter (~0.55 Hz, +/- 0.4 ms)
        lfoPhase_ += 0.55 / sampleRate_;
        if (lfoPhase_ >= 1.0) lfoPhase_ -= 1.0;
        const float modSamples = static_cast<float>(std::sin(kTwoPi * lfoPhase_) * 0.00035 * sampleRate_);

        // Slight stereo ping-pong offset (L = 1.0x, R = 0.75x) for wide analog space
        const float delaySamplesL = clampf(timeSec * static_cast<float>(sampleRate_) + modSamples, 32.0f, static_cast<float>(bufSize - 4));
        const float delaySamplesR = clampf(timeSec * 0.745f * static_cast<float>(sampleRate_) - modSamples, 32.0f, static_cast<float>(bufSize - 4));

        const float tapL = readFrac(bufL_, delaySamplesL);
        const float tapR = readFrac(bufR_, delaySamplesR);

        // Warm tape coloration (LP + HP + soft saturation) in feedback path
        lpL_ += lpCoeff_ * (tapL - lpL_);
        lpR_ += lpCoeff_ * (tapR - lpR_);
        hpL_ += hpCoeff_ * (lpL_ - hpL_);
        hpR_ += hpCoeff_ * (lpR_ - hpR_);

        const float fbL = fastTanh((lpL_ - hpL_) * 1.15f);
        const float fbR = fastTanh((lpR_ - hpR_) * 1.15f);

        const float fb = clampf(feedback, 0.0f, 0.78f);
        // Cross-feed slightly for organic stereo tape bloom
        bufL_[static_cast<size_t>(writeIdx_)] = flushDenormal(left  + (fbL * 0.72f + fbR * 0.28f) * fb);
        bufR_[static_cast<size_t>(writeIdx_)] = flushDenormal(right + (fbR * 0.72f + fbL * 0.28f) * fb);

        writeIdx_ = (writeIdx_ + 1) % bufSize;

        const float wet = clampf(mix, 0.0f, 1.0f);
        left  = left  + tapL * wet * 0.65f;
        right = right + tapR * wet * 0.65f;
    }

private:
    inline float readFrac(const std::vector<float>& buf, float delaySamples) const noexcept
    {
        const int sz = static_cast<int>(buf.size());
        float pos = static_cast<float>(writeIdx_) - delaySamples;
        while (pos < 0.0f) pos += static_cast<float>(sz);
        const int i0 = static_cast<int>(pos) % sz;
        const int i1 = (i0 + 1) % sz;
        const float frac = pos - std::floor(pos);
        return buf[static_cast<size_t>(i0)] * (1.0f - frac) + buf[static_cast<size_t>(i1)] * frac;
    }

    double sampleRate_ = 48000.0;
    std::vector<float> bufL_, bufR_;
    int writeIdx_ = 0;
    float lpCoeff_ = 0.3f, hpCoeff_ = 0.01f;
    float lpL_ = 0.0f, lpR_ = 0.0f, hpL_ = 0.0f, hpR_ = 0.0f;
    double lfoPhase_ = 0.0;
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
