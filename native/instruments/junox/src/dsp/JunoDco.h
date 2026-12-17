#pragma once

#include "AnalogMath.h"
#include <algorithm>
#include <cmath>

namespace junox::dsp
{

/**
 * Authentic Roland Juno-60 DCO (Digitally Controlled Oscillator).
 *
 * Models the real hardware architecture:
 * - Precision phase clock (Roland 8253 PIT equivalent)
 * - Analog capacitor-integrator sawtooth ramp with subtle RC charging curvature
 *   and finite discharge reset edge (PolyBLEP anti-aliased)
 * - Comparator-derived Pulse/PWM waveform phase-locked to the sawtooth ramp,
 *   with hardware-authentic ~4.5% to 50% duty cycle range
 * - Divide-by-2 flip-flop Sub-Oscillator (phase-locked square wave 1 octave down)
 *   with subtle analog HF rounding
 * - Warm transistor avalanche White Noise generator with natural analog rolloff
 */
class JunoDco
{
public:
    void prepare(double newSampleRate, uint64_t noiseSeed) noexcept
    {
        sampleRate = std::max(8000.0, newSampleRate);
        invSampleRate = 1.0 / sampleRate;
        initialSeed = noiseSeed;

        // Subtle analog output rounding on Sub & Noise (~13 kHz / ~11 kHz)
        subFilterCoeff = 1.0 - std::exp(-kTwoPi * std::min(13500.0, 0.42 * sampleRate) * invSampleRate);
        noiseFilterCoeff = 1.0 - std::exp(-kTwoPi * std::min(11500.0, 0.40 * sampleRate) * invSampleRate);
        sawDischargeCoeff = 1.0 - std::exp(-kTwoPi * std::min(17500.0, 0.45 * sampleRate) * invSampleRate);
        dcBlockCoeff = std::exp(-kTwoPi * 12.0 * invSampleRate);
        idleDecayCoeff = std::exp(-1.0 / (0.0022 * sampleRate));

        reset();
    }

    void reset() noexcept
    {
        rng.seed(initialSeed);
        phase = initialPhase;
        subPhase = initialSubPhase;
        subFilterState = 0.0;
        noiseFilterState = 0.0;
        sawSlewState = 0.0;
        dcPrevIn = 0.0;
        dcPrevOut = 0.0;
    }

    void randomizePhase() noexcept
    {
        rng.seed(initialSeed ^ 0xA5A5A5A5ULL);
        initialPhase = 0.5 * (static_cast<double>(rng.nextBipolar()) + 1.0);
        initialSubPhase = 0.5 * initialPhase + (rng.nextBipolar() > 0.0f ? 0.5 : 0.0);
        if (initialSubPhase >= 1.0)
            initialSubPhase -= 1.0;
        phase = initialPhase;
        subPhase = initialSubPhase;
        rng.seed(initialSeed);
    }

    struct Params
    {
        double frequencyHz = 220.0;
        double pulseWidth = 0.5;   // Effective duty cycle in [0.045, 0.50]
        bool sawEnabled = true;
        bool pulseEnabled = false;
        double subLevel = 0.0;     // 0.0 .. 1.0
        double noiseLevel = 0.0;   // 0.0 .. 1.0
    };

    inline float process(const Params& p) noexcept
    {
        // Clamp frequency safely below Nyquist
        const double freq = std::clamp(p.frequencyHz, 4.0, 0.46 * sampleRate);
        const double dt = freq * invSampleRate;
        const double subDt = 0.5 * dt;

        // Hardware Juno-60 PWM comparator goes from 50% (slider 0) down to ~4.5% (slider 10)
        const double pw = std::clamp(p.pulseWidth, 0.045, 0.50);

        // Advance phase synchronously so sub-oscillator is strictly phase-locked at f0 / 2
        phase += dt;
        subPhase += subDt;
        if (phase >= 1.0)
            phase -= 1.0;
        if (subPhase >= 1.0)
            subPhase -= 1.0;

        double mix = 0.0;

        // 1. Analog Capacitor-Integrator Sawtooth
        if (p.sawEnabled)
        {
            // Ideal PolyBLEP sawtooth in [-1, 1]
            double saw = 2.0 * phase - 1.0 - polyBlep(phase, dt);

            // Subtle analog RC capacitor charge curvature (adds warm 2nd harmonic body)
            // Keep zero-mean: (x^2 - 1/3)
            const double rcCurvature = -0.055 * (saw * saw - (1.0 / 3.0));
            saw += rcCurvature;

            // Gentle analog discharge-transistor slew rounding (~17.5 kHz)
            sawSlewState = flushDenormal(sawSlewState + sawDischargeCoeff * (saw - sawSlewState));
            mix += 0.45 * sawSlewState;
        }
        else
        {
            sawSlewState = flushDenormal(sawSlewState * idleDecayCoeff);
        }

        // 2. Comparator-Derived Pulse / PWM Wave (phase-locked to sawtooth reset!)
        if (p.pulseEnabled)
        {
            double pulse = (phase < pw) ? 1.0 : -1.0;
            // PolyBLEP on rising edge at phase = 0
            pulse += polyBlep(phase, dt);
            // PolyBLEP on falling edge at phase = pw
            double fallPhase = phase - pw;
            if (fallPhase < 0.0)
                fallPhase += 1.0;
            pulse -= polyBlep(fallPhase, dt);

            // Remove PWM DC offset (analog AC-coupled output cap)
            const double dcOffset = 2.0 * pw - 1.0;
            pulse -= dcOffset;

            mix += 0.45 * pulse;
        }

        // 3. Divide-by-2 Flip-Flop Sub-Oscillator (phase-locked square wave at f0/2)
        if (p.subLevel > 1.0e-5)
        {
            double sub = (subPhase < 0.5) ? 1.0 : -1.0;
            sub += polyBlep(subPhase, subDt);
            double subFall = subPhase - 0.5;
            if (subFall < 0.0)
                subFall += 1.0;
            sub -= polyBlep(subFall, subDt);

            // Subtle analog RC rounding on sub square
            subFilterState = flushDenormal(subFilterState + subFilterCoeff * (sub - subFilterState));
            mix += 0.42 * p.subLevel * subFilterState;
        }
        else
        {
            subFilterState = flushDenormal(subFilterState * idleDecayCoeff);
        }

        // 4. Warm Transistor White Noise
        if (p.noiseLevel > 1.0e-5)
        {
            const double rawNoise = static_cast<double>(rng.nextBipolar());
            noiseFilterState = flushDenormal(noiseFilterState + noiseFilterCoeff * (rawNoise - noiseFilterState));
            mix += 0.38 * p.noiseLevel * noiseFilterState;
        }

        // Gentle AC-coupling DC blocker (like the Juno-60 DCO->HPF coupling cap)
        const double dcOut = flushDenormal(mix - dcPrevIn + dcBlockCoeff * dcPrevOut);
        dcPrevIn = mix;
        dcPrevOut = dcOut;

        return static_cast<float>(dcOut);
    }

private:
    double sampleRate = 44100.0;
    double invSampleRate = 1.0 / 44100.0;

    double phase = 0.0;
    double subPhase = 0.0;
    double initialPhase = 0.0;
    double initialSubPhase = 0.0;
    uint64_t initialSeed = 0x1982060ULL;

    double subFilterCoeff = 0.5;
    double noiseFilterCoeff = 0.5;
    double sawDischargeCoeff = 0.8;
    double dcBlockCoeff = 0.998;
    double idleDecayCoeff = 0.99;

    double subFilterState = 0.0;
    double noiseFilterState = 0.0;
    double sawSlewState = 0.0;
    double dcPrevIn = 0.0;
    double dcPrevOut = 0.0;

    FastNoiseRng rng;
};

} // namespace junox::dsp
