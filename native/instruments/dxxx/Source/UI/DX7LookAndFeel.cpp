#include "DX7LookAndFeel.h"

namespace dxxx {

DX7LookAndFeel::DX7LookAndFeel() {
    setColour(juce::ResizableWindow::backgroundColourId, Colors::ChassisDark);
    setColour(juce::Label::textColourId, Colors::TextPrimary);
    setColour(juce::ComboBox::backgroundColourId, Colors::PanelInset);
    setColour(juce::ComboBox::textColourId, Colors::LcdGlow);
    setColour(juce::ComboBox::outlineColourId, Colors::PanelBorder);
    setColour(juce::PopupMenu::backgroundColourId, Colors::ChassisMid);
    setColour(juce::PopupMenu::textColourId, Colors::TextPrimary);
    setColour(juce::PopupMenu::highlightedBackgroundColourId, Colors::TealDim);
    setColour(juce::PopupMenu::highlightedTextColourId, Colors::TextPrimary);
    setColour(juce::TextButton::buttonColourId, Colors::PanelSurface);
    setColour(juce::TextButton::buttonOnColourId, Colors::TealDim);
    setColour(juce::TextButton::textColourOffId, Colors::TextPrimary);
    setColour(juce::TextButton::textColourOnId, juce::Colours::white);
}

void DX7LookAndFeel::drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                                      float sliderPosProportional, float rotaryStartAngle,
                                      float rotaryEndAngle, juce::Slider& slider)
{
    auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                         static_cast<float>(width), static_cast<float>(height)).reduced(4.0f);
    float radius = std::min(bounds.getWidth(), bounds.getHeight()) * 0.5f;
    float cx = bounds.getCentreX();
    float cy = bounds.getCentreY();
    float arcRadius = radius - 2.5f;

    juce::Colour accent = slider.findColour(juce::Slider::rotarySliderFillColourId);
    if (accent.isTransparent()) accent = Colors::AmberAccent;

    // Background track arc
    juce::Path bgArc;
    bgArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
    g.setColour(juce::Colour(0xFF101013));
    g.strokePath(bgArc, juce::PathStrokeType(3.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Active value arc
    float angle = rotaryStartAngle + sliderPosProportional * (rotaryEndAngle - rotaryStartAngle);
    juce::Path valArc;
    valArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, rotaryStartAngle, angle, true);
    g.setColour(accent);
    g.strokePath(valArc, juce::PathStrokeType(3.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Metallic knurled knob body
    float capR = radius * 0.72f;
    juce::ColourGradient capGrad(juce::Colour(0xFF3E3C46), cx - capR * 0.5f, cy - capR * 0.6f,
                                 juce::Colour(0xFF1B1A20), cx + capR * 0.5f, cy + capR * 0.7f, false);
    g.setGradientFill(capGrad);
    g.fillEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f);

    // Subtle rim bevel
    g.setColour(juce::Colour(0x55FFFFFF));
    g.drawEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f, 0.9f);

    // Inner dark cap circle
    float innerR = capR * 0.78f;
    g.setColour(juce::Colour(0xFF222127));
    g.fillEllipse(cx - innerR, cy - innerR, innerR * 2.0f, innerR * 2.0f);

    // Crisp glowing pointer notch
    juce::Path ptr;
    ptr.addRoundedRectangle(-1.4f, -capR + 2.0f, 2.8f, capR * 0.58f, 1.2f);
    ptr.applyTransform(juce::AffineTransform::rotation(angle).translated(cx, cy));
    g.setColour(accent.brighter(0.35f));
    g.fillPath(ptr);
}

void DX7LookAndFeel::drawButtonBackground(juce::Graphics& g, juce::Button& button,
                                          const juce::Colour& backgroundColour,
                                          bool shouldDrawButtonAsHighlighted,
                                          bool shouldDrawButtonAsDown)
{
    auto bounds = button.getLocalBounds().toFloat().reduced(0.8f);
    bool toggled = button.getToggleState();

    juce::Colour base = toggled ? button.findColour(juce::TextButton::buttonOnColourId)
                                : backgroundColour;
    if (shouldDrawButtonAsDown) base = base.darker(0.15f);
    else if (shouldDrawButtonAsHighlighted) base = base.brighter(0.10f);

    g.setColour(base);
    g.fillRoundedRectangle(bounds, 4.0f);

    // Iconic DX7 top membrane accent bar!
    auto topBar = bounds.removeFromTop(2.8f).reduced(2.0f, 0.0f);
    g.setColour(toggled ? Colors::TealAccent : Colors::PanelBorder.brighter(0.2f));
    g.fillRoundedRectangle(topBar, 1.2f);

    g.setColour(toggled ? Colors::TealAccent.withAlpha(0.75f) : Colors::PanelBorder);
    g.drawRoundedRectangle(button.getLocalBounds().toFloat().reduced(0.8f), 4.0f, 1.0f);
}

void DX7LookAndFeel::drawComboBox(juce::Graphics& g, int width, int height, bool /*isButtonDown*/,
                                  int buttonX, int buttonY, int buttonW, int buttonH,
                                  juce::ComboBox& box)
{
    auto bounds = juce::Rectangle<float>(0.0f, 0.0f, static_cast<float>(width), static_cast<float>(height)).reduced(0.8f);
    g.setColour(box.findColour(juce::ComboBox::backgroundColourId));
    g.fillRoundedRectangle(bounds, 4.0f);
    g.setColour(Colors::PanelBorder);
    g.drawRoundedRectangle(bounds, 4.0f, 1.0f);

    // Down triangle
    float cx = static_cast<float>(buttonX) + static_cast<float>(buttonW) * 0.5f;
    float cy = static_cast<float>(buttonY) + static_cast<float>(buttonH) * 0.5f;
    juce::Path arrow;
    arrow.addTriangle(cx - 4.0f, cy - 2.0f, cx + 4.0f, cy - 2.0f, cx, cy + 3.5f);
    g.setColour(Colors::TealAccent);
    g.fillPath(arrow);
}

void DX7LookAndFeel::drawToggleButton(juce::Graphics& g, juce::ToggleButton& button,
                                      bool shouldDrawButtonAsHighlighted,
                                      bool /*shouldDrawButtonAsDown*/)
{
    auto bounds = button.getLocalBounds().toFloat();
    bool on = button.getToggleState();

    auto ledBox = bounds.removeFromLeft(18.0f).withSizeKeepingCentre(12.0f, 12.0f);
    g.setColour(Colors::PanelInset);
    g.fillRoundedRectangle(ledBox, 3.0f);
    g.setColour(on ? Colors::AmberAccent : Colors::PanelBorder);
    g.drawRoundedRectangle(ledBox, 3.0f, 1.2f);
    if (on) {
        g.setColour(Colors::AmberAccent);
        g.fillRoundedRectangle(ledBox.reduced(2.5f), 1.5f);
    }

    g.setColour(shouldDrawButtonAsHighlighted ? Colors::TextPrimary : Colors::TextSecondary);
    g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
    g.drawFittedText(button.getButtonText(), bounds.toNearestInt().withTrimmedLeft(3),
                     juce::Justification::centredLeft, 1);
}

juce::Font DX7LookAndFeel::getComboBoxFont(juce::ComboBox&) {
    return juce::Font(juce::FontOptions(13.0f, juce::Font::bold));
}

juce::Font DX7LookAndFeel::getTextButtonFont(juce::TextButton&, int buttonHeight) {
    return juce::Font(juce::FontOptions(std::clamp(static_cast<float>(buttonHeight) * 0.48f, 10.0f, 13.0f), juce::Font::bold));
}

} // namespace dxxx
