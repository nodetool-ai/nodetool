#pragma once

#include "PluginProcessor.h"
#include "ui/GuitarLookAndFeel.h"
#include "ui/GuitarControls.h"
#include "ui/FretboardView.h"
#include "ui/GuitarKeyboard.h"
#include "nt/BackgroundCache.h"

#include <juce_audio_processors/juce_audio_processors.h>

namespace guitarx
{

class GuitarXAudioProcessorEditor : public juce::AudioProcessorEditor, private juce::Timer
{
public:
    explicit GuitarXAudioProcessorEditor(GuitarXAudioProcessor& processor);
    ~GuitarXAudioProcessorEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;
    void refreshVisualState();

private:
    void timerCallback() override;
    void loadSelectedPreset(int idx);

    GuitarXAudioProcessor& processor;
    GuitarLookAndFeel lnf;

    // Top studio bar controls
    juce::TextButton prevPresetBtn { "<" };
    juce::TextButton nextPresetBtn { ">" };
    juce::ComboBox presetCombo;
    juce::ComboBox bodyCombo;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> bodyAttachment;

    SegmentedChoice pickupSwitch { { "N", "NM", "M", "BM", "B" }, Palette::sunburstAmber };
    SegmentedChoice playModeSwitch { { "PICK", "FINGER", "SWELL", "MUTE" }, Palette::brushedGold };
    ScopeAndMeter scopeAndMeter;

    // Upper centerpiece: Live Animated 6-String Rosewood Fretboard
    FretboardView fretboardView;

    // Guitar & Articulation knobs
    StudioKnob strumKnob;
    StudioKnob swellKnob;
    StudioKnob toneKnob;
    StudioKnob palmMuteKnob;

    // Amp Head controls
    SegmentedChoice ampModelSwitch { { "TWIN CLEAN", "AC CHIME", "PLEXI CRUNCH", "HI-GAIN LEAD" }, Palette::sunburstAmber };
    SegmentedChoice cabModelSwitch { { "2x12 OPEN", "1x12 TWEED", "4x12 CLOSED", "DIRECT DI" }, Palette::brushedGold };
    StudioKnob ampGainKnob;
    StudioKnob ampBassKnob;
    StudioKnob ampMidKnob;
    StudioKnob ampTrebleKnob;
    StudioKnob ampPresenceKnob;
    StudioKnob feedbackKnob;
    StudioKnob masterKnob;

    // Pedalboard controls (4 Boutique Stompboxes)
    StompHeader tremHeader { "TREMOLO", Palette::pedalTremAccent };
    StudioKnob tremRateKnob;
    StudioKnob tremDepthKnob;

    StompHeader chorusHeader { "CHORUS", Palette::pedalChorusAccent };
    StudioKnob chorusRateKnob;
    StudioKnob chorusDepthKnob;

    StompHeader delayHeader { "TAPE DELAY", Palette::pedalDelayAccent };
    StudioKnob delayTimeKnob;
    StudioKnob delayFbKnob;
    StudioKnob delayMixKnob;

    StompHeader reverbHeader { "REVERB", Palette::pedalReverbAccent };
    SegmentedChoice reverbModeSwitch { { "SPRING", "SHIMMER" }, Palette::pedalReverbAccent };
    StudioKnob reverbDecayKnob;
    StudioKnob reverbMixKnob;

    // Bottom Playable Audition Keyboard (E2 - E6)
    GuitarKeyboard keyboard;

    // Layout rects cached for clean background panel painting
    juce::Rectangle<int> guitarSectionBounds;
    juce::Rectangle<int> ampSectionBounds;
    juce::Rectangle<int> tremPedalBounds;
    juce::Rectangle<int> chorusPedalBounds;
    juce::Rectangle<int> delayPedalBounds;
    juce::Rectangle<int> reverbPedalBounds;
    nt::BackgroundCache bgCache_;
    nt::NoteMask lastKeyMask_;
    uint64_t lastStompMask_ = ~uint64_t{0};

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(GuitarXAudioProcessorEditor)
};

} // namespace guitarx
