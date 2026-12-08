#pragma once

#include "PluginProcessor.h"
#include "ui/DispersionVisualizer.h"
#include "ui/StringVisualizer.h"
#include "nt/BackgroundCache.h"
#include <juce_audio_utils/juce_audio_utils.h>

// On-screen keyboard with a vivid, fully opaque pressed-key highlight.
class PhysixHighlightKeyboard : public juce::MidiKeyboardComponent
{
public:
    using juce::MidiKeyboardComponent::MidiKeyboardComponent;

protected:
    static juce::Colour pressedFill()    { return juce::Colour(0xfff59e0b); }
    static juce::Colour pressedOutline() { return juce::Colour(0xfffff3b0); }

    void drawWhiteNote(int note, juce::Graphics& g, juce::Rectangle<float> area,
                       bool isDown, bool isOver, juce::Colour lineColour, juce::Colour textColour) override
    {
        juce::MidiKeyboardComponent::drawWhiteNote(note, g, area, false, isOver, lineColour, textColour);
        if (isDown)
        {
            const auto r = area.reduced(1.0f, 0.0f);
            g.setColour(pressedFill());
            g.fillRect(r);
            g.setColour(pressedOutline());
            g.drawRect(r.reduced(0.5f), 2.0f);
        }
    }

    void drawBlackNote(int note, juce::Graphics& g, juce::Rectangle<float> area,
                       bool isDown, bool isOver, juce::Colour noteFillColour) override
    {
        juce::MidiKeyboardComponent::drawBlackNote(note, g, area, false, isOver, noteFillColour);
        if (isDown)
        {
            g.setColour(pressedFill());
            g.fillRect(area);
            g.setColour(pressedOutline());
            g.drawRect(area.reduced(0.5f), 2.0f);
        }
    }
};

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
    PhysixHighlightKeyboard keyboard_;
    nt::NoteMask lastKeyMask_;
    bool lastPlaying_ = false;
    bool lastMidiSustain_ = false;
    bool stateInit_ = false;
    juce::String lastIrName_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(PhysixPianoAudioProcessorEditor)
};
