#pragma once

#include "PluginProcessor.h"
#include "ui/ChoirControls.h"
#include "ui/ChoirKeyboard.h"
#include "ui/ChoirLookAndFeel.h"
#include "nt/BackgroundCache.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include <memory>

namespace choirx
{

class ChoirXAudioProcessorEditor : public juce::AudioProcessorEditor,
                                   private juce::Timer,
                                   private juce::KeyListener
{
public:
    explicit ChoirXAudioProcessorEditor(ChoirXAudioProcessor& procIn);
    ~ChoirXAudioProcessorEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;
    void parentHierarchyChanged() override;
    void focusLost(FocusChangeType cause) override;

    // Public refresh hook used by both UI Timer and offline 1080p Demo Video renderer
    void refreshVisualState();

private:
    using juce::Component::keyPressed;
    using juce::Component::keyStateChanged;

    void timerCallback() override;
    bool keyPressed(const juce::KeyPress& key, juce::Component* originatingComponent) override;
    bool keyStateChanged(bool isKeyDown, juce::Component* originatingComponent) override;
    void syncPresetCombo();
    void updateTopLevelKeyListener();
    void detachTopLevelKeyListener();

    ChoirXAudioProcessor& proc;
    ChoirLookAndFeel lnf;

    // Top bar
    juce::TextButton prevPresetBtn { "<" };
    juce::TextButton nextPresetBtn { ">" };
    juce::ComboBox presetCombo;
    std::unique_ptr<SegmentedChoice> sectionSelector;
    std::unique_ptr<SegmentedChoice> ensembleSelector;
    DynamicsLevelMeter meter;

    // Left card: Vowel Morph & Dynamics
    std::unique_ptr<VowelMorphPad> vowelPad;
    std::unique_ptr<SegmentedChoice> vowelModSrcSelector;
    std::unique_ptr<ChoirKnob> dynamicsKnob;
    std::unique_ptr<ChoirKnob> vowelModDepthKnob;
    std::unique_ptr<ChoirKnob> vowelModRateKnob;

    // Center card: Vocal Tract & Ensemble
    FormantSpectrumDisplay formantDisplay;
    std::unique_ptr<ChoirKnob> tractKnob;
    std::unique_ptr<ChoirKnob> softnessKnob;
    std::unique_ptr<ChoirKnob> effortKnob;
    std::unique_ptr<ChoirKnob> breathKnob;
    std::unique_ptr<ChoirKnob> whisperKnob;

    std::unique_ptr<ChoirKnob> spreadKnob;
    std::unique_ptr<ChoirKnob> widthKnob;
    std::unique_ptr<ChoirKnob> vibDepthKnob;
    std::unique_ptr<ChoirKnob> vibRateKnob;
    std::unique_ptr<ChoirKnob> vibDelayKnob;

    // Right top card: Envelope & Legato
    juce::TextButton legatoBtn { "LEGATO" };
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> legatoAttachment;
    EnvelopePreview envPreview;
    std::unique_ptr<ChoirKnob> attackKnob;
    std::unique_ptr<ChoirKnob> decayKnob;
    std::unique_ptr<ChoirKnob> sustainKnob;
    std::unique_ptr<ChoirKnob> releaseKnob;
    std::unique_ptr<ChoirKnob> glideKnob;

    // Right bottom card: Scoring Stage & Cathedral Space
    std::unique_ptr<SegmentedChoice> spaceModeSelector;
    std::unique_ptr<ChoirKnob> reverbSizeKnob;
    std::unique_ptr<ChoirKnob> reverbDampKnob;
    std::unique_ptr<ChoirKnob> shimmerKnob;
    std::unique_ptr<ChoirKnob> reverbMixKnob;
    std::unique_ptr<ChoirKnob> masterVolKnob;

    // Bottom 5-octave SATB keyboard
    std::unique_ptr<ChoirKeyboard> keyboard;

    bool isStandaloneMode = false;
    juce::Component::SafePointer<juce::Component> topLevelKeyTarget;
    nt::BackgroundCache bgCache_;
    nt::NoteMask lastKeyMask_;
    juce::String lastActiveVowel_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(ChoirXAudioProcessorEditor)
};

} // namespace choirx
