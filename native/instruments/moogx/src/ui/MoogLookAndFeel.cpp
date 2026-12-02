#include "MoogLookAndFeel.h"

#include <cmath>

namespace moogx::ui {

MoogLookAndFeel::MoogLookAndFeel()
{
    setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff1A1C20));
    setColour(juce::ComboBox::textColourId, palette::silkscreen);
    setColour(juce::ComboBox::outlineColourId, juce::Colour(0xff4A4D55));
    setColour(juce::ComboBox::arrowColourId, palette::silkscreen);

    setColour(juce::PopupMenu::backgroundColourId, juce::Colour(0xff191B1F));
    setColour(juce::PopupMenu::textColourId, palette::silkscreen);
    setColour(juce::PopupMenu::highlightedBackgroundColourId, palette::rockerBlueOn);
    setColour(juce::PopupMenu::highlightedTextColourId, juce::Colours::white);

    setColour(juce::TextButton::buttonColourId, juce::Colour(0xff23262C));
    setColour(juce::TextButton::buttonOnColourId, palette::rockerBlueOn);
    setColour(juce::TextButton::textColourOffId, palette::silkscreen);
    setColour(juce::TextButton::textColourOnId, juce::Colours::white);
}

void MoogLookAndFeel::drawWalnutRect(juce::Graphics& g, juce::Rectangle<float> area, bool verticalGrain)
{
    g.saveState();
    g.reduceClipRegion(area.toNearestInt());

    // Rich warm American walnut base gradient
    juce::ColourGradient baseGrad(palette::walnutLight,
                                  verticalGrain ? area.getX() : area.getX(),
                                  verticalGrain ? area.getY() : area.getY(),
                                  palette::walnutDark,
                                  verticalGrain ? area.getRight() : area.getX(),
                                  verticalGrain ? area.getY() : area.getBottom(),
                                  false);
    baseGrad.addColour(0.35, palette::walnutMid);
    baseGrad.addColour(0.72, palette::walnutMid.darker(0.18f));
    g.setGradientFill(baseGrad);
    g.fillRect(area);

    // Procedural organic wood-grain fibers
    const int lines = verticalGrain ? static_cast<int>(area.getWidth() * 0.85f)
                                    : static_cast<int>(area.getHeight() * 0.85f);
    for (int i = 0; i < lines; ++i)
    {
        const float t = static_cast<float>(i) / std::max(1.0f, static_cast<float>(lines));
        const float waveFreq = 0.012f + 0.009f * std::sin(t * 17.3f);
        const float waveAmp = 1.6f + 2.2f * std::cos(t * 11.7f);
        const float alpha = 0.07f + 0.13f * std::fabs(std::sin(t * 29.1f));
        const bool darkFiber = (i % 3 != 0);

        g.setColour((darkFiber ? palette::walnutDark : palette::walnutEdge).withAlpha(alpha));

        juce::Path grain;
        if (verticalGrain)
        {
            const float baseX = area.getX() + t * area.getWidth();
            grain.startNewSubPath(baseX, area.getY());
            for (float y = area.getY(); y <= area.getBottom() + 8.0f; y += 16.0f)
            {
                const float xOff = std::sin(y * waveFreq + t * 9.0f) * waveAmp;
                grain.lineTo(baseX + xOff, y);
            }
        }
        else
        {
            const float baseY = area.getY() + t * area.getHeight();
            grain.startNewSubPath(area.getX(), baseY);
            for (float x = area.getX(); x <= area.getRight() + 8.0f; x += 20.0f)
            {
                const float yOff = std::sin(x * waveFreq + t * 9.0f) * waveAmp;
                grain.lineTo(x, baseY + yOff);
            }
        }
        g.strokePath(grain, juce::PathStrokeType(darkFiber ? 1.2f : 0.8f));
    }

    // Bevel highlight and inner cabinet edge shadow
    g.setColour(palette::walnutEdge.withAlpha(0.32f));
    g.drawRect(area.reduced(0.5f), 1.0f);
    g.setColour(juce::Colours::black.withAlpha(0.45f));
    g.drawLine(area.getX(), area.getBottom() - 0.5f, area.getRight(), area.getBottom() - 0.5f, 1.2f);

    g.restoreState();
}

void MoogLookAndFeel::drawWaveformIcon(juce::Graphics& g, juce::Rectangle<float> r, int waveIndex, bool isOsc3, juce::Colour col)
{
    g.setColour(col);
    const float x0 = r.getX();
    const float x1 = r.getRight();
    const float yTop = r.getY();
    const float yBot = r.getBottom();
    const float yMid = r.getCentreY();
    const float w = r.getWidth();

    juce::Path p;
    switch (waveIndex)
    {
        case 0: // Triangle
            p.startNewSubPath(x0, yMid);
            p.lineTo(x0 + w * 0.25f, yTop);
            p.lineTo(x0 + w * 0.75f, yBot);
            p.lineTo(x1, yMid);
            break;

        case 1: // Sharktooth (Osc 1/2) or Reverse Sawtooth (Osc 3)
            if (isOsc3)
            {
                // Reverse Sawtooth (falling ramp)
                p.startNewSubPath(x0, yBot);
                p.lineTo(x0, yTop);
                p.lineTo(x1, yBot);
            }
            else
            {
                // Iconic Minimoog Sharktooth (Tri-Saw hybrid)
                p.startNewSubPath(x0, yBot);
                p.lineTo(x0 + w * 0.42f, yTop);
                p.lineTo(x0 + w * 0.54f, yMid);
                p.lineTo(x0 + w * 0.85f, yTop + (yBot - yTop) * 0.18f);
                p.lineTo(x1, yBot);
            }
            break;

        case 2: // Sawtooth (rising ramp)
            p.startNewSubPath(x0, yBot);
            p.lineTo(x1, yTop);
            p.lineTo(x1, yBot);
            break;

        case 3: // Square (50%)
            p.startNewSubPath(x0, yBot);
            p.lineTo(x0, yTop);
            p.lineTo(x0 + w * 0.5f, yTop);
            p.lineTo(x0 + w * 0.5f, yBot);
            p.lineTo(x1, yBot);
            p.lineTo(x1, yTop);
            break;

        case 4: // Wide Pulse (~30%)
            p.startNewSubPath(x0, yBot);
            p.lineTo(x0, yTop);
            p.lineTo(x0 + w * 0.34f, yTop);
            p.lineTo(x0 + w * 0.34f, yBot);
            p.lineTo(x1, yBot);
            break;

        case 5: // Narrow Pulse (~15%)
            p.startNewSubPath(x0, yBot);
            p.lineTo(x0, yTop);
            p.lineTo(x0 + w * 0.18f, yTop);
            p.lineTo(x0 + w * 0.18f, yBot);
            p.lineTo(x1, yBot);
            break;

        default:
            break;
    }

    g.strokePath(p, juce::PathStrokeType(1.35f, juce::PathStrokeType::mitered, juce::PathStrokeType::rounded));
}

void MoogLookAndFeel::drawRotarySlider(juce::Graphics& g,
                                       int x, int y, int width, int height,
                                       float sliderPos,
                                       float rotaryStartAngle,
                                       float rotaryEndAngle,
                                       juce::Slider& slider)
{
    const auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                               static_cast<float>(width), static_cast<float>(height));
    const float cx = bounds.getCentreX();
    const float cy = bounds.getCentreY();
    const float radius = std::min(bounds.getWidth(), bounds.getHeight()) * 0.44f;
    const float angle = rotaryStartAngle + sliderPos * (rotaryEndAngle - rotaryStartAngle);

    // Subtle soft drop shadow under the Minimoog skirt
    g.setColour(juce::Colours::black.withAlpha(0.55f));
    g.fillEllipse(cx - radius + 1.5f, cy - radius + 3.0f, radius * 2.0f, radius * 2.0f);

    // Outer scalloped/fluted black bakelite skirt (12 authentic Minimoog flutes)
    {
        juce::Path skirt;
        constexpr int numFlutes = 12;
        constexpr int pts = numFlutes * 8;
        for (int i = 0; i <= pts; ++i)
        {
            const float a = angle + (static_cast<float>(i) / static_cast<float>(pts)) * juce::MathConstants<float>::twoPi;
            const float fluteWave = std::cos(static_cast<float>(i) * juce::MathConstants<float>::twoPi / 8.0f);
            const float r = radius * (0.955f + 0.045f * fluteWave);
            const float px = cx + std::sin(a) * r;
            const float py = cy - std::cos(a) * r;
            if (i == 0) skirt.startNewSubPath(px, py);
            else        skirt.lineTo(px, py);
        }
        skirt.closeSubPath();

        juce::ColourGradient skirtGrad(juce::Colour(0xff2B2E34), cx - radius * 0.6f, cy - radius * 0.7f,
                                       juce::Colour(0xff0A0B0D), cx + radius * 0.7f, cy + radius * 0.7f, false);
        g.setGradientFill(skirtGrad);
        g.fillPath(skirt);

        g.setColour(juce::Colour(0xff3E424A).withAlpha(0.45f));
        g.strokePath(skirt, juce::PathStrokeType(0.8f));
    }

    // Inner recessed bevel ring
    const float capRadius = radius * 0.68f;
    g.setColour(juce::Colour(0xff08090B));
    g.fillEllipse(cx - capRadius - 1.2f, cy - capRadius - 1.2f, (capRadius + 1.2f) * 2.0f, (capRadius + 1.2f) * 2.0f);

    // Brushed silver-aluminum Moog center cap with metallic sheen
    {
        juce::ColourGradient capGrad(palette::knobSilverHi, cx - capRadius * 0.65f, cy - capRadius * 0.75f,
                                     palette::knobSilverLo, cx + capRadius * 0.75f, cy + capRadius * 0.75f, false);
        capGrad.addColour(0.48, palette::knobSilverMid);
        g.setGradientFill(capGrad);
        g.fillEllipse(cx - capRadius, cy - capRadius, capRadius * 2.0f, capRadius * 2.0f);

        // Subtle concentric spun-aluminum lathe grooves
        g.setColour(juce::Colours::white.withAlpha(0.18f));
        g.drawEllipse(cx - capRadius * 0.72f, cy - capRadius * 0.72f, capRadius * 1.44f, capRadius * 1.44f, 0.7f);
        g.setColour(juce::Colours::black.withAlpha(0.16f));
        g.drawEllipse(cx - capRadius * 0.42f, cy - capRadius * 0.42f, capRadius * 0.84f, capRadius * 0.84f, 0.7f);

        // Crisp metallic rim highlight
        g.setColour(juce::Colours::white.withAlpha(0.55f));
        g.drawEllipse(cx - capRadius + 0.5f, cy - capRadius + 0.5f, (capRadius - 0.5f) * 2.0f, (capRadius - 0.5f) * 2.0f, 0.9f);
    }

    // Iconic white Minimoog pointer line extending across skirt + edge of silver cap
    const float sinA = std::sin(angle);
    const float cosA = std::cos(angle);
    const float rStart = capRadius * 0.28f;
    const float rEnd = radius * 0.96f;

    // Dark backing line for maximum contrast against silver cap
    g.setColour(juce::Colours::black.withAlpha(0.65f));
    g.drawLine(cx + sinA * rStart, cy - cosA * rStart,
               cx + sinA * rEnd,   cy - cosA * rEnd, 3.0f);

    g.setColour(slider.isMouseOverOrDragging() ? juce::Colours::white : palette::silkscreen);
    g.drawLine(cx + sinA * rStart, cy - cosA * rStart,
               cx + sinA * rEnd,   cy - cosA * rEnd, 1.9f);
}

void MoogLookAndFeel::drawComboBox(juce::Graphics& g, int width, int height, bool /*isButtonDown*/,
                                   int buttonX, int buttonY, int buttonW, int buttonH,
                                   juce::ComboBox& box)
{
    const auto r = juce::Rectangle<float>(0.5f, 0.5f, static_cast<float>(width) - 1.0f, static_cast<float>(height) - 1.0f);
    g.setColour(box.findColour(juce::ComboBox::backgroundColourId));
    g.fillRoundedRectangle(r, 3.0f);

    g.setColour(box.isMouseOver() ? palette::silkscreen.withAlpha(0.75f)
                                  : box.findColour(juce::ComboBox::outlineColourId));
    g.drawRoundedRectangle(r, 3.0f, 1.0f);

    // Crisp dropdown chevron
    const float cx = static_cast<float>(buttonX) + static_cast<float>(buttonW) * 0.5f;
    const float cy = static_cast<float>(buttonY) + static_cast<float>(buttonH) * 0.5f;
    juce::Path arrow;
    arrow.startNewSubPath(cx - 4.0f, cy - 2.0f);
    arrow.lineTo(cx, cy + 2.5f);
    arrow.lineTo(cx + 4.0f, cy - 2.0f);
    g.setColour(palette::silkscreen);
    g.strokePath(arrow, juce::PathStrokeType(1.4f, juce::PathStrokeType::mitered, juce::PathStrokeType::rounded));
}

void MoogLookAndFeel::drawButtonBackground(juce::Graphics& g, juce::Button& button,
                                           const juce::Colour& backgroundColour,
                                           bool shouldDrawButtonAsHighlighted,
                                           bool shouldDrawButtonAsDown)
{
    const auto r = button.getLocalBounds().toFloat().reduced(0.5f);
    auto col = backgroundColour;
    if (shouldDrawButtonAsDown) col = col.brighter(0.18f);
    else if (shouldDrawButtonAsHighlighted) col = col.brighter(0.10f);

    g.setColour(col);
    g.fillRoundedRectangle(r, 3.0f);

    g.setColour(button.getToggleState() ? palette::silkscreen.withAlpha(0.85f)
                                        : juce::Colour(0xff4E525B));
    g.drawRoundedRectangle(r, 3.0f, 1.0f);
}

juce::Font MoogLookAndFeel::getComboBoxFont(juce::ComboBox&)
{
    return juce::Font(juce::FontOptions(12.5f).withStyle("Bold"));
}

juce::Font MoogLookAndFeel::getPopupMenuFont()
{
    return juce::Font(juce::FontOptions(12.5f));
}

} // namespace moogx::ui
