#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

namespace impactx::ui
{

namespace palette
{
    inline const juce::Colour kBgChassis      { 0xFF0E1116 };
    inline const juce::Colour kPanelDark      { 0xFF161A22 };
    inline const juce::Colour kPanelRaised    { 0xFF1E242F };
    inline const juce::Colour kBezelLine      { 0xFF2E3645 };
    inline const juce::Colour kBezelHighlight { 0xFF3F4A5D };

    inline const juce::Colour kEmberOrange    { 0xFFFF6A1A };
    inline const juce::Colour kTungstenAmber  { 0xFFFFB238 };
    inline const juce::Colour kPlasmaCyan     { 0xFF38BDF8 };
    inline const juce::Colour kPeakCrimson    { 0xFFFF3B30 };
    inline const juce::Colour kMeterGreen     { 0xFF34D399 };

    inline const juce::Colour kTextPrimary    { 0xFFF2F5FA };
    inline const juce::Colour kTextSecondary  { 0xFF9AA6B8 };
    inline const juce::Colour kTextMuted      { 0xFF6B7688 };
} // namespace palette

class ImpactLookAndFeel : public juce::LookAndFeel_V4
{
public:
    ImpactLookAndFeel();

    void drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                          float sliderPosProportional, float rotaryStartAngle,
                          float rotaryEndAngle, juce::Slider& slider) override;

    void drawButtonBackground(juce::Graphics& g, juce::Button& button,
                              const juce::Colour& backgroundColour,
                              bool shouldDrawButtonAsHighlighted,
                              bool shouldDrawButtonAsDown) override;

    void drawComboBox(juce::Graphics& g, int width, int height, bool isButtonDown,
                      int buttonX, int buttonY, int buttonW, int buttonH,
                      juce::ComboBox& box) override;

    juce::Font getComboBoxFont(juce::ComboBox& box) override;
    juce::Font getTextButtonFont(juce::TextButton& button, int buttonHeight) override;
};

} // namespace impactx::ui
