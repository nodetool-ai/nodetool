#pragma once

#include <juce_gui_basics/juce_gui_basics.h>
#include "../PluginProcessor.h"
#include "RhodesLookAndFeel.h"
#include "nt/BackgroundCache.h"

#include <array>
#include <cmath>

namespace rhodex::ui {

// ==============================================================================
// Live Phosphor Stereo Oscilloscope + Suitcase Optical Tremolo Lamps + Telemetry
// ==============================================================================
class ScopeVisualizer : public juce::Component {
public:
    explicit ScopeVisualizer(RhodexAudioProcessor& proc) : processor(proc) {}

    void refreshFromProcessor() {
        processor.copyScopeBuffer(bufL, bufR);
        const float nextLampL = processor.getLampL();
        const float nextLampR = processor.getLampR();
        const int nextVoices = processor.getActiveVoices();
        const bool nextSustain = processor.isSustainPedalDown();
        const bool nextTremOn = processor.isTremoloEnabled();
        const bool silent = nextVoices == 0
            && nt::isAudioSilent(bufL.data(), RhodexAudioProcessor::kScopeSize)
            && nt::isAudioSilent(bufR.data(), RhodexAudioProcessor::kScopeSize);
        const bool lampsChanged = nextTremOn
            && (std::abs(nextLampL - lampL) > 0.02f || std::abs(nextLampR - lampR) > 0.02f);
        const bool metaChanged = (voices != nextVoices) || (sustain != nextSustain)
            || (tremOn != nextTremOn) || lampsChanged;
        lampL = nextLampL;
        lampR = nextLampR;
        voices = nextVoices;
        sustain = nextSustain;
        tremOn = nextTremOn;
        if (!metaChanged && silent && wasSilent)
            return;
        wasSilent = silent;
        repaint();
    }

    void paint(juce::Graphics& g) override {
        const auto bounds = getLocalBounds().toFloat();

        // Recessed dark amber-tinted CRT / pickup window
        g.setColour(juce::Colour(0xFF0B0C0F));
        g.fillRoundedRectangle(bounds, 6.0f);
        g.setColour(juce::Colour(Palette::kPanelBorder));
        g.drawRoundedRectangle(bounds.reduced(0.5f), 6.0f, 1.1f);

        const auto inner = bounds.reduced(8.0f, 6.0f);
        const auto scopeArea = inner.withTrimmedTop(16.0f);

        // Subtle oscilloscope graticule grid
        g.setColour(juce::Colour(Palette::kAmber).withAlpha(0.08f));
        const float midY = scopeArea.getCentreY();
        g.drawHorizontalLine(static_cast<int>(midY), scopeArea.getX(), scopeArea.getRight());
        for (int i = 1; i < 8; ++i) {
            float gx = scopeArea.getX() + scopeArea.getWidth() * (static_cast<float>(i) / 8.0f);
            g.drawVerticalLine(static_cast<int>(gx), scopeArea.getY(), scopeArea.getBottom());
        }

        // Top telemetry strip: Voices, Sustain LED, and Dual Suitcase Optical Lamps
        g.setFont(juce::FontOptions(10.0f, juce::Font::bold));
        g.setColour(juce::Colour(Palette::kMutedText));
        g.drawText("TINE & PICKUP OUTPUT",
                   juce::Rectangle<float>(inner.getX(), inner.getY(), 145.0f, 14.0f),
                   juce::Justification::centredLeft);

        // Active voices badge
        g.setColour(juce::Colour(Palette::kIvory).withAlpha(0.85f));
        g.drawText("VOICES " + juce::String(voices) + "/32",
                   juce::Rectangle<float>(inner.getCentreX() - 48.0f, inner.getY(), 86.0f, 14.0f),
                   juce::Justification::centred);

        // Sustain indicator
        const float susX = inner.getRight() - 122.0f;
        const float susY = inner.getY() + 7.0f;
        g.setColour(sustain ? juce::Colour(Palette::kAmberGlow) : juce::Colour(0xFF34363E));
        g.fillEllipse(susX, susY - 3.5f, 7.0f, 7.0f);
        g.setColour(juce::Colour(sustain ? Palette::kIvory : Palette::kMutedText));
        g.drawText("SUS", juce::Rectangle<float>(susX + 9.0f, inner.getY(), 30.0f, 14.0f),
                   juce::Justification::centredLeft);

        // Suitcase Optical Tremolo Lamps (L & R incandescent bulbs!)
        auto drawLamp = [&](float cx, float cy, float brightness, const char* lbl) {
            float b = tremOn ? juce::jlimit(0.08f, 1.0f, brightness) : 0.08f;
            if (tremOn && b > 0.15f) {
                g.setColour(juce::Colour(Palette::kAmber).withAlpha(b * 0.42f));
                g.fillEllipse(cx - 9.0f, cy - 9.0f, 18.0f, 18.0f);
            }
            g.setColour(juce::Colour(0xFF2B2216).interpolatedWith(juce::Colour(Palette::kAmberGlow), b));
            g.fillEllipse(cx - 4.5f, cy - 4.5f, 9.0f, 9.0f);
            g.setColour(juce::Colour(Palette::kMutedText));
            g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
            g.drawText(lbl, juce::Rectangle<float>(cx + 6.0f, cy - 6.0f, 12.0f, 12.0f), juce::Justification::centredLeft);
        };
        drawLamp(inner.getRight() - 62.0f, susY, lampL, "L");
        drawLamp(inner.getRight() - 26.0f, susY, lampR, "R");

        // Trigger-stabilized stereo waveform trace (find rising zero-crossing near start)
        int startIdx = 0;
        for (int i = 1; i < RhodexAudioProcessor::kScopeSize / 2; ++i) {
            float prev = 0.5f * (bufL[static_cast<size_t>(i - 1)] + bufR[static_cast<size_t>(i - 1)]);
            float curr = 0.5f * (bufL[static_cast<size_t>(i)] + bufR[static_cast<size_t>(i)]);
            if (prev <= 0.0f && curr > 0.0f) {
                startIdx = i;
                break;
            }
        }

        const int drawPoints = RhodexAudioProcessor::kScopeSize / 2;
        const float ampH = scopeArea.getHeight() * 0.45f;

        juce::Path pathL, pathR;
        for (int i = 0; i < drawPoints; ++i) {
            float x = scopeArea.getX() + (static_cast<float>(i) / static_cast<float>(drawPoints - 1)) * scopeArea.getWidth();
            float yL = midY - juce::jlimit(-1.0f, 1.0f, bufL[static_cast<size_t>(startIdx + i)] * 1.15f) * ampH;
            float yR = midY - juce::jlimit(-1.0f, 1.0f, bufR[static_cast<size_t>(startIdx + i)] * 1.15f) * ampH;
            if (i == 0) {
                pathL.startNewSubPath(x, yL);
                pathR.startNewSubPath(x, yR);
            } else {
                pathL.lineTo(x, yL);
                pathR.lineTo(x, yR);
            }
        }

        // Warm dual-phosphor glow
        g.setColour(juce::Colour(Palette::kAmber).withAlpha(0.22f));
        g.strokePath(pathL, juce::PathStrokeType(4.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(juce::Colour(0xFFE07D3C).withAlpha(0.68f));
        g.strokePath(pathR, juce::PathStrokeType(1.4f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(juce::Colour(Palette::kAmberGlow));
        g.strokePath(pathL, juce::PathStrokeType(1.7f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    }

private:
    RhodexAudioProcessor& processor;
    std::array<float, RhodexAudioProcessor::kScopeSize> bufL{};
    std::array<float, RhodexAudioProcessor::kScopeSize> bufR{};
    float lampL = 0.5f;
    float lampR = 0.5f;
    int voices = 0;
    bool sustain = false;
    bool tremOn = true;
    bool wasSilent = false;
};

// ==============================================================================
// Compact Vintage Stereo LED Output Meter
// ==============================================================================
class StereoLedMeter : public juce::Component {
public:
    void setLevels(float l, float r) {
        const float nextL = l < 1.0e-4f ? 0.0f : l;
        const float nextR = r < 1.0e-4f ? 0.0f : r;
        if (!nt::levelChanged(levelL, nextL) && !nt::levelChanged(levelR, nextR))
            return;
        levelL = nextL;
        levelR = nextR;
        repaint();
    }

    void paint(juce::Graphics& g) override {
        const auto b = getLocalBounds().toFloat();
        g.setColour(juce::Colour(0xFF0E0F12));
        g.fillRoundedRectangle(b, 3.0f);

        auto drawBar = [&](juce::Rectangle<float> bar, float lvl) {
            float db = 20.0f * std::log10(std::max(lvl, 1e-5f));
            float norm = juce::jlimit(0.0f, 1.0f, (db + 48.0f) / 48.0f);
            constexpr int kSegs = 12;
            const float segW = (bar.getWidth() - static_cast<float>(kSegs - 1) * 1.5f) / static_cast<float>(kSegs);
            for (int i = 0; i < kSegs; ++i) {
                float thresh = static_cast<float>(i + 1) / static_cast<float>(kSegs);
                bool lit = norm >= (thresh - 0.05f);
                juce::Colour col = (i >= 10) ? juce::Colour(Palette::kWarmRed)
                                 : (i >= 7)  ? juce::Colour(Palette::kAmberGlow)
                                             : juce::Colour(0xFF66B86B);
                g.setColour(lit ? col : col.withAlpha(0.14f));
                g.fillRoundedRectangle(bar.getX() + static_cast<float>(i) * (segW + 1.5f),
                                       bar.getY(), segW, bar.getHeight(), 1.2f);
            }
        };

        auto inner = b.reduced(3.0f, 3.0f);
        drawBar(inner.removeFromTop(inner.getHeight() * 0.44f), levelL);
        inner.removeFromTop(2.0f);
        drawBar(inner, levelR);
    }

private:
    float levelL = 0.0f;
    float levelR = 0.0f;
};

} // namespace rhodex::ui
