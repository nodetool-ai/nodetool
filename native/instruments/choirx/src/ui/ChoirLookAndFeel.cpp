#include "ui/ChoirLookAndFeel.h"

#include <algorithm>
#include <cmath>

namespace choirx
{

ChoirLookAndFeel::ChoirLookAndFeel()
{
    setColour(juce::ComboBox::backgroundColourId, Palette::bgWell);
    setColour(juce::ComboBox::outlineColourId, Palette::borderSubtle);
    setColour(juce::ComboBox::textColourId, Palette::ivory);
    setColour(juce::ComboBox::arrowColourId, Palette::gold);

    setColour(juce::PopupMenu::backgroundColourId, Palette::bgCard);
    setColour(juce::PopupMenu::textColourId, Palette::ivory);
    setColour(juce::PopupMenu::highlightedBackgroundColourId, Palette::gold.withAlpha(0.24f));
    setColour(juce::PopupMenu::highlightedTextColourId, Palette::goldBright);

    setColour(juce::TextButton::buttonColourId, Palette::bgCardHeader);
    setColour(juce::TextButton::buttonOnColourId, Palette::gold);
    setColour(juce::TextButton::textColourOffId, Palette::ivory);
    setColour(juce::TextButton::textColourOnId, Palette::bgDeep);
}

void ChoirLookAndFeel::drawRotarySlider(juce::Graphics& g,
                                        int x, int y, int width, int height,
                                        float sliderPos,
                                        float rotaryStartAngle,
                                        float rotaryEndAngle,
                                        juce::Slider& slider)
{
    const float size = static_cast<float>(std::min(width, height));
    const float radius = size * 0.5f - 3.5f;
    const float cx = static_cast<float>(x) + static_cast<float>(width) * 0.5f;
    const float cy = static_cast<float>(y) + static_cast<float>(height) * 0.5f;
    const float angle = rotaryStartAngle + sliderPos * (rotaryEndAngle - rotaryStartAngle);

    const bool isBipolar = slider.getProperties().getWithDefault("bipolar", false);
    const juce::Colour accent = slider.findColour(juce::Slider::rotarySliderFillColourId);

    // 1. Recessed outer track arc
    const float trackR = radius;
    juce::Path bgArc;
    bgArc.addCentredArc(cx, cy, trackR, trackR, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
    g.setColour(juce::Colour(0xFF232836));
    g.strokePath(bgArc, juce::PathStrokeType(2.8f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // 2. Active value arc
    juce::Path valArc;
    if (isBipolar)
    {
        const float midAngle = 0.5f * (rotaryStartAngle + rotaryEndAngle);
        const float a0 = std::min(midAngle, angle);
        const float a1 = std::max(midAngle, angle);
        if (a1 - a0 > 0.01f)
            valArc.addCentredArc(cx, cy, trackR, trackR, 0.0f, a0, a1, true);
    }
    else
    {
        if (angle - rotaryStartAngle > 0.01f)
            valArc.addCentredArc(cx, cy, trackR, trackR, 0.0f, rotaryStartAngle, angle, true);
    }
    g.setColour(accent);
    g.strokePath(valArc, juce::PathStrokeType(2.9f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // 3. Sculpted obsidian metallic knob cap
    const float capR = radius * 0.74f;
    g.setColour(juce::Colours::black.withAlpha(0.45f));
    g.fillEllipse(cx - capR, cy - capR + 1.8f, capR * 2.0f, capR * 2.0f);

    juce::ColourGradient capGrad(juce::Colour(0xFF2A303E), cx - capR * 0.35f, cy - capR * 0.55f,
                                 juce::Colour(0xFF11141C), cx + capR * 0.55f, cy + capR * 0.65f, true);
    g.setGradientFill(capGrad);
    g.fillEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f);

    // Subtle specular metallic bezel
    g.setColour(juce::Colour(0xFF3E4659));
    g.drawEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f, 1.0f);

    // Inner recessed ring
    const float innerR = capR * 0.76f;
    g.setColour(juce::Colour(0xFF191D27));
    g.fillEllipse(cx - innerR, cy - innerR, innerR * 2.0f, innerR * 2.0f);

    // 4. Crisp burnished indicator needle
    const float pLen = capR * 0.80f;
    const float pStart = capR * 0.24f;
    const float sinA = std::sin(angle);
    const float cosA = -std::cos(angle);
    g.setColour(Palette::goldBright);
    g.drawLine(cx + sinA * pStart, cy + cosA * pStart,
               cx + sinA * pLen, cy + cosA * pLen, 2.1f);
}

void ChoirLookAndFeel::drawComboBox(juce::Graphics& g,
                                    int width, int height,
                                    bool,
                                    int, int, int, int,
                                    juce::ComboBox&)
{
    const auto r = juce::Rectangle<float>(0.5f, 0.5f, static_cast<float>(width) - 1.0f, static_cast<float>(height) - 1.0f);
    g.setColour(Palette::bgWell);
    g.fillRoundedRectangle(r, 4.0f);
    g.setColour(Palette::borderGold.withAlpha(0.70f));
    g.drawRoundedRectangle(r, 4.0f, 1.0f);

    // Minimalist downward chevron
    const float ax = static_cast<float>(width) - 14.0f;
    const float ay = static_cast<float>(height) * 0.5f - 2.0f;
    juce::Path arrow;
    arrow.startNewSubPath(ax - 3.5f, ay);
    arrow.lineTo(ax, ay + 4.2f);
    arrow.lineTo(ax + 3.5f, ay);
    g.setColour(Palette::gold);
    g.strokePath(arrow, juce::PathStrokeType(1.5f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
}

void ChoirLookAndFeel::drawPopupMenuBackground(juce::Graphics& g, int width, int height)
{
    g.fillAll(Palette::bgCard);
    g.setColour(Palette::borderGold.withAlpha(0.7f));
    g.drawRect(0, 0, width, height, 1);
}

void ChoirLookAndFeel::drawButtonBackground(juce::Graphics& g,
                                            juce::Button& button,
                                            const juce::Colour&,
                                            bool isHighlighted,
                                            bool isDown)
{
    const auto r = button.getLocalBounds().toFloat().reduced(0.5f);
    const bool on = button.getToggleState();

    if (on)
    {
        g.setColour(Palette::gold);
        g.fillRoundedRectangle(r, 3.5f);
    }
    else
    {
        g.setColour(isDown ? juce::Colour(0xFF282F3F)
                           : (isHighlighted ? juce::Colour(0xFF222836) : Palette::bgCardHeader));
        g.fillRoundedRectangle(r, 3.5f);
        g.setColour(Palette::borderSubtle);
        g.drawRoundedRectangle(r, 3.5f, 1.0f);
    }
}

} // namespace choirx
