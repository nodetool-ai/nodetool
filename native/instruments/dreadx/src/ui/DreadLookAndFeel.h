#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

namespace dreadx::ui {

struct DreadPalette {
    static inline const juce::Colour obsidianBg     { 0xFF0A0B0E };
    static inline const juce::Colour topBarBg       { 0xFF0E1015 };
    static inline const juce::Colour panelCharcoal  { 0xFF12141B };
    static inline const juce::Colour panelElevated  { 0xFF191C25 };
    static inline const juce::Colour orbVoid        { 0xFF06070A };
    static inline const juce::Colour hairline       { 0xFF282D39 };
    static inline const juce::Colour hairlineBright { 0xFF3E4556 };
    static inline const juce::Colour paleSilver     { 0xFFDDE2EC };
    static inline const juce::Colour ghostSilver    { 0xFF939CAF };
    static inline const juce::Colour dimSilver      { 0xFF5D6576 };
    static inline const juce::Colour oxidizedRust   { 0xFFA44224 };
    static inline const juce::Colour bloodCrimson   { 0xFFC91D2F };
    static inline const juce::Colour emberCrimson   { 0xFFFF3A4F };
    static inline const juce::Colour darkCrimsonBg  { 0xFF2A0D12 };
};

class DreadLookAndFeel : public juce::LookAndFeel_V4 {
public:
    DreadLookAndFeel();
    ~DreadLookAndFeel() override = default;

    void drawRotarySlider(juce::Graphics& g,
                          int x, int y, int width, int height,
                          float sliderPosProportional,
                          float rotaryStartAngle,
                          float rotaryEndAngle,
                          juce::Slider& slider) override;

    void drawLinearSlider(juce::Graphics& g,
                          int x, int y, int width, int height,
                          float sliderPos,
                          float minSliderPos,
                          float maxSliderPos,
                          juce::Slider::SliderStyle style,
                          juce::Slider& slider) override;

    void drawComboBox(juce::Graphics& g,
                      int width, int height,
                      bool isButtonDown,
                      int buttonX, int buttonY, int buttonW, int buttonH,
                      juce::ComboBox& box) override;

    void drawPopupMenuBackground(juce::Graphics& g, int width, int height) override;

    void drawPopupMenuItem(juce::Graphics& g,
                           const juce::Rectangle<int>& area,
                           bool isSeparator,
                           bool isActive,
                           bool isHighlighted,
                           bool isTicked,
                           bool hasSubMenu,
                           const juce::String& text,
                           const juce::String& shortcutKeyText,
                           const juce::Drawable* icon,
                           const juce::Colour* textColourToUse) override;

    void drawButtonBackground(juce::Graphics& g,
                              juce::Button& button,
                              const juce::Colour& backgroundColour,
                              bool shouldDrawButtonAsHighlighted,
                              bool shouldDrawButtonAsDown) override;

    void drawButtonText(juce::Graphics& g,
                        juce::TextButton& button,
                        bool shouldDrawButtonAsHighlighted,
                        bool shouldDrawButtonAsDown) override;

    juce::Font getComboBoxFont(juce::ComboBox& box) override;
    juce::Font getPopupMenuFont() override;
};

} // namespace dreadx::ui
