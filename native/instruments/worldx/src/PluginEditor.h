#pragma once

#include "PluginProcessor.h"
#include "ui/WorldControls.h"
#include "ui/WorldKeyboard.h"
#include "ui/WorldLookAndFeel.h"
#include "nt/BackgroundCache.h"

#include <juce_audio_processors/juce_audio_processors.h>

namespace worldx
{

class WorldXAudioProcessorEditor : public juce::AudioProcessorEditor,
                                   private juce::Timer
{
public:
    explicit WorldXAudioProcessorEditor(WorldXAudioProcessor& p);
    ~WorldXAudioProcessorEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;
    void mouseDown(const juce::MouseEvent& e) override;
    void visibilityChanged() override;
    void parentHierarchyChanged() override;
    void focusLost(FocusChangeType cause) override;
    void refreshVisualState();

private:
    void timerCallback() override;
    void updateInstrumentSpecificLabels(InstrumentType inst);
    void requestStandaloneKeyboardFocus();

    WorldXAudioProcessor& processor;
    ui::WorldLookAndFeel lnf;

    // Header Controls
    juce::TextButton prevPresetBtn{"<"};
    juce::ComboBox presetBox;
    juce::TextButton nextPresetBtn{">"};

    juce::ComboBox scaleBox;
    juce::ComboBox rootBox;
    juce::ComboBox spaceBox;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> scaleAttach;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> rootAttach;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> spaceAttach;

    std::unique_ptr<ui::WorldKnob> masterKnob;
    ui::MasterMeter masterMeter;

    // 6-Instrument Selector Tabs
    ui::InstrumentTabBar instrumentTabs;

    // Left Column: Acoustic Excitation & Body + Articulation
    std::unique_ptr<ui::WorldKnob> expressionKnob;
    std::unique_ptr<ui::WorldKnob> exciterKnob;
    std::unique_ptr<ui::WorldKnob> bodyResKnob;
    std::unique_ptr<ui::WorldKnob> jawariKnob;

    std::unique_ptr<ui::WorldKnob> vibratoDepthKnob;
    std::unique_ptr<ui::WorldKnob> vibratoRateKnob;
    std::unique_ptr<ui::WorldKnob> glideKnob;
    juce::TextButton legatoBtn{"MONO LEGATO"};
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> legatoAttach;

    // Centerpiece: Acoustic Body & Excitation Visualizer
    ui::AcousticVisualizer visualizer;

    // Right Column: Sympathetic / Drone + Temple Space & Echo
    std::unique_ptr<ui::WorldKnob> sympatheticKnob;
    std::unique_ptr<ui::WorldKnob> droneKnob;

    std::unique_ptr<ui::WorldKnob> reverbMixKnob;
    std::unique_ptr<ui::WorldKnob> reverbDecayKnob;
    std::unique_ptr<ui::WorldKnob> echoMixKnob;
    std::unique_ptr<ui::WorldKnob> echoTimeKnob;
    std::unique_ptr<ui::WorldKnob> echoFeedbackKnob;

    // Bottom Playable 5-Octave World Keyboard
    ui::WorldKeyboard keyboard;

    // Cached card rects for painting sculpted panels
    juce::Rectangle<int> leftTopCard, leftBottomCard, rightTopCard, rightBottomCard;

    InstrumentType lastUiInstrument = InstrumentType::Count;
    nt::BackgroundCache bgCache_;
    uint64_t lastBgStateKey_ = ~uint64_t{0};

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(WorldXAudioProcessorEditor)
};

} // namespace worldx
