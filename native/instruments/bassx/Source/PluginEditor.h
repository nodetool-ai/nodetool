#pragma once

#include "PluginProcessor.h"
#include "UI/BassLookAndFeel.h"
#include "UI/FretboardVisualizer.h"
#include "UI/OscilloscopeView.h"
#include "UI/PresetBar.h"

#include <memory>

class BassXAudioProcessorEditor : public juce::AudioProcessorEditor,
                                  private juce::Timer
{
public:
    explicit BassXAudioProcessorEditor(BassXAudioProcessor&);
    ~BassXAudioProcessorEditor() override;

    void paint(juce::Graphics&) override;
    void resized() override;
    void refreshDisplay() { timerCallback(); }

private:
    void timerCallback() override;

    BassXAudioProcessor& processor;
    bassx::ui::BassLookAndFeel lookAndFeel;

    bassx::ui::PresetBar presetBar;
    bassx::ui::FretboardVisualizer fretboard;
    bassx::ui::OscilloscopeView oscilloscope;

    // 5 Rack Section frames
    bassx::ui::RackSection instrumentSection { "INSTRUMENT & STRING PHYSICS", bassx::ui::Palette::amber };
    bassx::ui::RackSection pickupSection     { "MAGNETIC PICKUPS & ACTIVE PREAMP", bassx::ui::Palette::amberGlow };
    bassx::ui::RackSection dynamicsSection   { "SUB WEIGHT & OPTICAL COMP", bassx::ui::Palette::teal };
    bassx::ui::RackSection ampSection        { "ALL-TUBE AMPLIFIER", bassx::ui::Palette::copper };
    bassx::ui::RackSection cabFxSection      { "SPEAKER CABINET & STUDIO CHAIN", bassx::ui::Palette::amber };

    // Combo selectors & toggles
    juce::ComboBox bassTypeBox, playStyleBox, stringTypeBox, ampModelBox, cabinetTypeBox;
    juce::Label bassTypeLbl, playStyleLbl, stringTypeLbl, ampModelLbl, cabinetTypeLbl;
    juce::ToggleButton ultraLoBtn { "ULTRA LO" }, ultraHiBtn { "ULTRA HI" };

    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> bassTypeAtt, playStyleAtt, stringTypeAtt, ampModelAtt, cabinetTypeAtt;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> ultraLoAtt, ultraHiAtt;

    // Knobs
    std::unique_ptr<bassx::ui::LabeledKnob> kPluckPos, kBrightness, kSustain, kFretBuzz, kStringAge, kAttackNoise, kBodyWood, kSlideMs;
    std::unique_ptr<bassx::ui::LabeledKnob> kPickupBlend, kTone, kMagnetHeat, kPreBass, kPreMid, kPreTreble;
    std::unique_ptr<bassx::ui::LabeledKnob> kSubOctave, kCompAmount, kCompPunch;
    std::unique_ptr<bassx::ui::LabeledKnob> kAmpDrive, kAmpBass, kAmpMid, kAmpTreble;
    std::unique_ptr<bassx::ui::LabeledKnob> kCabMix, kChorus, kRoom, kMaster;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(BassXAudioProcessorEditor)
};
