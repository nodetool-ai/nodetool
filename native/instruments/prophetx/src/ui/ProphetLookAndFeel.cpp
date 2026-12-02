#include "ProphetLookAndFeel.h"

#include <cmath>

namespace prophetx::ui
{

ProphetLookAndFeel::ProphetLookAndFeel()
{
    setColour(juce::PopupMenu::backgroundColourId, juce::Colour(0xff181a1f));
    setColour(juce::PopupMenu::textColourId, Colors::silkscreenWhite);
    setColour(juce::PopupMenu::highlightedBackgroundColourId, juce::Colour(0xff7d1d16));
    setColour(juce::PopupMenu::highlightedTextColourId, juce::Colours::white);
}

void ProphetLookAndFeel::drawRotarySlider(juce::Graphics& g,
                                          int x, int y, int width, int height,
                                          float sliderPos,
                                          float rotaryStartAngle,
                                          float rotaryEndAngle,
                                          juce::Slider& slider)
{
    const auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                               static_cast<float>(width), static_cast<float>(height));
    const float size = std::min(bounds.getWidth(), bounds.getHeight());
    const float cx = bounds.getCentreX();
    const float cy = bounds.getCentreY();
    const float outerR = size * 0.46f;
    const float knobR = outerR * 0.78f;
    const float capR = knobR * 0.72f;

    const bool isBipolar = slider.getProperties().getWithDefault("bipolar", false);
    const float angle = rotaryStartAngle + sliderPos * (rotaryEndAngle - rotaryStartAngle);

    // 1. Classic Prophet-5 silk-screened radial tick marks around the skirt
    const int numTicks = isBipolar ? 11 : 11;
    for (int i = 0; i < numTicks; ++i)
    {
        const float frac = static_cast<float>(i) / static_cast<float>(numTicks - 1);
        const float a = rotaryStartAngle + frac * (rotaryEndAngle - rotaryStartAngle);
        const bool major = (i == 0 || i == numTicks - 1 || i == numTicks / 2);
        const float r1 = outerR * 0.90f;
        const float r2 = outerR * (major ? 1.07f : 1.01f);
        const float sa = std::sin(a);
        const float ca = -std::cos(a);

        g.setColour(major ? Colors::silkscreenWhite.withAlpha(0.88f)
                          : Colors::silkscreenWhite.withAlpha(0.42f));
        g.drawLine(cx + sa * r1, cy + ca * r1,
                   cx + sa * r2, cy + ca * r2,
                   major ? 1.3f : 0.9f);
    }

    // 2. Soft drop shadow under skirt
    g.setColour(juce::Colours::black.withAlpha(0.65f));
    g.fillEllipse(cx - knobR - 1.5f, cy - knobR + 2.5f, (knobR + 1.5f) * 2.0f, (knobR + 1.5f) * 2.0f);

    // 3. Sequential-style fluted black skirt with subtle metallic bevel
    {
        juce::ColourGradient skirtGrad(juce::Colour(0xff2c2f36), cx - knobR * 0.4f, cy - knobR * 0.7f,
                                       juce::Colour(0xff0b0c0e), cx + knobR * 0.6f, cy + knobR * 0.8f, false);
        g.setGradientFill(skirtGrad);
        g.fillEllipse(cx - knobR, cy - knobR, knobR * 2.0f, knobR * 2.0f);

        // Fluted ridges around circumference
        const int flutes = 16;
        for (int i = 0; i < flutes; ++i)
        {
            const float fa = angle + (static_cast<float>(i) / static_cast<float>(flutes)) * juce::MathConstants<float>::twoPi;
            const float fx = cx + std::sin(fa) * (knobR * 0.88f);
            const float fy = cy - std::cos(fa) * (knobR * 0.88f);
            g.setColour(juce::Colours::white.withAlpha(0.08f));
            g.fillEllipse(fx - 1.1f, fy - 1.1f, 2.2f, 2.2f);
        }

        g.setColour(juce::Colour(0xff42464f).withAlpha(0.65f));
        g.drawEllipse(cx - knobR, cy - knobR, knobR * 2.0f, knobR * 2.0f, 1.0f);
    }

    // 4. Satin anodized silver/aluminum top cap (classic Prophet-5 Rev 2/3 brushed silver insert!)
    {
        juce::ColourGradient capGrad(juce::Colour(0xff444850), cx - capR * 0.6f, cy - capR * 0.7f,
                                     juce::Colour(0xff1e2026), cx + capR * 0.7f, cy + capR * 0.7f, false);
        g.setGradientFill(capGrad);
        g.fillEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f);

        // Inner spun-aluminum sheen ring
        g.setColour(juce::Colours::white.withAlpha(0.18f));
        g.drawEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f, 0.9f);
    }

    // 5. Crisp white indicator line
    {
        const float sa = std::sin(angle);
        const float ca = -std::cos(angle);
        const float rStart = capR * 0.20f;
        const float rEnd   = knobR * 0.96f;

        g.setColour(Colors::silkscreenWhite);
        g.drawLine(cx + sa * rStart, cy + ca * rStart,
                   cx + sa * rEnd,   cy + ca * rEnd,
                   std::max(1.8f, size * 0.045f));
    }
}

void ProphetLookAndFeel::drawToggleButton(juce::Graphics& g,
                                          juce::ToggleButton& button,
                                          bool shouldDrawButtonAsHighlighted,
                                          bool /*shouldDrawButtonAsDown*/)
{
    const auto b = button.getLocalBounds().toFloat().reduced(1.0f);
    const bool on = button.getToggleState();
    const bool compact = b.getHeight() < 26.0f;

    // Classic Prophet-5 dark rectangular switch bezel with glowing red LED pill on top/left
    const float corner = 3.0f;
    g.setColour(juce::Colours::black.withAlpha(0.55f));
    g.fillRoundedRectangle(b.translated(0.0f, 1.2f), corner);

    juce::Colour bodyTop = on ? juce::Colour(0xff381b1a) : juce::Colour(0xff292c33);
    juce::Colour bodyBot = on ? juce::Colour(0xff211111) : juce::Colour(0xff191b20);
    if (shouldDrawButtonAsHighlighted)
    {
        bodyTop = bodyTop.brighter(0.12f);
        bodyBot = bodyBot.brighter(0.10f);
    }

    juce::ColourGradient bg(bodyTop, b.getTopLeft(), bodyBot, b.getBottomLeft(), false);
    g.setGradientFill(bg);
    g.fillRoundedRectangle(b, corner);

    g.setColour(on ? Colors::ledRedOn.withAlpha(0.75f) : juce::Colour(0xff4c505a));
    g.drawRoundedRectangle(b, corner, 1.0f);

    // Glowing Red LED bar (top bar for standard buttons, left dot for compact horizontal toggles)
    if (!compact)
    {
        const float ledW = std::min(16.0f, b.getWidth() * 0.44f);
        const float ledH = 3.8f;
        const juce::Rectangle<float> ledRect(b.getCentreX() - ledW * 0.5f, b.getY() + 4.0f, ledW, ledH);
        if (on)
        {
            g.setColour(Colors::ledRedGlow);
            g.fillRoundedRectangle(ledRect.expanded(3.0f, 2.2f), 3.0f);
            g.setColour(Colors::ledRedOn);
            g.fillRoundedRectangle(ledRect, 1.5f);
            g.setColour(juce::Colour(0xffffb8aa));
            g.fillRoundedRectangle(ledRect.reduced(3.0f, 1.0f), 1.0f);
        }
        else
        {
            g.setColour(Colors::ledRedOff);
            g.fillRoundedRectangle(ledRect, 1.5f);
        }

        auto textRect = b.withTrimmedTop(9.0f).reduced(2.0f, 1.0f);
        g.setColour(on ? juce::Colours::white : Colors::silkscreenWhite.withAlpha(0.78f));
        g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        g.drawFittedText(button.getButtonText(), textRect.toNearestInt(), juce::Justification::centred, 1);
    }
    else
    {
        const float dotR = 3.0f;
        const float dotX = b.getX() + 7.5f;
        const float dotY = b.getCentreY();
        if (on)
        {
            g.setColour(Colors::ledRedGlow);
            g.fillEllipse(dotX - dotR - 2.5f, dotY - dotR - 2.5f, (dotR + 2.5f) * 2.0f, (dotR + 2.5f) * 2.0f);
            g.setColour(Colors::ledRedOn);
            g.fillEllipse(dotX - dotR, dotY - dotR, dotR * 2.0f, dotR * 2.0f);
            g.setColour(juce::Colour(0xffffc4b8));
            g.fillEllipse(dotX - 1.1f, dotY - 1.1f, 2.2f, 2.2f);
        }
        else
        {
            g.setColour(Colors::ledRedOff);
            g.fillEllipse(dotX - dotR, dotY - dotR, dotR * 2.0f, dotR * 2.0f);
        }

        auto textRect = b.withTrimmedLeft(13.0f).reduced(2.0f, 0.0f);
        g.setColour(on ? juce::Colours::white : Colors::silkscreenWhite.withAlpha(0.80f));
        g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        g.drawFittedText(button.getButtonText(), textRect.toNearestInt(), juce::Justification::centredLeft, 1);
    }
}

void ProphetLookAndFeel::drawButtonBackground(juce::Graphics& g,
                                              juce::Button& button,
                                              const juce::Colour& /*backgroundColour*/,
                                              bool shouldDrawButtonAsHighlighted,
                                              bool shouldDrawButtonAsDown)
{
    const auto b = button.getLocalBounds().toFloat().reduced(0.5f);
    const bool on = button.getToggleState();

    juce::Colour top = on ? juce::Colour(0xff6b1d18) : juce::Colour(0xff2c2f37);
    juce::Colour bot = on ? juce::Colour(0xff3c100d) : juce::Colour(0xff1b1d22);
    if (shouldDrawButtonAsDown)
    {
        top = top.darker(0.2f);
        bot = bot.darker(0.2f);
    }
    else if (shouldDrawButtonAsHighlighted)
    {
        top = top.brighter(0.15f);
        bot = bot.brighter(0.12f);
    }

    juce::ColourGradient grad(top, b.getTopLeft(), bot, b.getBottomLeft(), false);
    g.setGradientFill(grad);
    g.fillRoundedRectangle(b, 3.0f);

    g.setColour(on ? Colors::ledRedOn.withAlpha(0.85f) : juce::Colour(0xff525660));
    g.drawRoundedRectangle(b, 3.0f, 1.0f);
}

void ProphetLookAndFeel::drawButtonText(juce::Graphics& g,
                                        juce::TextButton& button,
                                        bool /*shouldDrawButtonAsHighlighted*/,
                                        bool /*shouldDrawButtonAsDown*/)
{
    g.setFont(juce::FontOptions(10.5f, juce::Font::bold));
    g.setColour(button.getToggleState() ? juce::Colours::white : Colors::silkscreenWhite);
    g.drawFittedText(button.getButtonText(),
                     button.getLocalBounds().reduced(3, 1),
                     juce::Justification::centred, 1);
}

void ProphetLookAndFeel::drawWalnutSideCheek(juce::Graphics& g, juce::Rectangle<float> bounds, bool isLeft)
{
    // Base rich American walnut wood gradient
    juce::ColourGradient wood(isLeft ? Colors::walnutLight : Colors::walnutDark, bounds.getTopLeft(),
                              isLeft ? Colors::walnutDark : Colors::walnutLight, bounds.getTopRight(), false);
    wood.addColour(0.45, Colors::walnutMid);
    g.setGradientFill(wood);
    g.fillRect(bounds);

    // Subtle procedural vertical wood grain lines
    g.saveState();
    g.reduceClipRegion(bounds.toNearestInt());
    for (int i = 0; i < 14; ++i)
    {
        const float frac = static_cast<float>(i) / 14.0f;
        const float x0 = bounds.getX() + frac * bounds.getWidth();
        juce::Path grain;
        grain.startNewSubPath(x0, bounds.getY());
        for (float y = bounds.getY(); y <= bounds.getBottom(); y += 36.0f)
        {
            const float wobble = std::sin(y * 0.015f + static_cast<float>(i) * 1.7f) * 2.2f;
            grain.lineTo(x0 + wobble, y);
        }
        g.setColour((i % 2 == 0) ? juce::Colour(0x281e0d05) : juce::Colour(0x1ca86b42));
        g.strokePath(grain, juce::PathStrokeType(1.3f));
    }
    g.restoreState();

    // Inner bevel shadow against anodized aluminum chassis
    const float edgeX = isLeft ? (bounds.getRight() - 2.0f) : bounds.getX();
    g.setColour(juce::Colours::black.withAlpha(0.70f));
    g.fillRect(edgeX, bounds.getY(), 2.0f, bounds.getHeight());

    // Outer highlight edge
    const float outerX = isLeft ? bounds.getX() : (bounds.getRight() - 1.5f);
    g.setColour(juce::Colour(0x38ffdcb8));
    g.fillRect(outerX, bounds.getY(), 1.5f, bounds.getHeight());
}

void ProphetLookAndFeel::drawPanelSectionBox(juce::Graphics& g,
                                             juce::Rectangle<float> bounds,
                                             const juce::String& title)
{
    // Subtle dark brushed background inside section
    g.setColour(juce::Colour(0xff101216).withAlpha(0.55f));
    g.fillRoundedRectangle(bounds, 4.0f);

    // Classic Sequential Circuits silk-screened white border broken cleanly at the centered header title
    const auto font = juce::FontOptions(11.0f, juce::Font::bold);
    g.setFont(font);
    const float textW = std::ceil(juce::GlyphArrangement::getStringWidth(juce::Font(font), title)) + 14.0f;
    const float titleMid = bounds.getCentreX();
    const float gapL = std::max(bounds.getX() + 6.0f, titleMid - textW * 0.5f);
    const float gapR = std::min(bounds.getRight() - 6.0f, titleMid + textW * 0.5f);

    const float topY = bounds.getY() + 7.0f;
    const float botY = bounds.getBottom() - 1.0f;
    const float leftX = bounds.getX() + 1.0f;
    const float rightX = bounds.getRight() - 1.0f;

    juce::Path border;
    border.startNewSubPath(gapL, topY);
    border.lineTo(leftX + 3.0f, topY);
    border.quadraticTo(leftX, topY, leftX, topY + 3.0f);
    border.lineTo(leftX, botY - 3.0f);
    border.quadraticTo(leftX, botY, leftX + 3.0f, botY);
    border.lineTo(rightX - 3.0f, botY);
    border.quadraticTo(rightX, botY, rightX, botY - 3.0f);
    border.lineTo(rightX, topY + 3.0f);
    border.quadraticTo(rightX, topY, rightX - 3.0f, topY);
    border.lineTo(gapR, topY);

    g.setColour(Colors::silkscreenWhite.withAlpha(0.82f));
    g.strokePath(border, juce::PathStrokeType(1.25f));

    // Centered crisp title text
    g.setColour(Colors::silkscreenWhite);
    g.drawText(title,
               juce::Rectangle<float>(gapL, bounds.getY(), gapR - gapL, 14.0f).toNearestInt(),
               juce::Justification::centred, false);
}

} // namespace prophetx::ui
