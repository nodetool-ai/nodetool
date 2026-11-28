#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

namespace worldx::ui
{

// Artisanal Warm-Sandstone, Burnished Bronze, Terracotta & Deep Ink-Ebony Palette
namespace palette
{
    inline const juce::Colour ebonyBg       {0xff14110f};
    inline const juce::Colour ebonyDeep     {0xff0e0c0a};
    inline const juce::Colour panelCard     {0xff1e1814};
    inline const juce::Colour panelCardHi   {0xff28201b};
    inline const juce::Colour bronzeBorder  {0xff4e3b2b};
    inline const juce::Colour bronzeMuted   {0xff35281e};

    inline const juce::Colour sandstone     {0xfff0e2cd};
    inline const juce::Colour parchment     {0xffc6b093};
    inline const juce::Colour sandMuted     {0xff8a755e};

    inline const juce::Colour goldAccent    {0xffe2ae5b};
    inline const juce::Colour terracotta    {0xffd76e3b};
    inline const juce::Colour sandalwood    {0xffa95831};
    inline const juce::Colour crimsonPeak   {0xffd6453a};
    inline const juce::Colour sageGlow      {0xff8db382};
}

class WorldLookAndFeel : public juce::LookAndFeel_V4
{
public:
    WorldLookAndFeel();

    void drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                          float sliderPosProportional, float rotaryStartAngle,
                          float rotaryEndAngle, juce::Slider& slider) override;

    void drawComboBox(juce::Graphics& g, int width, int height, bool isButtonDown,
                      int buttonX, int buttonY, int buttonW, int buttonH,
                      juce::ComboBox& box) override;

    void drawPopupMenuItem(juce::Graphics& g, const juce::Rectangle<int>& area,
                           bool isSeparator, bool isActive, bool isHighlighted,
                           bool isTicked, bool hasSubMenu,
                           const juce::String& text, const juce::String& shortcutKeyText,
                           const juce::Drawable* icon, const juce::Colour* textColourToUse) override;

    void drawButtonBackground(juce::Graphics& g, juce::Button& button,
                              const juce::Colour& backgroundColour,
                              bool shouldDrawButtonAsHighlighted,
                              bool shouldDrawButtonAsDown) override;

    juce::Font getComboBoxFont(juce::ComboBox&) override;
};

} // namespace worldx::ui
