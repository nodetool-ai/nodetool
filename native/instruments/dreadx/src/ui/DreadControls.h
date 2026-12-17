#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include "DreadLookAndFeel.h"
#include "../synth/DreadEngine.h"

#include <array>
#include <functional>

namespace dreadx::ui {

// Labeled rotary dial with clean top title and bottom formatted value readout
class DreadKnob : public juce::Component {
public:
    using ValueFormatter = std::function<juce::String(double)>;

    DreadKnob(const juce::String& labelText,
              juce::AudioProcessorValueTreeState& apvts,
              const juce::String& paramId,
              ValueFormatter formatter = nullptr);

    void paint(juce::Graphics& g) override;
    void resized() override;
    void syncFromParam();

private:
    juce::String title;
    juce::AudioProcessorValueTreeState& apvtsRef;
    juce::String paramIdStr;
    ValueFormatter valueFormatter;
    juce::Slider slider;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DreadKnob)
};

// Vertical sculpted channel fader for Layer Mixers (METAL/BOW, DRONE/SUB, TEXTURE)
class DreadLayerFader : public juce::Component {
public:
    DreadLayerFader(const juce::String& labelText,
                    juce::AudioProcessorValueTreeState& apvts,
                    const juce::String& paramId);

    void paint(juce::Graphics& g) override;
    void resized() override;
    void syncFromParam();

private:
    juce::String title;
    juce::AudioProcessorValueTreeState& apvtsRef;
    juce::String paramIdStr;
    juce::Slider slider;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DreadLayerFader)
};

// Giant Centerpiece Sculptural DREAD Tension Dial & Live Chaotic Lissajous/Spectral Orb
class DreadChaosOrb : public juce::Component {
public:
    DreadChaosOrb(juce::AudioProcessorValueTreeState& apvts,
                  const juce::String& dreadParamId,
                  const dreadx::DreadEngine& engineRef);

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;
    void mouseDoubleClick(const juce::MouseEvent& e) override;
    void mouseWheelMove(const juce::MouseEvent& e, const juce::MouseWheelDetails& wheel) override;

    void advanceVisual(float dtSeconds, bool forceRepaint = false);

private:
    float getParamNormalized() const noexcept;
    void setParamNormalized(float v);

    juce::AudioProcessorValueTreeState& apvts;
    juce::String paramId;
    const dreadx::DreadEngine& engine;

    std::array<float, dreadx::DreadEngine::kScopeSize> scopeL{};
    std::array<float, dreadx::DreadEngine::kScopeSize> scopeR{};
    float visualPhase = 0.0f;
    float dragStartVal = 0.35f;
    float dragStartY = 0.0f;
    bool dragging = false;
    float lastRenderedDread = -1.0f;
    bool wasSilent = false;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DreadChaosOrb)
};

// Tactile illuminated HOLD latch or ABYSS FREEZE button
class DreadIlluminatedToggle : public juce::Component {
public:
    DreadIlluminatedToggle(const juce::String& labelText,
                           const juce::String& subText,
                           juce::AudioProcessorValueTreeState& apvts,
                           const juce::String& paramId,
                           bool compactHorizontal);

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;

private:
    bool isOn() const noexcept;

    juce::String mainLabel;
    juce::String subLabel;
    juce::AudioProcessorValueTreeState& apvts;
    juce::String paramId;
    bool horizontal = false;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DreadIlluminatedToggle)
};

// Compact horizontal stereo output level meter for the top bar
class DreadOutputMeter : public juce::Component {
public:
    explicit DreadOutputMeter(const dreadx::DreadEngine& engineRef);

    void paint(juce::Graphics& g) override;
    void refresh();

private:
    const dreadx::DreadEngine& engine;
    float levelL = 0.0f;
    float levelR = 0.0f;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DreadOutputMeter)
};

} // namespace dreadx::ui
