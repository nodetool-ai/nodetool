#pragma once

#include <juce_audio_utils/juce_audio_utils.h>
#include "PluginProcessor.h"
#include "UI/DX7LookAndFeel.h"
#include "UI/LCDDisplayComponent.h"
#include "UI/OperatorPanelComponent.h"
#include "UI/OutputFxPanelComponent.h"
#include "nt/BackgroundCache.h"

class DXXXAudioProcessorEditor : public juce::AudioProcessorEditor,
                                 private juce::Timer {
public:
    explicit DXXXAudioProcessorEditor(DXXXAudioProcessor&);
    ~DXXXAudioProcessorEditor() override;

    void paint(juce::Graphics&) override;
    void resized() override;

    void setActiveTab(int tabIndex); // 0 = DX7 6-Op Matrix, 1 = Algorithms & Studio FX
    void refreshFromEngineNow();

private:
    void timerCallback() override;
    void rebuildPresetMenu();
    void syncUiFromProcessor();

    DXXXAudioProcessor& proc_;
    dxxx::DX7LookAndFeel lnf_;

    // Top Header Controls
    juce::TextButton prevPresetBtn_{"<"};
    juce::ComboBox   presetBox_;
    juce::TextButton nextPresetBtn_{">"};
    juce::TextButton loadSyxBtn_{"LOAD .SYX"};

    juce::ComboBox   dacBox_;
    juce::TextButton demoBalladBtn_{"DEMO: BALLAD"};
    juce::TextButton demoGrooveBtn_{"DEMO: GROOVE"};

    dxxx::HardwareKnob masterVolKnob_{"MASTER", dxxx::Colors::TealAccent};
    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> masterVolAtt_;

    // LCD + View Tabs
    dxxx::LCDDisplayComponent lcd_;
    juce::TextButton tabMatrixBtn_{"DX7 6-OP FM MATRIX"};
    juce::TextButton tabFxBtn_{"ALGORITHMS & STUDIO FX"};
    juce::TextButton sustainBtn_{"SUSTAIN"};
    int activeTab_ = 0;

    // Main Workspaces (Pure DX7!)
    dxxx::OperatorPanelComponent operatorPanel_;
    dxxx::OutputFxPanelComponent outputFxPanel_;

    // Authentic 61-Key Yamaha DX7 Keyboard (C2 .. C7)
    LitMidiKeyboard keyboard_;

    std::unique_ptr<juce::FileChooser> syxChooser_;

    uint32_t lastSeenPatchRev_ = 0;
    float meterL_ = 0.0f;
    float meterR_ = 0.0f;
    nt::BackgroundCache bgCache_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DXXXAudioProcessorEditor)
};
