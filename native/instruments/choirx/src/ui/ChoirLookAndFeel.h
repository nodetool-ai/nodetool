#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

namespace choirx
{

namespace Palette
{
inline const juce::Colour bgDeep       { 0xFF0C0E13 };
inline const juce::Colour bgChassisTop { 0xFF161A23 };
inline const juce::Colour bgChassisBot { 0xFF0E1118 };
inline const juce::Colour bgCard       { 0xFF151922 };
inline const juce::Colour bgCardHeader { 0xFF1A1F2B };
inline const juce::Colour bgWell       { 0xFF0A0C11 };
inline const juce::Colour borderSubtle { 0xFF272E3D };
inline const juce::Colour borderGold   { 0xFF7D6337 };
inline const juce::Colour gold         { 0xFFD8B26E };
inline const juce::Colour goldBright   { 0xFFF3DAA6 };
inline const juce::Colour amber        { 0xFFE38B40 };
inline const juce::Colour crimson      { 0xFFC84B3E };
inline const juce::Colour ivory        { 0xFFEEE8DC };
inline const juce::Colour textMuted    { 0xFF8C94A4 };
inline const juce::Colour textDim      { 0xFF5F6778 };
} // namespace Palette

class ChoirLookAndFeel : public juce::LookAndFeel_V4
{
public:
    ChoirLookAndFeel();

    void drawRotarySlider(juce::Graphics& g,
                          int x, int y, int width, int height,
                          float sliderPosProportional,
                          float rotaryStartAngle,
                          float rotaryEndAngle,
                          juce::Slider& slider) override;

    void drawComboBox(juce::Graphics& g,
                      int width, int height,
                      bool isButtonDown,
                      int buttonX, int buttonY, int buttonW, int buttonH,
                      juce::ComboBox& box) override;

    void drawPopupMenuBackground(juce::Graphics& g, int width, int height) override;

    void drawButtonBackground(juce::Graphics& g,
                              juce::Button& button,
                              const juce::Colour& backgroundColour,
                              bool shouldDrawButtonAsHighlighted,
                              bool shouldDrawButtonAsDown) override;
};

} // namespace choirx
