#pragma once
#include <juce_gui_basics/juce_gui_basics.h>
#include "../PluginProcessor.h"
#include "StrataLookAndFeel.h"

namespace strata::ui
{
    /**
     * Slate + Ash Cycles-inspired 8-step tactile rhythmic grain grid.
     * Click and drag across steps to paint accents or rests.
     */
    class PulseGridView : public juce::Component
    {
    public:
        explicit PulseGridView(StrataAudioProcessor& proc);

        void paint(juce::Graphics& g) override;
        void mouseDown(const juce::MouseEvent& e) override;
        void mouseDrag(const juce::MouseEvent& e) override;
        void refreshIfNeeded();

    private:
        void paintStepAt(juce::Point<float> pos);
        StrataAudioProcessor& processor;
        bool lastPulseActive = false;
        bool lastHasVoices = false;
        int lastActiveStep = -1;
        std::array<float, 8> lastSteps { -1.0f, -1.0f, -1.0f, -1.0f, -1.0f, -1.0f, -1.0f, -1.0f };
    };
}
