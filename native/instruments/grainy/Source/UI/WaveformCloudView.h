#pragma once
#include <juce_gui_basics/juce_gui_basics.h>
#include "../PluginProcessor.h"
#include "StrataLookAndFeel.h"

namespace strata::ui
{
    /**
     * Hero interactive granular waveform & real-time glowing grain particle cloud display.
     * Supports direct position scrubbing, Alt/wheel spray sizing, and drag-and-drop audio import.
     */
    class WaveformCloudView : public juce::Component,
                              public juce::FileDragAndDropTarget
    {
    public:
        explicit WaveformCloudView(StrataAudioProcessor& proc);

        void paint(juce::Graphics& g) override;
        void mouseDown(const juce::MouseEvent& e) override;
        void mouseDrag(const juce::MouseEvent& e) override;
        void mouseWheelMove(const juce::MouseEvent& e, const juce::MouseWheelDetails& wheel) override;

        bool isInterestedInFileDrag(const juce::StringArray& files) override;
        void fileDragEnter(const juce::StringArray& files, int x, int y) override;
        void fileDragExit(const juce::StringArray& files) override;
        void filesDropped(const juce::StringArray& files, int x, int y) override;

        void setStatusMessage(const juce::String& msg);

    private:
        void updatePositionFromX(float x);

        StrataAudioProcessor& processor;
        std::array<dsp::GrainVisualPoint, dsp::GranularEngine::kVisualGrainSlots> grainSnapshot {};
        bool isDragHovering = false;
        juce::String statusBanner;
        int statusFramesLeft = 0;
    };
}
