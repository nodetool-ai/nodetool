#pragma once

#include <JuceHeader.h>
#include "PluginProcessor.h"
#include "ui/HammondLookAndFeel.h"
#include "ui/DrawbarComponent.h"
#include "ui/RockerSwitch.h"
#include "ui/LeslieVisualizer.h"
#include "nt/BackgroundCache.h"
#include <memory>
#include <array>

class HammondXEditor : public juce::AudioProcessorEditor,
                       private juce::Timer {
public:
    explicit HammondXEditor(HammondXProcessor& processor);
    ~HammondXEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;
    void syncFromProcessor();

private:
    void timerCallback() override;

    struct LabeledKnob {
        juce::Slider slider;
        juce::Label label;
        std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;
    };

    void initKnob(LabeledKnob& knob, const juce::String& paramId, const juce::String& name);

    HammondXProcessor& processor_;
    hammondx::HammondLookAndFeel lookAndFeel_;

    // Header preset selector
    juce::ComboBox presetBox_;

    // Drawbar deck: 9 Upper | 2 Pedals | 9 Lower (authentic B-3 console strip!)
    std::array<std::unique_ptr<hammondx::DrawbarComponent>, 9> upperDrawbars_;
    std::array<std::unique_ptr<hammondx::DrawbarComponent>, 2> pedalDrawbars_;
    std::array<std::unique_ptr<hammondx::DrawbarComponent>, 9> lowerDrawbars_;

    // Live spinning Leslie 122 visualizer & half-moon switch
    std::unique_ptr<hammondx::LeslieVisualizer> leslieVis_;

    // Authentic tilting Bakelite rocker switches
    hammondx::RockerSwitch percOnBtn_{ "PERCUSSION", "OFF", "ON" };
    hammondx::RockerSwitch percSoftBtn_{ "VOLUME", "NORMAL", "SOFT" };
    hammondx::RockerSwitch percFastBtn_{ "DECAY", "SLOW", "FAST" };
    hammondx::RockerSwitch percThirdBtn_{ "HARMONIC", "2ND", "3RD" };

    hammondx::RockerSwitch vibUpperBtn_{ "VIB UPPER", "OFF", "ON" };
    hammondx::RockerSwitch vibLowerBtn_{ "VIB LOWER", "OFF", "ON" };
    hammondx::RockerSwitch foldbackBtn_{ "16' FOLDBK", "FULL", "B-3" };
    hammondx::RockerSwitch splitBtn_{ "SPLIT B3", "OFF", "ON" };
    hammondx::RockerSwitch leslieBypassBtn_{ "LESLIE CAB", "ACTIVE", "BYPASS" };

    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> percOnAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> percSoftAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> percFastAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> percThirdAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> vibUpperAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> vibLowerAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> foldbackAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> splitAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> leslieBypassAtt_;

    // Vibrato/Chorus 6-way selector
    juce::ComboBox vibratoModeBox_;
    juce::Label vibratoModeLabel_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> vibratoModeAtt_;

    // Vintage Bakelite Rotary Knobs
    LabeledKnob keyClickKnob_;
    LabeledKnob leakageKnob_;
    LabeledKnob genAgeKnob_;

    LabeledKnob swellKnob_;
    LabeledKnob driveKnob_;
    LabeledKnob bodyWarmthKnob_;

    LabeledKnob hornBalKnob_;
    LabeledKnob micDistKnob_;
    LabeledKnob stereoWidthKnob_;
    LabeledKnob cabResKnob_;

    LabeledKnob reverbMixKnob_;
    LabeledKnob reverbDecayKnob_;
    LabeledKnob masterKnob_;

    // Interactive playable B-3 waterfall keyboard
    LitMidiKeyboard keyboard_;

    // Stereo meter state
    float uiMeterL_ = 0.0f;
    float uiMeterR_ = 0.0f;
    nt::BackgroundCache bgCache_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(HammondXEditor)
};
