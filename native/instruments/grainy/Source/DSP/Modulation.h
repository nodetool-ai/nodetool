#pragma once
#include <cmath>
#include <cstdint>
#include <algorithm>

namespace strata::dsp
{
    enum class LfoShape : int
    {
        Sine = 0,
        Triangle = 1,
        Drift = 2,      // Smooth organic cubic-interpolated Perlin-like drift
        SampleHold = 3
    };

    enum class LfoTarget : int
    {
        Position = 0,
        Filter = 1,
        Size = 2,
        Spray = 3,
        Pitch = 4
    };

    /** Organic modulator LFO supporting smooth Perlin-style drift for evolving pads. */
    class DriftLfo
    {
    public:
        void prepare(double sr, uint32_t seed = 1337u) noexcept
        {
            sampleRate = std::max(8000.0, sr);
            rngState = seed;
            phase = 0.0f;
            prevVal = nextRandom();
            nextVal = nextRandom();
            shVal = nextVal;
        }

        float advanceBlock(int numSamples, float rateHz, LfoShape shape) noexcept
        {
            const float inc = std::clamp(rateHz, 0.005f, 20.0f)
                            * static_cast<float>(numSamples) / static_cast<float>(sampleRate);
            phase += inc;
            while (phase >= 1.0f)
            {
                phase -= 1.0f;
                prevVal = nextVal;
                nextVal = nextRandom();
                shVal = nextVal;
            }

            switch (shape)
            {
                case LfoShape::Sine:
                    return std::sin(phase * 6.28318530717958647692f);

                case LfoShape::Triangle:
                    return 4.0f * std::abs(phase - 0.5f) - 1.0f;

                case LfoShape::Drift:
                {
                    // Smoothstep Hermite interpolation between random waypoints
                    const float s = phase * phase * (3.0f - 2.0f * phase);
                    return prevVal + (nextVal - prevVal) * s;
                }

                case LfoShape::SampleHold:
                    return shVal;
            }
            return 0.0f;
        }

    private:
        float nextRandom() noexcept
        {
            rngState = rngState * 1664525u + 1013904223u;
            const float u = static_cast<float>((rngState >> 8) & 0x00FFFFFFu) / 16777216.0f;
            return u * 2.0f - 1.0f;
        }

        double sampleRate = 48000.0;
        uint32_t rngState = 1337u;
        float phase = 0.0f;
        float prevVal = 0.0f;
        float nextVal = 0.0f;
        float shVal = 0.0f;
    };

    /** Smooth curved ADSR envelope engineered for slow cinematic swells & long releases. */
    class CinematicEnvelope
    {
    public:
        enum class Stage { Idle, Attack, Decay, Sustain, Release };

        void prepare(double sr) noexcept
        {
            sampleRate = std::max(8000.0, sr);
            reset();
        }

        void reset() noexcept
        {
            stage = Stage::Idle;
            value = 0.0f;
        }

        void setParameters(float attackSec, float decaySec, float sustainLevel, float releaseSec) noexcept
        {
            const float sr = static_cast<float>(sampleRate);
            attackRate  = 1.0f / std::max(1.0f, std::clamp(attackSec,  0.003f, 10.0f) * sr);
            decayCoeff  = std::exp(-4.5f / std::max(1.0f, std::clamp(decaySec,   0.01f,  12.0f) * sr));
            sustain     = std::clamp(sustainLevel, 0.0f, 1.0f);
            releaseCoeff = std::exp(-5.0f / std::max(1.0f, std::clamp(releaseSec, 0.02f,  15.0f) * sr));
        }

        void noteOn() noexcept
        {
            stage = Stage::Attack;
            attackPhase = std::clamp(value, 0.0f, 0.99f);
        }

        void noteOff() noexcept
        {
            if (stage != Stage::Idle)
                stage = Stage::Release;
        }

        bool isActive() const noexcept { return stage != Stage::Idle; }
        float getValue() const noexcept { return value; }

        inline float processSample() noexcept
        {
            switch (stage)
            {
                case Stage::Idle:
                    value = 0.0f;
                    break;

                case Stage::Attack:
                    attackPhase += attackRate;
                    if (attackPhase >= 1.0f)
                    {
                        attackPhase = 1.0f;
                        value = 1.0f;
                        stage = Stage::Decay;
                    }
                    else
                    {
                        // Gentle S-curve attack for silky cinematic swells
                        value = attackPhase * attackPhase * (3.0f - 2.0f * attackPhase);
                    }
                    break;

                case Stage::Decay:
                    value = sustain + (value - sustain) * decayCoeff;
                    if (std::abs(value - sustain) < 0.0005f)
                    {
                        value = sustain;
                        stage = Stage::Sustain;
                    }
                    break;

                case Stage::Sustain:
                    value += (sustain - value) * 0.002f;
                    break;

                case Stage::Release:
                    value *= releaseCoeff;
                    if (value < 0.00015f)
                    {
                        value = 0.0f;
                        stage = Stage::Idle;
                    }
                    break;
            }
            return value;
        }

    private:
        double sampleRate = 48000.0;
        Stage stage = Stage::Idle;
        float value = 0.0f;
        float attackPhase = 0.0f;
        float attackRate = 0.001f;
        float decayCoeff = 0.999f;
        float sustain = 0.8f;
        float releaseCoeff = 0.999f;
    };
}
