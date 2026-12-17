#pragma once

#include <juce_gui_extra/juce_gui_extra.h>
#include "DX7LookAndFeel.h"
#include "../DSP/SynthEngine.h"
#include "nt/BackgroundCache.h"
#include <array>

namespace dxxx {

/**
 * Iconic Glowing Backlit Yamaha DX7 LCD Display with Real-Time
 * Zero-Crossing Triggered Oscilloscope & Voice Telemetry.
 */
class LCDDisplayComponent : public juce::Component {
public:
    explicit LCDDisplayComponent(const SynthEngine& engine) : engine_(engine) {}

    void setPatchInfo(int presetNum, const DXXXPatch& patch) {
        presetNum_ = presetNum;
        patchName_ = patch.name;
        dacMode_   = patch.dacMode;
        algorithm_ = patch.algorithm + 1;
        feedback_  = patch.feedback;
        repaint();
    }

    void refreshTelemetry() {
        engine_.copyScopeBuffer(scope_);
        const int nextVoices = engine_.getActiveVoiceCount();
        const bool silent = nextVoices == 0
            && nt::isAudioSilent(scope_.data(), static_cast<int>(scope_.size()));
        const bool changed = (activeVoices_ != nextVoices);
        activeVoices_ = nextVoices;
        if (!changed && silent && wasSilent_)
            return;
        wasSilent_ = silent;
        repaint();
    }

    void paint(juce::Graphics& g) override {
        auto bounds = getLocalBounds().toFloat();

        g.setColour(juce::Colour(0xFF0A0A0C));
        g.fillRoundedRectangle(bounds, 6.0f);
        auto inner = bounds.reduced(3.0f);

        juce::ColourGradient lcdGrad(juce::Colour(0xFF143129), inner.getX(), inner.getY(),
                                     juce::Colour(0xFF0C1F1A), inner.getRight(), inner.getBottom(), false);
        g.setGradientFill(lcdGrad);
        g.fillRoundedRectangle(inner, 4.0f);

        g.setColour(juce::Colour(0x16000000));
        for (float y = inner.getY() + 2.0f; y < inner.getBottom(); y += 3.0f) {
            g.drawHorizontalLine(static_cast<int>(y), inner.getX() + 1.0f, inner.getRight() - 1.0f);
        }

        auto leftArea = inner.reduced(10.0f, 6.0f);
        auto scopeArea = leftArea.removeFromRight(leftArea.getWidth() * 0.48f);
        leftArea.removeFromRight(8.0f);

        auto line1 = leftArea.removeFromTop(24.0f);
        g.setColour(Colors::LcdGlow);
        g.setFont(juce::FontOptions(juce::Font::getDefaultMonospacedFontName(), 17.5f, juce::Font::bold));
        juce::String numStr = juce::String(presetNum_ + 1).paddedLeft('0', 2);
        g.drawText(numStr + " " + juce::String(patchName_).toUpperCase(), line1, juce::Justification::centredLeft, true);

        auto line2 = leftArea;
        g.setColour(Colors::LcdDimText.brighter(0.35f));
        g.setFont(juce::FontOptions(juce::Font::getDefaultMonospacedFontName(), 11.5f, juce::Font::bold));
        juce::String dacStr = (dacMode_ == DacMode::DX7_MkI_12Bit)  ? "MKI 12-BIT"
                            : (dacMode_ == DacMode::DX7_MkII_16Bit) ? "MKII 16-BIT" : "PURE 32-BIT";
        juce::String status = "ALG:" + juce::String(algorithm_).paddedLeft('0', 2)
                            + " FB:" + juce::String(feedback_)
                            + " | " + dacStr
                            + " | VOX:" + juce::String(activeVoices_).paddedLeft('0', 2);
        g.drawText(status, line2, juce::Justification::centredLeft, true);

        // Live Oscilloscope
        g.setColour(juce::Colour(0xFF0A1A15));
        g.fillRoundedRectangle(scopeArea, 3.0f);
        g.setColour(Colors::LcdDimText.withAlpha(0.35f));
        g.drawRoundedRectangle(scopeArea, 3.0f, 1.0f);
        g.drawHorizontalLine(static_cast<int>(scopeArea.getCentreY()), scopeArea.getX() + 2.0f, scopeArea.getRight() - 2.0f);

        int trigger = 0;
        for (int i = 1; i < SynthEngine::kScopeSize / 2; ++i) {
            if (scope_[i - 1] <= 0.0f && scope_[i] > 0.0f) {
                trigger = i;
                break;
            }
        }

        const int drawPoints = SynthEngine::kScopeSize / 2;
        juce::Path wave;
        for (int i = 0; i < drawPoints; ++i) {
            float x = scopeArea.getX() + 3.0f + (static_cast<float>(i) / static_cast<float>(drawPoints - 1)) * (scopeArea.getWidth() - 6.0f);
            float sample = std::clamp(scope_[trigger + i] * 1.45f, -0.95f, 0.95f);
            float y = scopeArea.getCentreY() - sample * (scopeArea.getHeight() * 0.44f);
            if (i == 0) wave.startNewSubPath(x, y);
            else        wave.lineTo(x, y);
        }

        g.setColour(Colors::LcdGlow.withAlpha(0.28f));
        g.strokePath(wave, juce::PathStrokeType(3.4f));
        g.setColour(Colors::LcdGlow);
        g.strokePath(wave, juce::PathStrokeType(1.5f));

        g.setColour(Colors::TealAccent.withAlpha(0.35f));
        g.drawRoundedRectangle(inner, 4.0f, 1.0f);
    }

private:
    const SynthEngine& engine_;
    std::array<float, SynthEngine::kScopeSize> scope_{};
    int presetNum_ = 0;
    std::string patchName_ = "E.PIANO 1";
    DacMode dacMode_ = DacMode::DX7_MkI_12Bit;
    int algorithm_ = 5;
    int feedback_ = 6;
    int activeVoices_ = 0;
    bool wasSilent_ = false;
};

} // namespace dxxx
