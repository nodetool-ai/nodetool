#pragma once

#include "../PluginProcessor.h"
#include "BassLookAndFeel.h"

namespace bassx::ui {

class PresetBar : public juce::Component
{
public:
    explicit PresetBar(BassXAudioProcessor& proc)
        : processor(proc)
    {
        prevButton.setButtonText("<");
        nextButton.setButtonText(">");
        auditionButton.setButtonText("PLUCK E1");

        const auto& presets = processor.getPresets();
        for (int i = 0; i < static_cast<int>(presets.size()); ++i)
        {
            const auto& p = presets[static_cast<size_t>(i)];
            presetCombo.addItem(juce::String(p.name) + "  [" + juce::String(p.category) + "]", i + 1);
        }
        presetCombo.setSelectedId(processor.getCurrentPresetIndex() + 1, juce::dontSendNotification);

        presetCombo.onChange = [this]
        {
            const int idx = presetCombo.getSelectedId() - 1;
            if (idx >= 0)
                processor.applyPreset(idx);
        };

        prevButton.onClick = [this]
        {
            const int count = static_cast<int>(processor.getPresets().size());
            const int next = (processor.getCurrentPresetIndex() - 1 + count) % count;
            processor.applyPreset(next);
            presetCombo.setSelectedId(next + 1, juce::dontSendNotification);
        };

        nextButton.onClick = [this]
        {
            const int count = static_cast<int>(processor.getPresets().size());
            const int next = (processor.getCurrentPresetIndex() + 1) % count;
            processor.applyPreset(next);
            presetCombo.setSelectedId(next + 1, juce::dontSendNotification);
        };

        auditionButton.onStateChange = [this]
        {
            const bool down = auditionButton.isDown();
            if (down && !auditionHeld)
            {
                auditionHeld = true;
                processor.triggerNoteFromUI(28, 0.90f); // Open E1!
            }
            else if (!down && auditionHeld)
            {
                auditionHeld = false;
                processor.releaseNoteFromUI(28);
            }
        };

        addAndMakeVisible(prevButton);
        addAndMakeVisible(presetCombo);
        addAndMakeVisible(nextButton);
        addAndMakeVisible(auditionButton);
    }

    void syncFromProcessor()
    {
        const int idx = processor.getCurrentPresetIndex();
        if (presetCombo.getSelectedId() != idx + 1)
            presetCombo.setSelectedId(idx + 1, juce::dontSendNotification);
    }

    void paint(juce::Graphics& g) override
    {
        const auto b = getLocalBounds().toFloat();
        juce::ColourGradient grad(juce::Colour(0xff1c2028), 0.0f, 0.0f,
                                  juce::Colour(0xff12151a), 0.0f, b.getBottom(), false);
        g.setGradientFill(grad);
        g.fillRect(b);

        // Brand emblem on left
        g.setColour(Palette::amber);
        g.setFont(juce::FontOptions(22.0f, juce::Font::bold));
        g.drawText("BASSX", 16, 4, 92, 26, juce::Justification::centredLeft, false);

        g.setColour(Palette::textMuted);
        g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
        g.drawText("PHYSICAL MODELING BASS SIMULATOR", 17, 29, 230, 14, juce::Justification::centredLeft, false);

        // Zero-sample badge
        const juce::Rectangle<float> badge(108.0f, 9.0f, 134.0f, 17.0f);
        g.setColour(Palette::amber.withAlpha(0.14f));
        g.fillRoundedRectangle(badge, 4.0f);
        g.setColour(Palette::amber.withAlpha(0.55f));
        g.drawRoundedRectangle(badge, 4.0f, 1.0f);
        g.setColour(Palette::amberGlow);
        g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
        g.drawText("100% DSP | NO SAMPLES", badge, juce::Justification::centred, false);

        g.setColour(Palette::panelBorder);
        g.drawHorizontalLine(getHeight() - 1, 0.0f, b.getWidth());
    }

    void resized() override
    {
        auto right = getLocalBounds().reduced(14, 10);
        auditionButton.setBounds(right.removeFromRight(86));
        right.removeFromRight(10);
        nextButton.setBounds(right.removeFromRight(28));
        right.removeFromRight(4);
        presetCombo.setBounds(right.removeFromRight(280));
        right.removeFromRight(4);
        prevButton.setBounds(right.removeFromRight(28));
    }

private:
    BassXAudioProcessor& processor;
    juce::TextButton prevButton, nextButton, auditionButton;
    juce::ComboBox presetCombo;
    bool auditionHeld = false;
};

} // namespace bassx::ui
