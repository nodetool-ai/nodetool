#pragma once

#include <juce_gui_basics/juce_gui_basics.h>
#include "../DSP/DrumEngine.h"
#include "DrumXLookAndFeel.h"
#include "nt/BackgroundCache.h"

namespace drumx::ui {

// Real-time stereo waveform oscilloscope + stereo peak meters + Bus Comp GR meter
class OscilloscopeComponent final : public juce::Component {
public:
    explicit OscilloscopeComponent(drumx::DrumEngine& eng) : engine(eng) {}

    void tick() {
        engine.copyScopeData(scopeL.data(), scopeR.data(), kDrawSamples);
        const float nextL = engine.getMeterPeakL() < 1.0e-4f ? 0.0f : engine.getMeterPeakL();
        const float nextR = engine.getMeterPeakR() < 1.0e-4f ? 0.0f : engine.getMeterPeakR();
        const float nextGr = engine.getGainReductionDb() < 0.05f ? 0.0f : engine.getGainReductionDb();
        const bool silent = nextL == 0.0f && nextR == 0.0f && nextGr == 0.0f
            && nt::isAudioSilent(scopeL.data(), kDrawSamples)
            && nt::isAudioSilent(scopeR.data(), kDrawSamples);
        const bool meterChanged = nt::levelChanged(peakL, nextL) || nt::levelChanged(peakR, nextR)
            || std::abs(grDb - nextGr) > 0.05f;
        peakL = nextL;
        peakR = nextR;
        grDb = nextGr;
        if (!meterChanged && silent && wasSilent)
            return;
        wasSilent = silent;
        repaint();
    }

    void paint(juce::Graphics& g) override {
        auto bounds = getLocalBounds().toFloat();
        g.setColour(Palette::bgWell);
        g.fillRoundedRectangle(bounds, 6.0f);
        g.setColour(Palette::border);
        g.drawRoundedRectangle(bounds.reduced(0.5f), 6.0f, 1.0f);

        auto inner = bounds.reduced(6.0f, 5.0f);
        auto meterArea = inner.removeFromRight(46.0f);
        inner.removeFromRight(6.0f);

        // Subtle oscilloscope grid
        g.setColour(Palette::border.withAlpha(0.45f));
        g.drawHorizontalLine(static_cast<int>(inner.getCentreY()), inner.getX(), inner.getRight());
        for (int i = 1; i < 4; ++i) {
            float gx = inner.getX() + inner.getWidth() * (i / 4.0f);
            g.drawVerticalLine(static_cast<int>(gx), inner.getY(), inner.getBottom());
        }

        // Waveform traces (L = warm coral/amber, R = crisp cyan)
        juce::Path pathL, pathR;
        const float midY = inner.getCentreY();
        const float ampY = inner.getHeight() * 0.45f;
        const float dx = inner.getWidth() / static_cast<float>(kDrawSamples - 1);

        for (int i = 0; i < kDrawSamples; ++i) {
            float px = inner.getX() + i * dx;
            float yL = midY - drumx::clampf(scopeL[i], -1.0f, 1.0f) * ampY;
            float yR = midY - drumx::clampf(scopeR[i], -1.0f, 1.0f) * ampY;
            if (i == 0) {
                pathL.startNewSubPath(px, yL);
                pathR.startNewSubPath(px, yR);
            } else {
                pathL.lineTo(px, yL);
                pathR.lineTo(px, yR);
            }
        }

        g.setColour(Palette::accentCyan.withAlpha(0.55f));
        g.strokePath(pathR, juce::PathStrokeType(1.3f));
        g.setColour(Palette::accentAmber.withAlpha(0.28f));
        g.strokePath(pathL, juce::PathStrokeType(3.6f));
        g.setColour(Palette::accentAmber);
        g.strokePath(pathL, juce::PathStrokeType(1.5f));

        // Stereo L/R Peak Meters + GR Meter
        auto drawBar = [&](juce::Rectangle<float> r, float norm, juce::Colour lowC, juce::Colour hiC, bool topDown) {
            g.setColour(Palette::bgPanel);
            g.fillRoundedRectangle(r, 2.0f);
            float h = r.getHeight() * drumx::clampf(norm, 0.0f, 1.0f);
            if (h > 0.5f) {
                auto fillR = topDown ? r.withHeight(h) : r.withY(r.getBottom() - h).withHeight(h);
                juce::ColourGradient grad(hiC, r.getX(), r.getY(), lowC, r.getX(), r.getBottom(), false);
                g.setGradientFill(grad);
                g.fillRoundedRectangle(fillR, 2.0f);
            }
        };

        auto mRow = meterArea;
        float barW = 9.0f;
        float gap = 4.0f;
        auto lblH = 10.0f;
        auto bars = mRow.withTrimmedBottom(lblH);

        auto rL = bars.removeFromLeft(barW);
        bars.removeFromLeft(gap);
        auto rR = bars.removeFromLeft(barW);
        bars.removeFromLeft(gap + 2.0f);
        auto rGr = bars.removeFromLeft(barW + 2.0f);

        float normL = drumx::clampf((drumx::gainToDb(peakL) + 48.0f) / 48.0f, 0.0f, 1.0f);
        float normR = drumx::clampf((drumx::gainToDb(peakR) + 48.0f) / 48.0f, 0.0f, 1.0f);
        float normGr = drumx::clampf(grDb / 14.0f, 0.0f, 1.0f);

        drawBar(rL, normL, Palette::accentGreen, Palette::accentCoral, false);
        drawBar(rR, normR, Palette::accentGreen, Palette::accentCoral, false);
        drawBar(rGr, normGr, Palette::accentAmber, Palette::accentCoral, true);

        g.setColour(Palette::textMuted);
        g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
        g.drawText("L", rL.withY(bars.getBottom() + 1.0f).withHeight(lblH), juce::Justification::centred);
        g.drawText("R", rR.withY(bars.getBottom() + 1.0f).withHeight(lblH), juce::Justification::centred);
        g.drawText("GR", rGr.withY(bars.getBottom() + 1.0f).withHeight(lblH), juce::Justification::centred);
    }

private:
    static constexpr int kDrawSamples = 256;
    drumx::DrumEngine& engine;
    std::array<float, kDrawSamples> scopeL{};
    std::array<float, kDrawSamples> scopeR{};
    float peakL = 0.0f, peakR = 0.0f, grDb = 0.0f;
    bool wasSilent = false;
};

} // namespace drumx::ui
