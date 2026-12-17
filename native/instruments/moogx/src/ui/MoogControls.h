#pragma once

#include "MoogLookAndFeel.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <array>
#include <functional>

namespace moogx::ui {

enum class DialStyle
{
    Standard0To10,   // 0, 2, 5, 8, 10 radial ticks
    BipolarMinus7,   // -7, 0, +7 radial ticks
    BipolarTune,     // -2, 0, +2 radial ticks
    RangeSwitch,     // LO, 32', 16', 8', 4', 2' detented rotary
    WaveformSwitch12,// 6 waveform icons (Tri, Shark, Saw, Sqr, Wide, Narrow)
    WaveformSwitch3, // 6 waveform icons (Tri, RevSaw, Saw, Sqr, Wide, Narrow)
    ModMix,          // OSC 3 .. MIX .. ALT
    Compact          // Minimal ticks for small utility FX knobs
};

// Authentic Minimoog silkscreen dial + silver-cap fluted rotary knob
class MoogKnob : public juce::Component
{
public:
    MoogKnob(const juce::String& labelText, DialStyle style = DialStyle::Standard0To10);

    juce::Slider& getSlider() noexcept { return slider_; }
    void setDoubleClickDefault(double defaultVal) { slider_.setDoubleClickReturnValue(true, defaultVal); }

    void paint(juce::Graphics& g) override;
    void resized() override;

private:
    juce::String label_;
    DialStyle style_;
    juce::Slider slider_;
    juce::Rectangle<int> knobArea_;

    static constexpr float kStartAngle = -2.3561945f; // -135 deg
    static constexpr float kEndAngle   =  2.3561945f; // +135 deg

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MoogKnob)
};

enum class RockerColor
{
    Blue,
    Red,
    White
};

// Authentic Minimoog 3D angled color-coded rocker switch
class MoogRockerSwitch : public juce::ToggleButton
{
public:
    MoogRockerSwitch(const juce::String& topLabel,
                     RockerColor colour,
                     const juce::String& onText = "ON",
                     const juce::String& offText = "");

    void paintButton(juce::Graphics& g, bool shouldDrawButtonAsHighlighted, bool shouldDrawButtonAsDown) override;

private:
    juce::String topLabel_;
    juce::String onText_;
    juce::String offText_;
    RockerColor rockerColor_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MoogRockerSwitch)
};

// Iconic ribbed Minimoog Pitch Bend (spring-return) & Mod Wheel
class MoogWheel : public juce::Component
{
public:
    MoogWheel(const juce::String& label, bool springReturnBipolar);

    void setValue(float v, bool sendCallback = false);
    float getValue() const noexcept { return value_; }

    std::function<void(float)> onValueChange;

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;
    void mouseDoubleClick(const juce::MouseEvent& e) override;

private:
    void updateFromMouseY(float y);

    juce::String label_;
    bool bipolar_;
    float value_ = 0.0f; // [-1, 1] if bipolar, [0, 1] if unipolar
    bool dragging_ = false;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MoogWheel)
};

// Sleek vintage amber-phosphor oscilloscope display
class MoogScope : public juce::Component
{
public:
    MoogScope();

    void pushSamples(const float* samples, int count);
    void paint(juce::Graphics& g) override;

private:
    std::array<float, 512> trace_ {};
    int sampleCount_ = 0;
    bool wasSilent_ = false;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MoogScope)
};

// Vintage glowing Overload jewel LED
class OverloadLed : public juce::Component
{
public:
    explicit OverloadLed(const juce::String& label = "OVERLOAD");

    void setLevel(float level);
    void paint(juce::Graphics& g) override;

private:
    juce::String label_;
    float level_ = 0.0f;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(OverloadLed)
};

} // namespace moogx::ui
