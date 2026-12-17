#pragma once

#include "PluginProcessor.h"
#include "ui/ImpactComponents.h"
#include "ui/ImpactLookAndFeel.h"
#include "nt/BackgroundCache.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <array>
#include <memory>

namespace impactx
{

class ImpactXAudioProcessorEditor : public juce::AudioProcessorEditor,
                                    private juce::Timer
{
public:
    explicit ImpactXAudioProcessorEditor(ImpactXAudioProcessor& processor);
    ~ImpactXAudioProcessorEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;
    void refreshVisualState();

private:
    void timerCallback() override;
    void selectPad(int padIndex);
    void rebindPadInspector(int padIndex);
    void updateStageSpaceButtons();
    void updateIntensityButtons();
    void updatePresetBox();

    ImpactXAudioProcessor& processor_;
    ui::ImpactLookAndFeel lookAndFeel_;

    // Top bar controls
    juce::TextButton prevPresetBtn_{ "<" };
    juce::ComboBox presetBox_;
    juce::TextButton nextPresetBtn_{ ">" };

    std::array<juce::TextButton, 4> stageButtons_{
        juce::TextButton("STUDIO"),
        juce::TextButton("STAGE"),
        juce::TextButton("CATHEDRAL"),
        juce::TextButton("COLOSSEUM")
    };

    juce::TextButton playPatternBtn_{ "PLAY GROOVE" };
    juce::Slider bpmSlider_;
    juce::ComboBox chromaBox_;
    ui::DualMasterMeter masterMeter_;

    // 12 Cinematic Pads (3x4 grid)
    std::array<std::unique_ptr<ui::CinematicPadButton>, kNumPads> pads_;

    // Selected Pad Inspector (8 knobs + Audition & Mode buttons)
    juce::TextButton auditionBtn_{ "HIT PAD" };
    juce::TextButton altModeBtn_{ "ALT MODE" };
    std::unique_ptr<ui::LabeledRotary> padTune_;
    std::unique_ptr<ui::LabeledRotary> padDecay_;
    std::unique_ptr<ui::LabeledRotary> padPunch_;
    std::unique_ptr<ui::LabeledRotary> padFlam_;
    std::unique_ptr<ui::LabeledRotary> padDrive_;
    std::unique_ptr<ui::LabeledRotary> padPan_;
    std::unique_ptr<ui::LabeledRotary> padSend_;
    std::unique_ptr<ui::LabeledRotary> padLevel_;

    // Live Waveform & Spectrum Monitor
    ui::WaveformSpectrumMonitor monitor_;

    // Master Slam Bus (5 knobs)
    std::unique_ptr<ui::LabeledRotary> masterSubWeight_;
    std::unique_ptr<ui::LabeledRotary> masterSlamComp_;
    std::unique_ptr<ui::LabeledRotary> masterStageSize_;
    std::unique_ptr<ui::LabeledRotary> masterStageMix_;
    std::unique_ptr<ui::LabeledRotary> masterOutput_;

    // Bottom 16-Step Sequencer strip controls
    std::array<juce::TextButton, 3> intensityButtons_{
        juce::TextButton("LOW"),
        juce::TextButton("MED"),
        juce::TextButton("EPIC")
    };
    juce::TextButton clearLaneBtn_{ "CLEAR LANE" };
    juce::TextButton resetPatBtn_{ "RESET KIT PAT" };
    ui::StepSequencerStrip sequencerStrip_;

    // APVTS attachments (master)
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> subWeightAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> slamCompAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> stageSizeAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> stageMixAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> outputAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> bpmAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> chromaAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> seqPlayAtt_;

    // APVTS attachments (rebound dynamically to selected pad)
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> padTuneAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> padDecayAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> padPunchAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> padFlamAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> padDriveAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> padPanAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> padSendAtt_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> padLevelAtt_;

    int selectedPad_ = 0;

    // Layout rects cached for crisp background panel rendering
    juce::Rectangle<int> topBarRect_;
    juce::Rectangle<int> padsPanelRect_;
    juce::Rectangle<int> inspectorPanelRect_;
    juce::Rectangle<int> monitorPanelRect_;
    juce::Rectangle<int> masterPanelRect_;
    juce::Rectangle<int> sequencerPanelRect_;
    nt::BackgroundCache bgCache_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(ImpactXAudioProcessorEditor)
};

} // namespace impactx
