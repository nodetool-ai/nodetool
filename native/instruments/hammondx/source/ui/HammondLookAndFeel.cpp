#include "HammondLookAndFeel.h"
#include <cmath>

namespace hammondx {

HammondLookAndFeel::HammondLookAndFeel() {
    setColour(juce::ComboBox::backgroundColourId, Palette::panelCard);
    setColour(juce::ComboBox::textColourId, Palette::ivoryText);
    setColour(juce::ComboBox::outlineColourId, Palette::panelBorder);
    setColour(juce::ComboBox::arrowColourId, Palette::brassGold);

    setColour(juce::PopupMenu::backgroundColourId, Palette::panelCard);
    setColour(juce::PopupMenu::textColourId, Palette::ivoryText);
    setColour(juce::PopupMenu::highlightedBackgroundColourId, Palette::mahoganyLight);
    setColour(juce::PopupMenu::highlightedTextColourId, Palette::ivoryText);

    setColour(juce::Label::textColourId, Palette::ivoryText);
}

void HammondLookAndFeel::drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                                          float sliderPos, float rotaryStartAngle,
                                          float rotaryEndAngle, juce::Slider& /*slider*/)
{
    const float radius = std::min(width, height) * 0.41f;
    const float cx = static_cast<float>(x) + static_cast<float>(width) * 0.5f;
    const float cy = static_cast<float>(y) + static_cast<float>(height) * 0.5f;
    const float angle = rotaryStartAngle + sliderPos * (rotaryEndAngle - rotaryStartAngle);

    // Outer recessed track ring
    const float arcR = radius + 4.0f;
    juce::Path bgArc;
    bgArc.addCentredArc(cx, cy, arcR, arcR, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
    g.setColour(juce::Colour(0xFF120E0C));
    g.strokePath(bgArc, juce::PathStrokeType(3.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Warm amber active value arc
    juce::Path valArc;
    valArc.addCentredArc(cx, cy, arcR, arcR, 0.0f, rotaryStartAngle, angle, true);
    g.setColour(Palette::amberGlow);
    g.strokePath(valArc, juce::PathStrokeType(3.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Drop shadow under vintage Bakelite knob
    g.setColour(juce::Colours::black.withAlpha(0.55f));
    g.fillEllipse(cx - radius + 1.5f, cy - radius + 2.5f, radius * 2.0f, radius * 2.0f);

    // Brass skirt ring
    g.setColour(Palette::brassGold.withAlpha(0.65f));
    g.fillEllipse(cx - radius, cy - radius, radius * 2.0f, radius * 2.0f);

    // Fluted black Bakelite knob body
    const float innerR = radius * 0.88f;
    juce::ColourGradient bodyGrad(
        juce::Colour(0xFF3A342F), cx - innerR * 0.4f, cy - innerR * 0.4f,
        juce::Colour(0xFF14110F), cx + innerR * 0.6f, cy + innerR * 0.6f, true);
    g.setGradientFill(bodyGrad);
    g.fillEllipse(cx - innerR, cy - innerR, innerR * 2.0f, innerR * 2.0f);

    // Subtle fluted notches around perimeter
    g.setColour(juce::Colours::black.withAlpha(0.35f));
    for (int i = 0; i < 12; ++i) {
        const float a = static_cast<float>(i) * (juce::MathConstants<float>::twoPi / 12.0f) + angle;
        const float x1 = cx + std::cos(a) * (innerR * 0.82f);
        const float y1 = cy + std::sin(a) * (innerR * 0.82f);
        const float x2 = cx + std::cos(a) * (innerR * 0.98f);
        const float y2 = cy + std::sin(a) * (innerR * 0.98f);
        g.drawLine(x1, y1, x2, y2, 1.2f);
    }

    // Center metallic cap
    const float capR = innerR * 0.42f;
    juce::ColourGradient capGrad(
        juce::Colour(0xFF6A5842), cx - capR, cy - capR,
        juce::Colour(0xFF282018), cx + capR, cy + capR, false);
    g.setGradientFill(capGrad);
    g.fillEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f);

    // Cream ivory pointer line
    juce::Path pointer;
    const float pLen = innerR * 0.78f;
    const float pThick = 2.6f;
    pointer.addRoundedRectangle(-pThick * 0.5f, -pLen, pThick, pLen * 0.65f, 1.2f);
    pointer.applyTransform(juce::AffineTransform::rotation(angle).translated(cx, cy));
    g.setColour(Palette::ivoryText);
    g.fillPath(pointer);
}

void HammondLookAndFeel::drawComboBox(juce::Graphics& g, int width, int height, bool /*isButtonDown*/,
                                      int /*buttonX*/, int /*buttonY*/, int /*buttonW*/, int /*buttonH*/,
                                      juce::ComboBox& box)
{
    auto bounds = juce::Rectangle<float>(0.5f, 0.5f, static_cast<float>(width) - 1.0f, static_cast<float>(height) - 1.0f);
    g.setColour(Palette::panelCard);
    g.fillRoundedRectangle(bounds, 5.0f);
    g.setColour(Palette::brassGold.withAlpha(0.55f));
    g.drawRoundedRectangle(bounds, 5.0f, 1.2f);

    // Draw vintage dropdown arrow
    const float arrowX = static_cast<float>(width) - 16.0f;
    const float arrowY = static_cast<float>(height) * 0.5f;
    juce::Path arrow;
    arrow.addTriangle(arrowX - 4.0f, arrowY - 2.0f, arrowX + 4.0f, arrowY - 2.0f, arrowX, arrowY + 3.5f);
    g.setColour(box.isEnabled() ? Palette::brassGold : Palette::mutedText);
    g.fillPath(arrow);
}

void HammondLookAndFeel::drawPopupMenuBackground(juce::Graphics& g, int width, int height) {
    g.fillAll(Palette::panelCard);
    g.setColour(Palette::brassGold.withAlpha(0.4f));
    g.drawRect(0, 0, width, height, 1);
}

} // namespace hammondx
