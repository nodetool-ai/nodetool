#include "ImpactLookAndFeel.h"

namespace impactx::ui
{

ImpactLookAndFeel::ImpactLookAndFeel()
{
    setColour(juce::ResizableWindow::backgroundColourId, palette::kBgChassis);
    setColour(juce::ComboBox::backgroundColourId, palette::kPanelRaised);
    setColour(juce::ComboBox::textColourId, palette::kTextPrimary);
    setColour(juce::ComboBox::outlineColourId, palette::kBezelLine);
    setColour(juce::ComboBox::arrowColourId, palette::kTungstenAmber);

    setColour(juce::PopupMenu::backgroundColourId, palette::kPanelDark);
    setColour(juce::PopupMenu::textColourId, palette::kTextPrimary);
    setColour(juce::PopupMenu::highlightedBackgroundColourId, palette::kEmberOrange.withAlpha(0.28f));
    setColour(juce::PopupMenu::highlightedTextColourId, palette::kTextPrimary);

    setColour(juce::TextButton::buttonColourId, palette::kPanelRaised);
    setColour(juce::TextButton::buttonOnColourId, palette::kEmberOrange);
    setColour(juce::TextButton::textColourOffId, palette::kTextSecondary);
    setColour(juce::TextButton::textColourOnId, palette::kBgChassis);

    setColour(juce::Slider::rotarySliderFillColourId, palette::kEmberOrange);
    setColour(juce::Slider::rotarySliderOutlineColourId, palette::kBezelLine);
    setColour(juce::Slider::thumbColourId, palette::kTungstenAmber);
}

void ImpactLookAndFeel::drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                                         float sliderPosProportional, float rotaryStartAngle,
                                         float rotaryEndAngle, juce::Slider& slider)
{
    const auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                               static_cast<float>(width), static_cast<float>(height)).reduced(3.0f);
    const float diameter = std::min(bounds.getWidth(), bounds.getHeight());
    const float radius = diameter * 0.5f;
    const auto centre = bounds.getCentre();
    const float arcRadius = radius - 3.5f;

    const float angle = rotaryStartAngle + sliderPosProportional * (rotaryEndAngle - rotaryStartAngle);
    const auto accent = slider.findColour(juce::Slider::rotarySliderFillColourId);

    // Outer recessed track
    juce::Path bgArc;
    bgArc.addCentredArc(centre.x, centre.y, arcRadius, arcRadius, 0.0f,
                        rotaryStartAngle, rotaryEndAngle, true);
    g.setColour(juce::Colour(0xFF0A0C10));
    g.strokePath(bgArc, juce::PathStrokeType(3.6f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Illuminated value arc
    if (sliderPosProportional > 0.002f)
    {
        juce::Path valArc;
        valArc.addCentredArc(centre.x, centre.y, arcRadius, arcRadius, 0.0f,
                             rotaryStartAngle, angle, true);
        g.setColour(accent.withAlpha(0.28f));
        g.strokePath(valArc, juce::PathStrokeType(6.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(accent);
        g.strokePath(valArc, juce::PathStrokeType(3.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    }

    // Machined gunmetal knob cap
    const float capRadius = std::max(8.0f, radius - 8.0f);
    const auto capBounds = juce::Rectangle<float>(centre.x - capRadius, centre.y - capRadius,
                                                  capRadius * 2.0f, capRadius * 2.0f);

    juce::ColourGradient capGrad(juce::Colour(0xFF333B4A), centre.x, capBounds.getY(),
                                 juce::Colour(0xFF151921), centre.x, capBounds.getBottom(), false);
    g.setGradientFill(capGrad);
    g.fillEllipse(capBounds);

    g.setColour(juce::Colour(0xFF4A5568).withAlpha(0.65f));
    g.drawEllipse(capBounds, 1.1f);

    // Inner recessed metal ring
    const auto innerCap = capBounds.reduced(3.2f);
    g.setColour(juce::Colour(0xFF1B202A));
    g.fillEllipse(innerCap);

    // Bright tungsten indicator notch
    juce::Path pointer;
    const float pointerLen = capRadius * 0.62f;
    pointer.addRoundedRectangle(-1.3f, -capRadius + 2.5f, 2.6f, pointerLen, 1.2f);
    g.setColour(accent.brighter(0.35f));
    g.fillPath(pointer, juce::AffineTransform::rotation(angle).translated(centre.x, centre.y));
}

void ImpactLookAndFeel::drawButtonBackground(juce::Graphics& g, juce::Button& button,
                                             const juce::Colour& /*backgroundColour*/,
                                             bool shouldDrawButtonAsHighlighted,
                                             bool shouldDrawButtonAsDown)
{
    const auto bounds = button.getLocalBounds().toFloat().reduced(0.75f);
    const bool isOn = button.getToggleState();

    juce::Colour fill = isOn ? button.findColour(juce::TextButton::buttonOnColourId)
                             : button.findColour(juce::TextButton::buttonColourId);

    if (shouldDrawButtonAsDown)
        fill = fill.darker(0.16f);
    else if (shouldDrawButtonAsHighlighted)
        fill = fill.brighter(0.12f);

    g.setColour(fill);
    g.fillRoundedRectangle(bounds, 4.0f);

    g.setColour(isOn ? fill.brighter(0.35f) : palette::kBezelLine);
    g.drawRoundedRectangle(bounds, 4.0f, 1.0f);
}

void ImpactLookAndFeel::drawComboBox(juce::Graphics& g, int width, int height, bool /*isButtonDown*/,
                                     int buttonX, int buttonY, int buttonW, int buttonH,
                                     juce::ComboBox& box)
{
    const auto bounds = juce::Rectangle<float>(0.5f, 0.5f, static_cast<float>(width) - 1.0f,
                                               static_cast<float>(height) - 1.0f);
    g.setColour(box.findColour(juce::ComboBox::backgroundColourId));
    g.fillRoundedRectangle(bounds, 4.0f);

    g.setColour(box.hasKeyboardFocus(true) ? palette::kEmberOrange : palette::kBezelLine);
    g.drawRoundedRectangle(bounds, 4.0f, 1.1f);

    // Draw chevron arrow
    const float cx = static_cast<float>(buttonX) + static_cast<float>(buttonW) * 0.5f;
    const float cy = static_cast<float>(buttonY) + static_cast<float>(buttonH) * 0.5f;
    juce::Path arrow;
    arrow.startNewSubPath(cx - 4.0f, cy - 2.0f);
    arrow.lineTo(cx, cy + 2.5f);
    arrow.lineTo(cx + 4.0f, cy - 2.0f);
    g.setColour(palette::kTungstenAmber);
    g.strokePath(arrow, juce::PathStrokeType(1.6f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
}

juce::Font ImpactLookAndFeel::getComboBoxFont(juce::ComboBox&)
{
    return juce::Font(juce::FontOptions(13.0f, juce::Font::bold));
}

juce::Font ImpactLookAndFeel::getTextButtonFont(juce::TextButton&, int buttonHeight)
{
    return juce::Font(juce::FontOptions(std::min(12.5f, static_cast<float>(buttonHeight) * 0.55f), juce::Font::bold));
}

} // namespace impactx::ui
