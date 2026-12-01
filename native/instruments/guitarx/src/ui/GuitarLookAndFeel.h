#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

namespace guitarx
{

namespace Palette
{
    // Warm vintage sunburst / tweed & charcoal guitar-studio palette
    inline const juce::Colour bgCharcoal      { 0xFF141210 };
    inline const juce::Colour tolexDark       { 0xFF1D1916 };
    inline const juce::Colour tweedPanel      { 0xFF28211B };
    inline const juce::Colour tweedBorder     { 0xFF4A3B2C };
    inline const juce::Colour ampFaceplate    { 0xFF231D18 };
    inline const juce::Colour brushedGold     { 0xFFD8A657 };
    inline const juce::Colour sunburstAmber   { 0xFFE58C35 };
    inline const juce::Colour sunburstRed     { 0xFFB84323 };
    inline const juce::Colour creamText       { 0xFFF2E7D3 };
    inline const juce::Colour mutedCream      { 0xFFB5A48B };
    inline const juce::Colour subtleLabel     { 0xFF8C7B66 };

    // Rosewood fretboard
    inline const juce::Colour rosewoodDark    { 0xFF24140D };
    inline const juce::Colour rosewoodMid     { 0xFF3A2015 };
    inline const juce::Colour pearlInlay      { 0xFFE6DCC8 };
    inline const juce::Colour fretWire        { 0xFFC5BEB2 };
    inline const juce::Colour nutIvory        { 0xFFE8DFC5 };

    // Boutique Stompbox Enclosure Palettes
    inline const juce::Colour pedalTremBg     { 0xFF173A3B };
    inline const juce::Colour pedalTremAccent { 0xFF4AD2C8 };

    inline const juce::Colour pedalChorusBg     { 0xFF1B2B47 };
    inline const juce::Colour pedalChorusAccent { 0xFF66A8F5 };

    inline const juce::Colour pedalDelayBg     { 0xFF422814 };
    inline const juce::Colour pedalDelayAccent { 0xFFF09D42 };

    inline const juce::Colour pedalReverbBg     { 0xFF421A22 };
    inline const juce::Colour pedalReverbAccent { 0xFFEF6B78 };
}

class GuitarLookAndFeel : public juce::LookAndFeel_V4
{
public:
    GuitarLookAndFeel();

    void drawRotarySlider(juce::Graphics& g,
                          int x, int y, int width, int height,
                          float sliderPosProportional,
                          float rotaryStartAngle,
                          float rotaryEndAngle,
                          juce::Slider& slider) override;

    void drawComboBox(juce::Graphics& g, int width, int height, bool isButtonDown,
                      int buttonX, int buttonY, int buttonW, int buttonH,
                      juce::ComboBox& box) override;

    void drawButtonBackground(juce::Graphics& g, juce::Button& button,
                              const juce::Colour& backgroundColour,
                              bool shouldDrawButtonAsHighlighted,
                              bool shouldDrawButtonAsDown) override;

    void drawButtonText(juce::Graphics& g, juce::TextButton& button,
                        bool shouldDrawButtonAsHighlighted,
                        bool shouldDrawButtonAsDown) override;
};

} // namespace guitarx
