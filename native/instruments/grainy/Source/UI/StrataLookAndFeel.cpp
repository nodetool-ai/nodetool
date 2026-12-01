#include "StrataLookAndFeel.h"
#include <cmath>

namespace strata::ui
{
    StrataLookAndFeel::StrataLookAndFeel()
    {
        setColour(juce::ResizableWindow::backgroundColourId, Palette::bgCanvas);
        setColour(juce::ComboBox::backgroundColourId, Palette::controlBg);
        setColour(juce::ComboBox::outlineColourId, Palette::borderSubtle);
        setColour(juce::ComboBox::textColourId, Palette::textPrimary);
        setColour(juce::ComboBox::arrowColourId, Palette::textSecondary);
        setColour(juce::PopupMenu::backgroundColourId, Palette::panelElevated);
        setColour(juce::PopupMenu::textColourId, Palette::textPrimary);
        setColour(juce::PopupMenu::highlightedBackgroundColourId, Palette::accentGold.withAlpha(0.22f));
        setColour(juce::PopupMenu::highlightedTextColourId, Palette::textPrimary);
    }

    void StrataLookAndFeel::drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                                             float sliderPos, float rotaryStartAngle,
                                             float rotaryEndAngle, juce::Slider& slider)
    {
        const auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                                   static_cast<float>(width), static_cast<float>(height)).reduced(4.0f);
        const float radius = std::min(bounds.getWidth(), bounds.getHeight()) * 0.5f;
        const auto centre = bounds.getCentre();
        const float arcRadius = radius - 2.5f;
        const float angle = rotaryStartAngle + sliderPos * (rotaryEndAngle - rotaryStartAngle);

        const juce::Colour accent = slider.findColour(juce::Slider::rotarySliderFillColourId);
        const bool isBipolar = slider.getProperties().getWithDefault("bipolar", false);
        const bool hovered = slider.isMouseOverOrDragging();

        // Subtle inner dial body
        const float bodyR = arcRadius - 5.0f;
        if (bodyR > 4.0f)
        {
            juce::ColourGradient bodyGrad(Palette::panelElevated.brighter(0.06f), centre.x, centre.y - bodyR,
                                          Palette::panelBg.darker(0.25f), centre.x, centre.y + bodyR, false);
            g.setGradientFill(bodyGrad);
            g.fillEllipse(centre.x - bodyR, centre.y - bodyR, bodyR * 2.0f, bodyR * 2.0f);

            g.setColour(hovered ? Palette::borderBright : Palette::borderSubtle);
            g.drawEllipse(centre.x - bodyR, centre.y - bodyR, bodyR * 2.0f, bodyR * 2.0f, 1.0f);
        }

        // Background hairline track
        juce::Path track;
        track.addCentredArc(centre.x, centre.y, arcRadius, arcRadius, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
        g.setColour(Palette::borderSubtle.brighter(0.08f));
        g.strokePath(track, juce::PathStrokeType(2.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        // Active value arc
        const float zeroAngle = isBipolar ? 0.5f * (rotaryStartAngle + rotaryEndAngle) : rotaryStartAngle;
        if (std::abs(angle - zeroAngle) > 0.01f)
        {
            juce::Path valueArc;
            valueArc.addCentredArc(centre.x, centre.y, arcRadius, arcRadius, 0.0f,
                                   std::min(zeroAngle, angle), std::max(zeroAngle, angle), true);
            // Soft outer glow
            g.setColour(accent.withAlpha(hovered ? 0.28f : 0.16f));
            g.strokePath(valueArc, juce::PathStrokeType(5.5f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

            g.setColour(accent);
            g.strokePath(valueArc, juce::PathStrokeType(2.3f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        }

        // Crisp architectural indicator line on knob cap
        if (bodyR > 6.0f)
        {
            const float sinA = std::sin(angle);
            const float cosA = -std::cos(angle);
            const float inner = bodyR * 0.34f;
            const float outer = bodyR * 0.84f;
            g.setColour(hovered ? Palette::textPrimary : accent);
            g.drawLine(centre.x + sinA * inner, centre.y + cosA * inner,
                       centre.x + sinA * outer, centre.y + cosA * outer, 1.8f);
        }
    }

    void StrataLookAndFeel::drawButtonBackground(juce::Graphics& g, juce::Button& button,
                                                 const juce::Colour&, bool highlighted, bool down)
    {
        auto area = button.getLocalBounds().toFloat().reduced(0.5f);
        const bool toggled = button.getToggleState();
        const juce::Colour accent = button.findColour(juce::TextButton::buttonOnColourId);

        juce::Colour fill = Palette::controlBg;
        juce::Colour border = Palette::borderSubtle;

        if (toggled)
        {
            fill = accent.withAlpha(0.18f);
            border = accent.withAlpha(0.85f);
        }
        else if (down)
        {
            fill = Palette::panelElevated.brighter(0.12f);
            border = Palette::borderBright;
        }
        else if (highlighted)
        {
            fill = Palette::controlBg.brighter(0.08f);
            border = Palette::borderBright;
        }

        g.setColour(fill);
        g.fillRoundedRectangle(area, 4.0f);
        g.setColour(border);
        g.drawRoundedRectangle(area, 4.0f, 1.0f);
    }

    void StrataLookAndFeel::drawButtonText(juce::Graphics& g, juce::TextButton& button,
                                           bool highlighted, bool)
    {
        const bool toggled = button.getToggleState();
        const juce::Colour accent = button.findColour(juce::TextButton::buttonOnColourId);
        g.setColour(toggled ? accent.brighter(0.15f)
                            : (highlighted ? Palette::textPrimary : Palette::textSecondary));
        g.setFont(juce::FontOptions(10.5f).withStyle("Bold"));
        g.drawFittedText(button.getButtonText(), button.getLocalBounds().reduced(4, 0),
                         juce::Justification::centred, 1);
    }

    void StrataLookAndFeel::drawComboBox(juce::Graphics& g, int width, int height, bool,
                                         int, int, int, int, juce::ComboBox& box)
    {
        const auto area = juce::Rectangle<float>(0.5f, 0.5f, static_cast<float>(width) - 1.0f, static_cast<float>(height) - 1.0f);
        g.setColour(Palette::controlBg);
        g.fillRoundedRectangle(area, 4.0f);
        g.setColour(box.isMouseOver() ? Palette::borderBright : Palette::borderSubtle);
        g.drawRoundedRectangle(area, 4.0f, 1.0f);

        // Minimalist chevron
        const float cx = static_cast<float>(width) - 11.0f;
        const float cy = static_cast<float>(height) * 0.5f;
        juce::Path p;
        p.startNewSubPath(cx - 3.5f, cy - 1.5f);
        p.lineTo(cx, cy + 2.2f);
        p.lineTo(cx + 3.5f, cy - 1.5f);
        g.setColour(Palette::textSecondary);
        g.strokePath(p, juce::PathStrokeType(1.3f));
    }

    void StrataLookAndFeel::positionComboBoxText(juce::ComboBox& box, juce::Label& label)
    {
        label.setBounds(7, 0, box.getWidth() - 22, box.getHeight());
        label.setFont(juce::FontOptions(11.0f));
        label.setColour(juce::Label::textColourId, Palette::textPrimary);
    }

    void StrataLookAndFeel::drawPopupMenuBackground(juce::Graphics& g, int width, int height)
    {
        g.fillAll(Palette::panelElevated);
        g.setColour(Palette::borderBright);
        g.drawRect(0, 0, width, height, 1);
    }

    void StrataLookAndFeel::drawPopupMenuItem(juce::Graphics& g, const juce::Rectangle<int>& area,
                                              bool isSeparator, bool isActive, bool isHighlighted,
                                              bool isTicked, bool, const juce::String& text,
                                              const juce::String&, const juce::Drawable*,
                                              const juce::Colour*)
    {
        if (isSeparator)
        {
            g.setColour(Palette::borderSubtle);
            g.fillRect(area.reduced(8, area.getHeight() / 2));
            return;
        }
        if (isHighlighted && isActive)
        {
            g.setColour(Palette::accentGold.withAlpha(0.18f));
            g.fillRect(area.reduced(2, 1));
        }
        g.setColour(isTicked ? Palette::accentGold
                             : (isHighlighted ? Palette::textPrimary : Palette::textSecondary));
        g.setFont(juce::FontOptions(11.5f));
        g.drawFittedText(text, area.reduced(10, 0), juce::Justification::centredLeft, 1);
    }

    // -------------------------------------------------------------------------
    StrataDial::StrataDial(const juce::String& labelText, juce::Colour accent, bool isBipolar)
        : label(labelText), accentColour(accent), bipolar(isBipolar)
    {
        slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
        slider.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
        slider.setColour(juce::Slider::rotarySliderFillColourId, accentColour);
        slider.getProperties().set("bipolar", bipolar);
        slider.onValueChange = [this] { repaint(); };
        addAndMakeVisible(slider);
    }

    void StrataDial::resized()
    {
        auto r = getLocalBounds();
        // Top label (13px), middle dial, bottom value (13px)
        slider.setBounds(r.reduced(0, 12));
    }

    void StrataDial::paint(juce::Graphics& g)
    {
        const auto r = getLocalBounds();
        g.setFont(juce::FontOptions(9.5f).withStyle("Bold"));
        g.setColour(slider.isMouseOverOrDragging() ? Palette::textPrimary : Palette::textSecondary);
        g.drawFittedText(label, r.withHeight(13), juce::Justification::centred, 1);

        // Formatted value readout below dial (eliminate negative zero -0.00)
        double val = slider.getValue();
        if (std::abs(val) < 0.0049) val = 0.0;
        juce::String text;
        if (formatter)
        {
            text = formatter(val);
        }
        else if (valueSuffix == "%")
        {
            text = juce::String(static_cast<int>(std::round(val * 100.0))) + "%";
        }
        else if (valueSuffix == "st")
        {
            if (std::abs(val - std::round(val)) < 0.02)
                text = (val > 0.0 ? "+" : "") + juce::String(static_cast<int>(std::round(val))) + "st";
            else
                text = (val > 0.0 ? "+" : "") + juce::String(val, 1) + "st";
        }
        else if (std::abs(val) >= 100.0)
        {
            text = juce::String(static_cast<int>(std::round(val))) + valueSuffix;
        }
        else
        {
            text = juce::String(val, 2) + valueSuffix;
        }

        g.setFont(juce::FontOptions(9.5f));
        g.setColour(slider.isMouseOverOrDragging() ? accentColour : Palette::textMuted);
        g.drawFittedText(text, r.withTop(r.getBottom() - 13), juce::Justification::centred, 1);
    }
}
