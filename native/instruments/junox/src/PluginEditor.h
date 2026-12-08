#pragma once

#include "PluginProcessor.h"
#include "ui/JunoControls.h"
#include "ui/JunoKeyboard.h"
#include "ui/JunoLookAndFeel.h"
#include "nt/BackgroundCache.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <array>
#include <memory>
#include <vector>

namespace junox
{

class JunoXAudioProcessorEditor final : public juce::AudioProcessorEditor,
                                        private juce::Timer
{
public:
    explicit JunoXAudioProcessorEditor(JunoXAudioProcessor& processor);
    ~JunoXAudioProcessorEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;
    void refreshVisualState();
    void setBenderVisual(float bendX, float modY) { benderLever.setVisualPosition(bendX, modY); }

private:
    void timerCallback() override;
    void updateLiveVisuals();
    void syncRadioButtonGroups();
    void loadPresetIndex(int index);

    void drawWoodCheek(juce::Graphics& g, juce::Rectangle<float> area, bool isLeft) const;
    void drawSectionPanel(juce::Graphics& g,
                          juce::Rectangle<int> bounds,
                          const juce::String& title,
                          juce::Colour headerLeft,
                          juce::Colour headerRight) const;

    using SliderAttachment = juce::AudioProcessorValueTreeState::SliderAttachment;
    using ButtonAttachment = juce::AudioProcessorValueTreeState::ButtonAttachment;

    JunoXAudioProcessor& junoProcessor;
    ui::JunoLookAndFeel lookAndFeel;

    // Preset controls & displays
    ui::SevenSegmentDisplay patchDisplay;
    juce::TextButton prevPresetBtn{ "<" };
    juce::TextButton nextPresetBtn{ ">" };
    juce::ComboBox presetCombo;
    ui::JunoScopeDisplay scopeDisplay;

    // Top Calibration & Master rotary knobs
    juce::Slider ageKnob, bbdNoiseKnob, velSensKnob, glideKnob, tuneKnob, masterVolKnob;
    ui::JunoLedButton unisonBtn{ "UNISON", ui::JunoLedButton::Style::DarkKey };

    // Arpeggio section
    ui::JunoLedButton arpOnBtn{ "ON", ui::JunoLedButton::Style::DarkKey };
    ui::JunoLedButton arpHoldBtn{ "HOLD", ui::JunoLedButton::Style::DarkKey };
    ui::JunoLedButton arpSyncBtn{ "SYNC", ui::JunoLedButton::Style::DarkKey };
    std::unique_ptr<ui::JunoSlideSwitch> arpModeSwitch;
    std::unique_ptr<ui::JunoSlideSwitch> arpRangeSwitch;
    juce::Slider arpRateSlider;

    // LFO section
    juce::Slider lfoRateSlider, lfoDelaySlider;
    std::unique_ptr<ui::JunoSlideSwitch> lfoTrigModeSwitch;

    // DCO section
    ui::JunoLedButton dcoRange16Btn{ "16'", ui::JunoLedButton::Style::DarkKey };
    ui::JunoLedButton dcoRange8Btn{ "8'", ui::JunoLedButton::Style::DarkKey };
    ui::JunoLedButton dcoRange4Btn{ "4'", ui::JunoLedButton::Style::DarkKey };
    ui::JunoLedButton dcoPulseBtn{ "", ui::JunoLedButton::Style::DarkKey, ui::JunoLedButton::Icon::Pulse };
    ui::JunoLedButton dcoSawBtn{ "", ui::JunoLedButton::Style::DarkKey, ui::JunoLedButton::Icon::Sawtooth };
    juce::Slider dcoLfoSlider, dcoPwmSlider, dcoSubSlider, dcoNoiseSlider;
    std::unique_ptr<ui::JunoSlideSwitch> dcoPwmModeSwitch;

    // HPF section
    juce::Slider hpfSlider;

    // VCF section
    juce::Slider vcfFreqSlider, vcfResSlider, vcfEnvSlider, vcfLfoSlider, vcfKybdSlider;
    std::unique_ptr<ui::JunoSlideSwitch> vcfEnvPolSwitch;

    // VCA section
    std::unique_ptr<ui::JunoSlideSwitch> vcaModeSwitch;
    juce::Slider vcaLevelSlider;

    // ENV section
    juce::Slider envASlider, envDSlider, envSSlider, envRSlider;

    // CHORUS section (OFF / I / II / I+II)
    ui::JunoLedButton chorusOffBtn{ "OFF", ui::JunoLedButton::Style::OrangeOff };
    ui::JunoLedButton chorus1Btn{ "I", ui::JunoLedButton::Style::CreamChorus };
    ui::JunoLedButton chorus2Btn{ "II", ui::JunoLedButton::Style::CreamChorus };
    ui::JunoLedButton chorus12Btn{ "I+II", ui::JunoLedButton::Style::CreamChorus };

    // Bender & Bottom Deck
    juce::Slider bendDcoSlider, bendVcfSlider, bendLfoSlider;
    std::unique_ptr<ui::JunoSlideSwitch> transposeSwitch;
    ui::JunoLedButton lfoTrigBtn{ "LFO TRIG", ui::JunoLedButton::Style::MomentaryRed };
    ui::JunoBenderLever benderLever;
    ui::JunoKeyboard keyboard;

    // Section bounding rectangles for crisp vector background painting
    juce::Rectangle<int> arpBounds, lfoBounds, dcoBounds, hpfBounds, vcfBounds, vcaBounds, envBounds, chorusBounds;
    juce::Rectangle<int> benderPanelBounds;

    // Parameter labels painted cleanly in paint()
    struct ControlLabel
    {
        juce::Rectangle<int> bounds;
        juce::String text;
        juce::Colour colour;
        float fontSize = 9.5f;
    };
    std::vector<ControlLabel> controlLabels;

    // APVTS Attachments
    std::vector<std::unique_ptr<SliderAttachment>> sliderAttachments;
    std::vector<std::unique_ptr<ButtonAttachment>> buttonAttachments;

    float lfoLedBrightness = 0.0f;
    nt::BackgroundCache bgCache_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(JunoXAudioProcessorEditor)
};

} // namespace junox
