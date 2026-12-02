#pragma once

#include <JuceHeader.h>

namespace hammondx {

// Vintage 1958 Hammond B-3 color palette
namespace Palette {
    inline const juce::Colour mahoganyDark  { 0xFF2B130A };
    inline const juce::Colour mahoganyMid   { 0xFF4A2112 };
    inline const juce::Colour mahoganyLight { 0xFF6B321B };
    inline const juce::Colour panelBg       { 0xFF1A1613 };
    inline const juce::Colour panelCard     { 0xFF231D19 };
    inline const juce::Colour panelBorder   { 0xFF3E3128 };
    inline const juce::Colour brassGold     { 0xFFD9A756 };
    inline const juce::Colour amberGlow     { 0xFFF29D38 };
    inline const juce::Colour ivoryText     { 0xFFF2E6D0 };
    inline const juce::Colour mutedText     { 0xFFA89882 };
    inline const juce::Colour brownBar      { 0xFF7B3F1D };
    inline const juce::Colour whiteBar      { 0xFFEFE4CE };
    inline const juce::Colour blackBar      { 0xFF23201E };
    inline const juce::Colour jewelRed      { 0xFFD93829 };
    inline const juce::Colour jewelGreen    { 0xFF4FB864 };
}

class HammondLookAndFeel : public juce::LookAndFeel_V4 {
public:
    HammondLookAndFeel();

    void drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                          float sliderPosProportional, float rotaryStartAngle,
                          float rotaryEndAngle, juce::Slider& slider) override;

    void drawComboBox(juce::Graphics& g, int width, int height, bool isButtonDown,
                      int buttonX, int buttonY, int buttonW, int buttonH,
                      juce::ComboBox& box) override;

    void drawPopupMenuBackground(juce::Graphics& g, int width, int height) override;
};

} // namespace hammondx
