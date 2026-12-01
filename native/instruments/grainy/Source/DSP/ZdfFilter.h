#pragma once
#include <cmath>
#include <algorithm>

namespace strata::dsp
{
    enum class FilterMode : int
    {
        Lowpass = 0,
        Bandpass = 1,
        Highpass = 2
    };

    /**
     * Stereo Zero-Delay Feedback (Cytomic/TPT) State Variable Filter
     * with smooth analog-style soft tanh saturation drive.
     */
    class ZdfFilter
    {
    public:
        void prepare(double sr) noexcept
        {
            sampleRate = std::max(8000.0, sr);
            reset();
            setParameters(8000.0f, 0.1f, FilterMode::Lowpass, 0.0f);
        }

        void reset() noexcept
        {
            ic1eqL = ic2eqL = 0.0f;
            ic1eqR = ic2eqR = 0.0f;
        }

        void setParameters(float cutoffHz, float resonance, FilterMode m, float driveAmt) noexcept
        {
            mode = m;
            drive = std::clamp(driveAmt, 0.0f, 1.0f);
            const float nyquistLimit = static_cast<float>(sampleRate * 0.45);
            const float fc = std::clamp(cutoffHz, 25.0f, std::min(20000.0f, nyquistLimit));
            const float res = std::clamp(resonance, 0.0f, 0.94f);

            g = std::tan(3.14159265358979323846f * fc / static_cast<float>(sampleRate));
            k = 2.0f - 1.92f * res;
            a1 = 1.0f / (1.0f + g * (g + k));
            a2 = g * a1;
            a3 = g * a2;
        }

        inline void processStereo(float& inL, float& inR) noexcept
        {
            const float preGain = 1.0f + drive * 2.4f;
            const float invGain = 1.0f / (1.0f + drive * 0.65f);

            const float xL = (drive > 0.001f) ? std::tanh(inL * preGain) * invGain : inL;
            const float xR = (drive > 0.001f) ? std::tanh(inR * preGain) * invGain : inR;

            inL = processChannel(xL, ic1eqL, ic2eqL);
            inR = processChannel(xR, ic1eqR, ic2eqR);
        }

    private:
        inline float processChannel(float v0, float& ic1eq, float& ic2eq) const noexcept
        {
            const float v3 = v0 - ic2eq;
            const float v1 = a1 * ic1eq + a2 * v3;
            const float v2 = ic2eq + a2 * ic1eq + a3 * v3;
            ic1eq = 2.0f * v1 - ic1eq;
            ic2eq = 2.0f * v2 - ic2eq;

            // Gentle internal resonance limiting to keep self-oscillation musical
            if (std::abs(ic1eq) > 8.0f) ic1eq = std::tanh(ic1eq * 0.25f) * 4.0f;
            if (std::abs(ic2eq) > 8.0f) ic2eq = std::tanh(ic2eq * 0.25f) * 4.0f;

            switch (mode)
            {
                case FilterMode::Lowpass:  return v2;
                case FilterMode::Bandpass: return v1;
                case FilterMode::Highpass: return v0 - k * v1 - v2;
            }
            return v2;
        }

        double sampleRate = 48000.0;
        FilterMode mode = FilterMode::Lowpass;
        float drive = 0.0f;
        float g = 0.1f, k = 1.8f, a1 = 0.5f, a2 = 0.05f, a3 = 0.005f;
        float ic1eqL = 0.0f, ic2eqL = 0.0f;
        float ic1eqR = 0.0f, ic2eqR = 0.0f;
    };
}
