#include "GuitarLookAndFeel.h"

namespace guitarx
{

GuitarLookAndFeel::GuitarLookAndFeel()
{
    setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xFF1A1511));
    setColour(juce::ComboBox::textColourId, Palette::creamText);
    setColour(juce::ComboBox::outlineColourId, Palette::tweedBorder);
    setColour(juce::ComboBox::arrowColourId, Palette::brushedGold);

    setColour(juce::PopupMenu::backgroundColourId, juce::Colour(0xFF1D1814));
    setColour(juce::PopupMenu::textColourId, Palette::creamText);
    setColour(juce::PopupMenu::highlightedBackgroundColourId, Palette::sunburstAmber.withAlpha(0.32f));
    setColour(juce::PopupMenu::highlightedTextColourId, Palette::creamText);

    setColour(juce::Label::textColourId, Palette::creamText);
    setColour(juce::Slider::textBoxTextColourId, Palette::creamText);
}

void GuitarLookAndFeel::drawRotarySlider(juce::Graphics& g,
                                         int x, int y, int width, int height,
                                         float sliderPosProportional,
                                         float rotaryStartAngle,
                                         float rotaryEndAngle,
                                         juce::Slider& slider)
{
    const auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                               static_cast<float>(width), static_cast<float>(height)).reduced(3.0f);
    const float radius = std::min(bounds.getWidth(), bounds.getHeight()) * 0.5f;
    const float cx = bounds.getCentreX();
    const float cy = bounds.getCentreY();
    const float angle = rotaryStartAngle + sliderPosProportional * (rotaryEndAngle - rotaryStartAngle);

    const auto accentColour = slider.findColour(juce::Slider::rotarySliderFillColourId);
    const auto activeCol = accentColour.isTransparent() ? Palette::sunburstAmber : accentColour;

    // Outer recessed track arc
    const float arcRadius = radius - 1.5f;
    juce::Path bgArc;
    bgArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
    g.setColour(juce::Colour(0xFF0E0C0A));
    g.strokePath(bgArc, juce::PathStrokeType(3.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Active value glow arc
    juce::Path valArc;
    valArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, rotaryStartAngle, angle, true);
    g.setColour(activeCol);
    g.strokePath(valArc, juce::PathStrokeType(3.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Vintage Fender/Amp fluted skirted knob body
    const float knobR = radius - 6.0f;
    if (knobR > 4.0f)
    {
        // Drop shadow
        g.setColour(juce::Colours::black.withAlpha(0.55f));
        g.fillEllipse(cx - knobR, cy - knobR + 2.0f, knobR * 2.0f, knobR * 2.0f);

        // Metallic bevel outer ring
        juce::ColourGradient skirtGrad(juce::Colour(0xFF3E352D), cx, cy - knobR,
                                       juce::Colour(0xFF16120F), cx, cy + knobR, false);
        g.setGradientFill(skirtGrad);
        g.fillEllipse(cx - knobR, cy - knobR, knobR * 2.0f, knobR * 2.0f);

        g.setColour(juce::Colour(0xFF6B5A46).withAlpha(0.65f));
        g.drawEllipse(cx - knobR, cy - knobR, knobR * 2.0f, knobR * 2.0f, 1.0f);

        // Brushed aluminum/silver vintage top cap
        const float capR = knobR * 0.72f;
        juce::ColourGradient capGrad(juce::Colour(0xFF4C433A), cx - capR * 0.4f, cy - capR * 0.5f,
                                     juce::Colour(0xFF201B16), cx + capR * 0.5f, cy + capR * 0.5f, false);
        g.setGradientFill(capGrad);
        g.fillEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f);

        g.setColour(Palette::brushedGold.withAlpha(0.30f));
        g.drawEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f, 0.9f);

        // Ivory indicator pointer line
        juce::Path pointer;
        const float pLen = knobR * 0.62f;
        const float pThick = 2.6f;
        pointer.addRoundedRectangle(-pThick * 0.5f, -knobR + 2.5f, pThick, pLen, 1.2f);
        pointer.applyTransform(juce::AffineTransform::rotation(angle).translated(cx, cy));
        g.setColour(Palette::creamText);
        g.fillPath(pointer);
    }
}

void GuitarLookAndFeel::drawComboBox(juce::Graphics& g, int width, int height, bool /*isButtonDown*/,
                                     int /*buttonX*/, int /*buttonY*/, int /*buttonW*/, int /*buttonH*/,
                                     juce::ComboBox& box)
{
    const auto r = juce::Rectangle<float>(0.0f, 0.0f, static_cast<float>(width), static_cast<float>(height)).reduced(0.5f);
    g.setColour(juce::Colour(0xFF191410));
    g.fillRoundedRectangle(r, 5.0f);

    g.setColour(box.hasKeyboardFocus(true) ? Palette::sunburstAmber : Palette::tweedBorder);
    g.drawRoundedRectangle(r, 5.0f, 1.1f);

    // Crisp dropdown chevron
    const float cx = static_cast<float>(width) - 13.0f;
    const float cy = static_cast<float>(height) * 0.5f;
    juce::Path arrow;
    arrow.startNewSubPath(cx - 4.0f, cy - 2.0f);
    arrow.lineTo(cx, cy + 2.5f);
    arrow.lineTo(cx + 4.0f, cy - 2.0f);
    g.setColour(Palette::brushedGold);
    g.strokePath(arrow, juce::PathStrokeType(1.6f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
}

void GuitarLookAndFeel::drawButtonBackground(juce::Graphics& g, juce::Button& button,
                                             const juce::Colour& /*backgroundColour*/,
                                             bool shouldDrawButtonAsHighlighted,
                                             bool shouldDrawButtonAsDown)
{
    const auto r = button.getLocalBounds().toFloat().reduced(0.8f);
    const bool on = button.getToggleState();
    const auto customOn = button.findColour(juce::TextButton::buttonOnColourId);
    const auto activeFill = (!customOn.isTransparent()) ? customOn : Palette::sunburstAmber;

    if (on)
    {
        g.setColour(activeFill.withAlpha(shouldDrawButtonAsDown ? 0.95f : 0.85f));
        g.fillRoundedRectangle(r, 4.5f);
        g.setColour(activeFill.brighter(0.25f));
        g.drawRoundedRectangle(r, 4.5f, 1.0f);
    }
    else
    {
        const auto base = juce::Colour(0xFF1B1612);
        g.setColour(shouldDrawButtonAsHighlighted ? base.brighter(0.12f) : base);
        g.fillRoundedRectangle(r, 4.5f);
        g.setColour(Palette::tweedBorder.withAlpha(0.85f));
        g.drawRoundedRectangle(r, 4.5f, 1.0f);
    }
}

void GuitarLookAndFeel::drawButtonText(juce::Graphics& g, juce::TextButton& button,
                                       bool /*shouldDrawButtonAsHighlighted*/,
                                       bool /*shouldDrawButtonAsDown*/)
{
    const bool on = button.getToggleState();
    g.setFont(juce::Font(juce::FontOptions(11.0f, juce::Font::bold)));
    g.setColour(on ? juce::Colour(0xFF14100C) : Palette::creamText.withAlpha(0.88f));
    g.drawFittedText(button.getButtonText(), button.getLocalBounds().reduced(3, 1),
                     juce::Justification::centred, 1);
}

} // namespace guitarx
