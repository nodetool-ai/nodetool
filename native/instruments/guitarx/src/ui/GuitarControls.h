#pragma once

#include "../dsp/DspUtils.h"
#include "GuitarLookAndFeel.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <functional>

namespace guitarx
{

// Labeled Vintage Rotary Knob with crisp title above and formatted value readout below
class StudioKnob : public juce::Component
{
public:
    using Formatter = std::function<juce::String(double)>;

    StudioKnob(const juce::String& titleText,
               juce::Colour accentColour,
               Formatter valueFormatter = nullptr);

    void attach(juce::AudioProcessorValueTreeState& apvts, const juce::String& paramId);
    void syncFromParam();
    void resized() override;
    void paint(juce::Graphics& g) override;

private:
    juce::String title;
    juce::Colour accent;
    Formatter formatter;
    juce::Slider slider;
    juce::AudioProcessorValueTreeState* state = nullptr;
    juce::String attachedParamId;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;
};

// Segmented Pill Choice Selector bound cleanly to an AudioParameterChoice
class SegmentedChoice : public juce::Component, private juce::AudioProcessorValueTreeState::Listener
{
public:
    SegmentedChoice(const juce::StringArray& labels, juce::Colour activeColour = Palette::sunburstAmber);
    ~SegmentedChoice() override;

    void attach(juce::AudioProcessorValueTreeState& apvts, const juce::String& paramId);
    void resized() override;
    void setSelectedIndex(int idx);

private:
    void parameterChanged(const juce::String& parameterID, float newValue) override;
    void syncFromParam();

    juce::OwnedArray<juce::TextButton> buttons;
    juce::Colour accent;
    juce::AudioProcessorValueTreeState* state = nullptr;
    juce::String attachedParamId;
    int selectedIdx = -1;
};

// Stompbox Bypass Switch + Glowing LED header component
class StompHeader : public juce::Component
{
public:
    StompHeader(const juce::String& pedalTitle, juce::Colour ledAccent);

    void attach(juce::AudioProcessorValueTreeState& apvts, const juce::String& boolParamId);
    void syncFromParam();
    void resized() override;
    void paint(juce::Graphics& g) override;

    bool isEnabledOn() const noexcept { return toggleButton.getToggleState(); }

private:
    juce::String title;
    juce::Colour accent;
    juce::ToggleButton toggleButton;
    juce::AudioProcessorValueTreeState* state = nullptr;
    juce::String attachedParamId;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> attachment;
};

// Live Stereo Oscilloscope + L/R Peak Meter for Top Studio Header
class ScopeAndMeter : public juce::Component
{
public:
    explicit ScopeAndMeter(const GuitarTelemetry& telemetryRef);

    void refresh();
    void paint(juce::Graphics& g) override;

private:
    const GuitarTelemetry& telemetry;
    std::array<float, GuitarTelemetry::kScopeSize> scopeCopy{};
    float peakL = 0.0f;
    float peakR = 0.0f;
    bool wasSilent = false;
};

} // namespace guitarx
