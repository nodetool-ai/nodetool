#pragma once

#include <juce_audio_utils/juce_audio_utils.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include "PluginProcessor.h"
#include "UI/RhodesLookAndFeel.h"
#include "UI/ScopeVisualizer.h"
#include "nt/BackgroundCache.h"

#include <memory>
#include <vector>

// MidiKeyboardComponent that also lights keys held by host MIDI, with a vivid solid highlight.
class RhodexKeyboardComponent : public juce::MidiKeyboardComponent {
public:
    RhodexKeyboardComponent(juce::MidiKeyboardState& s, const std::array<std::atomic<bool>, 128>& host)
        : juce::MidiKeyboardComponent(s, juce::MidiKeyboardComponent::horizontalKeyboard), hostNotes(host) {}

    void drawWhiteNote(int note, juce::Graphics& g, juce::Rectangle<float> area, bool isDown, bool isOver,
                       juce::Colour lineColour, juce::Colour textColour) override {
        isDown = isDown || isHostDown(note);
        juce::MidiKeyboardComponent::drawWhiteNote(note, g, area, false, isOver && ! isDown, lineColour, textColour);
        if (isDown) drawPressed(g, area);
    }

    void drawBlackNote(int note, juce::Graphics& g, juce::Rectangle<float> area, bool isDown, bool isOver,
                       juce::Colour fill) override {
        isDown = isDown || isHostDown(note);
        juce::MidiKeyboardComponent::drawBlackNote(note, g, area, false, isOver && ! isDown, fill);
        if (isDown) drawPressed(g, area);
    }

private:
    bool isHostDown(int note) const noexcept {
        return note >= 0 && note < 128 && hostNotes[static_cast<size_t>(note)].load(std::memory_order_relaxed);
    }

    static void drawPressed(juce::Graphics& g, juce::Rectangle<float> area) {
        const auto r = area.reduced(0.5f);
        g.setColour(juce::Colour(0xFFFF9800)); // fully saturated amber accent
        g.fillRect(r);
        g.setColour(juce::Colours::white);
        g.drawRect(r.reduced(0.5f), 2.0f);
    }

    const std::array<std::atomic<bool>, 128>& hostNotes;
};

class RhodexAudioProcessorEditor : public juce::AudioProcessorEditor,
                                   private juce::Timer {
public:
    explicit RhodexAudioProcessorEditor(RhodexAudioProcessor&);
    ~RhodexAudioProcessorEditor() override;

    void paint(juce::Graphics&) override;
    void resized() override;
    void updateVisualsNow();

private:
    void timerCallback() override;

    struct LabeledKnob {
        juce::Slider slider;
        juce::Label label;
        std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;

        void init(juce::Component& parent,
                  juce::AudioProcessorValueTreeState& apvts,
                  const juce::String& paramId,
                  const juce::String& caption);
        void layout(juce::Rectangle<int> area);
    };

    void syncPresetCombo();

    RhodexAudioProcessor& processorRef;
    rhodex::ui::RhodesLookAndFeel lookAndFeel;

    // Header bar controls
    juce::ComboBox presetBox;
    juce::TextButton prevPresetBtn{ "<" };
    juce::TextButton nextPresetBtn{ ">" };
    juce::ComboBox modelBox;
    juce::ComboBox cabBox;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> modelAtt;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> cabAtt;
    LabeledKnob masterVolKnob;
    rhodex::ui::StereoLedMeter outputMeter;

    // Harp & Tine Physics section (10 knobs)
    LabeledKnob voicingKnob, barkKnob, bellKnob, hammerKnob, decayKnob;
    LabeledKnob releaseKnob, mechKnob, ageKnob, stereoKnob, velCurveKnob;

    // Preamp & Tube section (4 knobs)
    LabeledKnob bassKnob, midKnob, trebleKnob, tubeDriveKnob;

    // Live Oscilloscope & Suitcase Lamps
    rhodex::ui::ScopeVisualizer scopeVisualizer;

    // Vintage Effects Rack
    juce::ToggleButton tremoloOnBtn{ "SUITCASE VIBRATO" };
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> tremoloOnAtt;
    LabeledKnob tremRateKnob, tremDepthKnob, tremStereoKnob;

    juce::ToggleButton phaserOnBtn{ "OPTICAL PHASER" };
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> phaserOnAtt;
    LabeledKnob phaserRateKnob, phaserDepthKnob, phaserFbKnob, phaserMixKnob;

    juce::ToggleButton chorusOnBtn{ "BBD CHORUS" };
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> chorusOnAtt;
    LabeledKnob chorusRateKnob, chorusDepthKnob, chorusMixKnob;

    juce::ToggleButton reverbOnBtn{ "VINTAGE REVERB" };
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> reverbOnAtt;
    LabeledKnob reverbMixKnob, reverbSizeKnob, reverbDampKnob;

    // Interactive playable keyboard
    RhodexKeyboardComponent keyboardComponent;

    // Layout section rectangles for clean vintage framing in paint()
    juce::Rectangle<int> headerRect;
    juce::Rectangle<int> harpRect;
    juce::Rectangle<int> preampRect;
    juce::Rectangle<int> tremRect, phaserRect, chorusRect, reverbRect;
    juce::Rectangle<int> keyboardRect;
    nt::BackgroundCache bgCache_;
    nt::NoteMask lastKeyMask_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(RhodexAudioProcessorEditor)
};
