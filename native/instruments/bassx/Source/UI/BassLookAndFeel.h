#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

namespace bassx::ui {

namespace Palette
{
    inline const juce::Colour bgDark        { 0xff101215 };
    inline const juce::Colour panelBg       { 0xff181b20 };
    inline const juce::Colour panelHeader   { 0xff20252d };
    inline const juce::Colour panelBorder   { 0xff2c333e };
    inline const juce::Colour knobBody      { 0xff23272f };
    inline const juce::Colour knobRim       { 0xff3b424f };
    inline const juce::Colour trackBg       { 0xff0d0f12 };
    inline const juce::Colour amber         { 0xfff59e0b };
    inline const juce::Colour amberGlow     { 0xffffbe44 };
    inline const juce::Colour copper        { 0xffea580c };
    inline const juce::Colour teal          { 0xff2dd4bf };
    inline const juce::Colour textPrimary   { 0xfff3f4f6 };
    inline const juce::Colour textSecondary { 0xff9ca3af };
    inline const juce::Colour textMuted     { 0xff6b7280 };
}

// Boutique brushed-metal & warm amber studio hardware LookAndFeel
class BassLookAndFeel : public juce::LookAndFeel_V4
{
public:
    BassLookAndFeel()
    {
        setColour(juce::ResizableWindow::backgroundColourId, Palette::bgDark);
        setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff14171c));
        setColour(juce::ComboBox::textColourId, Palette::textPrimary);
        setColour(juce::ComboBox::outlineColourId, Palette::panelBorder);
        setColour(juce::ComboBox::arrowColourId, Palette::amber);
        setColour(juce::PopupMenu::backgroundColourId, juce::Colour(0xff1a1e25));
        setColour(juce::PopupMenu::textColourId, Palette::textPrimary);
        setColour(juce::PopupMenu::highlightedBackgroundColourId, Palette::amber.withAlpha(0.24f));
        setColour(juce::PopupMenu::highlightedTextColourId, Palette::amberGlow);
        setColour(juce::TextButton::buttonColourId, juce::Colour(0xff20252d));
        setColour(juce::TextButton::buttonOnColourId, Palette::amber);
        setColour(juce::TextButton::textColourOffId, Palette::textSecondary);
        setColour(juce::TextButton::textColourOnId, juce::Colour(0xff101215));
    }

    void drawRotarySlider(juce::Graphics& g,
                          int x, int y, int width, int height,
                          float sliderPosProportional,
                          float rotaryStartAngle,
                          float rotaryEndAngle,
                          juce::Slider& slider) override
    {
        const auto bounds = juce::Rectangle<float>(static_cast<float>(x), static_cast<float>(y),
                                                   static_cast<float>(width), static_cast<float>(height)).reduced(4.0f);
        const float radius = std::min(bounds.getWidth(), bounds.getHeight()) * 0.5f;
        const float cx = bounds.getCentreX();
        const float cy = bounds.getCentreY();
        const float arcRadius = radius - 2.0f;
        const float angle = rotaryStartAngle + sliderPosProportional * (rotaryEndAngle - rotaryStartAngle);

        const auto accent = slider.findColour(juce::Slider::rotarySliderFillColourId, true).isTransparent()
                            ? Palette::amber
                            : slider.findColour(juce::Slider::rotarySliderFillColourId, true);

        // Background track arc
        juce::Path bgArc;
        bgArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, rotaryStartAngle, rotaryEndAngle, true);
        g.setColour(Palette::trackBg);
        g.strokePath(bgArc, juce::PathStrokeType(3.5f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        // Active value arc (bipolar from center if min < 0 < max!)
        const bool isBipolar = (slider.getMinimum() < -0.01 && slider.getMaximum() > 0.01);
        const float zeroProp = isBipolar
            ? static_cast<float>((0.0 - slider.getMinimum()) / (slider.getMaximum() - slider.getMinimum()))
            : 0.0f;
        const float startArcAngle = rotaryStartAngle + zeroProp * (rotaryEndAngle - rotaryStartAngle);

        juce::Path valArc;
        if (angle >= startArcAngle)
            valArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, startArcAngle, angle, true);
        else
            valArc.addCentredArc(cx, cy, arcRadius, arcRadius, 0.0f, angle, startArcAngle, true);

        g.setColour(accent.withAlpha(0.28f));
        g.strokePath(valArc, juce::PathStrokeType(6.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
        g.setColour(accent);
        g.strokePath(valArc, juce::PathStrokeType(3.2f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        // Machined metal knob cap
        const float capR = radius * 0.72f;
        const juce::Rectangle<float> capRect(cx - capR, cy - capR, capR * 2.0f, capR * 2.0f);

        // Subtle drop shadow
        g.setColour(juce::Colours::black.withAlpha(0.55f));
        g.fillEllipse(capRect.translated(0.0f, 2.0f));

        juce::ColourGradient capGrad(juce::Colour(0xff343a46), cx, cy - capR,
                                     juce::Colour(0xff171a20), cx, cy + capR, false);
        g.setGradientFill(capGrad);
        g.fillEllipse(capRect);

        // Knurled rim highlight
        g.setColour(Palette::knobRim);
        g.drawEllipse(capRect, 1.2f);

        // Inner recessed brushed disk
        const float innerR = capR * 0.78f;
        g.setColour(juce::Colour(0xff1e222a));
        g.fillEllipse(cx - innerR, cy - innerR, innerR * 2.0f, innerR * 2.0f);

        // Indicator pointer
        juce::Path pointer;
        const float pLen = capR * 0.62f;
        pointer.addRoundedRectangle(-1.4f, -capR + 2.5f, 2.8f, pLen, 1.2f);
        pointer.applyTransform(juce::AffineTransform::rotation(angle).translated(cx, cy));
        g.setColour(accent.brighter(0.25f));
        g.fillPath(pointer);
    }

    void drawComboBox(juce::Graphics& g, int width, int height, bool isButtonDown,
                      int /*buttonX*/, int /*buttonY*/, int /*buttonW*/, int /*buttonH*/,
                      juce::ComboBox& box) override
    {
        const auto bounds = juce::Rectangle<float>(0.0f, 0.0f, static_cast<float>(width), static_cast<float>(height)).reduced(0.5f);
        g.setColour(isButtonDown ? juce::Colour(0xff1e232b) : juce::Colour(0xff13161b));
        g.fillRoundedRectangle(bounds, 5.0f);
        g.setColour(box.hasKeyboardFocus(false) ? Palette::amber : Palette::panelBorder);
        g.drawRoundedRectangle(bounds, 5.0f, 1.1f);

        // Down chevron
        const float ax = static_cast<float>(width) - 14.0f;
        const float ay = static_cast<float>(height) * 0.5f - 2.0f;
        juce::Path arrow;
        arrow.startNewSubPath(ax - 4.0f, ay);
        arrow.lineTo(ax, ay + 4.5f);
        arrow.lineTo(ax + 4.0f, ay);
        g.setColour(Palette::amber);
        g.strokePath(arrow, juce::PathStrokeType(1.7f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    }

    void drawToggleButton(juce::Graphics& g, juce::ToggleButton& button,
                          bool shouldDrawButtonAsHighlighted, bool /*shouldDrawButtonAsDown*/) override
    {
        const auto bounds = button.getLocalBounds().toFloat().reduced(1.5f);
        const bool on = button.getToggleState();

        g.setColour(on ? Palette::amber.withAlpha(0.18f) : juce::Colour(0xff14171c));
        g.fillRoundedRectangle(bounds, 5.0f);

        g.setColour(on ? Palette::amber : (shouldDrawButtonAsHighlighted ? Palette::knobRim : Palette::panelBorder));
        g.drawRoundedRectangle(bounds, 5.0f, 1.2f);

        // LED indicator dot
        const float ledR = 3.5f;
        const float ledX = bounds.getX() + 10.0f;
        const float ledY = bounds.getCentreY();
        if (on)
        {
            g.setColour(Palette::amber.withAlpha(0.45f));
            g.fillEllipse(ledX - ledR * 2.0f, ledY - ledR * 2.0f, ledR * 4.0f, ledR * 4.0f);
        }
        g.setColour(on ? Palette::amberGlow : juce::Colour(0xff3a404b));
        g.fillEllipse(ledX - ledR, ledY - ledR, ledR * 2.0f, ledR * 2.0f);

        g.setColour(on ? Palette::amberGlow : Palette::textSecondary);
        g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
        g.drawText(button.getButtonText(),
                   bounds.withTrimmedLeft(18.0f).withTrimmedRight(4.0f),
                   juce::Justification::centredLeft, false);
    }
};

// Reusable labeled rotary knob wired to APVTS
class LabeledKnob : public juce::Component
{
public:
    LabeledKnob(juce::AudioProcessorValueTreeState& apvts,
                const juce::String& paramId,
                const juce::String& displayName,
                juce::Colour accentColour = Palette::amber,
                const juce::String& suffix = {})
        : labelText(displayName)
    {
        slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
        slider.setTextBoxStyle(juce::Slider::TextBoxBelow, false, 58, 15);
        slider.setColour(juce::Slider::rotarySliderFillColourId, accentColour);
        slider.setColour(juce::Slider::textBoxTextColourId, Palette::textSecondary);
        slider.setColour(juce::Slider::textBoxOutlineColourId, juce::Colours::transparentBlack);
        slider.setColour(juce::Slider::textBoxBackgroundColourId, juce::Colours::transparentBlack);
        if (suffix.isNotEmpty())
            slider.setTextValueSuffix(suffix);

        addAndMakeVisible(slider);

        titleLabel.setText(labelText, juce::dontSendNotification);
        titleLabel.setJustificationType(juce::Justification::centred);
        titleLabel.setFont(juce::FontOptions(10.5f, juce::Font::bold));
        titleLabel.setColour(juce::Label::textColourId, Palette::textPrimary.withAlpha(0.86f));
        addAndMakeVisible(titleLabel);

        attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(apvts, paramId, slider);
    }

    void resized() override
    {
        auto area = getLocalBounds();
        titleLabel.setBounds(area.removeFromTop(15));
        slider.setBounds(area);
    }

private:
    juce::String labelText;
    juce::Label titleLabel;
    juce::Slider slider;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;
};

// Section Rack Module Frame with anodized header
class RackSection : public juce::Component
{
public:
    RackSection(const juce::String& titleText, juce::Colour accent = Palette::amber)
        : title(titleText), accentColour(accent) {}

    void paint(juce::Graphics& g) override
    {
        const auto b = getLocalBounds().toFloat().reduced(0.5f);
        g.setColour(Palette::panelBg);
        g.fillRoundedRectangle(b, 8.0f);

        // Top header bar
        auto header = b.withHeight(24.0f);
        g.setColour(Palette::panelHeader);
        g.fillRoundedRectangle(header, 8.0f);
        g.fillRect(header.withTop(header.getBottom() - 8.0f));

        // Accent pill on left of title
        g.setColour(accentColour);
        g.fillRoundedRectangle(header.getX() + 10.0f, header.getCentreY() - 5.0f, 3.0f, 10.0f, 1.5f);

        g.setColour(Palette::textPrimary.withAlpha(0.92f));
        g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
        g.drawText(title, header.withTrimmedLeft(18.0f), juce::Justification::centredLeft, false);

        g.setColour(Palette::panelBorder);
        g.drawRoundedRectangle(b, 8.0f, 1.0f);
    }

private:
    juce::String title;
    juce::Colour accentColour;
};

} // namespace bassx::ui
