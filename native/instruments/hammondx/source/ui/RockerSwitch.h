#pragma once

#include <JuceHeader.h>
#include "HammondLookAndFeel.h"

namespace hammondx {

// Authentic tilting B-3 Bakelite rocker tablet switch (ivory cream / warm charcoal)
class RockerSwitch : public juce::ToggleButton {
public:
    RockerSwitch(const juce::String& title, const juce::String& offText = "OFF", const juce::String& onText = "ON")
        : title_(title), offText_(offText), onText_(onText)
    {
        setClickingTogglesState(true);
    }

    void paintButton(juce::Graphics& g, bool shouldDrawButtonAsHighlighted, bool /*shouldDrawButtonAsDown*/) override {
        auto bounds = getLocalBounds().toFloat();
        const bool on = getToggleState();

        // Top title label
        g.setColour(Palette::mutedText);
        g.setFont(juce::Font(juce::FontOptions(9.5f, juce::Font::bold)));
        g.drawFittedText(title_, juce::Rectangle<int>(0, 0, getWidth(), 13),
                         juce::Justification::centred, 1);

        // Recessed tablet housing
        auto housing = bounds.withTrimmedTop(14.0f).reduced(2.0f, 1.0f);
        g.setColour(juce::Colour(0xFF0E0B09));
        g.fillRoundedRectangle(housing, 4.0f);
        g.setColour(Palette::panelBorder);
        g.drawRoundedRectangle(housing, 4.0f, 1.0f);

        // Tilting Bakelite tablet inside housing
        auto tablet = housing.reduced(2.5f);
        juce::Colour topCol = on ? juce::Colour(0xFFE7D8B9) : juce::Colour(0xFF3E3630);
        juce::Colour botCol = on ? juce::Colour(0xFFF6ECD7) : juce::Colour(0xFF28221E);
        if (shouldDrawButtonAsHighlighted) {
            topCol = topCol.brighter(0.08f);
            botCol = botCol.brighter(0.08f);
        }

        juce::ColourGradient grad(topCol, tablet.getX(), tablet.getY(),
                                  botCol, tablet.getX(), tablet.getBottom(), false);
        g.setGradientFill(grad);
        g.fillRoundedRectangle(tablet, 3.0f);

        // 3D tilt lip highlight (bottom lit when ON/pressed down, top lit when OFF)
        g.setColour(on ? Palette::amberGlow : juce::Colours::white.withAlpha(0.12f));
        if (on) {
            g.fillRoundedRectangle(tablet.getX() + 3.0f, tablet.getBottom() - 3.5f,
                                   tablet.getWidth() - 6.0f, 2.5f, 1.2f);
        } else {
            g.fillRoundedRectangle(tablet.getX() + 3.0f, tablet.getY() + 1.5f,
                                   tablet.getWidth() - 6.0f, 2.0f, 1.0f);
        }

        // Crisp tablet text
        g.setColour(on ? juce::Colour(0xFF24160C) : Palette::ivoryText.withAlpha(0.75f));
        g.setFont(juce::Font(juce::FontOptions(10.0f, juce::Font::bold)));
        g.drawFittedText(on ? onText_ : offText_, tablet.toNearestInt(),
                         juce::Justification::centred, 1);
    }

private:
    juce::String title_;
    juce::String offText_;
    juce::String onText_;
};

} // namespace hammondx
