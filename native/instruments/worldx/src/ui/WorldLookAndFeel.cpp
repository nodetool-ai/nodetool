#include "WorldLookAndFeel.h"

namespace worldx::ui
{

WorldLookAndFeel::WorldLookAndFeel()
{
    setColour(juce::ComboBox::backgroundColourId, palette::panelCardHi);
    setColour(juce::ComboBox::textColourId, palette::sandstone);
    setColour(juce::ComboBox::outlineColourId, palette::bronzeBorder);
    setColour(juce::ComboBox::arrowColourId, palette::goldAccent);

    setColour(juce::PopupMenu::backgroundColourId, palette::panelCard);
    setColour(juce::PopupMenu::textColourId, palette::sandstone);
    setColour(juce::PopupMenu::highlightedBackgroundColourId, palette::sandalwood);
    setColour(juce::PopupMenu::highlightedTextColourId, palette::sandstone);

    setColour(juce::TextButton::buttonColourId, palette::panelCardHi);
    setColour(juce::TextButton::buttonOnColourId, palette::terracotta);
    setColour(juce::TextButton::textColourOffId, palette::parchment);
    setColour(juce::TextButton::textColourOnId, palette::ebonyDeep);
}

void WorldLookAndFeel::drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                                        float sliderPos, float rotaryStartAngle,
                                        float rotaryEndAngle, juce::Slider& slider)
{
    const auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                               static_cast<float>(width), static_cast<float>(height)).reduced(4.0f);
    const float radius = std::min(bounds.getWidth(), bounds.getHeight()) * 0.5f;
    const float cx = bounds.getCentreX();
    const float cy = bounds.getCentreY();
    const float arcRadius = radius - 3.0f;
    const float angle = rotaryStartAngle + sliderPos * (rotaryEndAngle - rotaryStartAngle);

    // Recessed track arc
    juce::Path bgArc;
    bgArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
    g.setColour(palette::ebonyDeep);
    g.strokePath(bgArc, juce::PathStrokeType(3.6f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Subtle tick dots at start, mid, end
    for (int i = 0; i <= 4; ++i)
    {
        const float ta = rotaryStartAngle + (static_cast<float>(i) / 4.0f) * (rotaryEndAngle - rotaryStartAngle);
        const float tx = cx + std::sin(ta) * (arcRadius + 3.2f);
        const float ty = cy - std::cos(ta) * (arcRadius + 3.2f);
        g.setColour(palette::bronzeBorder);
        g.fillEllipse(tx - 1.1f, ty - 1.1f, 2.2f, 2.2f);
    }

    // Active illuminated bronze-to-gold arc
    if (sliderPos > 0.001f)
    {
        juce::Path valArc;
        valArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, rotaryStartAngle, angle, true);
        juce::ColourGradient arcGrad(palette::terracotta, cx - arcRadius, cy + arcRadius,
                                     palette::goldAccent, cx + arcRadius, cy - arcRadius, false);
        g.setGradientFill(arcGrad);
        g.strokePath(valArc, juce::PathStrokeType(3.6f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    }

    // Sculpted ebony-bronze dial cap
    const float capR = std::max(8.0f, arcRadius - 5.5f);
    juce::ColourGradient capGrad(juce::Colour(0xff382c24), cx - capR * 0.4f, cy - capR * 0.6f,
                                 juce::Colour(0xff17120f), cx + capR * 0.5f, cy + capR * 0.7f, true);
    g.setGradientFill(capGrad);
    g.fillEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f);

    // Subtle machined bronze rim
    g.setColour(slider.isMouseOverOrDragging() ? palette::goldAccent : palette::bronzeBorder);
    g.drawEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f, 1.25f);

    // Inner bevel shadow
    const float innerR = capR * 0.78f;
    g.setColour(juce::Colour(0x28ffffff));
    g.drawEllipse(cx - innerR, cy - innerR, innerR * 2.0f, innerR * 2.0f, 0.75f);

    // Pointer notch in warm sandstone-gold
    juce::Path pointer;
    const float pLen = capR * 0.72f;
    const float pStart = capR * 0.22f;
    pointer.startNewSubPath(cx + std::sin(angle) * pStart, cy - std::cos(angle) * pStart);
    pointer.lineTo(cx + std::sin(angle) * pLen, cy - std::cos(angle) * pLen);
    g.setColour(palette::sandstone);
    g.strokePath(pointer, juce::PathStrokeType(2.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
}

void WorldLookAndFeel::drawComboBox(juce::Graphics& g, int width, int height, bool /*isButtonDown*/,
                                    int /*buttonX*/, int /*buttonY*/, int /*buttonW*/, int /*buttonH*/,
                                    juce::ComboBox& box)
{
    const auto r = juce::Rectangle<float>(0.5f, 0.5f, static_cast<float>(width) - 1.0f,
                                          static_cast<float>(height) - 1.0f);
    g.setColour(palette::panelCardHi);
    g.fillRoundedRectangle(r, 5.0f);
    g.setColour(box.isMouseOver() ? palette::goldAccent : palette::bronzeBorder);
    g.drawRoundedRectangle(r, 5.0f, 1.0f);

    // Clean chevron arrow
    const float ax = static_cast<float>(width) - 16.0f;
    const float ay = static_cast<float>(height) * 0.5f - 2.0f;
    juce::Path arrow;
    arrow.startNewSubPath(ax, ay);
    arrow.lineTo(ax + 4.5f, ay + 5.0f);
    arrow.lineTo(ax + 9.0f, ay);
    g.setColour(palette::goldAccent);
    g.strokePath(arrow, juce::PathStrokeType(1.6f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
}

void WorldLookAndFeel::drawPopupMenuItem(juce::Graphics& g, const juce::Rectangle<int>& area,
                                         bool isSeparator, bool isActive, bool isHighlighted,
                                         bool isTicked, bool /*hasSubMenu*/,
                                         const juce::String& text, const juce::String& /*shortcut*/,
                                         const juce::Drawable* /*icon*/, const juce::Colour* /*textColour*/)
{
    if (isSeparator)
    {
        g.setColour(palette::bronzeMuted);
        g.fillRect(area.reduced(6, 0).withHeight(1).withCentre(area.getCentre()));
        return;
    }

    if (isHighlighted && isActive)
    {
        g.setColour(palette::sandalwood);
        g.fillRoundedRectangle(area.reduced(3, 1).toFloat(), 4.0f);
    }

    g.setColour(isHighlighted ? palette::sandstone : (isTicked ? palette::goldAccent : palette::parchment));
    g.setFont(juce::FontOptions(13.0f, isTicked ? juce::Font::bold : juce::Font::plain));
    g.drawFittedText(text, area.reduced(12, 0), juce::Justification::centredLeft, 1);
}

void WorldLookAndFeel::drawButtonBackground(juce::Graphics& g, juce::Button& button,
                                            const juce::Colour& /*backgroundColour*/,
                                            bool highlighted, bool down)
{
    const auto r = button.getLocalBounds().toFloat().reduced(0.5f);
    const bool toggled = button.getToggleState();

    if (toggled)
    {
        juce::ColourGradient grad(palette::terracotta, r.getX(), r.getY(),
                                  palette::sandalwood, r.getX(), r.getBottom(), false);
        g.setGradientFill(grad);
    }
    else
    {
        g.setColour(down ? palette::bronzeMuted : (highlighted ? palette::panelCardHi.brighter(0.08f) : palette::panelCardHi));
    }
    g.fillRoundedRectangle(r, 5.0f);

    g.setColour(toggled ? palette::goldAccent : (highlighted ? palette::goldAccent.withAlpha(0.7f) : palette::bronzeBorder));
    g.drawRoundedRectangle(r, 5.0f, 1.0f);
}

juce::Font WorldLookAndFeel::getComboBoxFont(juce::ComboBox&)
{
    return juce::Font(juce::FontOptions(13.0f, juce::Font::bold));
}

} // namespace worldx::ui
