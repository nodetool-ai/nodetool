#pragma once

#include <juce_gui_basics/juce_gui_basics.h>
#include "../DSP/DrumVoice.h"

namespace drumx::ui {

struct Palette {
    static inline const juce::Colour bgChassis   = juce::Colour(0xFF0E1015);
    static inline const juce::Colour bgPanel     = juce::Colour(0xFF151922);
    static inline const juce::Colour bgPanelAlt  = juce::Colour(0xFF1B202C);
    static inline const juce::Colour bgWell      = juce::Colour(0xFF0B0D11);
    static inline const juce::Colour border      = juce::Colour(0xFF282F3E);
    static inline const juce::Colour borderLit   = juce::Colour(0xFF3E485E);
    static inline const juce::Colour textPrimary = juce::Colour(0xFFF0F3F8);
    static inline const juce::Colour textMuted   = juce::Colour(0xFF8B95A8);
    static inline const juce::Colour accentAmber = juce::Colour(0xFFFFA931);
    static inline const juce::Colour accentCoral = juce::Colour(0xFFFF5A36);
    static inline const juce::Colour accentCyan  = juce::Colour(0xFF2ED3D8);
    static inline const juce::Colour accentGreen = juce::Colour(0xFF39E58C);

    static juce::Colour voiceAccent(int voiceIdx) noexcept {
        static const juce::uint32 colors[drumx::NumVoices] = {
            0xFFFF5A36, // Kick - Fiery Coral
            0xFFFFAA2B, // Snare - Studio Amber
            0xFFF04E8E, // Clap - Rose Magenta
            0xFF2ED3D8, // Closed Hat - Crisp Cyan
            0xFF38E8B5, // Open Hat - Electric Teal
            0xFF4D8BFF, // Low Tom - Deep Cobalt
            0xFF8C73FF, // High Tom - Sky Indigo
            0xFFF2D06B  // Cymbal - Champagne Gold
        };
        if (voiceIdx < 0 || voiceIdx >= drumx::NumVoices) return accentAmber;
        return juce::Colour(colors[voiceIdx]);
    }
};

class DrumXLookAndFeel final : public juce::LookAndFeel_V4 {
public:
    DrumXLookAndFeel() {
        setColour(juce::ResizableWindow::backgroundColourId, Palette::bgChassis);
        setColour(juce::ComboBox::backgroundColourId, Palette::bgWell);
        setColour(juce::ComboBox::outlineColourId, Palette::border);
        setColour(juce::ComboBox::textColourId, Palette::textPrimary);
        setColour(juce::ComboBox::arrowColourId, Palette::textMuted);
        setColour(juce::PopupMenu::backgroundColourId, Palette::bgPanel);
        setColour(juce::PopupMenu::textColourId, Palette::textPrimary);
        setColour(juce::PopupMenu::highlightedBackgroundColourId, Palette::accentCoral.withAlpha(0.28f));
        setColour(juce::PopupMenu::highlightedTextColourId, Palette::textPrimary);
        setColour(juce::TextButton::buttonColourId, Palette::bgPanelAlt);
        setColour(juce::TextButton::buttonOnColourId, Palette::accentCoral);
        setColour(juce::TextButton::textColourOffId, Palette::textPrimary);
        setColour(juce::TextButton::textColourOnId, juce::Colour(0xFF0E1015));
        setColour(juce::Slider::rotarySliderFillColourId, Palette::accentAmber);
    }

    void drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                          float sliderPos, float rotaryStartAngle, float rotaryEndAngle,
                          juce::Slider& slider) override {
        const float boundsSize = static_cast<float>(std::min(width, height));
        const float radius = boundsSize * 0.42f;
        const float cx = x + width * 0.5f;
        const float cy = y + height * 0.5f;
        const float arcRadius = radius + 4.0f;
        const float angle = rotaryStartAngle + sliderPos * (rotaryEndAngle - rotaryStartAngle);

        auto accent = slider.findColour(juce::Slider::rotarySliderFillColourId);

        // Background track arc
        juce::Path bgArc;
        bgArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
        g.setColour(Palette::bgWell.brighter(0.14f));
        g.strokePath(bgArc, juce::PathStrokeType(3.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        // Active glowing value arc
        const bool isBipolar = (slider.getMinimum() < 0.0 && slider.getMaximum() > 0.0);
        const float zeroPos = isBipolar ? static_cast<float>((0.0 - slider.getMinimum()) / (slider.getMaximum() - slider.getMinimum())) : 0.0f;
        const float zeroAngle = rotaryStartAngle + zeroPos * (rotaryEndAngle - rotaryStartAngle);

        juce::Path valArc;
        if (isBipolar) {
            valArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f,
                                 std::min(zeroAngle, angle), std::max(zeroAngle, angle), true);
        } else {
            valArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, rotaryStartAngle, angle, true);
        }
        g.setColour(accent.withAlpha(0.26f));
        g.strokePath(valArc, juce::PathStrokeType(6.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(accent);
        g.strokePath(valArc, juce::PathStrokeType(2.8f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        // Machined aluminum knob cap with metallic gradient & bevel
        juce::ColourGradient capGrad(juce::Colour(0xFF2E3545), cx - radius * 0.4f, cy - radius * 0.6f,
                                     juce::Colour(0xFF141820), cx + radius * 0.4f, cy + radius * 0.7f, false);
        g.setGradientFill(capGrad);
        g.fillEllipse(cx - radius, cy - radius, radius * 2.0f, radius * 2.0f);

        g.setColour(Palette::borderLit.withAlpha(0.65f));
        g.drawEllipse(cx - radius, cy - radius, radius * 2.0f, radius * 2.0f, 1.0f);

        // Inner dimple ring
        float innerR = radius * 0.76f;
        g.setColour(juce::Colour(0xFF181C26));
        g.fillEllipse(cx - innerR, cy - innerR, innerR * 2.0f, innerR * 2.0f);

        // Precision indicator pointer
        juce::Path pointer;
        pointer.addRoundedRectangle(-1.3f, -radius * 0.85f, 2.6f, radius * 0.48f, 1.2f);
        g.setColour(accent.brighter(0.2f));
        g.fillPath(pointer, juce::AffineTransform::rotation(angle).translated(cx, cy));
    }

    void drawButtonBackground(juce::Graphics& g, juce::Button& button, const juce::Colour& bgColour,
                              bool shouldDrawButtonAsHighlighted, bool shouldDrawButtonAsDown) override {
        auto bounds = button.getLocalBounds().toFloat().reduced(0.5f);
        auto base = bgColour;
        if (shouldDrawButtonAsDown) base = base.brighter(0.15f);
        else if (shouldDrawButtonAsHighlighted) base = base.brighter(0.08f);

        g.setColour(base);
        g.fillRoundedRectangle(bounds, 5.0f);
        g.setColour(button.getToggleState() ? base.brighter(0.35f) : Palette::border);
        g.drawRoundedRectangle(bounds, 5.0f, 1.0f);
    }

    void drawComboBox(juce::Graphics& g, int width, int height, bool,
                      int, int, int, int, juce::ComboBox& box) override {
        auto bounds = juce::Rectangle<float>(0.5f, 0.5f, width - 1.0f, height - 1.0f);
        g.setColour(Palette::bgWell);
        g.fillRoundedRectangle(bounds, 5.0f);
        g.setColour(box.isMouseOver() ? Palette::borderLit : Palette::border);
        g.drawRoundedRectangle(bounds, 5.0f, 1.0f);

        // Subtle chevron arrow
        juce::Path arrow;
        float ax = width - 14.0f;
        float ay = height * 0.5f - 2.0f;
        arrow.startNewSubPath(ax - 4.0f, ay);
        arrow.lineTo(ax, ay + 4.5f);
        arrow.lineTo(ax + 4.0f, ay);
        g.setColour(Palette::textMuted);
        g.strokePath(arrow, juce::PathStrokeType(1.5f));
    }
};

// Reusable labeled rotary encoder with crisp live value display
class RotaryKnob final : public juce::Component {
public:
    RotaryKnob(const juce::String& labelText, juce::Colour accent = Palette::accentAmber)
        : accentColour(accent) {
        slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
        slider.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
        slider.setColour(juce::Slider::rotarySliderFillColourId, accentColour);
        slider.onValueChange = [this]() { repaint(); };
        addAndMakeVisible(slider);

        titleLabel.setText(labelText, juce::dontSendNotification);
        titleLabel.setJustificationType(juce::Justification::centred);
        titleLabel.setColour(juce::Label::textColourId, Palette::textMuted);
        titleLabel.setFont(juce::FontOptions(10.0f, juce::Font::bold));
        addAndMakeVisible(titleLabel);
    }

    void setLabel(const juce::String& text) {
        titleLabel.setText(text, juce::dontSendNotification);
    }

    void setAccent(juce::Colour c) {
        accentColour = c;
        slider.setColour(juce::Slider::rotarySliderFillColourId, c);
        repaint();
    }

    void setValueFormatter(std::function<juce::String(double)> fn) {
        formatter = std::move(fn);
        repaint();
    }

    void resized() override {
        auto r = getLocalBounds();
        titleLabel.setBounds(r.removeFromTop(14));
        r.removeFromBottom(13); // Space for value text
        slider.setBounds(r);
    }

    void paint(juce::Graphics& g) override {
        auto valBounds = getLocalBounds().removeFromBottom(14);
        juce::String txt;
        if (formatter) {
            txt = formatter(slider.getValue());
        } else {
            double v = slider.getValue();
            if (slider.getMinimum() < 0.0 && slider.getMaximum() <= 1.05) {
                int pct = juce::roundToInt(v * 100.0);
                txt = (pct == 0) ? "C" : (pct < 0 ? "L" + juce::String(-pct) : "R" + juce::String(pct));
            } else if (slider.getMaximum() > 2.0) {
                txt = (v > 0.05 ? "+" : "") + juce::String(v, 1) + " st";
            } else {
                txt = juce::String(juce::roundToInt(v * 100.0)) + "%";
            }
        }
        g.setColour(Palette::textPrimary.withAlpha(0.82f));
        g.setFont(juce::FontOptions(10.0f));
        g.drawText(txt, valBounds, juce::Justification::centred, false);
    }

    juce::Slider slider;

private:
    juce::Label titleLabel;
    juce::Colour accentColour;
    std::function<juce::String(double)> formatter;
};

} // namespace drumx::ui
