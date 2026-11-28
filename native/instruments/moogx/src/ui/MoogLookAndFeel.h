#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

namespace moogx::ui {

namespace palette {
    // Authentic Minimoog Model D hardware palette
    inline const juce::Colour walnutLight   { 0xff6E4122 };
    inline const juce::Colour walnutMid     { 0xff4D2B14 };
    inline const juce::Colour walnutDark    { 0xff2B1609 };
    inline const juce::Colour walnutEdge    { 0xff8B5630 };

    inline const juce::Colour panelTop      { 0xff1E2024 };
    inline const juce::Colour panelBottom   { 0xff131417 };
    inline const juce::Colour utilityBg     { 0xff111215 };
    inline const juce::Colour silkscreen    { 0xffECEAE2 };
    inline const juce::Colour silkscreenDim { 0xffA9A69C };
    inline const juce::Colour dividerLine   { 0xffCFCDC3 };

    inline const juce::Colour knobSkirt     { 0xff121316 };
    inline const juce::Colour knobSilverHi  { 0xffE6E8EC };
    inline const juce::Colour knobSilverMid { 0xffAEB3BC };
    inline const juce::Colour knobSilverLo  { 0xff6D727B };

    inline const juce::Colour rockerBlueOn  { 0xff2882CA };
    inline const juce::Colour rockerBlueOff { 0xff184B78 };
    inline const juce::Colour rockerRedOn   { 0xffDF4B24 };
    inline const juce::Colour rockerRedOff  { 0xff892B14 };
    inline const juce::Colour rockerWhtOn   { 0xffEEECE4 };
    inline const juce::Colour rockerWhtOff  { 0xff9E9B92 };

    inline const juce::Colour scopeBg       { 0xff0B0F0D };
    inline const juce::Colour scopeTrace    { 0xffF7B84B }; // Warm vintage amber-gold phosphor
    inline const juce::Colour scopeGrid     { 0xff23312A };
    inline const juce::Colour overloadRed   { 0xffFF3D2E };
} // namespace palette

class MoogLookAndFeel : public juce::LookAndFeel_V4
{
public:
    MoogLookAndFeel();

    static void drawWalnutRect(juce::Graphics& g, juce::Rectangle<float> area, bool verticalGrain = true);
    static void drawWaveformIcon(juce::Graphics& g, juce::Rectangle<float> r, int waveIndex, bool isOsc3, juce::Colour col);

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

    juce::Font getComboBoxFont(juce::ComboBox&) override;
    juce::Font getPopupMenuFont() override;
};

} // namespace moogx::ui
