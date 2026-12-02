#pragma once

#include "ImpactTypes.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <functional>

namespace impactx
{

struct StepPattern
{
    // velocities[pad][step] in 0.0 (off) .. 1.0 (accent)
    std::array<std::array<float, kNumSteps>, kNumPads> velocities{};

    void clear() noexcept
    {
        for (auto& lane : velocities)
            lane.fill(0.0f);
    }

    void setStep(int pad, int step, float vel) noexcept
    {
        if (pad >= 0 && pad < kNumPads && step >= 0 && step < kNumSteps)
            velocities[pad][step] = std::clamp(vel, 0.0f, 1.0f);
    }

    float getStep(int pad, int step) const noexcept
    {
        if (pad >= 0 && pad < kNumPads && step >= 0 && step < kNumSteps)
            return velocities[pad][step];
        return 0.0f;
    }

    void cycleStep(int pad, int step) noexcept
    {
        if (pad < 0 || pad >= kNumPads || step < 0 || step >= kNumSteps)
            return;
        const float cur = velocities[pad][step];
        if (cur < 0.05f)
            velocities[pad][step] = 0.72f;
        else if (cur < 0.85f)
            velocities[pad][step] = 1.0f;
        else
            velocities[pad][step] = 0.0f;
    }
};

// Built-in 16-Step Cinematic Ostinato / Action Sequencer with 3 Intensity Layers
class ImpactSequencer
{
public:
    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        reset();
    }

    void reset() noexcept
    {
        phaseSamples_ = 0.0;
        currentStep_ = -1;
        stepJustChanged_ = false;
    }

    void setPattern(const StepPattern& p) noexcept
    {
        pattern_ = p;
    }

    StepPattern& pattern() noexcept { return pattern_; }
    const StepPattern& pattern() const noexcept { return pattern_; }

    int currentStep() const noexcept { return currentStep_; }

    // Advance one sample; invokes triggerFn(padIndex, velocity) when a step fires.
    template <typename TriggerFn>
    void processSample(bool playing, float bpm, SequencerIntensity intensity, TriggerFn&& triggerFn) noexcept
    {
        if (!playing)
        {
            phaseSamples_ = 0.0;
            currentStep_ = -1;
            return;
        }

        const float clampedBpm = std::clamp(bpm, 50.0f, 220.0f);
        // 16th-note step duration in samples
        const double samplesPerStep = (60.0 / static_cast<double>(clampedBpm)) * 0.25 * static_cast<double>(sr_);

        if (currentStep_ < 0)
        {
            currentStep_ = 0;
            phaseSamples_ = 0.0;
            fireStep(currentStep_, intensity, triggerFn);
            return;
        }

        phaseSamples_ += 1.0;
        if (phaseSamples_ >= samplesPerStep)
        {
            phaseSamples_ -= samplesPerStep;
            currentStep_ = (currentStep_ + 1) % kNumSteps;
            fireStep(currentStep_, intensity, triggerFn);
        }
    }

private:
    template <typename TriggerFn>
    void fireStep(int step, SequencerIntensity intensity, TriggerFn&& triggerFn) noexcept
    {
        for (int pad = 0; pad < kNumPads; ++pad)
        {
            const float rawVel = pattern_.velocities[pad][step];
            if (rawVel <= 0.01f)
                continue;

            // Intensity Layer filtering & dynamic scaling:
            // - Low: core low drums & subtle pulse (pads 0, 2, 3, 8) at 0.72x velocity
            // - Medium: full drums + metals (pads 0..7) + sub drop at 0.88x velocity
            // - Epic: all 12 pads at full 1.0x trailer intensity!
            if (intensity == SequencerIntensity::Low)
            {
                const bool corePulse = (pad == 0 || pad == 2 || pad == 3 || pad == 8);
                if (!corePulse)
                    continue;
                triggerFn(pad, std::clamp(rawVel * 0.72f, 0.12f, 1.0f));
            }
            else if (intensity == SequencerIntensity::Medium)
            {
                const bool midLayer = (pad <= 8);
                if (!midLayer)
                    continue;
                triggerFn(pad, std::clamp(rawVel * 0.88f, 0.15f, 1.0f));
            }
            else
            {
                triggerFn(pad, rawVel);
            }
        }
    }

    float sr_ = 48000.0f;
    double phaseSamples_ = 0.0;
    int currentStep_ = -1;
    bool stepJustChanged_ = false;
    StepPattern pattern_{};
};

} // namespace impactx
