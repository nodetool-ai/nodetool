#pragma once

#include <juce_gui_basics/juce_gui_basics.h>
#include "PluginProcessor.h"
#include "ui/DreadLookAndFeel.h"
#include "ui/DreadControls.h"
#include "ui/DreadKeyboard.h"
#include "nt/BackgroundCache.h"

#include <array>
#include <memory>

class DreadXAudioProcessorEditor : public juce::AudioProcessorEditor,
                                   private juce::Timer {
public:
    explicit DreadXAudioProcessorEditor(DreadXAudioProcessor& processor);
    ~DreadXAudioProcessorEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;

    // For deterministic offscreen UI capture & synchronized video rendering
    void refreshVisualsForCapture(float dtSeconds = 0.45f);

private:
    void timerCallback() override;
    void syncModeButtons();
    void syncTextureButtons();
    void selectPreset(int index);

    DreadXAudioProcessor& audioProcessor;
    dreadx::ui::DreadLookAndFeel lnf;

    // Top bar controls
    juce::TextButton prevPresetBtn { "<" };
    juce::TextButton nextPresetBtn { ">" };
    juce::ComboBox presetCombo;
    std::array<juce::TextButton, dreadx::kNumEngineModes> modeButtons;
    std::unique_ptr<dreadx::ui::DreadIlluminatedToggle> holdButton;
    std::unique_ptr<dreadx::ui::DreadOutputMeter> outputMeter;

    // Centerpiece Giant DREAD Chaos Orb
    std::unique_ptr<dreadx::ui::DreadChaosOrb> chaosOrb;
    std::array<juce::TextButton, dreadx::kNumTextureTypes> textureButtons;

    // Left Zone: Physical Exciter & Tension knobs + Layer Mixers
    std::unique_ptr<dreadx::ui::DreadKnob> bowPressureKnob;
    std::unique_ptr<dreadx::ui::DreadKnob> sloshWarpKnob;
    std::unique_ptr<dreadx::ui::DreadKnob> dissonanceKnob;
    std::unique_ptr<dreadx::ui::DreadKnob> metallicDecayKnob;

    std::unique_ptr<dreadx::ui::DreadLayerFader> metalFader;
    std::unique_ptr<dreadx::ui::DreadLayerFader> droneFader;
    std::unique_ptr<dreadx::ui::DreadLayerFader> textureFader;

    // Right Zone: Tape Corruption & Abyssal Space knobs + Envelope & Freeze
    std::unique_ptr<dreadx::ui::DreadKnob> tapeCorruptKnob;
    std::unique_ptr<dreadx::ui::DreadKnob> abyssSizeKnob;
    std::unique_ptr<dreadx::ui::DreadKnob> ghostShiftKnob;
    std::unique_ptr<dreadx::ui::DreadKnob> fxMixKnob;

    std::unique_ptr<dreadx::ui::DreadKnob> attackKnob;
    std::unique_ptr<dreadx::ui::DreadIlluminatedToggle> freezeButton;
    std::unique_ptr<dreadx::ui::DreadKnob> masterGainKnob;

    // Bottom Playable 5-Octave Keyboard (C1-C6)
    std::unique_ptr<dreadx::ui::DreadKeyboard> keyboard;
    nt::BackgroundCache bgCache_;
    nt::NoteMask lastKeyMask_;
    bool lastHoldOn_ = false;
    bool lastFreezeOn_ = false;
    bool toggleInit_ = false;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DreadXAudioProcessorEditor)
};
