#pragma once

#include "dsp/FormantBank.h"
#include "synth/ChoirParams.h"
#include "synth/ChoirSynth.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include <array>
#include <deque>
#include <functional>

namespace choirx
{

// Reusable studio rotary knob with crisp title & live formatted value readout
class ChoirKnob : public juce::Component
{
public:
    ChoirKnob(juce::AudioProcessorValueTreeState& apvts,
              const juce::String& paramId,
              const juce::String& labelText,
              juce::Colour accentColour,
              bool bipolar = false,
              std::function<juce::String(float)> formatter = nullptr);

    void resized() override;
    void paint(juce::Graphics& g) override;

    juce::Slider& getSlider() noexcept { return slider; }

private:
    juce::Slider slider;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;
    juce::String label;
    std::function<juce::String(float)> valueFormatter;
};

// Sleek cathedral-style segmented pill selector bound to a Choice parameter
class SegmentedChoice : public juce::Component
{
public:
    SegmentedChoice(juce::AudioProcessorValueTreeState& apvts,
                    const juce::String& paramId,
                    const juce::StringArray& labels);

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void syncFromParam();

private:
    juce::AudioProcessorValueTreeState& state;
    juce::String parameterId;
    juce::StringArray items;
    int selectedIdx = 0;
};

// Interactive 2D Vowel XY Morph Pad (OO / MM / EE / OH / AH / EH)
// Shows glowing formant landmarks, base handle, live modulated crosshair & fading morph trail
class VowelMorphPad : public juce::Component
{
public:
    explicit VowelMorphPad(juce::AudioProcessorValueTreeState& apvts);

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;

    void updateLivePosition(float effX, float effY);
    juce::String getActiveVowelSummary() const;

private:
    void setFromMouse(juce::Point<float> pos);
    juce::Rectangle<float> getPadRect() const noexcept;

    juce::AudioProcessorValueTreeState& state;
    float liveX = 0.5f;
    float liveY = 0.95f;
    std::deque<juce::Point<float>> trail;
    bool initialized = false;
};

// Real-Time 5-Formant Vocal Tract Response + Live Stereo Output Waveform Display
class FormantSpectrumDisplay : public juce::Component
{
public:
    void updateData(const FormantParams& fp,
                    const std::array<float, ChoirSynth::kScopeSize>& waveL,
                    const std::array<float, ChoirSynth::kScopeSize>& waveR,
                    int activeVoices,
                    const juce::String& sectionText,
                    float whisperAmt);

    void paint(juce::Graphics& g) override;

private:
    FormantParams currentFormants;
    std::array<float, ChoirSynth::kScopeSize> scopeL {};
    std::array<float, ChoirSynth::kScopeSize> scopeR {};
    int voiceCount = 0;
    juce::String badgeText = "AUTO SATB";
    float whisper = 0.0f;
    bool wasSilent = false;
};

// Mini real-time ADSR Envelope silhouette visualizer
class EnvelopePreview : public juce::Component
{
public:
    void updateAdsr(float a, float d, float s, float r, bool legatoOn);
    void paint(juce::Graphics& g) override;

private:
    float atk = 0.35f;
    float dec = 0.65f;
    float sus = 0.90f;
    float rel = 1.10f;
    bool legato = false;
    bool initialized = false;
};

// Compact top-bar Dynamics + Stereo Level Meter
class DynamicsLevelMeter : public juce::Component
{
public:
    void updateLevels(float dynamicsVal, float peakL, float peakR);
    void paint(juce::Graphics& g) override;

private:
    float dyn = 0.74f;
    float lvlL = 0.0f;
    float lvlR = 0.0f;
};

} // namespace choirx
