#pragma once

#include "../PluginProcessor.h"
#include "BassLookAndFeel.h"
#include "nt/BackgroundCache.h"

#include <array>
#include <cmath>

namespace bassx::ui {

// Real-time warm amber oscilloscope & optical compressor gain-reduction + stereo peak meters.
class OscilloscopeView : public juce::Component
{
public:
    explicit OscilloscopeView(BassXAudioProcessor& proc)
        : processor(proc)
    {
        scopeData.fill(0.0f);
    }

    void update(const BassXAudioProcessor::TelemetrySnapshot& snap)
    {
        processor.copyScopeBuffer(scopeData);
        const float nextL = std::max(snap.outputPeakL, peakL * 0.86f);
        const float nextR = std::max(snap.outputPeakR, peakR * 0.86f);
        const float nextGR = std::max(snap.compGainReductionDb, compGR * 0.85f);
        peakL = nextL < 1.0e-4f ? 0.0f : nextL;
        peakR = nextR < 1.0e-4f ? 0.0f : nextR;
        compGR = nextGR < 0.05f ? 0.0f : nextGR;
        const bool silent = peakL == 0.0f && peakR == 0.0f && compGR == 0.0f
            && nt::isAudioSilent(scopeData.data(), static_cast<int>(scopeData.size()));
        if (silent && wasSilent)
            return;
        wasSilent = silent;
        repaint();
    }

    void paint(juce::Graphics& g) override
    {
        const auto bounds = getLocalBounds().toFloat().reduced(1.0f);
        g.setColour(juce::Colour(0xff0d1014));
        g.fillRoundedRectangle(bounds, 8.0f);

        // Split into waveform display (left) and GR + Peak meters (right 52 px)
        auto meterArea = bounds.withLeft(bounds.getRight() - 56.0f).reduced(5.0f, 8.0f);
        auto scopeArea = bounds.withRight(meterArea.getX() - 4.0f).reduced(8.0f, 8.0f);

        // Subtle CRT graticule grid
        g.setColour(Palette::panelBorder.withAlpha(0.45f));
        g.drawHorizontalLine(static_cast<int>(scopeArea.getCentreY()), scopeArea.getX(), scopeArea.getRight());
        g.drawHorizontalLine(static_cast<int>(scopeArea.getY() + scopeArea.getHeight() * 0.25f), scopeArea.getX(), scopeArea.getRight());
        g.drawHorizontalLine(static_cast<int>(scopeArea.getY() + scopeArea.getHeight() * 0.75f), scopeArea.getX(), scopeArea.getRight());

        // Trigger-stabilized waveform search (rising zero-crossing in first half of ring)
        int startIdx = 0;
        for (int i = 1; i < BassXAudioProcessor::kScopeSize / 2; ++i)
        {
            if (scopeData[static_cast<size_t>(i - 1)] <= 0.0f && scopeData[static_cast<size_t>(i)] > 0.0f)
            {
                startIdx = i;
                break;
            }
        }

        const int drawCount = BassXAudioProcessor::kScopeSize / 2;
        juce::Path trace;
        const float midY = scopeArea.getCentreY();
        const float halfH = scopeArea.getHeight() * 0.45f;

        for (int i = 0; i < drawCount; ++i)
        {
            const float x = scopeArea.getX() + (static_cast<float>(i) / static_cast<float>(drawCount - 1)) * scopeArea.getWidth();
            const float v = std::max(-1.0f, std::min(1.0f, scopeData[static_cast<size_t>(startIdx + i)] * 1.15f));
            const float y = midY - v * halfH;
            if (i == 0) trace.startNewSubPath(x, y);
            else trace.lineTo(x, y);
        }

        // Glow trace
        g.setColour(Palette::amber.withAlpha(0.24f));
        g.strokePath(trace, juce::PathStrokeType(5.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(Palette::amberGlow);
        g.strokePath(trace, juce::PathStrokeType(1.8f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        g.setColour(Palette::textMuted);
        g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        g.drawText("OUTPUT SCOPE", scopeArea.getX(), scopeArea.getY() - 2.0f, 90.0f, 12.0f, juce::Justification::centredLeft, false);

        // Right-side vertical bars: GR (amber/copper from top down), L, R (teal/amber bottom up)
        const float barW = 10.0f;
        const float gap = 6.0f;
        const float barTop = meterArea.getY() + 14.0f;
        const float barH = meterArea.getHeight() - 16.0f;

        auto drawMeterBar = [&](float bx, float norm, juce::Colour col, const char* lbl, bool topDown)
        {
            const juce::Rectangle<float> track(bx, barTop, barW, barH);
            g.setColour(juce::Colour(0xff1a1e25));
            g.fillRoundedRectangle(track, 3.0f);

            const float fillH = std::max(0.0f, std::min(1.0f, norm)) * barH;
            if (fillH > 0.5f)
            {
                const auto fillRect = topDown
                    ? juce::Rectangle<float>(bx, barTop, barW, fillH)
                    : juce::Rectangle<float>(bx, barTop + barH - fillH, barW, fillH);
                g.setColour(col);
                g.fillRoundedRectangle(fillRect, 3.0f);
            }

            g.setColour(Palette::textMuted);
            g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
            g.drawText(lbl, juce::Rectangle<float>(bx - 3.0f, meterArea.getY(), barW + 6.0f, 12.0f),
                       juce::Justification::centred, false);
        };

        const float grNorm = std::min(1.0f, compGR / 16.0f);
        const float normL = std::min(1.0f, std::pow(peakL, 0.65f));
        const float normR = std::min(1.0f, std::pow(peakR, 0.65f));

        drawMeterBar(meterArea.getX(),                   grNorm, Palette::copper, "GR", true);
        drawMeterBar(meterArea.getX() + (barW + gap),    normL,  peakL > 0.92f ? Palette::copper : Palette::teal, "L", false);
        drawMeterBar(meterArea.getX() + 2 * (barW + gap),normR,  peakR > 0.92f ? Palette::copper : Palette::teal, "R", false);

        g.setColour(Palette::panelBorder);
        g.drawRoundedRectangle(bounds, 8.0f, 1.0f);
    }

private:
    BassXAudioProcessor& processor;
    std::array<float, BassXAudioProcessor::kScopeSize> scopeData;
    float peakL = 0.0f;
    float peakR = 0.0f;
    float compGR = 0.0f;
    bool wasSilent = false;
};

} // namespace bassx::ui
