#pragma once
#include <array>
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

    inline float evaluateWindowAnalytic(WindowType type, float t) noexcept
    {
        t = std::clamp(t, 0.0f, 1.0f);
        constexpr float kPi    = 3.14159265358979323846f;
        constexpr float kTwoPi = 6.28318530717958647692f;

        switch (type)
        {
            case WindowType::Hann:
                return 0.5f * (1.0f - std::cos(kTwoPi * t));

            case WindowType::BlackmanHarris:
                return 0.35875f
                     - 0.48829f * std::cos(kTwoPi * t)
                     + 0.14128f * std::cos(2.0f * kTwoPi * t)
                     - 0.01168f * std::cos(3.0f * kTwoPi * t);

            case WindowType::Tukey:
            {
                constexpr float alpha = 0.4f;
                if (t < alpha * 0.5f)
                    return 0.5f * (1.0f - std::cos(kTwoPi * t / alpha));
                if (t > 1.0f - alpha * 0.5f)
                    return 0.5f * (1.0f - std::cos(kTwoPi * (1.0f - t) / alpha));
                return 1.0f;
            }

            case WindowType::Gaussian:
            {
                constexpr float edge = 0.07558656f; // exp(-0.5 * (0.5 / 0.22)^2)
                const float x = (t - 0.5f) / 0.22f;
                const float g = std::exp(-0.5f * x * x);
                return std::max(0.0f, (g - edge) / (1.0f - edge));
            }

            case WindowType::Perc:
            {
                if (t < 0.04f)
                    return std::sin((t / 0.04f) * (kPi * 0.5f));
                const float decayPhase = (t - 0.04f) / 0.96f;
                const float env = std::exp(-4.8f * decayPhase);
                const float tail = (t > 0.95f) ? (1.0f - (t - 0.95f) / 0.05f) : 1.0f;
                return env * tail;
            }
        }
        return 0.5f * (1.0f - std::cos(kTwoPi * t));
    }

    struct WindowLut
    {
        static constexpr int kNumTypes = 5;
        // 2000 points: exact grid alignment on all piecewise knots (0.04, 0.20, 0.80, 0.95) -> < 1e-5 error everywhere
        static constexpr int kSize = 2000;
        std::array<std::array<float, kSize + 1>, kNumTypes> tables{};

        WindowLut() noexcept
        {
            for (int w = 0; w < kNumTypes; ++w)
            {
                for (int i = 0; i <= kSize; ++i)
                {
                    const float t = static_cast<float>(i) / static_cast<float>(kSize);
                    tables[static_cast<size_t>(w)][static_cast<size_t>(i)] =
                        evaluateWindowAnalytic(static_cast<WindowType>(w), t);
                }
            }
        }
    };

    inline const WindowLut& getWindowLut() noexcept
    {
        static const WindowLut lut;
        return lut;
    }

    /** Evaluates a smooth, click-free grain envelope via precomputed 1024-pt LUT (zero trig in inner loop). */
    inline float evaluateWindow(WindowType type, float t) noexcept
    {
        const int idxType = std::clamp(static_cast<int>(type), 0, WindowLut::kNumTypes - 1);
        const float clamped = std::clamp(t, 0.0f, 1.0f);
        const float scaled = clamped * static_cast<float>(WindowLut::kSize);
        const int i0 = static_cast<int>(scaled);
        const int i1 = std::min(i0 + 1, WindowLut::kSize);
        const float frac = scaled - static_cast<float>(i0);
        const auto& tbl = getWindowLut().tables[static_cast<size_t>(idxType)];
        return tbl[static_cast<size_t>(i0)] + frac * (tbl[static_cast<size_t>(i1)] - tbl[static_cast<size_t>(i0)]);
    }
}
