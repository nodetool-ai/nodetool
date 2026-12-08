#pragma once

#include "../dsp/PianoParameters.h"
#include <juce_gui_basics/juce_gui_basics.h>
#include <cmath>

namespace physix
{

// Interactive Dispersion Analyzer (Section VII of the treatise):
// Compares cents deviation across harmonics k = 1..24 for:
//   1. Ideal Waveguide:          f_k = k * f_1 (0 cents)
//   2. Physical Stiff / Modal:   f_k = k * f_1 * sqrt(1 + B * k^2) (upward inharmonicity)
//   3. Explicit FDTD Dispersion: w(b) = (2/k) * arcsin(lambda * sin(b*h/2)) (downward numerical dispersion)
class DispersionVisualizer final : public juce::Component
{
public:
    void setState(double f0, double B, double courantLambda, int fdtdGridN, SynthesisParadigm activeParadigm)
    {
        const double nextF0     = std::max(27.5, f0);
        const double nextB      = std::max(0.0, B);
        const double nextLambda = std::clamp(courantLambda, 0.25, 1.0);
        const int    nextGridN  = std::max(6, fdtdGridN);
        if (initialized_ && std::abs(f0_ - nextF0) < 1.0e-3 && std::abs(B_ - nextB) < 1.0e-7
            && std::abs(lambda_ - nextLambda) < 1.0e-4 && gridN_ == nextGridN && paradigm_ == activeParadigm)
            return;
        initialized_ = true;
        f0_       = nextF0;
        B_        = nextB;
        lambda_   = nextLambda;
        gridN_    = nextGridN;
        paradigm_ = activeParadigm;
        repaint();
    }

    void paint(juce::Graphics& g) override
    {
        auto bounds = getLocalBounds().toFloat();
        g.setColour(juce::Colour(0xff141820));
        g.fillRoundedRectangle(bounds, 8.0f);
        g.setColour(juce::Colour(0xff2a3242));
        g.drawRoundedRectangle(bounds.reduced(0.5f), 8.0f, 1.0f);

        auto area = bounds.reduced(12.0f, 10.0f);
        auto header = area.removeFromTop(20.0f);

        g.setColour(juce::Colour(0xffd6deeb));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText("Harmonic Dispersion Analyzer (k = 1..24, cents vs k*f1)", header, juce::Justification::centredLeft);

        auto plot = area.reduced(28.0f, 14.0f);
        plot.removeFromBottom(8.0f);

        // Y range: -150 cents to +250 cents
        constexpr double minCents = -150.0;
        constexpr double maxCents = 250.0;
        constexpr int    maxK     = 24;

        auto mapX = [&](int k) -> float
        {
            return plot.getX() + static_cast<float>(k - 1) / static_cast<float>(maxK - 1) * plot.getWidth();
        };
        auto mapY = [&](double cents) -> float
        {
            const double norm = (std::clamp(cents, minCents, maxCents) - minCents) / (maxCents - minCents);
            return plot.getBottom() - static_cast<float>(norm) * plot.getHeight();
        };

        // Horizontal grid lines
        g.setFont(juce::FontOptions(10.0f));
        for (int c : { -100, 0, 100, 200 })
        {
            const float y = mapY(static_cast<double>(c));
            g.setColour(c == 0 ? juce::Colour(0xff3c4c63) : juce::Colour(0xff202633));
            g.drawHorizontalLine(static_cast<int>(y), plot.getX(), plot.getRight());
            g.setColour(juce::Colour(0xff7f8ea3));
            g.drawText(juce::String(c > 0 ? "+" : "") + juce::String(c) + "c",
                       static_cast<int>(bounds.getX() + 4), static_cast<int>(y - 6), 34, 12,
                       juce::Justification::centredRight);
        }

        // 1. Ideal Waveguide line (0 cents)
        g.setColour(juce::Colour(0xff38bdf8).withAlpha(paradigm_ == SynthesisParadigm::Waveguide ? 0.95f : 0.45f));
        g.drawLine(mapX(1), mapY(0.0), mapX(maxK), mapY(0.0), 1.6f);

        // 2. Physical Euler-Bernoulli Stiff String / Modal curve
        juce::Path modalPath;
        for (int k = 1; k <= maxK; ++k)
        {
            const double ratio = std::sqrt(1.0 + B_ * static_cast<double>(k * k));
            const double cents = 1200.0 * std::log2(ratio);
            const float x = mapX(k);
            const float y = mapY(cents);
            if (k == 1)
                modalPath.startNewSubPath(x, y);
            else
                modalPath.lineTo(x, y);
        }
        g.setColour(juce::Colour(0xfffbbf24).withAlpha(paradigm_ == SynthesisParadigm::Modal ? 1.0f : 0.75f));
        g.strokePath(modalPath, juce::PathStrokeType(2.0f));

        // 3. Explicit FDTD numerical dispersion curve:
        //    w_num(beta) / (c * beta) = arcsin(lambda * sin(beta*h/2)) / (lambda * beta*h/2)
        //    where beta_k * h = k * pi / N
        juce::Path fdtdPath;
        bool started = false;
        for (int k = 1; k <= maxK; ++k)
        {
            const double bh2 = 0.5 * static_cast<double>(k) * kPi / static_cast<double>(gridN_);
            if (bh2 >= 0.49 * kPi)
                break;

            const double arg = std::clamp(lambda_ * std::sin(bh2), -0.999999, 0.999999);
            const double numRatio = std::asin(arg) / std::max(1.0e-9, lambda_ * bh2);
            const double stiffRatio = std::sqrt(1.0 + B_ * static_cast<double>(k * k));
            const double totalRatio = std::max(0.2, numRatio * stiffRatio);
            const double cents = 1200.0 * std::log2(totalRatio);

            const float x = mapX(k);
            const float y = mapY(cents);
            if (!started)
            {
                fdtdPath.startNewSubPath(x, y);
                started = true;
            }
            else
            {
                fdtdPath.lineTo(x, y);
            }
        }
        g.setColour(juce::Colour(0xfff43f5e).withAlpha(paradigm_ == SynthesisParadigm::FDTD ? 1.0f : 0.75f));
        g.strokePath(fdtdPath, juce::PathStrokeType(2.0f));

        // Legend
        auto legend = bounds.removeFromBottom(20.0f).reduced(14.0f, 2.0f);
        auto drawLegendItem = [&](juce::Rectangle<float> r, juce::Colour col, const juce::String& label)
        {
            g.setColour(col);
            g.fillEllipse(r.getX(), r.getCentreY() - 3.5f, 7.0f, 7.0f);
            g.setColour(juce::Colour(0xff9fb0c7));
            g.setFont(juce::FontOptions(10.5f));
            g.drawText(label, r.withTrimmedLeft(11.0f), juce::Justification::centredLeft);
        };

        const float w = legend.getWidth() / 3.0f;
        drawLegendItem(legend.removeFromLeft(w), juce::Colour(0xff38bdf8), "Ideal Waveguide");
        drawLegendItem(legend.removeFromLeft(w), juce::Colour(0xfffbbf24), "Modal / Stiff (B)");
        drawLegendItem(legend, juce::Colour(0xfff43f5e), "FDTD (lambda=" + juce::String(lambda_, 2) + ")");
    }

private:
    double f0_     = 261.63;
    double B_      = 0.00035;
    double lambda_ = 0.94;
    int    gridN_  = 48;
    SynthesisParadigm paradigm_ = SynthesisParadigm::Hybrid;
    bool   initialized_ = false;
};

} // namespace physix
