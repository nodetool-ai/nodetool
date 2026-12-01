#pragma once

#include <juce_gui_extra/juce_gui_extra.h>

namespace dxxx {

namespace Colors {
    inline const juce::Colour ChassisDark     { 0xFF141316 };
    inline const juce::Colour ChassisMid      { 0xFF1D1C20 };
    inline const juce::Colour PanelSurface    { 0xFF242328 };
    inline const juce::Colour PanelInset      { 0xFF17161A };
    inline const juce::Colour PanelBorder     { 0xFF393740 };
    inline const juce::Colour TealAccent      { 0xFF28D6C8 };
    inline const juce::Colour TealDim         { 0xFF165F5A };
    inline const juce::Colour AmberAccent     { 0xFFF0AD42 };
    inline const juce::Colour AmberDim        { 0xFF6B4A18 };
    inline const juce::Colour CoralAccent     { 0xFFE86A58 };
    inline const juce::Colour LcdBg           { 0xFF10241F };
    inline const juce::Colour LcdGlow         { 0xFF6CF7C2 };
    inline const juce::Colour LcdDimText      { 0xFF37896C };
    inline const juce::Colour TextPrimary     { 0xFFECEAE6 };
    inline const juce::Colour TextSecondary   { 0xFF9C98A6 };
}

/**
 * Custom Hardware-Inspired LookAndFeel combining Yamaha DX7 MkI anodized
 * charcoal/teal ergonomics with vintage Fender Rhodes Suitcase amber elegance.
 */
class DX7LookAndFeel : public juce::LookAndFeel_V4 {
public:
    DX7LookAndFeel();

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

    void drawToggleButton(juce::Graphics& g, juce::ToggleButton& button,
                          bool shouldDrawButtonAsHighlighted,
                          bool shouldDrawButtonAsDown) override;

    juce::Font getComboBoxFont(juce::ComboBox&) override;
    juce::Font getTextButtonFont(juce::TextButton&, int buttonHeight) override;
};

/**
 * Compact labelled rotary knob widget with crisp hardware caption & live value readout.
 */
class HardwareKnob : public juce::Component {
public:
    HardwareKnob(const juce::String& labelText, juce::Colour accent = Colors::AmberAccent)
        : label_(labelText), accent_(accent)
    {
        slider_.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
        slider_.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
        slider_.setColour(juce::Slider::rotarySliderFillColourId, accent_);
        slider_.setPopupDisplayEnabled(true, false, nullptr);
        addAndMakeVisible(slider_);
    }

    juce::Slider& slider() { return slider_; }

    void setAccentColour(juce::Colour c) {
        accent_ = c;
        slider_.setColour(juce::Slider::rotarySliderFillColourId, accent_);
        repaint();
    }

    void resized() override {
        auto b = getLocalBounds();
        b.removeFromBottom(15);
        slider_.setBounds(b);
    }

    void paint(juce::Graphics& g) override {
        auto labelBounds = getLocalBounds().removeFromBottom(16);
        g.setColour(Colors::TextSecondary);
        g.setFont(juce::FontOptions(10.5f, juce::Font::bold));
        g.drawFittedText(label_, labelBounds, juce::Justification::centred, 1);
    }

private:
    juce::String label_;
    juce::Colour accent_;
    juce::Slider slider_;
};

} // namespace dxxx
