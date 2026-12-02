#pragma once

#include "PluginProcessor.h"
#include "ui/DispersionVisualizer.h"
#include "ui/StringVisualizer.h"
#include <juce_audio_utils/juce_audio_utils.h>

class PhysixPianoAudioProcessorEditor final : public juce::AudioProcessorEditor,
                                              private juce::Timer
{
public:
    explicit PhysixPianoAudioProcessorEditor(PhysixPianoAudioProcessor&);
    ~PhysixPianoAudioProcessorEditor() override = default;

    void paint(juce::Graphics&) override;
    void resized() override;

private:
    void timerCallback() override;

    struct KnobControl
    {
        juce::Slider slider;
        juce::Label  label;
        std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;
    };

    void initKnob(KnobControl& k, const juce::String& paramId, const juce::String& title, const juce::String& suffix = {});

    PhysixPianoAudioProcessor& processor_;

    // Top controls
    juce::ComboBox presetBox_;
    juce::ComboBox paradigmBox_;
    juce::ComboBox interpBox_;
    juce::ToggleButton oversampleBtn_{ "FDTD 2x Oversample" };
    juce::ToggleButton sustainBtn_{ "Sustain (CC64)" };
    juce::ToggleButton irEnableBtn_{ "2D IR Conv" };
    juce::TextButton   loadIrBtn_{ "Load IR..." };

    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> paradigmAttach_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> interpAttach_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment>   oversampleAttach_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment>   sustainAttach_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment>   irEnableAttach_;
    std::unique_ptr<juce::FileChooser>                                      irFileChooser_;

    // Telemetry readout label
    juce::Label telemetryLabel_;

    // Visualizers
    physix::DispersionVisualizer dispersionVis_;
    physix::StringVisualizer     stringVis_;

    // Parameter knobs
    // Group 1: Hammer
    KnobControl kHammerStiffness_;
    KnobControl kHammerNonlin_;
    KnobControl kHammerHyst_;
    KnobControl kStrikePos_;

    // Group 2: String
    KnobControl kInharmonicity_;
    KnobControl kAirDamping_;
    KnobControl kViscoLoss_;
    KnobControl kUnisonDetune_;

    // Group 3: Soundboard & Master
    KnobControl kBoardMix_;
    KnobControl kBoardDecay_;
    KnobControl kSympathetic_;
    KnobControl kMasterGain_;

    // MIDI Player Transport Bar
    juce::TextButton   loadMidiBtn_{ "Load MIDI..." };
    juce::ComboBox     demoBox_;
    juce::TextButton   playPauseBtn_{ "Play" };
    juce::TextButton   stopMidiBtn_{ "Stop" };
    juce::ToggleButton loopMidiBtn_{ "Loop" };
    juce::Slider       seekSlider_;
    juce::Label        timeLabel_;
    juce::Slider       speedSlider_;
    juce::Label        speedLabel_;
    std::unique_ptr<juce::FileChooser> fileChooser_;
    bool               isSeeking_ = false;

    // On-screen MIDI keyboard
    juce::MidiKeyboardComponent keyboard_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(PhysixPianoAudioProcessorEditor)
};
