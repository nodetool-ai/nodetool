#pragma once

#include <juce_gui_basics/juce_gui_basics.h>
#include "../DSP/DrumEngine.h"
#include "DrumXLookAndFeel.h"

namespace drumx::ui {

// Interactive 8-Track x 16-Step Groove Sequencer Matrix
// - Left-click toggles step active/inactive
// - Left-drag vertically adjusts velocity (0.18..1.0)
// - Right-click toggles physical acoustic Flam grace note ("F")
class SequencerComponent final : public juce::Component {
public:
    explicit SequencerComponent(drumx::DrumEngine& eng) : engine(eng) {}

    std::function<void(int)> onSelectVoice;
    std::function<void(int, float)> onAuditionVoice;

    void setSelectedVoice(int v) {
        selectedVoice = v;
        repaint();
    }

    void paint(juce::Graphics& g) override {
        auto bounds = getLocalBounds().toFloat();
        g.setColour(Palette::bgPanel);
        g.fillRoundedRectangle(bounds, 8.0f);
        g.setColour(Palette::border);
        g.drawRoundedRectangle(bounds.reduced(0.5f), 8.0f, 1.0f);

        auto inner = bounds.reduced(10.0f, 8.0f);
        auto headerRow = inner.removeFromTop(16.0f);
        headerRow.removeFromLeft(kLabelWidth);

        const float stepW = headerRow.getWidth() / static_cast<float>(drumx::GroovePattern::kNumSteps);
        const bool isPlaying = engine.isSequencerPlaying();
        const int playStep = (engine.getCurrentStep() + drumx::GroovePattern::kNumSteps - 1) % drumx::GroovePattern::kNumSteps;

        // Step numbers 1..16 + playhead dot
        g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        for (int s = 0; s < drumx::GroovePattern::kNumSteps; ++s) {
            auto r = juce::Rectangle<float>(headerRow.getX() + s * stepW, headerRow.getY(), stepW, headerRow.getHeight());
            bool cur = isPlaying && (s == playStep);
            g.setColour(cur ? Palette::accentAmber : ((s % 4 == 0) ? Palette::textPrimary : Palette::textMuted));
            g.drawText(juce::String(s + 1), r, juce::Justification::centred);
        }

        const float rowH = inner.getHeight() / static_cast<float>(drumx::NumVoices);

        for (int v = 0; v < drumx::NumVoices; ++v) {
            auto rowR = juce::Rectangle<float>(inner.getX(), inner.getY() + v * rowH, inner.getWidth(), rowH);
            auto lblR = rowR.removeFromLeft(kLabelWidth - 4.0f);
            rowR.removeFromLeft(4.0f);

            auto accent = Palette::voiceAccent(v);
            bool isSel = (v == selectedVoice);

            // Track label pill
            g.setColour(isSel ? accent.withAlpha(0.20f) : Palette::bgWell.withAlpha(0.6f));
            g.fillRoundedRectangle(lblR.reduced(0.0f, 1.5f), 4.0f);
            g.setColour(accent);
            g.fillRoundedRectangle(lblR.reduced(0.0f, 2.5f).withWidth(3.0f), 1.5f);

            g.setColour(isSel ? Palette::textPrimary : Palette::textMuted);
            g.setFont(juce::FontOptions(10.0f, juce::Font::bold));
            g.drawText(drumx::voiceName(v), lblR.withTrimmedLeft(7.0f), juce::Justification::centredLeft);

            // 16 step tiles
            for (int s = 0; s < drumx::GroovePattern::kNumSteps; ++s) {
                auto cellR = juce::Rectangle<float>(rowR.getX() + s * stepW, rowR.getY(), stepW, rowR.getHeight())
                                 .reduced(2.0f, 1.8f);
                const auto cell = engine.getStepCell(v, s);
                bool beatAlt = ((s / 4) % 2 == 1);
                bool curPlay = isPlaying && (s == playStep);

                // Base well
                juce::Colour baseC = beatAlt ? Palette::bgWell.brighter(0.06f) : Palette::bgWell;
                if (curPlay) baseC = baseC.brighter(0.18f);
                g.setColour(baseC);
                g.fillRoundedRectangle(cellR, 3.5f);

                if (cell.active) {
                    // Velocity bar fill inside step cell
                    float velNorm = drumx::clampf(cell.velocity, 0.18f, 1.0f);
                    float fillH = std::max(4.0f, cellR.getHeight() * velNorm);
                    auto fillR = cellR.withY(cellR.getBottom() - fillH).withHeight(fillH);

                    g.setColour(accent.withAlpha(curPlay ? 0.98f : 0.78f));
                    g.fillRoundedRectangle(fillR, 3.0f);

                    // Top highlight line
                    g.setColour(accent.brighter(0.45f));
                    g.fillRect(fillR.withHeight(1.5f).reduced(1.0f, 0.0f));

                    if (cell.flam) {
                        g.setColour(juce::Colours::black.withAlpha(0.75f));
                        g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
                        g.drawText("F", cellR, juce::Justification::centred);
                    }
                }

                g.setColour(curPlay ? Palette::accentAmber.withAlpha(0.75f)
                                    : (cell.active ? accent.withAlpha(0.55f) : Palette::border.withAlpha(0.6f)));
                g.drawRoundedRectangle(cellR, 3.5f, curPlay ? 1.2f : 0.8f);
            }
        }
    }

    void mouseDown(const juce::MouseEvent& e) override {
        int v = -1, s = -1;
        if (!hitTestGrid(e.position, v, s)) return;

        if (onSelectVoice) onSelectVoice(v);

        if (s < 0) {
            // Clicked track label -> audition voice
            if (onAuditionVoice) onAuditionVoice(v, 0.90f);
            return;
        }

        auto cell = engine.getStepCell(v, s);
        if (e.mods.isRightButtonDown()) {
            if (!cell.active) {
                cell.active = true;
                cell.velocity = 0.88f;
            }
            cell.flam = !cell.flam;
        } else {
            cell.active = !cell.active;
            if (cell.active && cell.velocity < 0.15f) cell.velocity = 0.85f;
            dragVoice = v;
            dragStep = s;
            dragStartY = e.position.y;
            dragStartVel = cell.velocity;
            didToggleOn = cell.active;
        }
        engine.setStepCell(v, s, cell);
        repaint();
    }

    void mouseDrag(const juce::MouseEvent& e) override {
        if (dragVoice < 0 || dragStep < 0) return;
        float dy = dragStartY - e.position.y;
        if (std::fabs(dy) > 4.0f) {
            auto cell = engine.getStepCell(dragVoice, dragStep);
            cell.active = true;
            cell.velocity = drumx::clampf(dragStartVel + dy * 0.012f, 0.18f, 1.0f);
            engine.setStepCell(dragVoice, dragStep, cell);
            repaint();
        }
    }

    void mouseUp(const juce::MouseEvent&) override {
        dragVoice = -1;
        dragStep = -1;
    }

private:
    static constexpr float kLabelWidth = 74.0f;

    bool hitTestGrid(juce::Point<float> pt, int& outVoice, int& outStep) const {
        auto inner = getLocalBounds().toFloat().reduced(10.0f, 8.0f);
        inner.removeFromTop(16.0f);
        if (!inner.contains(pt)) return false;

        float rowH = inner.getHeight() / static_cast<float>(drumx::NumVoices);
        outVoice = std::clamp(static_cast<int>((pt.y - inner.getY()) / rowH), 0, drumx::NumVoices - 1);

        if (pt.x < inner.getX() + kLabelWidth) {
            outStep = -1;
            return true;
        }

        float gridW = inner.getWidth() - kLabelWidth;
        float stepW = gridW / static_cast<float>(drumx::GroovePattern::kNumSteps);
        outStep = std::clamp(static_cast<int>((pt.x - (inner.getX() + kLabelWidth)) / stepW),
                             0, drumx::GroovePattern::kNumSteps - 1);
        return true;
    }

    drumx::DrumEngine& engine;
    int selectedVoice = 0;
    int dragVoice = -1;
    int dragStep = -1;
    float dragStartY = 0.0f;
    float dragStartVel = 0.85f;
    bool didToggleOn = false;
};

} // namespace drumx::ui
