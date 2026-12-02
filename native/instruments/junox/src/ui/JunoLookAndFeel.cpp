#include "JunoLookAndFeel.h"

namespace junox::ui
{

JunoLookAndFeel::JunoLookAndFeel()
{
    setColour(juce::PopupMenu::backgroundColourId, juce::Colour(0xFF171A1F));
    setColour(juce::PopupMenu::textColourId, Palette::silkscreen);
    setColour(juce::PopupMenu::highlightedBackgroundColourId, Palette::rolandBlue);
    setColour(juce::PopupMenu::highlightedTextColourId, juce::Colours::white);
    setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xFF121418));
    setColour(juce::ComboBox::textColourId, Palette::silkscreen);
    setColour(juce::ComboBox::outlineColourId, juce::Colour(0xFF3A404B));
    setColour(juce::ComboBox::arrowColourId, Palette::rolandRed);
}

void JunoLookAndFeel::drawLinearSlider(juce::Graphics& g,
                                       int x, int y, int width, int height,
                                       float sliderPos, float, float,
                                       juce::Slider::SliderStyle style,
                                       juce::Slider& slider)
{
    const bool isVertical = (style == juce::Slider::LinearVertical);
    const bool isStepped = slider.getProperties().getWithDefault("steppedHpf", false);

    if (isVertical)
    {
        const float cx = static_cast<float>(x) + static_cast<float>(width) * 0.5f;
        const float trackTop = static_cast<float>(y) + 11.0f;
        const float trackBot = static_cast<float>(y + height) - 11.0f;
        const float trackH = std::max(10.0f, trackBot - trackTop);

        // Authentic Roland silkscreen tick marks on left and right of fader slot
        const int numTicks = isStepped ? 4 : 11;
        for (int i = 0; i < numTicks; ++i)
        {
            const float norm = static_cast<float>(i) / static_cast<float>(numTicks - 1);
            const float ty = trackBot - norm * trackH;
            const bool isMajor = isStepped || (i == 0 || i == 5 || i == 10);
            const float tickLen = isMajor ? 7.0f : 4.2f;

            if (isStepped && i == 0)
                g.setColour(Palette::rolandOrange); // Highlight Juno-60 Position 0 Bass Boost!
            else
                g.setColour(isMajor ? Palette::silkscreen.withAlpha(0.85f)
                                    : Palette::silkscreenDim.withAlpha(0.55f));

            g.drawLine(cx - 6.0f - tickLen, ty, cx - 5.5f, ty, isMajor ? 1.25f : 0.9f);
            g.drawLine(cx + 5.5f, ty, cx + 6.0f + tickLen, ty, isMajor ? 1.25f : 0.9f);
        }

        // Recessed metallic-lined fader slot
        const auto slotRect = juce::Rectangle<float>(cx - 3.0f, trackTop - 2.0f, 6.0f, trackH + 4.0f);
        g.setColour(juce::Colour(0xFF0A0B0E));
        g.fillRoundedRectangle(slotRect, 2.0f);
        g.setColour(juce::Colour(0xFF333944));
        g.drawRoundedRectangle(slotRect, 2.0f, 0.8f);

        // Subtle inner shadow channel
        g.setColour(juce::Colour(0xFF050608));
        g.fillRect(cx - 1.2f, trackTop, 2.4f, trackH);

        // Authentic Roland Juno-60 sculpted rectangular fader cap with bright white center line
        const float capW = std::min(22.0f, static_cast<float>(width) - 4.0f);
        const float capH = 20.0f;
        const float capY = std::clamp(sliderPos - capH * 0.5f,
                                      static_cast<float>(y),
                                      static_cast<float>(y + height) - capH);
        const auto capRect = juce::Rectangle<float>(cx - capW * 0.5f, capY, capW, capH);

        // Drop shadow under cap
        g.setColour(juce::Colours::black.withAlpha(0.55f));
        g.fillRoundedRectangle(capRect.translated(0.0f, 2.5f), 2.5f);

        // Chamfered 3D molded cap body (top slope & bottom slope catching light)
        juce::ColourGradient capGrad(juce::Colour(0xFF424852), capRect.getX(), capRect.getY(),
                                     juce::Colour(0xFF1F2329), capRect.getX(), capRect.getBottom(), false);
        capGrad.addColour(0.42, juce::Colour(0xFF2B3038));
        capGrad.addColour(0.55, juce::Colour(0xFF1A1D22));
        g.setGradientFill(capGrad);
        g.fillRoundedRectangle(capRect, 2.2f);

        // Concave finger groove in center
        g.setColour(juce::Colour(0xFF14171C));
        g.fillRect(capRect.getX() + 1.5f, capRect.getCentreY() - 3.5f, capRect.getWidth() - 3.0f, 7.0f);

        // Cap crisp border highlight
        g.setColour(juce::Colour(0xFF5A6270).withAlpha(0.7f));
        g.drawRoundedRectangle(capRect.reduced(0.5f), 2.0f, 0.9f);

        // Iconic Roland pure-white center indicator bar
        g.setColour(isStepped && slider.getValue() < 0.5 ? Palette::rolandOrange : juce::Colours::white);
        g.fillRect(capRect.getX() + 2.0f, capRect.getCentreY() - 1.1f, capRect.getWidth() - 4.0f, 2.2f);
    }
    else
    {
        // Horizontal fader (used for Bender DCO/VCF/LFO depth sliders)
        const float cy = static_cast<float>(y) + static_cast<float>(height) * 0.5f;
        const float trackLeft = static_cast<float>(x) + 8.0f;
        const float trackRight = static_cast<float>(x + width) - 8.0f;
        const float trackW = std::max(10.0f, trackRight - trackLeft);

        // Tick marks
        for (int i = 0; i <= 4; ++i)
        {
            const float tx = trackLeft + (static_cast<float>(i) / 4.0f) * trackW;
            g.setColour(Palette::silkscreenDim.withAlpha(0.6f));
            g.drawLine(tx, cy - 8.0f, tx, cy - 4.5f, 1.0f);
            g.drawLine(tx, cy + 4.5f, tx, cy + 8.0f, 1.0f);
        }

        const auto slotRect = juce::Rectangle<float>(trackLeft, cy - 2.5f, trackW, 5.0f);
        g.setColour(juce::Colour(0xFF0A0B0E));
        g.fillRoundedRectangle(slotRect, 2.0f);
        g.setColour(juce::Colour(0xFF333944));
        g.drawRoundedRectangle(slotRect, 2.0f, 0.7f);

        const float capW = 14.0f;
        const float capH = std::min(18.0f, static_cast<float>(height) - 2.0f);
        const float capX = std::clamp(sliderPos - capW * 0.5f,
                                      static_cast<float>(x),
                                      static_cast<float>(x + width) - capW);
        const auto capRect = juce::Rectangle<float>(capX, cy - capH * 0.5f, capW, capH);

        g.setColour(juce::Colours::black.withAlpha(0.5f));
        g.fillRoundedRectangle(capRect.translated(0.0f, 1.8f), 2.0f);

        juce::ColourGradient grad(juce::Colour(0xFF424852), capRect.getX(), capRect.getY(),
                                  juce::Colour(0xFF20242B), capRect.getRight(), capRect.getY(), false);
        g.setGradientFill(grad);
        g.fillRoundedRectangle(capRect, 2.0f);
        g.setColour(juce::Colour(0xFF5A6270).withAlpha(0.75f));
        g.drawRoundedRectangle(capRect.reduced(0.4f), 2.0f, 0.8f);

        g.setColour(juce::Colours::white);
        g.fillRect(capRect.getCentreX() - 1.0f, capRect.getY() + 2.0f, 2.0f, capRect.getHeight() - 4.0f);
    }
}

void JunoLookAndFeel::drawRotarySlider(juce::Graphics& g,
                                       int x, int y, int width, int height,
                                       float sliderPosProportional,
                                       float rotaryStartAngle, float rotaryEndAngle,
                                       juce::Slider& slider)
{
    const auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                               static_cast<float>(width), static_cast<float>(height)).reduced(2.0f);
    const float radius = std::min(bounds.getWidth(), bounds.getHeight()) * 0.5f;
    const float cx = bounds.getCentreX();
    const float cy = bounds.getCentreY();
    const float angle = rotaryStartAngle + sliderPosProportional * (rotaryEndAngle - rotaryStartAngle);

    // Subtle arc ticks around vintage Roland knob
    const float outerR = radius;
    const float knobR = radius * 0.78f;

    juce::Path bgArc;
    bgArc.addCentredArc(cx, cy, outerR - 1.5f, outerR - 1.5f, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
    g.setColour(juce::Colour(0xFF333944));
    g.strokePath(bgArc, juce::PathStrokeType(2.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    const bool isAccentRed = slider.getProperties().getWithDefault("accentRed", false);
    juce::Path valArc;
    valArc.addCentredArc(cx, cy, outerR - 1.5f, outerR - 1.5f, 0.0f, rotaryStartAngle, angle, true);
    g.setColour(isAccentRed ? Palette::rolandRed : Palette::rolandBlue);
    g.strokePath(valArc, juce::PathStrokeType(2.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Drop shadow
    g.setColour(juce::Colours::black.withAlpha(0.55f));
    g.fillEllipse(cx - knobR, cy - knobR + 1.8f, knobR * 2.0f, knobR * 2.0f);

    // Brushed dark Roland knob body
    juce::ColourGradient knobGrad(juce::Colour(0xFF454C57), cx - knobR * 0.5f, cy - knobR * 0.8f,
                                  juce::Colour(0xFF171A1F), cx + knobR * 0.6f, cy + knobR * 0.9f, false);
    g.setGradientFill(knobGrad);
    g.fillEllipse(cx - knobR, cy - knobR, knobR * 2.0f, knobR * 2.0f);

    // Silver-anodized top cap inlay
    const float capR = knobR * 0.72f;
    g.setColour(juce::Colour(0xFF282D35));
    g.fillEllipse(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f);
    g.setColour(juce::Colour(0xFF5D6675).withAlpha(0.6f));
    g.drawEllipse(cx - knobR + 0.5f, cy - knobR + 0.5f, (knobR - 0.5f) * 2.0f, (knobR - 0.5f) * 2.0f, 0.9f);

    // White pointer line
    juce::Path pointer;
    pointer.addRoundedRectangle(-1.2f, -knobR + 2.0f, 2.4f, knobR * 0.62f, 1.0f);
    pointer.applyTransform(juce::AffineTransform::rotation(angle).translated(cx, cy));
    g.setColour(juce::Colours::white);
    g.fillPath(pointer);
}

void JunoLookAndFeel::drawComboBox(juce::Graphics& g,
                                   int width, int height, bool,
                                   int, int, int, int,
                                   juce::ComboBox&)
{
    const auto r = juce::Rectangle<float>(0.0f, 0.0f, static_cast<float>(width), static_cast<float>(height));
    g.setColour(juce::Colour(0xFF101216));
    g.fillRoundedRectangle(r, 3.0f);
    g.setColour(juce::Colour(0xFF3E4552));
    g.drawRoundedRectangle(r.reduced(0.5f), 3.0f, 1.0f);

    // Subtle right dropdown chevron
    juce::Path arrow;
    const float ax = static_cast<float>(width) - 14.0f;
    const float ay = static_cast<float>(height) * 0.5f - 2.0f;
    arrow.startNewSubPath(ax, ay);
    arrow.lineTo(ax + 4.5f, ay + 4.5f);
    arrow.lineTo(ax + 9.0f, ay);
    g.setColour(Palette::rolandRed);
    g.strokePath(arrow, juce::PathStrokeType(1.8f, juce::PathStrokeType::mitered, juce::PathStrokeType::rounded));
}

void JunoLookAndFeel::drawPopupMenuBackground(juce::Graphics& g, int width, int height)
{
    g.fillAll(juce::Colour(0xFF171A1F));
    g.setColour(juce::Colour(0xFF3D4450));
    g.drawRect(0, 0, width, height, 1);
}

void JunoLookAndFeel::drawPopupMenuItem(juce::Graphics& g, const juce::Rectangle<int>& area,
                                        bool isSeparator, bool isActive, bool isHighlighted,
                                        bool isTicked, bool,
                                        const juce::String& text, const juce::String&,
                                        const juce::Drawable*, const juce::Colour*)
{
    if (isSeparator)
    {
        g.setColour(juce::Colour(0xFF2F3540));
        g.fillRect(area.reduced(6, 0).withHeight(1).withY(area.getCentreY()));
        return;
    }

    auto r = area.reduced(2, 1);
    if (isHighlighted && isActive)
    {
        g.setColour(Palette::rolandBlue);
        g.fillRoundedRectangle(r.toFloat(), 2.0f);
    }

    g.setColour(isHighlighted ? juce::Colours::white
                              : (isTicked ? Palette::rolandOrange : Palette::silkscreen));
    g.setFont(juce::FontOptions(13.0f, isTicked ? juce::Font::bold : juce::Font::plain));
    g.drawText(text, r.reduced(8, 0), juce::Justification::centredLeft, true);
}

} // namespace junox::ui
