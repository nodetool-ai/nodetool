#pragma once

#include <JuceHeader.h>
#include "HammondLookAndFeel.h"
#include <cmath>

namespace hammondx {

// Authentic tactile Hammond B-3 Drawbar!
// Pull DOWN to increase (0 at top -> 8 at bottom, just like pulling out a real B-3 drawbar!),
// with numbered metal shaft, color-coded tip (Brown/White/Black), mouse drag, scroll wheel & double-click reset.
class DrawbarComponent : public juce::Component,
                         private juce::AudioProcessorValueTreeState::Listener {
public:
    DrawbarComponent(juce::AudioProcessorValueTreeState& apvts,
                     const juce::String& paramId,
                     const juce::String& footageLabel,
                     int colorType, // 0=Brown, 1=White, 2=Black
                     float defaultVal = 0.0f)
        : apvts_(apvts),
          paramId_(paramId),
          footageLabel_(footageLabel),
          colorType_(colorType),
          defaultVal_(defaultVal)
    {
        if (auto* p = apvts_.getParameter(paramId_)) {
            value_ = p->convertFrom0to1(p->getValue());
        }
        apvts_.addParameterListener(paramId_, this);
        setRepaintsOnMouseActivity(true);
    }

    ~DrawbarComponent() override {
        apvts_.removeParameterListener(paramId_, this);
    }

    void paint(juce::Graphics& g) override {
        auto bounds = getLocalBounds().toFloat();
        const float w = bounds.getWidth();
        const float h = bounds.getHeight();

        // Top footage label (e.g. 16', 8', 2 2/3')
        const float labelH = 16.0f;
        g.setColour(Palette::ivoryText.withAlpha(0.9f));
        g.setFont(juce::Font(juce::FontOptions(10.5f, juce::Font::bold)));
        g.drawFittedText(footageLabel_, juce::Rectangle<int>(0, 0, getWidth(), static_cast<int>(labelH)),
                         juce::Justification::centred, 1);

        // Recessed drawbar slot
        const float slotTop = labelH + 3.0f;
        const float slotBottom = h - 16.0f;
        const float slotH = std::max(40.0f, slotBottom - slotTop);
        const float barW = std::min(22.0f, w * 0.70f);
        const float barX = (w - barW) * 0.5f;

        // Dark recessed slot groove
        g.setColour(juce::Colour(0xFF0E0B09));
        g.fillRoundedRectangle(barX - 2.0f, slotTop, barW + 4.0f, slotH, 3.0f);
        g.setColour(Palette::panelBorder.withAlpha(0.7f));
        g.drawRoundedRectangle(barX - 2.0f, slotTop, barW + 4.0f, slotH, 3.0f, 1.0f);

        // Drawbar extension: 0 = fully pushed in (top), 8 = fully pulled out (bottom)
        const float tipH = 22.0f;
        const float travel = std::max(10.0f, slotH - tipH - 2.0f);
        const float norm = std::clamp(value_ / 8.0f, 0.0f, 1.0f);
        const float tipY = slotTop + 1.0f + norm * travel;

        // Brushed steel/aluminum drawbar shaft extending from top to handle tip
        const float shaftH = tipY - slotTop;
        if (shaftH > 2.0f) {
            const float shaftW = barW * 0.68f;
            const float shaftX = (w - shaftW) * 0.5f;
            juce::ColourGradient metalGrad(
                juce::Colour(0xFF8C867C), shaftX, slotTop,
                juce::Colour(0xFFD5CFC3), shaftX + shaftW * 0.55f, slotTop, false);
            g.setGradientFill(metalGrad);
            g.fillRect(shaftX, slotTop + 1.0f, shaftW, shaftH);

            // Engraved number markings (1..8) along the shaft
            g.setColour(juce::Colour(0xFF282420));
            g.setFont(juce::Font(juce::FontOptions(8.5f, juce::Font::bold)));
            const float stepPx = travel / 8.0f;
            for (int n = 1; n <= 8; ++n) {
                const float markY = tipY - static_cast<float>(n) * stepPx + stepPx * 0.2f;
                if (markY > slotTop + 2.0f && markY < tipY - 4.0f) {
                    g.drawFittedText(juce::String(n),
                                     juce::Rectangle<int>(static_cast<int>(shaftX), static_cast<int>(markY - 4.0f),
                                                          static_cast<int>(shaftW), 10),
                                     juce::Justification::centred, 1);
                }
            }
        }

        // Authentic color-coded molded Bakelite drawbar tip (Brown, Ivory White, Charcoal Black)
        juce::Colour tipBase = Palette::whiteBar;
        juce::Colour tipDark = juce::Colour(0xFFB5A78C);
        juce::Colour notchCol = juce::Colour(0xFF5A4E3F);
        if (colorType_ == 0) {
            tipBase = Palette::brownBar;
            tipDark = juce::Colour(0xFF47210D);
            notchCol = Palette::ivoryText.withAlpha(0.7f);
        } else if (colorType_ == 2) {
            tipBase = juce::Colour(0xFF332E2B);
            tipDark = juce::Colour(0xFF14110F);
            notchCol = Palette::ivoryText.withAlpha(0.65f);
        }

        if (isMouseOverOrDragging()) {
            tipBase = tipBase.brighter(0.12f);
        }

        // Tip shadow
        g.setColour(juce::Colours::black.withAlpha(0.55f));
        g.fillRoundedRectangle(barX + 1.0f, tipY + 2.0f, barW, tipH, 3.0f);

        // Tip body with 3D sculpted highlight
        juce::ColourGradient tipGrad(tipBase, barX, tipY, tipDark, barX, tipY + tipH, false);
        g.setGradientFill(tipGrad);
        g.fillRoundedRectangle(barX, tipY, barW, tipH, 3.0f);

        // Tactile finger grip ridge lines on tip
        g.setColour(notchCol.withAlpha(0.45f));
        g.drawHorizontalLine(static_cast<int>(tipY + tipH * 0.42f), barX + 3.0f, barX + barW - 3.0f);
        g.drawHorizontalLine(static_cast<int>(tipY + tipH * 0.62f), barX + 3.0f, barX + barW - 3.0f);

        // Crisp numeric readout below drawbar (0..8)
        const int rounded = static_cast<int>(std::lround(value_));
        g.setColour(rounded > 0 ? Palette::amberGlow : Palette::mutedText.withAlpha(0.65f));
        g.setFont(juce::Font(juce::FontOptions(11.0f, juce::Font::bold)));
        g.drawFittedText(juce::String(rounded),
                         juce::Rectangle<int>(0, static_cast<int>(slotBottom + 1.0f), getWidth(), 14),
                         juce::Justification::centred, 1);
    }

    void mouseDown(const juce::MouseEvent& e) override {
        if (auto* p = apvts_.getParameter(paramId_)) {
            p->beginChangeGesture();
        }
        updateFromMouseY(e.position.y);
    }

    void mouseDrag(const juce::MouseEvent& e) override {
        updateFromMouseY(e.position.y);
    }

    void mouseUp(const juce::MouseEvent&) override {
        if (auto* p = apvts_.getParameter(paramId_)) {
            p->endChangeGesture();
        }
    }

    void mouseDoubleClick(const juce::MouseEvent&) override {
        setParameterValue(defaultVal_);
    }

    void mouseWheelMove(const juce::MouseEvent&, const juce::MouseWheelDetails& wheel) override {
        // Scroll down pulls drawbar out (increases 0->8); scroll up pushes in
        const float delta = (wheel.deltaY < 0.0f ? 1.0f : -1.0f);
        setParameterValue(std::clamp(std::round(value_ + delta), 0.0f, 8.0f));
    }

private:
    void updateFromMouseY(float mouseY) {
        const float slotTop = 19.0f;
        const float slotBottom = static_cast<float>(getHeight()) - 16.0f;
        const float tipH = 22.0f;
        const float travel = std::max(10.0f, (slotBottom - slotTop) - tipH);
        const float norm = std::clamp((mouseY - slotTop - tipH * 0.5f) / travel, 0.0f, 1.0f);
        // Snap gently to integer B-3 notches (0..8) when close, or hold Shift for continuous micro-pull
        float newVal = norm * 8.0f;
        if (!juce::ModifierKeys::getCurrentModifiers().isShiftDown()) {
            newVal = std::round(newVal);
        }
        setParameterValue(std::clamp(newVal, 0.0f, 8.0f));
    }

    void setParameterValue(float v) {
        value_ = v;
        if (auto* p = apvts_.getParameter(paramId_)) {
            p->setValueNotifyingHost(p->convertTo0to1(v));
        }
        repaint();
    }

    void parameterChanged(const juce::String&, float newValue) override {
        value_ = newValue;
        juce::MessageManager::callAsync([safeThis = juce::Component::SafePointer<DrawbarComponent>(this)]() {
            if (safeThis != nullptr) safeThis->repaint();
        });
    }

    juce::AudioProcessorValueTreeState& apvts_;
    juce::String paramId_;
    juce::String footageLabel_;
    int colorType_ = 1;
    float defaultVal_ = 0.0f;
    float value_ = 0.0f;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DrawbarComponent)
};

} // namespace hammondx
