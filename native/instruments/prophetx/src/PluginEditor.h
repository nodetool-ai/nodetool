#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include "PluginProcessor.h"
#include "ui/ProphetControls.h"
#include "ui/ProphetKeyboard.h"
#include "ui/ProphetLookAndFeel.h"
#include "nt/BackgroundCache.h"

#include <memory>
#include <vector>

namespace prophetx
{

class ProphetXAudioProcessorEditor : public juce::AudioProcessorEditor,
                                     private juce::Timer
{
public:
    explicit ProphetXAudioProcessorEditor(ProphetXAudioProcessor& processor);
    ~ProphetXAudioProcessorEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;

    // Immediate visual sync (useful for offscreen HiDPI screenshot capture)
    void refreshVisualState();

private:
    void timerCallback() override;
    void showPresetMenu();
    void updatePresetDisplay();

    ProphetXAudioProcessor& proc;
    ui::ProphetLookAndFeel lookAndFeel;

    // Top Utility / Programmer controls
    ui::VoiceLedStrip voiceLeds;
    ui::SevenSegmentDisplay patchDisplay;
    juce::TextButton prevPresetBtn{ "<" };
    juce::TextButton nextPresetBtn{ ">" };
    juce::TextButton presetNameBtn;

    ui::TwoWayLedRocker filterRevRocker{ "REV 2 SSM", "REV 3 CEM" };
    ui::TwoWayLedRocker voiceModeRocker{ "5 VOICE", "10 VOICE" };
    ui::LabeledKnob vintageKnob{ "VINTAGE" };
    ui::LabeledKnob velSensKnob{ "VEL SENS", false, true };

    juce::ToggleButton fxChorusBtn{ "CHORUS" };
    ui::LabeledKnob fxChorusMixKnob{ "MIX", false, true };
    juce::ToggleButton fxDelayBtn{ "DELAY" };
    ui::LabeledKnob fxDelayMixKnob{ "MIX", false, true };
    juce::ToggleButton fxReverbBtn{ "REVERB" };
    ui::LabeledKnob fxReverbMixKnob{ "MIX", false, true };
    ui::LabeledKnob masterVolKnob{ "VOLUME" };

    ui::ProphetScope scope;

    // POLY-MOD
    ui::LabeledKnob polyFiltEnvKnob{ "FILT ENV", true };
    ui::LabeledKnob polyOscBKnob{ "OSC B", true };
    juce::ToggleButton polyDestFreqABtn{ "FREQ A" };
    juce::ToggleButton polyDestPwABtn{ "PW A" };
    juce::ToggleButton polyDestFilterBtn{ "FILTER" };

    // LFO / WHEEL-MOD
    ui::LabeledKnob lfoFreqKnob{ "FREQ" };
    juce::ToggleButton lfoSawBtn{ "SAW" };
    juce::ToggleButton lfoTriBtn{ "TRI" };
    juce::ToggleButton lfoSqrBtn{ "SQR" };
    ui::LabeledKnob wheelMixKnob{ "SRC MIX" };
    ui::LabeledKnob wheelInitKnob{ "INIT AMT" };
    juce::ToggleButton wheelFreqABtn{ "FRQ A" };
    juce::ToggleButton wheelFreqBBtn{ "FRQ B" };
    juce::ToggleButton wheelFilterBtn{ "FILT" };
    juce::ToggleButton wheelPwABtn{ "PW A" };
    juce::ToggleButton wheelPwBBtn{ "PW B" };

    // OSCILLATOR A
    ui::LabeledKnob oscAFreqKnob{ "FREQ" };
    juce::ToggleButton oscASawBtn{ "SAW" };
    juce::ToggleButton oscAPulseBtn{ "PULSE" };
    ui::LabeledKnob oscAPwKnob{ "PULSE WIDTH" };
    juce::ToggleButton oscASyncBtn{ "SYNC" };

    // OSCILLATOR B
    ui::LabeledKnob oscBFreqKnob{ "FREQ" };
    ui::LabeledKnob oscBFineKnob{ "FINE", true };
    juce::ToggleButton oscBSawBtn{ "SAW" };
    juce::ToggleButton oscBTriBtn{ "TRI" };
    juce::ToggleButton oscBPulseBtn{ "PULSE" };
    ui::LabeledKnob oscBPwKnob{ "PULSE WIDTH" };
    juce::ToggleButton oscBLoFreqBtn{ "LO FREQ" };
    juce::ToggleButton oscBKbdBtn{ "KBD" };

    // MIXER
    ui::LabeledKnob mixOscAKnob{ "OSC A" };
    ui::LabeledKnob mixOscBKnob{ "OSC B" };
    ui::LabeledKnob mixNoiseKnob{ "NOISE" };

    // FILTER
    ui::LabeledKnob filterCutoffKnob{ "CUTOFF" };
    ui::LabeledKnob filterResKnob{ "RESONANCE" };
    ui::LabeledKnob filterEnvAmtKnob{ "ENV AMT" };
    ui::ThreeWayLedSwitch filterKbdSwitch{ "OFF", "HALF", "FULL" };
    ui::LabeledKnob filterAttackKnob{ "ATTACK", false, true };
    ui::LabeledKnob filterDecayKnob{ "DECAY", false, true };
    ui::LabeledKnob filterSustainKnob{ "SUSTAIN", false, true };
    ui::LabeledKnob filterReleaseKnob{ "RELEASE", false, true };

    // AMPLIFIER
    ui::LabeledKnob ampAttackKnob{ "ATTACK" };
    ui::LabeledKnob ampDecayKnob{ "DECAY" };
    ui::LabeledKnob ampSustainKnob{ "SUSTAIN" };
    ui::LabeledKnob ampReleaseKnob{ "RELEASE" };

    // Left-hand Performance Controls & Keyboard
    ui::LabeledKnob glideKnob{ "GLIDE", false, true };
    juce::ToggleButton unisonBtn{ "UNISON" };
    ui::LabeledKnob unisonDetuneKnob{ "DETUNE", false, true };
    ui::PerformanceWheel pitchWheel{ "PITCH", true };
    ui::PerformanceWheel modWheel{ "MOD", false };
    ui::ProphetKeyboard keyboard;

    std::vector<std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment>> buttonAttachments;
    std::vector<ui::LabeledKnob*> allKnobs;
    std::vector<std::pair<juce::ToggleButton*, juce::String>> allToggles;

    // Section rectangles computed in resized() and painted in paint()
    juce::Rectangle<float> secPolyMod, secWheelMod, secOscA, secOscB, secMixer, secFilter, secAmp, secControllers;
    nt::BackgroundCache bgCache_;
    nt::NoteMask lastKeyMask_;
    int lastPresetIdx_ = -1;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(ProphetXAudioProcessorEditor)
};

} // namespace prophetx
