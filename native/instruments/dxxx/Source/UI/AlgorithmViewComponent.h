#pragma once

#include <juce_gui_extra/juce_gui_extra.h>
#include "DX7LookAndFeel.h"
#include "../DSP/DX7Algorithms.h"
#include <array>
#include <vector>

namespace dxxx {

/**
 * Crisp Hardware Diagram of all 32 Yamaha DX7 Algorithms.
 * Automatically places carriers along the bottom bus, modulators above them,
 * draws routing arrows and highlights the feedback loop in warm amber!
 */
class AlgorithmViewComponent : public juce::Component {
public:
    void setAlgorithm(int algIndex0to31, const std::array<bool, 6>& opEnabled = {true,true,true,true,true,true}) {
        algIdx_ = std::clamp(algIndex0to31, 0, 31);
        opEnabled_ = opEnabled;
        repaint();
    }

    void paint(juce::Graphics& g) override {
        auto b = getLocalBounds().toFloat();
        g.setColour(Colors::PanelInset);
        g.fillRoundedRectangle(b, 5.0f);
        g.setColour(Colors::PanelBorder);
        g.drawRoundedRectangle(b, 5.0f, 1.0f);

        const auto& spec = kDX7Algorithms[algIdx_];

        // Compute depth (row) of each operator from carriers upward (0 = carrier at bottom)
        std::array<int, 6> depth{};
        depth.fill(0);
        for (int pass = 0; pass < 6; ++pass) {
            for (int dst = 0; dst < 6; ++dst) {
                uint8_t mask = spec.modMask[dst];
                for (int src = dst + 1; src < 6; ++src) {
                    if (mask & (1 << src)) {
                        depth[src] = std::max(depth[src], depth[dst] + 1);
                    }
                }
            }
        }

        // Group operators by depth row
        int maxDepth = 0;
        for (int d : depth) maxDepth = std::max(maxDepth, d);
        std::array<std::vector<int>, 6> rows;
        for (int op = 0; op < 6; ++op) {
            rows[depth[op]].push_back(op);
        }

        auto area = b.reduced(10.0f, 8.0f);
        g.setColour(Colors::TealAccent);
        g.setFont(juce::FontOptions(10.5f, juce::Font::bold));
        g.drawText("ALG " + juce::String(algIdx_ + 1), area.removeFromTop(14.0f), juce::Justification::topLeft);

        // Compute box centers for each operator
        std::array<juce::Rectangle<float>, 6> boxes;
        float boxW = std::min(30.0f, area.getWidth() / 6.5f);
        float boxH = std::min(19.0f, (area.getHeight() - 8.0f) / static_cast<float>(maxDepth + 1) - 6.0f);
        boxH = std::max(14.0f, boxH);

        for (int r = 0; r <= maxDepth; ++r) {
            int count = static_cast<int>(rows[r].size());
            if (count == 0) continue;
            float y = area.getBottom() - boxH - (static_cast<float>(r) / static_cast<float>(std::max(1, maxDepth))) * (area.getHeight() - boxH - 4.0f);
            if (maxDepth == 0) y = area.getCentreY() - boxH * 0.5f;

            float spacing = area.getWidth() / static_cast<float>(count);
            for (int i = 0; i < count; ++i) {
                int op = rows[r][i];
                float cx = area.getX() + spacing * (static_cast<float>(i) + 0.5f);
                boxes[op] = juce::Rectangle<float>(cx - boxW * 0.5f, y, boxW, boxH);
            }
        }

        // Draw modulation routing lines
        g.setColour(Colors::TealAccent.withAlpha(0.75f));
        for (int dst = 0; dst < 6; ++dst) {
            uint8_t mask = spec.modMask[dst];
            for (int src = dst + 1; src < 6; ++src) {
                if (mask & (1 << src)) {
                    auto p1 = juce::Point<float>(boxes[src].getCentreX(), boxes[src].getBottom());
                    auto p2 = juce::Point<float>(boxes[dst].getCentreX(), boxes[dst].getY());
                    g.drawLine(p1.x, p1.y, p2.x, p2.y, 1.5f);
                }
            }
        }

        // Draw feedback loop in amber!
        {
            auto srcBox = boxes[spec.fbSourceOp];
            auto dstBox = boxes[spec.fbDestOp];
            juce::Path fb;
            float rx = std::max(srcBox.getRight(), dstBox.getRight()) + 6.0f;
            fb.startNewSubPath(srcBox.getRight(), srcBox.getCentreY());
            fb.lineTo(rx, srcBox.getCentreY());
            fb.lineTo(rx, dstBox.getY() - 4.0f);
            fb.lineTo(dstBox.getCentreX(), dstBox.getY() - 4.0f);
            fb.lineTo(dstBox.getCentreX(), dstBox.getY());
            g.setColour(Colors::AmberAccent);
            g.strokePath(fb, juce::PathStrokeType(1.4f));
        }

        // Draw operator boxes (Carriers = bright Teal, Modulators = charcoal/slate)
        for (int op = 0; op < 6; ++op) {
            bool isCarrier = (spec.carrierMask & (1 << op)) != 0;
            bool enabled = opEnabled_[op];
            auto r = boxes[op];

            juce::Colour fill = !enabled ? juce::Colour(0xFF1B1A1E)
                              : isCarrier ? Colors::TealDim : juce::Colour(0xFF2D2C34);
            juce::Colour edge = !enabled ? Colors::PanelBorder.withAlpha(0.4f)
                              : isCarrier ? Colors::TealAccent : Colors::TextSecondary;

            g.setColour(fill);
            g.fillRoundedRectangle(r, 3.0f);
            g.setColour(edge);
            g.drawRoundedRectangle(r, 3.0f, 1.3f);

            g.setColour(enabled ? Colors::TextPrimary : Colors::TextSecondary.withAlpha(0.4f));
            g.setFont(juce::FontOptions(10.5f, juce::Font::bold));
            g.drawText(juce::String(op + 1), r, juce::Justification::centred);
        }
    }

private:
    int algIdx_ = 4;
    std::array<bool, 6> opEnabled_{true, true, true, true, true, true};
};

} // namespace dxxx
