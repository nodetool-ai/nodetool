#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include "../PluginProcessor.h"
#include "DrumXLookAndFeel.h"
#include "OscilloscopeComponent.h"
#include "SequencerComponent.h"
#include "nt/BackgroundCache.h"

#include <array>
#include <memory>

class DrumXAudioProcessorEditor final : public juce::AudioProcessorEditor,
                                        private juce::Timer {
public:
    explicit DrumXAudioProcessorEditor(DrumXAudioProcessor&);
    ~DrumXAudioProcessorEditor() override;

    void paint(juce::Graphics&) override;
    void resized() override;
    bool keyPressed(const juce::KeyPress& key) override;

    // Helpers for offline demo video rendering
    void syncVisualsForFrame();
    void selectVoiceFromDemo(int voiceIdx);
    void selectKitAndPatternFromDemo(int kitIdx, int patIdx);
    void setPlayingFromDemo(bool playing);

private:
    class DrumPadComponent final : public juce::Component {
    public:
        DrumPadComponent(int voiceIdx, DrumXAudioProcessor& proc);
        void paint(juce::Graphics& g) override;
        void resized() override;
        void mouseDown(const juce::MouseEvent& e) override;

        void setSelected(bool sel) { if (selected != sel) { selected = sel; repaint(); } }
        void setFlash(float f) { if (std::fabs(flash - f) > 0.01f) { flash = f; repaint(); } }

        std::function<void(int)> onSelect;

        juce::TextButton muteBtn{ "M" };
        juce::TextButton soloBtn{ "S" };

    private:
        int voiceIndex;
        DrumXAudioProcessor& processor;
        bool selected = false;
        float flash = 0.0f;
        std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> muteAtt, soloAtt;
    };

    void timerCallback() override;
    void selectVoice(int voiceIdx);
    void rebindVoiceInspector();

    DrumXAudioProcessor& processor;
    drumx::ui::DrumXLookAndFeel lnf;

    // Header Controls
    juce::ComboBox kitSelector;
    juce::ComboBox patternSelector;
    juce::TextButton playButton{ "PLAY" };
    juce::TextButton randomButton{ "GEN" };
    juce::TextButton clearButton{ "CLR" };

    drumx::ui::RotaryKnob bpmKnob{ "BPM", drumx::ui::Palette::accentAmber };
    drumx::ui::RotaryKnob swingKnob{ "SWING", drumx::ui::Palette::accentCyan };
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> bpmAtt, swingAtt;

    drumx::ui::OscilloscopeComponent scope;

    // 8 Tactile Drum Pads
    std::array<std::unique_ptr<DrumPadComponent>, drumx::NumVoices> pads;
    int selectedVoice = 0;

    // Selected Voice Physical Modeling Inspector (6 physical knobs + 4 channel strip knobs)
    std::array<std::unique_ptr<drumx::ui::RotaryKnob>, 10> voiceKnobs;
    std::array<std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment>, 10> voiceAttachments;

    // Room & Master Fatness Bus Knobs
    std::array<std::unique_ptr<drumx::ui::RotaryKnob>, 3> roomKnobs;
    std::array<std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment>, 3> roomAttachments;

    std::array<std::unique_ptr<drumx::ui::RotaryKnob>, 6> masterKnobs;
    std::array<std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment>, 6> masterAttachments;

    // Bottom 16-Step Groove Sequencer
    drumx::ui::SequencerComponent sequencer;

    // Layout rects cached for panel frames
    juce::Rectangle<int> voicePanelRect, roomPanelRect, masterPanelRect;
    nt::BackgroundCache bgCache_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DrumXAudioProcessorEditor)
};
