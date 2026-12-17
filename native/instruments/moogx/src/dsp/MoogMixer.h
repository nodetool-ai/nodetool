#pragma once

#include "MoogMath.h"

#include <cmath>

namespace moogx::dsp {

// Authentic Minimoog White + Paul Kellet 7-pole Pink Noise Generator
class MoogNoise
{
public:
    void prepare(uint32_t seedVal = 0x5A17C301u) noexcept
    {
        initialSeed_ = seedVal;
        reset();
    }

    void reset() noexcept
    {
        rng_.seed(initialSeed_);
        b0_ = b1_ = b2_ = b3_ = b4_ = b5_ = b6_ = 0.0f;
    }

    inline float process(bool pinkMode) noexcept
    {
        const float white = rng_.nextBipolar();
        if (!pinkMode)
            return white * 0.85f;

        // Paul Kellet economy/accurate pinking filter (-3 dB/octave)
        b0_ = flushDenormal(0.99886f * b0_ + white * 0.0555179f);
        b1_ = flushDenormal(0.99332f * b1_ + white * 0.0750759f);
        b2_ = flushDenormal(0.96900f * b2_ + white * 0.1538520f);
        b3_ = flushDenormal(0.86650f * b3_ + white * 0.3104856f);
        b4_ = flushDenormal(0.55000f * b4_ + white * 0.5329522f);
        b5_ = flushDenormal(-0.7616f * b5_ - white * 0.0168980f);
        const float pink = (b0_ + b1_ + b2_ + b3_ + b4_ + b5_ + b6_ + white * 0.5362f) * 0.18f;
        b6_ = flushDenormal(white * 0.115926f);
        return clampf(pink, -1.5f, 1.5f);
    }

private:
    FastRng rng_;
    uint32_t initialSeed_ = 0x5A17C301u;
    float b0_ = 0.0f, b1_ = 0.0f, b2_ = 0.0f, b3_ = 0.0f, b4_ = 0.0f, b5_ = 0.0f, b6_ = 0.0f;
};

// Classic CP3-Style Discrete Transistor Mixer + Headphone/External Overload Feedback Loop
// Models the subtle warmth above knob setting 5 and rich asymmetric transistor clipping above 7
// while keeping sub-bass fundamental weight intact.
class MoogMixer
{
public:
    struct Inputs
    {
        float osc1 = 0.0f;
        float osc2 = 0.0f;
        float osc3 = 0.0f;
        float noise = 0.0f;
        float feedback = 0.0f; // Post-VCA signal routed back into Ext In / Overload
    };

    struct Settings
    {
        float osc1Level = 0.8f; // 0..1 (maps to faceplate 0..10)
        bool  osc1On = true;
        float osc2Level = 0.6f;
        bool  osc2On = true;
        float osc3Level = 0.5f;
        bool  osc3On = false;
        float noiseLevel = 0.0f;
        bool  noiseOn = false;
        float overloadLevel = 0.0f; // Headphone -> Ext In Overload feedback (0..1)
        bool  overloadOn = false;
    };

    void prepare(double sampleRate) noexcept
    {
        sampleRate_ = std::max(1.0, sampleRate);
        dcBlock_.prepare(sampleRate_, 10.0);
        fbDcBlock_.prepare(sampleRate_, 18.0);
        // Gentle analog cable/preamp low-pass in the overload feedback loop (~11 kHz)
        // prevents ultrasonic fizz and produces thick analog midrange growl
        fbLpCoeff_ = 1.0f - std::exp(static_cast<float>(-kTwoPi * std::min(11000.0, sampleRate_ * 0.35) / sampleRate_));
        ledDecayCoeff_ = std::exp(static_cast<float>(-1.0 / (0.0052 * sampleRate_)));
        reset();
    }

    void reset() noexcept
    {
        dcBlock_.reset();
        fbDcBlock_.reset();
        fbLpState_ = 0.0f;
        overloadLed_ = 0.0f;
    }

    inline float process(const Inputs& in, const Settings& s) noexcept
    {
        // Authentic audio-taper-like Moog mixer gain curve:
        // At 0.5 (faceplate "5"), nominal unity-clean drive (~0.55).
        // At 0.8-1.0 (faceplate "8-10"), pushes the CP3 transistor stage into lush saturation!
        auto taper = [](float v) noexcept -> float {
            const float c = clampf(v, 0.0f, 1.0f);
            return c * (0.65f + 1.15f * c); // 0 -> 0.0, 0.5 -> 0.61, 0.8 -> 1.26, 1.0 -> 1.80
        };

        float sum = 0.0f;
        if (s.osc1On)  sum += in.osc1  * taper(s.osc1Level);
        if (s.osc2On)  sum += in.osc2  * taper(s.osc2Level);
        if (s.osc3On)  sum += in.osc3  * taper(s.osc3Level);
        if (s.noiseOn) sum += in.noise * taper(s.noiseLevel) * 0.85f;

        // Classic Minimoog Headphone-Out -> External-Input Overload Feedback Trick!
        if (s.overloadOn && s.overloadLevel > 0.001f)
        {
            const float fbClean = fbDcBlock_.process(in.feedback);
            fbLpState_ += fbLpCoeff_ * (fbClean - fbLpState_);
            fbLpState_ = flushDenormal(fbLpState_);
            // Soft-limit feedback pre-injection so it growls organically and stays rock-stable
            const float fbDrive = taper(s.overloadLevel) * 1.45f;
            const float fbInjected = fastTanh(fbLpState_ * 1.65f) * fbDrive;
            sum += fbInjected;
        }

        // Measure overload indicator intensity (lights up smoothly when sum enters CP3 clipping zone)
        const float absSum = std::fabs(sum);
        const float ledTarget = clampf((absSum - 0.85f) * 0.95f, 0.0f, 1.0f);
        overloadLed_ = flushDenormal(std::max(ledTarget, overloadLed_ * ledDecayCoeff_));

        // Classic CP3 Discrete Transistor Asymmetric Soft-Clipping Stage:
        // Positive and negative half-cycles clip slightly asymmetrically, generating warm 2nd + 3rd harmonics
        const float cp3 = cp3Saturate(sum * 0.58f);
        return dcBlock_.process(cp3);
    }

    float getOverloadLed() const noexcept { return overloadLed_; }

private:
    static inline float cp3Saturate(float x) noexcept
    {
        // C1-smooth asymmetric discrete differential transistor pair curve:
        // Zero slope kink (no piecewise split), strictly monotonic, passes through (0, 0).
        // Positive rail compresses slightly sooner than negative rail -> warm 2nd + 3rd harmonics.
        constexpr float kBias = 0.11f;
        constexpr float kDrive = 1.06f;
        const float zeroOffset = fastTanh(kDrive * kBias);
        const float asym = fastTanh(kDrive * (x + kBias));
        return (asym - zeroOffset) * 1.18f;
    }

    double sampleRate_ = 48000.0;
    float fbLpCoeff_ = 0.5f;
    float ledDecayCoeff_ = 0.996f;
    float fbLpState_ = 0.0f;
    float overloadLed_ = 0.0f;
    DcBlocker dcBlock_;
    DcBlocker fbDcBlock_;
};

} // namespace moogx::dsp
