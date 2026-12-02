#pragma once
#include <cmath>
#include <algorithm>

namespace strata::dsp
{
    enum class WindowType : int
    {
        Hann = 0,
        BlackmanHarris = 1,
        Tukey = 2,
        Gaussian = 3,
        Perc = 4
    };

    /** Evaluates a smooth, click-free grain envelope at normalized phase t in [0, 1]. */
    inline float evaluateWindow(WindowType type, float t) noexcept
    {
        t = std::clamp(t, 0.0f, 1.0f);
        constexpr float kPi    = 3.14159265358979323846f;
        constexpr float kTwoPi = 6.28318530717958647692f;

        switch (type)
        {
            case WindowType::Hann:
                return 0.5f * (1.0f - std::cos(kTwoPi * t));

            case WindowType::BlackmanHarris:
                // 4-term Blackman-Harris: -92 dB sidelobes, ultra-smooth cinematic fog
                return 0.35875f
                     - 0.48829f * std::cos(kTwoPi * t)
                     + 0.14128f * std::cos(2.0f * kTwoPi * t)
                     - 0.01168f * std::cos(3.0f * kTwoPi * t);

            case WindowType::Tukey:
            {
                // Flat-top cosine taper (alpha = 0.4) — preserves acoustic transients / loops
                constexpr float alpha = 0.4f;
                if (t < alpha * 0.5f)
                    return 0.5f * (1.0f - std::cos(kTwoPi * t / alpha));
                if (t > 1.0f - alpha * 0.5f)
                    return 0.5f * (1.0f - std::cos(kTwoPi * (1.0f - t) / alpha));
                return 1.0f;
            }

            case WindowType::Gaussian:
            {
                // Tapered Gaussian normalized so edges reach 0 cleanly
                const float x = (t - 0.5f) / 0.22f;
                const float g = std::exp(-0.5f * x * x);
                const float edge = std::exp(-0.5f * (0.5f / 0.22f) * (0.5f / 0.22f));
                return std::max(0.0f, (g - edge) / (1.0f - edge));
            }

            case WindowType::Perc:
            {
                // Crisp cinematic pluck / crystalline transient
                if (t < 0.04f)
                    return std::sin((t / 0.04f) * (kPi * 0.5f));
                const float decayPhase = (t - 0.04f) / 0.96f;
                const float env = std::exp(-4.8f * decayPhase);
                // Smooth fade out final 5% to guarantee zero click
                const float tail = (t > 0.95f) ? (1.0f - (t - 0.95f) / 0.05f) : 1.0f;
                return env * tail;
            }
        }
        return 0.5f * (1.0f - std::cos(kTwoPi * t));
    }
}
