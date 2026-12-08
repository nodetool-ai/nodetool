#pragma once

#include "AnalogMath.h"
#include <algorithm>
#include <atomic>
#include <cmath>

namespace junox::dsp
{

/**
 * Authentic Roland Juno-60 Global Analog Triangle LFO with Delay Ramp & Trigger Modes.
 *
 * Hardware behavior:
 * - Rate slider maps exponentially from ~0.12 Hz to ~25 Hz.
 * - Op-amp integrator triangle wave with very slight rounded corners.
 * - Delay Time slider (0 .. 3.5 s) controls a smooth ramp-in envelope whenever keys are
 *   pressed (AUTO mode) or when the LFO TRIG button is pressed (MAN mode).
 */
class JunoLfo
{
public:
    enum class TriggerMode
    {
        Auto = 0,
        Manual = 1
    };

    void prepare(double newSampleRate) noexcept
    {
        sampleRate = std::max(8000.0, newSampleRate);
        invSampleRate = 1.0 / sampleRate;
        zeroDelayRampCoeff = 1.0 - std::exp(-1.0 / (0.005 * sampleRate));
        reset();
    }

    void reset() noexcept
    {
        phase = 0.0;
        delayElapsed = 0.0;
        delayEnv = 0.0;
        lastRaw = 0.0;
        lastOut.store(0.0, std::memory_order_relaxed);
        anyKeyHeld = false;
        manualTriggered = false;
    }

    // Called when a key is pressed while no keys were previously held (or on fresh chord)
    void triggerAuto() noexcept
    {
        delayElapsed = 0.0;
        delayEnv = 0.0;
    }

    void setKeysHeld(bool held) noexcept
    {
        if (held && !anyKeyHeld)
        {
            if (trigMode == TriggerMode::Auto)
            {
                delayElapsed = 0.0;
                delayEnv = 0.0;
            }
        }
        anyKeyHeld = held;
    }

    void setManualTrigger(bool active) noexcept
    {
        if (active && !manualTriggered)
        {
            delayElapsed = 0.0;
            delayEnv = 0.0;
        }
        manualTriggered = active;
    }

    void setTriggerMode(TriggerMode m) noexcept
    {
        trigMode = m;
    }

    static inline double sliderToRateHz(double s) noexcept
    {
        const double x = std::clamp(s, 0.0, 1.0);
        // 0.12 Hz to 25.0 Hz exponential
        return 0.12 * std::pow(208.333, x);
    }

    static inline double sliderToDelaySeconds(double s) noexcept
    {
        const double x = std::clamp(s, 0.0, 1.0);
        if (x < 0.005)
            return 0.0;
        return 3.5 * x * x;
    }

    // Returns current modulated LFO output in [-1.0, +1.0]
    inline double process(double rateSlider, double delaySlider) noexcept
    {
        const double freqHz = sliderToRateHz(rateSlider);
        phase += freqHz * invSampleRate;
        if (phase >= 1.0)
            phase -= 1.0;

        // Bipolar triangle wave [-1, +1]
        const double tri = (phase < 0.5) ? (4.0 * phase - 1.0) : (3.0 - 4.0 * phase);
        // Slight analog op-amp triangle peak rounding
        const double analogTri = tri - 0.035 * (tri * tri * tri);

        // Compute delay ramp envelope
        const double delaySec = sliderToDelaySeconds(delaySlider);
        const bool activeGate = (trigMode == TriggerMode::Auto) ? anyKeyHeld : manualTriggered;

        if (trigMode == TriggerMode::Manual)
        {
            if (activeGate)
            {
                // Manual trigger engages smoothly over delay time (or fast 20ms if delay=0)
                const double rampSec = std::max(0.02, delaySec);
                delayEnv = std::min(1.0, delayEnv + invSampleRate / rampSec);
            }
            else
            {
                // Smooth release when LFO TRIG button is released
                delayEnv = std::max(0.0, delayEnv - invSampleRate / 0.12);
            }
        }
        else // Auto mode
        {
            if (delaySec <= 0.001)
            {
                // Zero delay: LFO runs continuously at full depth
                delayEnv += (1.0 - delayEnv) * zeroDelayRampCoeff;
            }
            else
            {
                if (activeGate)
                {
                    // Juno-60 LFO delay waits briefly (~35% of delay time) then ramps smoothly to 1.0
                    delayElapsed += invSampleRate;
                    const double waitTime = 0.35 * delaySec;
                    const double rampTime = 0.65 * delaySec;
                    if (delayElapsed > waitTime)
                    {
                        const double progress = (delayElapsed - waitTime) / std::max(0.01, rampTime);
                        delayEnv = std::clamp(progress, 0.0, 1.0);
                    }
                    else
                    {
                        delayEnv = 0.0;
                    }
                }
                else
                {
                    // During note release, hold current LFO depth gracefully
                    // (Authentic Juno-60 holds vibrato during release tails!)
                }
            }
        }

        lastRaw = analogTri;
        const double outVal = analogTri * delayEnv;
        lastOut.store(outVal, std::memory_order_relaxed);
        return outVal;
    }

    inline double getCurrentValue() const noexcept { return lastOut.load(std::memory_order_relaxed); }
    inline double getCurrentPhase() const noexcept { return phase; }

private:
    static_assert(std::atomic<double>::is_always_lock_free, "JunoLfo::lastOut must be lock-free");
    double sampleRate = 44100.0;
    double invSampleRate = 1.0 / 44100.0;
    double zeroDelayRampCoeff = 0.004;
    double phase = 0.0;
    double delayElapsed = 0.0;
    double delayEnv = 1.0;
    double lastRaw = 0.0;
    std::atomic<double> lastOut{ 0.0 };
    bool anyKeyHeld = false;
    bool manualTriggered = false;
    TriggerMode trigMode = TriggerMode::Auto;
};

} // namespace junox::dsp
