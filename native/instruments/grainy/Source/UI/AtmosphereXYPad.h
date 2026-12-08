#pragma once
#include <juce_gui_basics/juce_gui_basics.h>
#include "../PluginProcessor.h"
#include "StrataLookAndFeel.h"
#include <deque>

namespace strata::ui
{
    /**
     * Sculptural Slate + Ash inspired Atmosphere XY Performance Pad.
     * X = MOTION (spray, scan, reverse, delay), Y = BLOOM (filter, halo, shimmer, reverb).
     * Visualizes both anchor coordinates and live Orbit Lissajous modulation with glowing trail.
     */
    class AtmosphereXYPad : public juce::Component
    {
    public:
        explicit AtmosphereXYPad(StrataAudioProcessor& proc);

        void paint(juce::Graphics& g) override;
        void mouseDown(const juce::MouseEvent& e) override;
        void mouseDrag(const juce::MouseEvent& e) override;
        bool updateTrail();

    private:
        void setFromMouse(juce::Point<float> pos);

        StrataAudioProcessor& processor;
        std::deque<juce::Point<float>> trail;
        float lastBaseX = -1.0f;
        float lastBaseY = -1.0f;
        float lastEffX = -1.0f;
        float lastEffY = -1.0f;
        bool lastOrbitOn = false;
        int settleFrames = 0;
    };
}
