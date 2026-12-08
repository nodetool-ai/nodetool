#pragma once

#include <JuceHeader.h>
#include "HammondLookAndFeel.h"
#include <cmath>

namespace hammondx {

// Live animated Leslie 122 Dual-Rotor Gauge + Half-Moon 3-Way Speed Switch
class LeslieVisualizer : public juce::Component {
public:
    explicit LeslieVisualizer(juce::AudioProcessorValueTreeState& apvts)
        : apvts_(apvts)
    {
    }

    void updateTelemetry(float hornAngle, float drumAngle, float hornRpm, float drumRpm, bool bypassed) {
        const int speedSel = apvts_.getRawParameterValue("leslie_speed") != nullptr
            ? static_cast<int>(std::lround(apvts_.getRawParameterValue("leslie_speed")->load(std::memory_order_relaxed)))
            : 1;
        const bool changed = !initialized_
            || bypassed_ != bypassed
            || lastSpeedSel_ != speedSel
            || (!bypassed && (std::abs(hornAngle_ - hornAngle) > 0.015f
                              || std::abs(drumAngle_ - drumAngle) > 0.015f
                              || std::abs(hornRpm_ - hornRpm) > 0.5f
                              || std::abs(drumRpm_ - drumRpm) > 0.5f));
        hornAngle_ = hornAngle;
        drumAngle_ = drumAngle;
        hornRpm_ = hornRpm;
        drumRpm_ = drumRpm;
        bypassed_ = bypassed;
        lastSpeedSel_ = speedSel;
        if (!changed)
            return;
        initialized_ = true;
        repaint();
    }

    void paint(juce::Graphics& g) override {
        auto bounds = getLocalBounds().toFloat();

        // Dark walnut/bronze instrument housing
        g.setColour(Palette::panelCard);
        g.fillRoundedRectangle(bounds, 8.0f);
        g.setColour(Palette::brassGold.withAlpha(0.45f));
        g.drawRoundedRectangle(bounds.reduced(0.5f), 8.0f, 1.2f);

        // Header
        g.setColour(Palette::brassGold);
        g.setFont(juce::Font(juce::FontOptions(11.5f, juce::Font::bold)));
        g.drawFittedText("LESLIE 122 ROTARY", juce::Rectangle<int>(8, 5, getWidth() - 16, 16),
                         juce::Justification::centred, 1);

        // Two circular rotor scopes: Left = Treble Horn, Right = 15" Bass Drum
        const float scopeTop = 26.0f;
        const float scopeH = bounds.getHeight() - 78.0f;
        const float halfW = bounds.getWidth() * 0.5f;
        const float r = std::min(halfW * 0.37f, scopeH * 0.42f);
        const float cy = scopeTop + scopeH * 0.46f;

        drawHornScope(g, halfW * 0.5f, cy, r);
        drawDrumScope(g, halfW * 1.5f, cy, r);

        // RPM labels under each rotor
        g.setFont(juce::Font(juce::FontOptions(10.0f, juce::Font::bold)));
        g.setColour(bypassed_ ? Palette::mutedText.withAlpha(0.5f) : Palette::ivoryText);
        g.drawFittedText("HORN " + juce::String(static_cast<int>(std::round(hornRpm_))) + " RPM",
                         juce::Rectangle<int>(4, static_cast<int>(cy + r + 5.0f), static_cast<int>(halfW - 4.0f), 14),
                         juce::Justification::centred, 1);
        g.drawFittedText("DRUM " + juce::String(static_cast<int>(std::round(drumRpm_))) + " RPM",
                         juce::Rectangle<int>(static_cast<int>(halfW), static_cast<int>(cy + r + 5.0f), static_cast<int>(halfW - 4.0f), 14),
                         juce::Justification::centred, 1);

        // Vintage Half-Moon 3-position Speed Switch at bottom (STOP / SLOW / FAST)
        drawHalfMoonSwitch(g, bounds.withTop(bounds.getBottom() - 42.0f).reduced(10.0f, 6.0f));
    }

    void mouseDown(const juce::MouseEvent& e) override {
        auto switchArea = getLocalBounds().toFloat().withTop(getHeight() - 42.0f).reduced(10.0f, 6.0f);
        if (switchArea.contains(e.position)) {
            const float relX = (e.position.x - switchArea.getX()) / switchArea.getWidth();
            int newSpeed = 1;
            if (relX < 0.333f) newSpeed = 0;      // STOP
            else if (relX < 0.666f) newSpeed = 1; // SLOW (Chorale)
            else newSpeed = 2;                    // FAST (Tremolo)

            if (auto* p = apvts_.getParameter("leslie_speed")) {
                p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(newSpeed)));
            }
            repaint();
        }
    }

private:
    void drawHornScope(juce::Graphics& g, float cx, float cy, float r) const {
        // Louvered cabinet circular aperture
        g.setColour(juce::Colour(0xFF0E0A08));
        g.fillEllipse(cx - r, cy - r, r * 2.0f, r * 2.0f);
        g.setColour(Palette::brassGold.withAlpha(bypassed_ ? 0.25f : 0.65f));
        g.drawEllipse(cx - r, cy - r, r * 2.0f, r * 2.0f, 1.5f);

        // Spinning Dual-Bell Horn (active amber bell + dark balance bell)
        const float cosA = std::cos(hornAngle_);
        const float sinA = std::sin(hornAngle_);

        // Rear balance bell
        g.setColour(juce::Colour(0xFF473A30).withAlpha(bypassed_ ? 0.3f : 0.85f));
        g.drawLine(cx, cy, cx - cosA * r * 0.78f, cy - sinA * r * 0.78f, 4.5f);

        // Active horn throat & flared mouth
        const float mouthX = cx + cosA * r * 0.76f;
        const float mouthY = cy + sinA * r * 0.76f;
        g.setColour(bypassed_ ? Palette::mutedText.withAlpha(0.35f) : Palette::amberGlow);
        g.drawLine(cx, cy, mouthX, mouthY, 5.0f);

        // Acoustic beam glow from active horn bell
        if (!bypassed_) {
            g.setColour(Palette::amberGlow.withAlpha(0.32f));
            g.fillEllipse(mouthX - 5.5f, mouthY - 5.5f, 11.0f, 11.0f);
        }

        // Center hub spindle
        g.setColour(Palette::brassGold);
        g.fillEllipse(cx - 3.5f, cy - 3.5f, 7.0f, 7.0f);
    }

    void drawDrumScope(juce::Graphics& g, float cx, float cy, float r) const {
        g.setColour(juce::Colour(0xFF0E0A08));
        g.fillEllipse(cx - r, cy - r, r * 2.0f, r * 2.0f);
        g.setColour(Palette::brassGold.withAlpha(bypassed_ ? 0.25f : 0.65f));
        g.drawEllipse(cx - r, cy - r, r * 2.0f, r * 2.0f, 1.5f);

        // Wooden cylindrical bass drum with cutout scoop arc
        const float innerR = r * 0.74f;
        g.setColour(Palette::mahoganyLight.withAlpha(bypassed_ ? 0.3f : 0.85f));
        g.drawEllipse(cx - innerR, cy - innerR, innerR * 2.0f, innerR * 2.0f, 3.0f);

        // Rotating acoustic scoop opening
        juce::Path scoop;
        scoop.addCentredArc(cx, cy, innerR, innerR, 0.0f, drumAngle_ - 0.55f, drumAngle_ + 0.55f, true);
        g.setColour(bypassed_ ? Palette::mutedText.withAlpha(0.4f) : Palette::brassGold);
        g.strokePath(scoop, juce::PathStrokeType(5.5f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        g.setColour(Palette::brassGold);
        g.fillEllipse(cx - 3.5f, cy - 3.5f, 7.0f, 7.0f);
    }

    void drawHalfMoonSwitch(juce::Graphics& g, juce::Rectangle<float> area) const {
        int currentSpeed = 1;
        if (auto* p = apvts_.getRawParameterValue("leslie_speed")) {
            currentSpeed = std::clamp(static_cast<int>(std::lround(p->load())), 0, 2);
        }

        g.setColour(juce::Colour(0xFF100C0A));
        g.fillRoundedRectangle(area, 12.0f);
        g.setColour(Palette::panelBorder);
        g.drawRoundedRectangle(area, 12.0f, 1.2f);

        const float segW = area.getWidth() / 3.0f;
        const std::array<const char*, 3> labels = { "STOP", "SLOW", "FAST" };

        for (int i = 0; i < 3; ++i) {
            auto seg = juce::Rectangle<float>(area.getX() + i * segW, area.getY(), segW, area.getHeight()).reduced(2.5f);
            const bool active = (i == currentSpeed);
            if (active) {
                juce::Colour activeCol = (i == 2) ? Palette::jewelRed : ((i == 1) ? Palette::amberGlow : Palette::mutedText);
                g.setColour(activeCol);
                g.fillRoundedRectangle(seg, 9.0f);
                g.setColour(juce::Colour(0xFF1A120C));
            } else {
                g.setColour(Palette::mutedText);
            }
            g.setFont(juce::Font(juce::FontOptions(10.0f, juce::Font::bold)));
            g.drawFittedText(labels[static_cast<size_t>(i)], seg.toNearestInt(), juce::Justification::centred, 1);
        }
    }

    juce::AudioProcessorValueTreeState& apvts_;
    float hornAngle_ = 0.0f;
    float drumAngle_ = 0.0f;
    float hornRpm_ = 48.0f;
    float drumRpm_ = 41.0f;
    bool bypassed_ = false;
    int lastSpeedSel_ = -1;
    bool initialized_ = false;
};

} // namespace hammondx
