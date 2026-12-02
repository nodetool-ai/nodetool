#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

namespace junox::ui
{

// Authentic Roland Juno-60 Hardware Color Palette
namespace Palette
{
    inline const juce::Colour panelBg        { 0xFF1D2025 };
    inline const juce::Colour panelInset     { 0xFF15181C };
    inline const juce::Colour panelHighlight { 0xFF2B3038 };
    inline const juce::Colour rolandRed      { 0xFFD93B2B };
    inline const juce::Colour rolandRedDark  { 0xFF8F2117 };
    inline const juce::Colour rolandBlue     { 0xFF3993D0 };
    inline const juce::Colour rolandBlueDark { 0xFF1F5D8A };
    inline const juce::Colour rolandCream    { 0xFFE6D7AE };
    inline const juce::Colour rolandOrange   { 0xFFE58A2E };
    inline const juce::Colour silkscreen     { 0xFFE4E7EC };
    inline const juce::Colour silkscreenDim  { 0xFF939BA8 };
    inline const juce::Colour ledRedOn       { 0xFFFF3A26 };
    inline const juce::Colour ledRedOff      { 0xFF3D1310 };
    inline const juce::Colour ledAmberOn     { 0xFFFFB732 };
    inline const juce::Colour scopePhosphor  { 0xFF5CE1E6 };
    inline const juce::Colour woodLight      { 0xFF6B3C22 };
    inline const juce::Colour woodMid        { 0xFF4A2614 };
    inline const juce::Colour woodDark       { 0xFF291309 };
}

class JunoLookAndFeel final : public juce::LookAndFeel_V4
{
public:
    JunoLookAndFeel();

    void drawLinearSlider(juce::Graphics& g,
                          int x, int y, int width, int height,
                          float sliderPos, float minSliderPos, float maxSliderPos,
                          juce::Slider::SliderStyle style,
                          juce::Slider& slider) override;

    void drawRotarySlider(juce::Graphics& g,
                          int x, int y, int width, int height,
                          float sliderPosProportional,
                          float rotaryStartAngle, float rotaryEndAngle,
                          juce::Slider& slider) override;

    void drawComboBox(juce::Graphics& g,
                      int width, int height, bool isButtonDown,
                      int buttonX, int buttonY, int buttonW, int buttonH,
                      juce::ComboBox& box) override;

    void drawPopupMenuBackground(juce::Graphics& g, int width, int height) override;
    void drawPopupMenuItem(juce::Graphics& g, const juce::Rectangle<int>& area,
                           bool isSeparator, bool isActive, bool isHighlighted,
                           bool isTicked, bool hasSubMenu,
                           const juce::String& text, const juce::String& shortcutKeyText,
                           const juce::Drawable* icon, const juce::Colour* textColour) override;

private:
    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(JunoLookAndFeel)
};

} // namespace junox::ui
