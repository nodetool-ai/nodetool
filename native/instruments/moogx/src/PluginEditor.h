#pragma once

#include "PluginProcessor.h"
#include "ui/MoogControls.h"
#include "ui/MoogKeyboard.h"
#include "ui/MoogLookAndFeel.h"
#include "nt/BackgroundCache.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <memory>

namespace moogx {

class MoogXAudioProcessorEditor : public juce::AudioProcessorEditor,
                                  private juce::Timer
{
public:
    explicit MoogXAudioProcessorEditor(MoogXAudioProcessor& processor);
    ~MoogXAudioProcessorEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;

    // Public refresh helper for offscreen screenshot capture
    void refreshVisualState();

private:
    void timerCallback() override;
    void setupAttachments();
    void syncControlsFromApvts();
    void updatePresetCombo();

    MoogXAudioProcessor& processor_;
    ui::MoogLookAndFeel lookAndFeel_;

    // Top Studio Utility Bar controls
    juce::TextButton presetPrevBtn_ { "<" };
    juce::TextButton presetNextBtn_ { ">" };
    juce::ComboBox presetBox_;
    juce::ComboBox voiceModeBox_;
    juce::ComboBox priorityBox_;
    juce::ComboBox retriggerBox_;

    juce::Slider delayMixSlider_;
    juce::Slider delayTimeSlider_;
    juce::Slider delayFbSlider_;
    juce::Slider reverbMixSlider_;

    // Section 1: CONTROLLERS
    ui::MoogKnob tuneKnob_      { "TUNE",     ui::DialStyle::BipolarTune };
    ui::MoogKnob glideKnob_     { "GLIDE",    ui::DialStyle::Standard0To10 };
    ui::MoogKnob modMixKnob_    { "MOD MIX",  ui::DialStyle::ModMix };
    ui::MoogKnob lfoRateKnob_   { "LFO RATE", ui::DialStyle::Standard0To10 };
    ui::MoogRockerSwitch oscModSwitch_    { "OSC MOD",    ui::RockerColor::Blue };
    ui::MoogRockerSwitch filterModSwitch_ { "FILT MOD",   ui::RockerColor::Blue };
    ui::MoogRockerSwitch osc3CtrlSwitch_  { "OSC 3 CTRL", ui::RockerColor::Red };
    ui::MoogRockerSwitch modAltSwitch_    { "MOD SRC",    ui::RockerColor::White, "NOISE", "LFO" };

    // Section 2: OSCILLATOR BANK
    ui::MoogKnob osc1RangeKnob_ { "RANGE",     ui::DialStyle::RangeSwitch };
    ui::MoogKnob driftKnob_     { "DRIFT",     ui::DialStyle::Standard0To10 };
    ui::MoogKnob osc1WaveKnob_  { "WAVEFORM",  ui::DialStyle::WaveformSwitch12 };

    ui::MoogKnob osc2RangeKnob_ { "RANGE",     ui::DialStyle::RangeSwitch };
    ui::MoogKnob osc2FreqKnob_  { "FREQUENCY", ui::DialStyle::BipolarMinus7 };
    ui::MoogKnob osc2WaveKnob_  { "WAVEFORM",  ui::DialStyle::WaveformSwitch12 };

    ui::MoogKnob osc3RangeKnob_ { "RANGE",     ui::DialStyle::RangeSwitch };
    ui::MoogKnob osc3FreqKnob_  { "FREQUENCY", ui::DialStyle::BipolarMinus7 };
    ui::MoogKnob osc3WaveKnob_  { "WAVEFORM",  ui::DialStyle::WaveformSwitch3 };

    // Section 3: CP3 MIXER
    ui::MoogKnob osc1VolKnob_     { "OSC 1",    ui::DialStyle::Standard0To10 };
    ui::MoogKnob osc2VolKnob_     { "OSC 2",    ui::DialStyle::Standard0To10 };
    ui::MoogKnob osc3VolKnob_     { "OSC 3",    ui::DialStyle::Standard0To10 };
    ui::MoogKnob overloadVolKnob_ { "OVERLOAD", ui::DialStyle::Standard0To10 };
    ui::MoogKnob noiseVolKnob_    { "NOISE",    ui::DialStyle::Standard0To10 };

    ui::MoogRockerSwitch osc1OnSwitch_     { "1",    ui::RockerColor::Blue };
    ui::MoogRockerSwitch osc2OnSwitch_     { "2",    ui::RockerColor::Blue };
    ui::MoogRockerSwitch osc3OnSwitch_     { "3",    ui::RockerColor::Blue };
    ui::MoogRockerSwitch overloadOnSwitch_ { "OVLD", ui::RockerColor::Red };
    ui::MoogRockerSwitch noiseOnSwitch_    { "NOISE",ui::RockerColor::Blue };
    ui::MoogRockerSwitch noisePinkSwitch_  { "COLOR",ui::RockerColor::White, "PINK", "WHT" };
    ui::OverloadLed overloadLed_           { "OVERLOAD" };

    // Section 4: MODIFIERS (Filter + Loudness Contour)
    ui::MoogKnob cutoffKnob_      { "CUTOFF",   ui::DialStyle::Standard0To10 };
    ui::MoogKnob emphasisKnob_    { "EMPHASIS", ui::DialStyle::Standard0To10 };
    ui::MoogKnob contourAmtKnob_  { "CONTOUR",  ui::DialStyle::Standard0To10 };
    ui::MoogRockerSwitch kbd1Switch_     { "KBD 1/3", ui::RockerColor::White };
    ui::MoogRockerSwitch kbd2Switch_     { "KBD 2/3", ui::RockerColor::White };
    ui::MoogRockerSwitch bassCompSwitch_ { "COMP",    ui::RockerColor::White };

    ui::MoogKnob fAtkKnob_        { "ATTACK",  ui::DialStyle::Standard0To10 };
    ui::MoogKnob fDecKnob_        { "DECAY",   ui::DialStyle::Standard0To10 };
    ui::MoogKnob fSusKnob_        { "SUSTAIN", ui::DialStyle::Standard0To10 };

    ui::MoogKnob aAtkKnob_        { "ATTACK",  ui::DialStyle::Standard0To10 };
    ui::MoogKnob aDecKnob_        { "DECAY",   ui::DialStyle::Standard0To10 };
    ui::MoogKnob aSusKnob_        { "SUSTAIN", ui::DialStyle::Standard0To10 };

    // Section 5: OUTPUT
    ui::MoogScope scope_;
    ui::MoogKnob mainVolKnob_     { "MAIN VOL", ui::DialStyle::Standard0To10 };
    ui::MoogRockerSwitch a440Switch_ { "A-440", ui::RockerColor::Red, "440Hz", "OFF" };

    // Lower Performance Deck (Left-hand controllers + 44-key keyboard)
    ui::MoogRockerSwitch glideOnSwitch_ { "GLIDE", ui::RockerColor::Blue };
    ui::MoogRockerSwitch decayOnSwitch_ { "DECAY", ui::RockerColor::Blue };
    ui::MoogWheel pitchWheel_ { "PITCH", true };
    ui::MoogWheel modWheel_   { "MOD",   false };
    ui::MoogKeyboard keyboard_;

    // APVTS attachments
    using SliderAtt = juce::AudioProcessorValueTreeState::SliderAttachment;
    using ButtonAtt = juce::AudioProcessorValueTreeState::ButtonAttachment;
    using ComboAtt  = juce::AudioProcessorValueTreeState::ComboBoxAttachment;

    std::vector<std::unique_ptr<SliderAtt>> sliderAtts_;
    std::vector<std::unique_ptr<ButtonAtt>> buttonAtts_;
    std::vector<std::unique_ptr<ComboAtt>>  comboAtts_;

    struct SliderSync { const char* id; juce::Slider* control; };
    struct ButtonSync { const char* id; juce::Button* control; };
    struct ComboSync  { const char* id; juce::ComboBox* control; };
    std::vector<SliderSync> sliderSyncs_;
    std::vector<ButtonSync> buttonSyncs_;
    std::vector<ComboSync>  comboSyncs_;
    nt::BackgroundCache bgCache_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MoogXAudioProcessorEditor)
};

} // namespace moogx
