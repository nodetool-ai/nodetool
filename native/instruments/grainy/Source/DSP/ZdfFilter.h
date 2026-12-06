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
            ic1eqL = ic2eqL = 0.0;
            ic1eqR = ic2eqR = 0.0;
        }

        void setParameters(float cutoffHz, float resonance, FilterMode m, float driveAmt) noexcept
        {
            mode = m;
            drive = std::clamp(static_cast<double>(driveAmt), 0.0, 1.0);
            const double nyquistLimit = sampleRate * 0.45;
            const double fc = std::clamp(static_cast<double>(cutoffHz), 25.0, std::min(20000.0, nyquistLimit));
            const double res = std::clamp(static_cast<double>(resonance), 0.0, 0.94);

            g = std::tan(3.14159265358979323846 * fc / sampleRate);
            k = 2.0 - 1.92 * res;
            a1 = 1.0 / (1.0 + g * (g + k));
            a2 = g * a1;
            a3 = g * a2;
        }

        inline void processStereo(float& inL, float& inR) noexcept
        {
            const double preGain = 1.0 + drive * 2.4;
            const double invGain = 1.0 / (1.0 + drive * 0.65);

            const double xL = (drive > 0.001) ? std::tanh(static_cast<double>(inL) * preGain) * invGain : static_cast<double>(inL);
            const double xR = (drive > 0.001) ? std::tanh(static_cast<double>(inR) * preGain) * invGain : static_cast<double>(inR);

            inL = static_cast<float>(processChannel(xL, ic1eqL, ic2eqL));
            inR = static_cast<float>(processChannel(xR, ic1eqR, ic2eqR));
        }

    private:
        inline double processChannel(double v0, double& ic1eq, double& ic2eq) const noexcept
        {
            const double v3 = v0 - ic2eq;
            const double v1 = a1 * ic1eq + a2 * v3;
            const double v2 = ic2eq + a2 * ic1eq + a3 * v3;
            double n1 = 2.0 * v1 - ic1eq;
            double n2 = 2.0 * v2 - ic2eq;

            // Gentle internal resonance limiting, only above the threshold (as before the port)
            if (std::abs(n1) > 8.0) n1 = std::tanh(n1 * 0.25) * 4.0;
            if (std::abs(n2) > 8.0) n2 = std::tanh(n2 * 0.25) * 4.0;
            ic1eq = (std::abs(n1) < 1.0e-24 || !std::isfinite(n1)) ? 0.0 : n1;
            ic2eq = (std::abs(n2) < 1.0e-24 || !std::isfinite(n2)) ? 0.0 : n2;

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
        double drive = 0.0;
        double g = 0.1, k = 1.8, a1 = 0.5, a2 = 0.05, a3 = 0.005;
        double ic1eqL = 0.0, ic2eqL = 0.0;
        double ic1eqR = 0.0, ic2eqR = 0.0;
    };
}
