#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

namespace prophetx::ui
{

// Authentic Sequential Circuits Prophet-5 visual palette & hardware drawing LookAndFeel
namespace Colors
{
    inline const juce::Colour walnutDark      (0xff3b2113);
    inline const juce::Colour walnutMid       (0xff5e351e);
    inline const juce::Colour walnutLight     (0xff7a472a);
    inline const juce::Colour panelBlack      (0xff141518);
    inline const juce::Colour panelHeader     (0xff1b1d22);
    inline const juce::Colour panelRecess     (0xff0c0d10);
    inline const juce::Colour silkscreenWhite (0xffe8e4d8);
    inline const juce::Colour silkscreenDim   (0xff9b978c);
    inline const juce::Colour sequentialGold  (0xffd8b264);
    inline const juce::Colour ledRedOn        (0xffff2b1a);
    inline const juce::Colour ledRedGlow      (0x88ff2a18);
    inline const juce::Colour ledRedOff       (0xff3a1412);
    inline const juce::Colour ledAmber        (0xffff9a2e);
    inline const juce::Colour switchBodyOff   (0xff23252a);
    inline const juce::Colour switchBodyOn    (0xff301818);
}

class ProphetLookAndFeel : public juce::LookAndFeel_V4
{
public:
    ProphetLookAndFeel();

    void drawRotarySlider(juce::Graphics& g,
                          int x, int y, int width, int height,
                          float sliderPosProportional,
                          float rotaryStartAngle,
                          float rotaryEndAngle,
                          juce::Slider& slider) override;

    void drawToggleButton(juce::Graphics& g,
                          juce::ToggleButton& button,
                          bool shouldDrawButtonAsHighlighted,
                          bool shouldDrawButtonAsDown) override;

    void drawButtonBackground(juce::Graphics& g,
                              juce::Button& button,
                              const juce::Colour& backgroundColour,
                              bool shouldDrawButtonAsHighlighted,
                              bool shouldDrawButtonAsDown) override;

    void drawButtonText(juce::Graphics& g,
                        juce::TextButton& button,
                        bool shouldDrawButtonAsHighlighted,
                        bool shouldDrawButtonAsDown) override;

    static void drawWalnutSideCheek(juce::Graphics& g, juce::Rectangle<float> bounds, bool isLeft);
    static void drawPanelSectionBox(juce::Graphics& g, juce::Rectangle<float> bounds, const juce::String& title);
};

} // namespace prophetx::ui
