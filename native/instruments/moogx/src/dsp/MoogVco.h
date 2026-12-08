#pragma once

#include "MoogMath.h"

#include <cmath>
#include <cstdint>

namespace moogx::dsp {

// Authentic Minimoog Model D Range rotary switch positions
enum class VcoRange : int
{
    LO = 0,     // Sub-audio LFO range
    Foot32 = 1, // -2 octaves
    Foot16 = 2, // -1 octave
    Foot8 = 3,  //  0 octaves (concert pitch)
    Foot4 = 4,  // +1 octave
    Foot2 = 5   // +2 octaves
};

// Authentic Minimoog Model D 6-position Waveform rotary switch
// Note: Osc 1 & 2 position 1 is Sharktooth (Tri-Saw);
//       Osc 3 position 1 is Reverse Sawtooth (Falling Ramp).
enum class VcoWaveform : int
{
    Triangle = 0,
    SharkOrRevSaw = 1,
    Sawtooth = 2,
    Square = 3,
    WidePulse = 4,
    NarrowPulse = 5
};

// Discrete analog Minimoog VCO with PolyBLEP + PolyBLAMP anti-aliasing,
// subtle transistor core wave-shaping curvature, and thermal pitch drift.
class MoogVco
{
public:
    void prepare(double sampleRate, bool isOsc3, uint32_t driftSeed) noexcept
    {
        sampleRate_ = std::max(1.0, sampleRate);
        invSampleRate_ = 1.0 / sampleRate_;
        isOsc3_ = isOsc3;
        drift_.prepare(sampleRate_, driftSeed);
        // Slight analog high-frequency core rounding (~19.5 kHz) for realistic discrete transistor edges
        coreLpCoeff_ = 1.0f - std::exp(static_cast<float>(-kTwoPi * std::min(19500.0, sampleRate_ * 0.44) / sampleRate_));
        reset(0.0);
    }

    void reset(double initialPhase = 0.0) noexcept
    {
        phase_ = initialPhase - std::floor(initialPhase);
        lpState_ = 0.0f;
        drift_.reset();
    }

    // Octave multiplier from Range rotary switch (relative to 8' = 1.0)
    static double rangeMultiplier(VcoRange range) noexcept
    {
        switch (range)
        {
            case VcoRange::LO:     return 0.015625; // -6 octaves (1/64)
            case VcoRange::Foot32: return 0.25;     // -2 octaves
            case VcoRange::Foot16: return 0.5;      // -1 octave
            case VcoRange::Foot8:  return 1.0;      //  0 octaves
            case VcoRange::Foot4:  return 2.0;      // +1 octave
            case VcoRange::Foot2:  return 4.0;      // +2 octaves
        }
        return 1.0;
    }

    // Compute exact VCO frequency in Hz
    double computeFrequency(double baseFreqHz,
                            VcoRange range,
                            double detuneSemitones,
                            double modSemitones,
                            bool keyboardControlled,
                            double analogDriftAmount) noexcept
    {
        // Analog thermal drift: up to +/- 14 cents at max drift (1.0), ~1.4 cents at 0.1
        const double driftSemitones = (analogDriftAmount > 1.0e-5)
                                          ? (drift_.process() * 0.14 * analogDriftAmount)
                                          : 0.0;

        double freq = 0.0;
        if (isOsc3_ && !keyboardControlled)
        {
            if (range == VcoRange::LO)
            {
                // Free-running sub-audio LFO range: detune (-7..+7) sweeps smoothly ~0.18 Hz to ~22 Hz
                const double norm = detuneSemitones / 7.0; // -1..+1
                freq = 2.0 * std::pow(11.0, norm) * std::pow(2.0, (modSemitones + driftSemitones) / 12.0);
            }
            else
            {
                // Free-running audio-rate fixed reference (A3 = 220 Hz at 8') scaled by range & detune
                freq = 220.0 * rangeMultiplier(range)
                       * std::pow(2.0, (detuneSemitones + modSemitones + driftSemitones) / 12.0);
            }
        }
        else
        {
            freq = baseFreqHz * rangeMultiplier(range)
                   * std::pow(2.0, (detuneSemitones + modSemitones + driftSemitones) / 12.0);
        }

        // Clamp safely below Nyquist while preserving sub-audio LFO operation down to 0.05 Hz
        return clampd(freq, 0.05, sampleRate_ * 0.47);
    }

    // Generate one sample of the selected authentic Minimoog waveform
    inline float process(double freqHz, VcoWaveform waveform) noexcept
    {
        const double dt = clampd(freqHz * invSampleRate_, 1.0e-7, 0.47);
        const double t = phase_;

        double out = 0.0;

        switch (waveform)
        {
            case VcoWaveform::Triangle:
            {
                // Unit triangle in [-1, 1] with slope +4 on [0, 0.5) and -4 on [0.5, 1.0)
                // Derivative jump at t=0 is +8, at t=0.5 is -8.
                double tri = (t < 0.5) ? (4.0 * t - 1.0) : (3.0 - 4.0 * t);
                tri += 8.0 * dt * polyBlamp(t, dt);
                tri -= 8.0 * dt * polyBlamp(wrapPhase(t - 0.5), dt);
                // Authentic Model D triangle has very slight transistor shaper rounding at tips
                out = tri - 0.032 * tri * tri * tri;
                break;
            }

            case VcoWaveform::SharkOrRevSaw:
            {
                if (isOsc3_)
                {
                    // Osc 3 Position 1: Reverse Sawtooth (Falling Ramp: +1 -> -1, step +2 at t=0)
                    double revSaw = 1.0 - 2.0 * t;
                    revSaw += polyBlep(t, dt);
                    // Subtle analog capacitor discharge curvature
                    out = revSaw + 0.045 * (revSaw * revSaw - 0.3333333);
                }
                else
                {
                    // Osc 1 & 2 Position 1: Iconic Minimoog "Sharktooth" (Triangle-Sawtooth hybrid)
                    // Rising ramp from -1 to +1 on [0, 0.5), then drops steeply / curved shark fin on [0.5, 1)
                    // Classic Model D circuit sums triangle core + sawtooth core (~0.55 tri + 0.55 saw)
                    double tri = (t < 0.5) ? (4.0 * t - 1.0) : (3.0 - 4.0 * t);
                    tri += 8.0 * dt * polyBlamp(t, dt);
                    tri -= 8.0 * dt * polyBlamp(wrapPhase(t - 0.5), dt);

                    double saw = 2.0 * t - 1.0 - polyBlep(t, dt);
                    out = 0.62 * saw + 0.58 * tri;
                }
                break;
            }

            case VcoWaveform::Sawtooth:
            {
                // Authentic rising Minimoog ramp (-1 -> +1, reset step -2 at t=0)
                double saw = 2.0 * t - 1.0 - polyBlep(t, dt);
                // Subtle discrete transistor ramp curvature (characteristic warm even harmonic touch)
                out = saw - 0.045 * (saw * saw - 0.3333333);
                break;
            }

            case VcoWaveform::Square:
            {
                out = generatePulse(t, dt, 0.50);
                break;
            }

            case VcoWaveform::WidePulse:
            {
                // Minimoog wide rectangular wave (~30% duty cycle)
                out = generatePulse(t, dt, 0.30);
                break;
            }

            case VcoWaveform::NarrowPulse:
            {
                // Minimoog narrow pulse (~15% duty cycle)
                out = generatePulse(t, dt, 0.15);
                break;
            }
        }

        // Advance phase
        phase_ += dt;
        if (phase_ >= 1.0)
            phase_ -= 1.0;

        // Subtle transistor core bandwidth softening (keeps raw analog weight without harsh digital edge)
        const float sample = static_cast<float>(out);
        lpState_ += coreLpCoeff_ * (sample - lpState_);
        lpState_ = flushDenormal(lpState_);
        return lpState_;
    }

private:
    static inline double wrapPhase(double p) noexcept
    {
        if (p < 0.0) return p + 1.0;
        if (p >= 1.0) return p - 1.0;
        return p;
    }

    // 2nd-order PolyBLEP residual for step discontinuity of height -2 at t = 0
    static inline double polyBlep(double t, double dt) noexcept
    {
        if (t < dt)
        {
            const double x = t / dt;
            return x + x - x * x - 1.0;
        }
        if (t > 1.0 - dt)
        {
            const double x = (t - 1.0) / dt;
            return x * x + x + x + 1.0;
        }
        return 0.0;
    }

    // 2nd-order PolyBLAMP residual for slope corner at t = 0 (normalized to unit slope jump)
    static inline double polyBlamp(double t, double dt) noexcept
    {
        if (t < dt)
        {
            const double x = t / dt - 1.0;
            return -x * x * x / 6.0;
        }
        if (t > 1.0 - dt)
        {
            const double x = (t - 1.0) / dt + 1.0;
            return x * x * x / 6.0;
        }
        return 0.0;
    }

    static inline double generatePulse(double t, double dt, double pw) noexcept
    {
        // DC-centered pulse wave in [-1, 1] with PolyBLEP on both rising and falling edges
        double p = (t < pw) ? 1.0 : -1.0;
        p += polyBlep(t, dt);
        p -= polyBlep(wrapPhase(t - pw), dt);
        // Compensate DC offset so narrow pulses preserve headroom and symmetrical drive
        const double dcOffset = 2.0 * pw - 1.0;
        return (p - dcOffset) * 0.92;
    }

    double sampleRate_ = 48000.0;
    double invSampleRate_ = 1.0 / 48000.0;
    double phase_ = 0.0;
    bool isOsc3_ = false;
    float coreLpCoeff_ = 0.85f;
    float lpState_ = 0.0f;
    ThermalDrift drift_;
};

} // namespace moogx::dsp
