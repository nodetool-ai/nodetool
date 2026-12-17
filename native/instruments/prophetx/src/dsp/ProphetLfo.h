#pragma once

#include "DspUtils.h"
#include <cmath>

namespace prophetx::dsp
{

// Prophet-5 Global LFO & Noise Generator (feeds WHEEL-MOD and Mixer Noise)
class ProphetLfo
{
public:
    void prepare(double sampleRate) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        invSr = 1.0 / sr;
        const double noiseFc = std::min(12000.0, 0.42 * sr);
        noiseLpCoeff = static_cast<float>(1.0 - std::exp(-kTwoPi * noiseFc * invSr));
        reset();
    }

    void reset() noexcept
    {
        phase = 0.0;
        noiseRng.seed(0x19780505u);
        noiseLp = 0.0f;
    }

    // Returns {lfoValue, noiseValue} both roughly in [-1, 1]
    struct Output
    {
        float lfo = 0.0f;
        float noise = 0.0f;
    };

    Output process(float rateNorm, bool sawOn, bool triOn, bool sqrOn) noexcept
    {
        // Exponential LFO frequency: 0.08 Hz .. 35 Hz
        const double freqHz = 0.08 * std::pow(35.0 / 0.08, static_cast<double>(clampf(rateNorm, 0.0f, 1.0f)));
        phase += freqHz * invSr;
        if (phase >= 1.0)
            phase -= std::floor(phase);

        const float saw = static_cast<float>(2.0 * phase - 1.0);
        const float tri = static_cast<float>((phase < 0.5) ? (4.0 * phase - 1.0) : (3.0 - 4.0 * phase));
        const float sqr = (phase < 0.5) ? 1.0f : -1.0f;

        float lfoSum = 0.0f;
        int count = 0;
        if (sawOn) { lfoSum += saw; ++count; }
        if (triOn) { lfoSum += tri; ++count; }
        if (sqrOn) { lfoSum += sqr; ++count; }

        if (count == 2) lfoSum *= 0.72f;
        else if (count == 3) lfoSum *= 0.58f;
        else if (count == 0) lfoSum = tri; // Default triangle if none selected

        // Crisp Prophet-5 white noise with SR-invariant analog HF smoothing (~12 kHz)
        const float rawNoise = noiseRng.nextBipolar();
        noiseLp = flushDenormal(noiseLp + noiseLpCoeff * (rawNoise - noiseLp));

        return { lfoSum, noiseLp };
    }

private:
    double sr = 48000.0;
    double invSr = 1.0 / 48000.0;
    double phase = 0.0;
    FastRng noiseRng;
    float noiseLpCoeff = 0.78f;
    float noiseLp = 0.0f;
};

} // namespace prophetx::dsp
