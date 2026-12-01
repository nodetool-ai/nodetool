#pragma once

#include "MoogMath.h"

#include <cmath>

namespace moogx::dsp {

// Authentic Minimoog Model D ADS Contour Generator
// - Snappy exponential analog RC charging attack (~1 ms minimum, overshooting target 1.28x for crisp knee)
// - Exponential analog RC decay toward sustain level
// - Hardware DECAY switch:
//     ON  -> Release follows Decay time (classic Minimoog shared Decay/Release behavior)
//     OFF -> Crisp ~5 ms analog gate-off release (zero-click immediate cutoff)
class MoogContour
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
        sampleRate_ = std::max(1.0, sampleRate);
        reset();
    }

    void reset() noexcept
    {
        stage_ = Stage::Idle;
        value_ = 0.0;
    }

    // Trigger note on. If retriggerFromZero is false (legato/analog capacitor behavior),
    // charges smoothly from current capacitor voltage just like a real Minimoog!
    void noteOn(bool hardRetrigger = false) noexcept
    {
        if (hardRetrigger)
            value_ = 0.0;
        stage_ = Stage::Attack;
    }

    void noteOff() noexcept
    {
        if (stage_ != Stage::Idle)
            stage_ = Stage::Release;
    }

    bool isActive() const noexcept
    {
        return stage_ != Stage::Idle;
    }

    double currentValue() const noexcept { return value_; }

    // Process one sample
    // attackSec:  0.001 .. 10.0 s
    // decaySec:   0.004 .. 12.0 s
    // sustain:    0.0   .. 1.0
    // decaySwitchOn: if true, release uses decaySec; if false, quick ~5 ms gate-off
    inline double process(double attackSec,
                          double decaySec,
                          double sustain,
                          bool decaySwitchOn) noexcept
    {
        const double sus = clampd(sustain, 0.0, 1.0);

        switch (stage_)
        {
            case Stage::Idle:
                value_ = 0.0;
                break;

            case Stage::Attack:
            {
                // Analog RC charging toward 1.28 so it reaches 1.0 in ~attackSec with snappy curve
                constexpr double target = 1.28;
                const double t = std::max(0.001, attackSec);
                // Solve 1.28 * (1 - exp(-t/tau)) = 1.0 => tau = t / 1.520
                const double coeff = 1.0 - std::exp(-1.52 / (t * sampleRate_));
                value_ += coeff * (target - value_);
                if (value_ >= 1.0)
                {
                    value_ = 1.0;
                    stage_ = Stage::Decay;
                }
                break;
            }

            case Stage::Decay:
            {
                const double t = std::max(0.004, decaySec);
                // Reaches within ~1% of sustain in decaySec (5 time constants -> -4.6)
                const double coeff = 1.0 - std::exp(-4.6 / (t * sampleRate_));
                value_ += coeff * (sus - value_);
                if (std::fabs(value_ - sus) < 1.0e-4)
                {
                    value_ = sus;
                    stage_ = Stage::Sustain;
                }
                break;
            }

            case Stage::Sustain:
            {
                // Smoothly follow sustain knob movements while held
                const double coeff = 1.0 - std::exp(-1.0 / (0.008 * sampleRate_));
                value_ += coeff * (sus - value_);
                break;
            }

            case Stage::Release:
            {
                const double relTime = decaySwitchOn ? std::max(0.006, decaySec) : 0.006;
                const double coeff = 1.0 - std::exp(-5.0 / (relTime * sampleRate_));
                // Slight negative target ensures clean finite reach to 0
                value_ += coeff * (-0.001 - value_);
                if (value_ <= 0.0002)
                {
                    value_ = 0.0;
                    stage_ = Stage::Idle;
                }
                break;
            }
        }

        value_ = flushDenormal(value_);
        return clampd(value_, 0.0, 1.0);
    }

private:
    double sampleRate_ = 48000.0;
    Stage stage_ = Stage::Idle;
    double value_ = 0.0;
};

} // namespace moogx::dsp
