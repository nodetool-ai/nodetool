#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include "../PluginProcessor.h"
#include "ProphetLookAndFeel.h"

#include <array>
#include <functional>

namespace prophetx::ui
{

// Rotary knob with crisp silk-screened bottom label (and optional bipolar styling)
class LabeledKnob : public juce::Component
{
public:
    LabeledKnob(const juce::String& labelText, bool bipolar = false, bool compact = false);

    void attachTo(juce::AudioProcessorValueTreeState& apvts, const juce::String& paramId);
    void syncFromParam();
    void resized() override;
    void paint(juce::Graphics& g) override;

    juce::Slider& getSlider() noexcept { return slider; }

private:
    juce::String label;
    bool isCompact = false;
    juce::AudioProcessorValueTreeState* state = nullptr;
    juce::String parameterId;
    juce::Slider slider;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;
};

// Authentic Red 7-Segment LED Bank/Patch Display (e.g. "11", "12", ..., "28")
class SevenSegmentDisplay : public juce::Component
{
public:
    void setText(const juce::String& twoChars);
    void paint(juce::Graphics& g) override;

private:
    static void drawDigit(juce::Graphics& g, juce::Rectangle<float> r, char c);
    juce::String digits = "11";
};

// Live Stereo Oscilloscope with dark recessed CRT glass & amber-red phosphor trace
class ProphetScope : public juce::Component
{
public:
    void pushSamples(const std::array<float, ProphetXAudioProcessor::kScopeSize>& left,
                     const std::array<float, ProphetXAudioProcessor::kScopeSize>& right);
    void paint(juce::Graphics& g) override;

private:
    std::array<float, ProphetXAudioProcessor::kScopeSize> bufL{};
    std::array<float, ProphetXAudioProcessor::kScopeSize> bufR{};
    bool wasSilent = false;
};

// Authentic Prophet-5 Left-Hand Pitch / Modulation Wheel
class PerformanceWheel : public juce::Component
{
public:
    PerformanceWheel(const juce::String& titleText, bool springReturnToCenter);

    void setValue(float v); // [-1, 1] if springReturn, [0, 1] otherwise
    float getValue() const noexcept { return value; }

    std::function<void(float)> onValueChanged;

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;

private:
    void updateFromMouseY(float y);

    juce::String title;
    bool springToCenter = false;
    float value = 0.0f;
    bool dragging = false;
};

// Voice Activity LED Bar (shows 5 or 10 glowing red LEDs for sounding voices)
class VoiceLedStrip : public juce::Component
{
public:
    void updateState(uint32_t mask, int maxVoices);
    void paint(juce::Graphics& g) override;

private:
    uint32_t voiceMask = 0u;
    int voiceCount = 5;
};

// 3-Way Choice Selector with glowing red LED indicators (used for Filter KBD Track: OFF / HALF / FULL)
class ThreeWayLedSwitch : public juce::Component
{
public:
    ThreeWayLedSwitch(const juce::String& opt0, const juce::String& opt1, const juce::String& opt2);

    void attachTo(juce::AudioProcessorValueTreeState& apvts, const juce::String& paramId);
    void syncFromParam();
    void resized() override;

private:
    void setChoice(int idx);

    juce::AudioProcessorValueTreeState* state = nullptr;
    juce::String parameterId;
    std::array<juce::TextButton, 3> buttons;
    int currentChoice = 1;
};

// 2-Way Illuminated Rocker Toggle (used for REV 2 / REV 3 and 5V / 10V)
class TwoWayLedRocker : public juce::Component
{
public:
    TwoWayLedRocker(const juce::String& opt0, const juce::String& opt1);

    void attachTo(juce::AudioProcessorValueTreeState& apvts, const juce::String& paramId);
    void syncFromParam();
    void resized() override;

private:
    void setChoice(int idx);

    juce::AudioProcessorValueTreeState* state = nullptr;
    juce::String parameterId;
    std::array<juce::TextButton, 2> buttons;
    int currentChoice = 0;
};

} // namespace prophetx::ui
