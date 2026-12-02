#pragma once

#include "DspUtils.h"
#include <cmath>

namespace prophetx::dsp
{

// Authentic CEM3310 / SSM2050 Exponential Analog ADSR Envelope Generator
//
// Features:
//   - Classic analog RC charging overshoot (target = 1.22) during Attack for crisp punch
//   - True exponential decay and release curves
//   - Per-voice component tolerance scaling (from the VINTAGE knob)
class ProphetEnv
{
public:
    enum class Stage
    {
        Idle,
        Attack,
        Decay,
        Sustain,
        Release
    };

    void prepare(double sampleRate) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        reset();
    }

    void reset() noexcept
    {
        stage = Stage::Idle;
        level = 0.0f;
    }

    void noteOn(bool retriggerFromZero = false) noexcept
    {
        if (retriggerFromZero)
            level = 0.0f;
        stage = Stage::Attack;
    }

    void noteOff() noexcept
    {
        if (stage != Stage::Idle)
            stage = Stage::Release;
    }

    bool isActive() const noexcept { return stage != Stage::Idle; }
    Stage getStage() const noexcept { return stage; }
    float getLevel() const noexcept { return level; }

    // Normalized knob values [0, 1] + optional per-voice timing scale (Vintage spread)
    float process(float attackNorm,
                  float decayNorm,
                  float sustainNorm,
                  float releaseNorm,
                  float timeScale = 1.0f) noexcept
    {
        const float scale = clampf(timeScale, 0.5f, 1.8f);
        const float sust = clampf(sustainNorm, 0.0f, 1.0f);

        switch (stage)
        {
            case Stage::Idle:
                level = 0.0f;
                return 0.0f;

            case Stage::Attack:
            {
                // 0.6 ms .. 8.0 s exponential mapping
                const float attackSec = normToTime(attackNorm, 0.0006f, 8.0f) * scale;
                // Overshoot target 1.22 -> time constant tau = attackSec / ln(1.22 / 0.22) ~= attackSec / 1.713
                const float coeff = timeToCoeff(attackSec / 1.713f);
                level += coeff * (1.22f - level);
                if (level >= 1.0f)
                {
                    level = 1.0f;
                    stage = Stage::Decay;
                }
                return level;
            }

            case Stage::Decay:
            {
                // 2.5 ms .. 12.0 s exponential mapping
                const float decaySec = normToTime(decayNorm, 0.0025f, 12.0f) * scale;
                const float coeff = timeToCoeff(decaySec / 4.6f); // ~99% decay over decaySec
                level += coeff * (sust - level);
                if (std::abs(level - sust) < 1.0e-4f)
                {
                    level = sust;
                    stage = Stage::Sustain;
                }
                return level;
            }

            case Stage::Sustain:
            {
                // Smoothly track live sustain knob edits
                const float coeff = timeToCoeff(0.015f);
                level += coeff * (sust - level);
                return level;
            }

            case Stage::Release:
            {
                const float releaseSec = normToTime(releaseNorm, 0.0025f, 14.0f) * scale;
                const float coeff = timeToCoeff(releaseSec / 4.6f);
                level += coeff * (0.0f - level);
                if (level < 1.0e-4f)
                {
                    level = 0.0f;
                    stage = Stage::Idle;
                }
                return level;
            }
        }
        return 0.0f;
    }

private:
    static float normToTime(float norm, float minSec, float maxSec) noexcept
    {
        const float n = clampf(norm, 0.0f, 1.0f);
        // Slightly curved musical taper so fine control exists in fast/medium times
        return minSec * std::pow(maxSec / minSec, n);
    }

    float timeToCoeff(float tauSec) const noexcept
    {
        const double denom = std::max(1.0e-5, static_cast<double>(tauSec) * sr);
        return static_cast<float>(1.0 - std::exp(-1.0 / denom));
    }

    double sr = 48000.0;
    Stage stage = Stage::Idle;
    float level = 0.0f;
};

} // namespace prophetx::dsp
