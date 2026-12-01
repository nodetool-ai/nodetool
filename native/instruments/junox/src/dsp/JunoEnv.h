#pragma once

#include "AnalogMath.h"
#include <algorithm>
#include <cmath>

namespace junox::dsp
{

/**
 * Authentic Roland IR3R01 Analog RC Exponential ADSR Envelope Generator.
 *
 * Models the real hardware capacitor-charging behavior:
 * - Attack charges exponentially toward an overshoot voltage (~1.28x peak),
 *   clipping crisply at 1.0 to create the legendary snappy Juno-60 attack punch.
 * - Decay and Release discharge along genuine asymptotic RC curves.
 * - Retriggering continues seamlessly from the current capacitor voltage (zero clicks!).
 * - Slider tapers match the hardware logarithmic potentiometers:
 *     Attack:  1.2 ms .. 3.0 s
 *     Decay:   2.0 ms .. 12.0 s
 *     Release: 2.0 ms .. 12.0 s
 */
class JunoEnv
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

    void prepare(double newSampleRate) noexcept
    {
        sampleRate = std::max(8000.0, newSampleRate);
        reset();
    }

    void reset() noexcept
    {
        stage = Stage::Idle;
        value = 0.0;
    }

    void noteOn() noexcept
    {
        stage = Stage::Attack;
    }

    void noteOff() noexcept
    {
        if (stage != Stage::Idle)
            stage = Stage::Release;
    }

    // Hardware slider values in [0, 1] -> authentic Juno-60 IR3R01 times in seconds
    static inline double sliderToAttackSeconds(double s) noexcept
    {
        const double x = std::clamp(s, 0.0, 1.0);
        // 1.2 ms to 3.0 s with authentic log-pot taper
        return 0.0012 * std::pow(2500.0, x);
    }

    static inline double sliderToDecayReleaseSeconds(double s) noexcept
    {
        const double x = std::clamp(s, 0.0, 1.0);
        // 2.0 ms to 12.0 s with authentic log-pot taper
        return 0.002 * std::pow(6000.0, x);
    }

    inline double process(double attackSlider,
                          double decaySlider,
                          double sustainSlider,
                          double releaseSlider,
                          double analogTimeScale = 1.0) noexcept
    {
        const double sustain = std::clamp(sustainSlider, 0.0, 1.0);

        switch (stage)
        {
            case Stage::Idle:
                value = 0.0;
                break;

            case Stage::Attack:
            {
                // Charge capacitor exponentially toward overshoot target (1.28)
                // Time constant tau chosen so 0 -> 1.0 takes exact attackTime:
                // 1.0 = 1.28 * (1 - exp(-T / tau)) => T / tau = -ln(1 - 1/1.28) ≈ 1.5198
                constexpr double kOvershoot = 1.28;
                constexpr double kAttackLn = 1.51982575;
                const double tSec = std::max(0.0005, sliderToAttackSeconds(attackSlider) * analogTimeScale);
                const double coeff = 1.0 - std::exp(-kAttackLn / (tSec * sampleRate));

                value += coeff * (kOvershoot - value);
                if (value >= 1.0)
                {
                    value = 1.0;
                    stage = Stage::Decay;
                }
                break;
            }

            case Stage::Decay:
            {
                // Asymptotic RC discharge toward sustain (reaching within ~1% of target in tSec)
                constexpr double kDecayLn = 4.60517; // -ln(0.01)
                const double tSec = std::max(0.001, sliderToDecayReleaseSeconds(decaySlider) * analogTimeScale);
                const double coeff = 1.0 - std::exp(-kDecayLn / (tSec * sampleRate));

                value += coeff * (sustain - value);
                if (std::abs(value - sustain) < 1.0e-5)
                {
                    value = sustain;
                    stage = Stage::Sustain;
                }
                break;
            }

            case Stage::Sustain:
            {
                // Track live sustain slider movement smoothly without clicks
                const double coeff = 1.0 - std::exp(-1.0 / (0.008 * sampleRate));
                value += coeff * (sustain - value);
                break;
            }

            case Stage::Release:
            {
                constexpr double kReleaseLn = 4.60517;
                const double tSec = std::max(0.001, sliderToDecayReleaseSeconds(releaseSlider) * analogTimeScale);
                const double coeff = 1.0 - std::exp(-kReleaseLn / (tSec * sampleRate));

                value += coeff * (0.0 - value);
                if (value <= 1.0e-5)
                {
                    value = 0.0;
                    stage = Stage::Idle;
                }
                break;
            }
        }

        return value;
    }

    inline bool isActive() const noexcept { return stage != Stage::Idle; }
    inline Stage getStage() const noexcept { return stage; }
    inline double getValue() const noexcept { return value; }

private:
    double sampleRate = 44100.0;
    Stage stage = Stage::Idle;
    double value = 0.0;
};

/**
 * Fast click-free analog VCA Gate envelope (for VCA GATE mode).
 * Authentic ~1.8 ms attack, ~3.5 ms release matching the Juno-60 gate path.
 */
class JunoGateEnv
{
public:
    void prepare(double newSampleRate) noexcept
    {
        sampleRate = std::max(8000.0, newSampleRate);
        attackCoeff = 1.0 - std::exp(-4.6 / (0.0018 * sampleRate));
        releaseCoeff = 1.0 - std::exp(-4.6 / (0.0038 * sampleRate));
        reset();
    }

    void reset() noexcept
    {
        gateOpen = false;
        value = 0.0;
    }

    void noteOn() noexcept { gateOpen = true; }
    void noteOff() noexcept { gateOpen = false; }

    inline double process() noexcept
    {
        const double target = gateOpen ? 1.0 : 0.0;
        const double coeff = gateOpen ? attackCoeff : releaseCoeff;
        value += coeff * (target - value);
        if (!gateOpen && value < 1.0e-5)
            value = 0.0;
        return value;
    }

    inline bool isActive() const noexcept { return gateOpen || value > 1.0e-5; }
    inline double getValue() const noexcept { return value; }

private:
    double sampleRate = 44100.0;
    double attackCoeff = 0.1;
    double releaseCoeff = 0.05;
    bool gateOpen = false;
    double value = 0.0;
};

} // namespace junox::dsp
