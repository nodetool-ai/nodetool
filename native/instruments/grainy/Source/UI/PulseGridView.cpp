#include "PulseGridView.h"
#include <cmath>

namespace strata::ui
{
    PulseGridView::PulseGridView(StrataAudioProcessor& proc)
        : processor(proc)
    {
    }

    void PulseGridView::refreshIfNeeded()
    {
        const bool pulseActive = processor.getAPVTS().getRawParameterValue(ParamID::engineMode)->load() > 0.5f;
        const bool hasVoices = processor.getActiveVoiceCount() > 0;
        const int activeStep = (pulseActive && hasVoices) ? processor.getCurrentPulseStep() : -1;
        bool changed = (pulseActive != lastPulseActive)
            || (hasVoices != lastHasVoices)
            || (activeStep != lastActiveStep);
        for (int i = 0; i < 8; ++i)
        {
            const float val = processor.getAPVTS().getRawParameterValue(ParamID::pulseSteps[i])->load();
            if (std::abs(val - lastSteps[static_cast<size_t>(i)]) > 1.0e-4f)
            {
                lastSteps[static_cast<size_t>(i)] = val;
                changed = true;
            }
        }
        if (!changed)
            return;
        lastPulseActive = pulseActive;
        lastHasVoices = hasVoices;
        lastActiveStep = activeStep;
        repaint();
    }

    void PulseGridView::paint(juce::Graphics& g)
    {
        const auto bounds = getLocalBounds().toFloat();
        const bool pulseActive = processor.getAPVTS().getRawParameterValue(ParamID::engineMode)->load() > 0.5f;
        const int activeStep = processor.getCurrentPulseStep();
        const bool hasVoices = processor.getActiveVoiceCount() > 0;

        g.setColour(Palette::panelBg);
        g.fillRoundedRectangle(bounds, 6.0f);

        const auto gridArea = bounds.reduced(8.0f, 6.0f);
        const float gap = 5.0f;
        const float cellW = (gridArea.getWidth() - gap * 7.0f) / 8.0f;

        for (int i = 0; i < 8; ++i)
        {
            const float val = processor.getAPVTS().getRawParameterValue(ParamID::pulseSteps[i])->load();
            const float x = gridArea.getX() + static_cast<float>(i) * (cellW + gap);
            const auto cell = juce::Rectangle<float>(x, gridArea.getY(), cellW, gridArea.getHeight());
            const bool isCurrent = pulseActive && hasVoices && (i == activeStep);

            // Step background
            g.setColour(isCurrent ? Palette::accentGold.withAlpha(0.14f) : Palette::bgCanvas);
            g.fillRoundedRectangle(cell, 4.0f);

            // Step accent level bar
            if (val > 0.02f)
            {
                const float barH = std::max(3.0f, (cell.getHeight() - 4.0f) * val);
                const auto bar = juce::Rectangle<float>(cell.getX() + 2.0f, cell.getBottom() - 2.0f - barH,
                                                        cell.getWidth() - 4.0f, barH);
                const juce::Colour col = pulseActive
                    ? (isCurrent ? Palette::accentGold.brighter(0.25f) : Palette::accentGold.withAlpha(0.72f))
                    : Palette::textMuted.withAlpha(0.32f);
                g.setColour(col);
                g.fillRoundedRectangle(bar, 3.0f);
            }

            // Step border & crisp index badge
            g.setColour(isCurrent ? Palette::accentGold : Palette::borderSubtle);
            g.drawRoundedRectangle(cell, 4.0f, isCurrent ? 1.2f : 0.8f);

            const bool brightFillBehindLabel = pulseActive && val > 0.72f;
            g.setFont(juce::FontOptions(8.5f).withStyle("Bold"));
            g.setColour(brightFillBehindLabel ? Palette::bgCanvas.withAlpha(0.85f)
                                              : (isCurrent ? Palette::textPrimary : Palette::textMuted.withAlpha(0.85f)));
            g.drawText(juce::String(i + 1), cell.reduced(4.0f, 3.0f), juce::Justification::topRight);
        }

        g.setColour(pulseActive ? Palette::accentGold.withAlpha(0.35f) : Palette::borderSubtle);
        g.drawRoundedRectangle(bounds.reduced(0.5f), 6.0f, 1.0f);
    }

    void PulseGridView::paintStepAt(juce::Point<float> pos)
    {
        const auto gridArea = getLocalBounds().toFloat().reduced(8.0f, 6.0f);
        const int idx = std::clamp(static_cast<int>(((pos.x - gridArea.getX()) / std::max(1.0f, gridArea.getWidth())) * 8.0f), 0, 7);
        float val = std::clamp((gridArea.getBottom() - pos.y) / std::max(1.0f, gridArea.getHeight()), 0.0f, 1.0f);
        if (val < 0.08f) val = 0.0f; // Easy snap to rest/mute

        if (auto* p = processor.getAPVTS().getParameter(ParamID::pulseSteps[idx]))
            p->setValueNotifyingHost(val);
        repaint();
    }

    void PulseGridView::mouseDown(const juce::MouseEvent& e)
    {
        paintStepAt(e.position);
    }

    void PulseGridView::mouseDrag(const juce::MouseEvent& e)
    {
        paintStepAt(e.position);
    }
}
