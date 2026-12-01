#pragma once

#include <juce_gui_basics/juce_gui_basics.h>
#include <cmath>

namespace rhodex::ui {

struct Palette {
    static constexpr uint32_t kTolexBg       = 0xFF121214;
    static constexpr uint32_t kChassisDark   = 0xFF1A1B1F;
    static constexpr uint32_t kPanelBg       = 0xFF212228;
    static constexpr uint32_t kPanelBorder   = 0xFF34363F;
    static constexpr uint32_t kChromeLight   = 0xFFD9DCE2;
    static constexpr uint32_t kChromeMid     = 0xFF9EA4B0;
    static constexpr uint32_t kAmber         = 0xFFF2A93B;
    static constexpr uint32_t kAmberGlow     = 0xFFFFCA6B;
    static constexpr uint32_t kWarmRed       = 0xFFE0533C;
    static constexpr uint32_t kIvory         = 0xFFF0E8D8;
    static constexpr uint32_t kMutedText     = 0xFF989CA8;
};

// ==============================================================================
// Authentic Vintage Rhodes Hardware LookAndFeel
// Features skirted Bakelite amplifier knobs with brushed silver caps,
// glowing amber value arcs, and tactile anodized faceplate controls.
// ==============================================================================
class RhodesLookAndFeel : public juce::LookAndFeel_V4 {
public:
    RhodesLookAndFeel() {
        setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xFF16171B));
        setColour(juce::ComboBox::outlineColourId,    juce::Colour(0xFF3D404A));
        setColour(juce::ComboBox::textColourId,       juce::Colour(Palette::kIvory));
        setColour(juce::ComboBox::arrowColourId,      juce::Colour(Palette::kAmber));

        setColour(juce::PopupMenu::backgroundColourId,            juce::Colour(0xFF1A1B20));
        setColour(juce::PopupMenu::textColourId,                  juce::Colour(Palette::kIvory));
        setColour(juce::PopupMenu::highlightedBackgroundColourId, juce::Colour(Palette::kAmber).withAlpha(0.24f));
        setColour(juce::PopupMenu::highlightedTextColourId,       juce::Colour(Palette::kAmberGlow));

        setColour(juce::TextButton::buttonColourId,   juce::Colour(0xFF262830));
        setColour(juce::TextButton::buttonOnColourId, juce::Colour(Palette::kAmber));
        setColour(juce::TextButton::textColourOffId,  juce::Colour(Palette::kIvory));
        setColour(juce::TextButton::textColourOnId,   juce::Colour(0xFF121214));
    }

    void drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                          float sliderPosProportional, float rotaryStartAngle,
                          float rotaryEndAngle, juce::Slider& slider) override {
        const auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                                   static_cast<float>(width), static_cast<float>(height)).reduced(3.0f);
        const float radius = std::min(bounds.getWidth(), bounds.getHeight()) * 0.5f;
        const auto centre = bounds.getCentre();
        const float angle = rotaryStartAngle + sliderPosProportional * (rotaryEndAngle - rotaryStartAngle);
        const bool enabled = slider.isEnabled();

        // 1. Subtle outer tick scale (11 ticks around vintage skirted dial)
        const float tickR0 = radius * 0.94f;
        const float tickR1 = radius * 1.03f;
        for (int i = 0; i <= 10; ++i) {
            float t = static_cast<float>(i) / 10.0f;
            float a = rotaryStartAngle + t * (rotaryEndAngle - rotaryStartAngle) - juce::MathConstants<float>::halfPi;
            bool major = (i == 0 || i == 5 || i == 10);
            g.setColour(juce::Colour(major ? Palette::kChromeMid : Palette::kPanelBorder)
                            .withAlpha(enabled ? (major ? 0.75f : 0.45f) : 0.2f));
            g.drawLine(centre.x + std::cos(a) * tickR0,
                       centre.y + std::sin(a) * tickR0,
                       centre.x + std::cos(a) * tickR1,
                       centre.y + std::sin(a) * tickR1,
                       major ? 1.4f : 1.0f);
        }

        // 2. Background & active amber arc
        const float arcR = radius * 0.84f;
        juce::Path bgArc;
        bgArc.addCentredArc(centre.x, centre.y, arcR, arcR, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
        g.setColour(juce::Colour(0xFF0E0F12));
        g.strokePath(bgArc, juce::PathStrokeType(2.8f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        juce::Path valArc;
        valArc.addCentredArc(centre.x, centre.y, arcR, arcR, 0.0f, rotaryStartAngle, angle, true);
        g.setColour(juce::Colour(Palette::kAmber).withAlpha(enabled ? 0.92f : 0.25f));
        g.strokePath(valArc, juce::PathStrokeType(2.8f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        // 3. Drop shadow under Bakelite skirt
        const float knobR = radius * 0.68f;
        g.setColour(juce::Colours::black.withAlpha(0.55f));
        g.fillEllipse(centre.x - knobR, centre.y - knobR + 2.5f, knobR * 2.0f, knobR * 2.0f);

        // 4. Outer Bakelite fluted skirt
        juce::ColourGradient skirtGrad(juce::Colour(0xFF333640), centre.x - knobR, centre.y - knobR,
                                       juce::Colour(0xFF0D0E11), centre.x + knobR, centre.y + knobR, false);
        g.setGradientFill(skirtGrad);
        g.fillEllipse(centre.x - knobR, centre.y - knobR, knobR * 2.0f, knobR * 2.0f);
        g.setColour(juce::Colour(0xFF454854).withAlpha(0.6f));
        g.drawEllipse(centre.x - knobR, centre.y - knobR, knobR * 2.0f, knobR * 2.0f, 1.0f);

        // 5. Brushed anodized aluminum top cap (signature vintage Fender/Rhodes amp knob!)
        const float capR = knobR * 0.68f;
        juce::ColourGradient capGrad(juce::Colour(0xFFE0E3EA), centre.x - capR, centre.y - capR,
                                     juce::Colour(0xFF7B808C), centre.x + capR, centre.y + capR, false);
        g.setGradientFill(capGrad);
        g.fillEllipse(centre.x - capR, centre.y - capR, capR * 2.0f, capR * 2.0f);

        // Inner recessed ring on cap
        g.setColour(juce::Colour(0xFF202228).withAlpha(0.35f));
        g.drawEllipse(centre.x - capR, centre.y - capR, capR * 2.0f, capR * 2.0f, 1.0f);

        // 6. High-contrast vintage pointer indicator line
        const float pAngle = angle - juce::MathConstants<float>::halfPi;
        const float p0 = capR * 0.20f;
        const float p1 = knobR * 0.94f;
        g.setColour(juce::Colour(enabled ? 0xFF141518 : 0xFF444444));
        g.drawLine(centre.x + std::cos(pAngle) * p0,
                   centre.y + std::sin(pAngle) * p0,
                   centre.x + std::cos(pAngle) * p1,
                   centre.y + std::sin(pAngle) * p1,
                   2.4f);

        // Amber tip dot on skirt edge
        const float tipR = 2.0f;
        g.setColour(juce::Colour(Palette::kAmberGlow).withAlpha(enabled ? 1.0f : 0.3f));
        g.fillEllipse(centre.x + std::cos(pAngle) * (knobR * 0.82f) - tipR,
                      centre.y + std::sin(pAngle) * (knobR * 0.82f) - tipR,
                      tipR * 2.0f, tipR * 2.0f);
    }

    void drawToggleButton(juce::Graphics& g, juce::ToggleButton& btn,
                          bool shouldDrawButtonAsHighlighted, bool /*shouldDrawButtonAsDown*/) override {
        const auto r = btn.getLocalBounds().toFloat().reduced(1.0f);
        const bool on = btn.getToggleState();

        // Compact hardware rocker / LED pill button
        g.setColour(juce::Colour(on ? 0xFF2A2318 : 0xFF18191E));
        g.fillRoundedRectangle(r, 4.0f);
        g.setColour(juce::Colour(on ? Palette::kAmber : (shouldDrawButtonAsHighlighted ? 0xFF565966 : Palette::kPanelBorder)));
        g.drawRoundedRectangle(r, 4.0f, 1.1f);

        // Glowing amber LED jewel on the left
        const float ledR = 4.0f;
        const float ledX = r.getX() + 10.0f;
        const float ledY = r.getCentreY();
        if (on) {
            g.setColour(juce::Colour(Palette::kAmber).withAlpha(0.32f));
            g.fillEllipse(ledX - ledR * 2.0f, ledY - ledR * 2.0f, ledR * 4.0f, ledR * 4.0f);
            g.setColour(juce::Colour(Palette::kAmberGlow));
        } else {
            g.setColour(juce::Colour(0xFF3A3C44));
        }
        g.fillEllipse(ledX - ledR, ledY - ledR, ledR * 2.0f, ledR * 2.0f);

        g.setColour(juce::Colour(on ? Palette::kIvory : Palette::kMutedText));
        g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
        g.drawText(btn.getButtonText(), r.withTrimmedLeft(18.0f), juce::Justification::centredLeft, false);
    }

    void drawComboBox(juce::Graphics& g, int width, int height, bool /*isButtonDown*/,
                      int, int, int, int, juce::ComboBox& box) override {
        const auto r = juce::Rectangle<float>(0.0f, 0.0f, static_cast<float>(width), static_cast<float>(height)).reduced(0.5f);
        g.setColour(box.findColour(juce::ComboBox::backgroundColourId));
        g.fillRoundedRectangle(r, 4.0f);
        g.setColour(box.findColour(juce::ComboBox::outlineColourId));
        g.drawRoundedRectangle(r, 4.0f, 1.0f);

        // Chevron arrow
        juce::Path p;
        const float cx = static_cast<float>(width) - 13.0f;
        const float cy = static_cast<float>(height) * 0.5f;
        p.startNewSubPath(cx - 4.0f, cy - 2.0f);
        p.lineTo(cx, cy + 2.5f);
        p.lineTo(cx + 4.0f, cy - 2.0f);
        g.setColour(juce::Colour(Palette::kAmber));
        g.strokePath(p, juce::PathStrokeType(1.6f));
    }
};

} // namespace rhodex::ui
