#pragma once

#include "WorldLookAndFeel.h"
#include "synth/WorldEngine.h"
#include "synth/WorldParameters.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <functional>

namespace worldx::ui
{

// Unified Labeled Tactile Rotary Knob with crisp value readout & zero overlap
class WorldKnob : public juce::Component
{
public:
    enum class Format
    {
        Percent,
        Hz,
        Milliseconds,
        Decibels
    };

    WorldKnob(juce::AudioProcessorValueTreeState& apvts,
              const juce::String& paramId,
              const juce::String& titleText,
              Format fmt = Format::Percent);

    void setTitle(const juce::String& newTitle);
    void setSubtitle(const juce::String& newSub);
    void syncValue(double plainVal);
    void resized() override;
    void paint(juce::Graphics& g) override;

private:
    juce::String formatValue(double val) const;

    juce::Slider slider;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;
    juce::String title;
    juce::String subtitle;
    Format valueFormat;
};

// 6-Instrument Sculpted Studio Tab Bar
class InstrumentTabBar : public juce::Component
{
public:
    InstrumentTabBar();

    void setSelectedInstrument(InstrumentType inst);
    InstrumentType getSelectedInstrument() const noexcept { return selected; }

    std::function<void(InstrumentType)> onSelect;

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseMove(const juce::MouseEvent& e) override;
    void mouseExit(const juce::MouseEvent&) override;

private:
    int tabIndexAt(int x) const;

    InstrumentType selected = InstrumentType::Duduk;
    int hovered = -1;
};

// Centerpiece Acoustic Body & Excitation Visualizer
// Live oscilloscope waveform + instrument acoustic silhouette + 24-band resonant
// spectrum + live Excitation / Jawari / Drone telemetry meters.
class AcousticVisualizer : public juce::Component
{
public:
    void updateData(const VisualizerSnapshot& snap, const SynthParams& params);
    void paint(juce::Graphics& g) override;

private:
    void drawInstrumentDiagram(juce::Graphics& g, juce::Rectangle<float> area) const;
    void drawGauge(juce::Graphics& g, juce::Rectangle<float> area,
                   const juce::String& label, float value, juce::Colour accent) const;

    VisualizerSnapshot snapshot;
    SynthParams currentParams;
    bool wasIdle = false;
};

// Stereo Segmented Master Output Meter
class MasterMeter : public juce::Component
{
public:
    void setLevels(float left, float right);
    void paint(juce::Graphics& g) override;

private:
    float levelL = 0.0f;
    float levelR = 0.0f;
};

} // namespace worldx::ui
