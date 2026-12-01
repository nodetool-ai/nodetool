#include "DreadLookAndFeel.h"
#include <cmath>

namespace dreadx::ui {

DreadLookAndFeel::DreadLookAndFeel() {
    setColour(juce::ResizableWindow::backgroundColourId, DreadPalette::obsidianBg);
    setColour(juce::ComboBox::backgroundColourId, DreadPalette::panelElevated);
    setColour(juce::ComboBox::textColourId, DreadPalette::paleSilver);
    setColour(juce::ComboBox::outlineColourId, DreadPalette::hairline);
    setColour(juce::ComboBox::arrowColourId, DreadPalette::ghostSilver);
    setColour(juce::PopupMenu::backgroundColourId, DreadPalette::panelCharcoal);
    setColour(juce::PopupMenu::textColourId, DreadPalette::paleSilver);
    setColour(juce::PopupMenu::highlightedBackgroundColourId, DreadPalette::darkCrimsonBg);
    setColour(juce::PopupMenu::highlightedTextColourId, DreadPalette::paleSilver);
}

void DreadLookAndFeel::drawRotarySlider(juce::Graphics& g,
                                        int x, int y, int width, int height,
                                        float sliderPos,
                                        float rotaryStartAngle,
                                        float rotaryEndAngle,
                                        juce::Slider& /*slider*/) {
    const auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                               static_cast<float>(width), static_cast<float>(height)).reduced(4.0f);
    const float radius = std::min(bounds.getWidth(), bounds.getHeight()) * 0.5f;
    const auto centre = bounds.getCentre();
    const float angle = rotaryStartAngle + sliderPos * (rotaryEndAngle - rotaryStartAngle);

    // Subtle outer machined tick marks (11 precision notches)
    const float tickInner = radius * 0.86f;
    const float tickOuter = radius * 1.00f;
    for (int i = 0; i <= 10; ++i) {
        const float t = static_cast<float>(i) / 10.0f;
        const float a = rotaryStartAngle + t * (rotaryEndAngle - rotaryStartAngle) - juce::MathConstants<float>::halfPi;
        const bool lit = (t <= sliderPos + 0.01f);
        g.setColour(lit ? DreadPalette::oxidizedRust.interpolatedWith(DreadPalette::bloodCrimson, t)
                        : DreadPalette::hairlineBright.withAlpha(0.55f));
        g.drawLine(centre.x + std::cos(a) * tickInner,
                   centre.y + std::sin(a) * tickInner,
                   centre.x + std::cos(a) * tickOuter,
                   centre.y + std::sin(a) * tickOuter,
                   (i == 0 || i == 5 || i == 10) ? 1.5f : 1.0f);
    }

    // Track arc
    const float arcR = radius * 0.78f;
    juce::Path bgArc;
    bgArc.addCentredArc(centre.x, centre.y, arcR, arcR, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
    g.setColour(DreadPalette::hairline);
    g.strokePath(bgArc, juce::PathStrokeType(2.4f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Active rust -> crimson value arc
    if (sliderPos > 0.002f) {
        juce::Path valArc;
        valArc.addCentredArc(centre.x, centre.y, arcR, arcR, 0.0f, rotaryStartAngle, angle, true);
        const auto arcColour = DreadPalette::oxidizedRust.interpolatedWith(DreadPalette::emberCrimson, sliderPos);
        g.setColour(arcColour.withAlpha(0.28f));
        g.strokePath(valArc, juce::PathStrokeType(5.4f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(arcColour);
        g.strokePath(valArc, juce::PathStrokeType(2.6f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    }

    // Machined obsidian knob cap
    const float capR = radius * 0.62f;
    juce::ColourGradient capGrad(juce::Colour(0xFF232732), centre.x - capR * 0.4f, centre.y - capR * 0.55f,
                                 juce::Colour(0xFF0C0E13), centre.x + capR * 0.45f, centre.y + capR * 0.6f, true);
    g.setGradientFill(capGrad);
    g.fillEllipse(centre.x - capR, centre.y - capR, capR * 2.0f, capR * 2.0f);

    g.setColour(DreadPalette::hairlineBright.withAlpha(0.85f));
    g.drawEllipse(centre.x - capR, centre.y - capR, capR * 2.0f, capR * 2.0f, 1.1f);

    // Subtle inner specular ring
    const float innerR = capR * 0.72f;
    g.setColour(juce::Colour(0xFF090A0E));
    g.drawEllipse(centre.x - innerR, centre.y - innerR, innerR * 2.0f, innerR * 2.0f, 1.0f);

    // Pale-silver pointer indicator needle
    const float aRad = angle - juce::MathConstants<float>::halfPi;
    const float p0 = capR * 0.24f;
    const float p1 = capR * 0.88f;
    g.setColour(DreadPalette::paleSilver);
    g.drawLine(centre.x + std::cos(aRad) * p0,
               centre.y + std::sin(aRad) * p0,
               centre.x + std::cos(aRad) * p1,
               centre.y + std::sin(aRad) * p1,
               2.2f);
}

void DreadLookAndFeel::drawLinearSlider(juce::Graphics& g,
                                        int x, int y, int width, int height,
                                        float sliderPos,
                                        float minSliderPos,
                                        float maxSliderPos,
                                        juce::Slider::SliderStyle style,
                                        juce::Slider& slider) {
    if (style != juce::Slider::LinearVertical) {
        LookAndFeel_V4::drawLinearSlider(g, x, y, width, height, sliderPos, minSliderPos, maxSliderPos, style, slider);
        return;
    }

    const float cx = static_cast<float>(x) + static_cast<float>(width) * 0.5f;
    const float trackTop = static_cast<float>(y) + 8.0f;
    const float trackBot = static_cast<float>(y + height) - 8.0f;
    const float trackH = std::max(10.0f, trackBot - trackTop);
    const float clampedPos = juce::jlimit(trackTop, trackBot, sliderPos);

    // Side scale ruler ticks
    g.setColour(DreadPalette::hairlineBright.withAlpha(0.55f));
    for (int i = 0; i <= 4; ++i) {
        const float ty = trackTop + (trackH * static_cast<float>(i) / 4.0f);
        g.drawHorizontalLine(static_cast<int>(ty), cx - 15.0f, cx - 8.0f);
        g.drawHorizontalLine(static_cast<int>(ty), cx + 8.0f, cx + 15.0f);
    }

    // Recessed obsidian fader groove
    const juce::Rectangle<float> groove(cx - 3.0f, trackTop, 6.0f, trackH);
    g.setColour(DreadPalette::orbVoid);
    g.fillRoundedRectangle(groove, 3.0f);
    g.setColour(DreadPalette::hairline);
    g.drawRoundedRectangle(groove, 3.0f, 1.0f);

    // Illuminated rust-to-crimson active bar from bottom to thumb
    const float fillH = trackBot - clampedPos;
    if (fillH > 1.0f) {
        const juce::Rectangle<float> fillRect(cx - 2.0f, clampedPos, 4.0f, fillH);
        juce::ColourGradient grad(DreadPalette::emberCrimson, cx, trackTop,
                                  DreadPalette::oxidizedRust, cx, trackBot, false);
        g.setGradientFill(grad);
        g.fillRoundedRectangle(fillRect, 2.0f);
    }

    // Sculpted machined fader cap
    const juce::Rectangle<float> thumb(cx - 13.0f, clampedPos - 6.5f, 26.0f, 13.0f);
    juce::ColourGradient thumbGrad(juce::Colour(0xFF2B303D), thumb.getX(), thumb.getY(),
                                   juce::Colour(0xFF14171F), thumb.getX(), thumb.getBottom(), false);
    g.setGradientFill(thumbGrad);
    g.fillRoundedRectangle(thumb, 2.5f);
    g.setColour(DreadPalette::hairlineBright);
    g.drawRoundedRectangle(thumb, 2.5f, 1.0f);

    // Pale-silver center index line on cap
    g.setColour(DreadPalette::paleSilver);
    g.drawLine(thumb.getX() + 4.0f, clampedPos, thumb.getRight() - 4.0f, clampedPos, 1.5f);
}

void DreadLookAndFeel::drawComboBox(juce::Graphics& g,
                                    int width, int height,
                                    bool /*isButtonDown*/,
                                    int /*buttonX*/, int /*buttonY*/, int /*buttonW*/, int /*buttonH*/,
                                    juce::ComboBox& box) {
    const auto bounds = juce::Rectangle<float>(0.0f, 0.0f, static_cast<float>(width), static_cast<float>(height)).reduced(0.5f);
    g.setColour(DreadPalette::panelElevated);
    g.fillRoundedRectangle(bounds, 4.0f);
    g.setColour(box.hasKeyboardFocus(true) ? DreadPalette::bloodCrimson : DreadPalette::hairlineBright);
    g.drawRoundedRectangle(bounds, 4.0f, 1.0f);

    // Minimalist chevron
    juce::Path arrow;
    const float ax = static_cast<float>(width) - 16.0f;
    const float ay = static_cast<float>(height) * 0.5f - 2.0f;
    arrow.startNewSubPath(ax, ay);
    arrow.lineTo(ax + 4.5f, ay + 4.5f);
    arrow.lineTo(ax + 9.0f, ay);
    g.setColour(DreadPalette::ghostSilver);
    g.strokePath(arrow, juce::PathStrokeType(1.5f));
}

void DreadLookAndFeel::drawPopupMenuBackground(juce::Graphics& g, int width, int height) {
    g.fillAll(DreadPalette::panelCharcoal);
    g.setColour(DreadPalette::hairlineBright);
    g.drawRect(0, 0, width, height, 1);
}

void DreadLookAndFeel::drawPopupMenuItem(juce::Graphics& g,
                                         const juce::Rectangle<int>& area,
                                         bool isSeparator,
                                         bool isActive,
                                         bool isHighlighted,
                                         bool isTicked,
                                         bool /*hasSubMenu*/,
                                         const juce::String& text,
                                         const juce::String& /*shortcutKeyText*/,
                                         const juce::Drawable* /*icon*/,
                                         const juce::Colour* /*textColourToUse*/) {
    if (isSeparator) {
        g.setColour(DreadPalette::hairline);
        g.drawHorizontalLine(area.getCentreY(), static_cast<float>(area.getX() + 6), static_cast<float>(area.getRight() - 6));
        return;
    }

    auto r = area.reduced(2, 1);
    if (isHighlighted && isActive) {
        g.setColour(DreadPalette::darkCrimsonBg);
        g.fillRoundedRectangle(r.toFloat(), 3.0f);
        g.setColour(DreadPalette::bloodCrimson);
        g.drawRoundedRectangle(r.toFloat(), 3.0f, 1.0f);
    }

    if (isTicked) {
        g.setColour(DreadPalette::emberCrimson);
        g.fillEllipse(static_cast<float>(r.getX() + 8), static_cast<float>(r.getCentreY() - 3), 6.0f, 6.0f);
    }

    g.setFont(getPopupMenuFont());
    g.setColour(isHighlighted ? DreadPalette::paleSilver : DreadPalette::ghostSilver);
    g.drawText(text, r.withTrimmedLeft(20), juce::Justification::centredLeft, true);
}

void DreadLookAndFeel::drawButtonBackground(juce::Graphics& g,
                                            juce::Button& button,
                                            const juce::Colour& /*backgroundColour*/,
                                            bool shouldDrawButtonAsHighlighted,
                                            bool shouldDrawButtonAsDown) {
    const auto bounds = button.getLocalBounds().toFloat().reduced(0.5f);
    const bool on = button.getToggleState();

    if (on) {
        g.setColour(DreadPalette::darkCrimsonBg);
        g.fillRoundedRectangle(bounds, 4.0f);
        g.setColour(DreadPalette::bloodCrimson);
        g.drawRoundedRectangle(bounds, 4.0f, 1.35f);
    } else {
        g.setColour(shouldDrawButtonAsDown ? DreadPalette::panelCharcoal
                    : (shouldDrawButtonAsHighlighted ? juce::Colour(0xFF212531) : DreadPalette::panelElevated));
        g.fillRoundedRectangle(bounds, 4.0f);
        g.setColour(shouldDrawButtonAsHighlighted ? DreadPalette::hairlineBright : DreadPalette::hairline);
        g.drawRoundedRectangle(bounds, 4.0f, 1.0f);
    }
}

void DreadLookAndFeel::drawButtonText(juce::Graphics& g,
                                      juce::TextButton& button,
                                      bool shouldDrawButtonAsHighlighted,
                                      bool /*shouldDrawButtonAsDown*/) {
    const bool on = button.getToggleState();
    g.setFont(juce::FontOptions(10.5f).withStyle(on ? "Bold" : "Regular"));
    g.setColour(on ? DreadPalette::paleSilver
                   : (shouldDrawButtonAsHighlighted ? DreadPalette::paleSilver : DreadPalette::ghostSilver));
    g.drawText(button.getButtonText(), button.getLocalBounds().reduced(2, 0), juce::Justification::centred, false);
}

juce::Font DreadLookAndFeel::getComboBoxFont(juce::ComboBox&) {
    return juce::Font(juce::FontOptions(12.0f));
}

juce::Font DreadLookAndFeel::getPopupMenuFont() {
    return juce::Font(juce::FontOptions(12.0f));
}

} // namespace dreadx::ui
