#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>
#include "DSP/SynthEngine.h"
#include "UI/MidiDemoPlayer.h"
#include <vector>

class DXXXAudioProcessor : public juce::AudioProcessor {
public:
    DXXXAudioProcessor();
    ~DXXXAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;
    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "DXXX"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 3.0; }

    int getNumPrograms() override;
    int getCurrentProgram() override;
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int index, const juce::String& newName) override;

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    const std::vector<dxxx::DXXXPatch>& getPresetBank() const { return presetBank_; }
    void loadPreset(int index);
    int  loadSysExFile(const juce::File& file);

    dxxx::DXXXPatch getCurrentPatchCopy() const;
    void applyPatchEdit(const std::function<void(dxxx::DXXXPatch&)>& mutator);

    void toggleDemoSong(dxxx::MidiDemoPlayer::DemoSong song);
    bool isDemoPlaying() const { return demoPlayer_.isPlaying(); }
    dxxx::MidiDemoPlayer::DemoSong getCurrentDemoSong() const { return demoPlayer_.getCurrentSong(); }

    void setUiSustainPedal(bool down);

    dxxx::SynthEngine& getEngine() { return engine_; }
    const dxxx::SynthEngine& getEngine() const { return engine_; }
    juce::MidiKeyboardState& getKeyboardState() { return keyboardState_; }
    juce::AudioProcessorValueTreeState& getAPVTS() { return apvts_; }

    uint32_t getPatchRevision() const { return patchRevision_.load(std::memory_order_relaxed); }

private:
    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();
    void syncPatchToAPVTS(const dxxx::DXXXPatch& p);
    void pullAPVTSIntoPatch(dxxx::DXXXPatch& p);

    juce::AudioProcessorValueTreeState apvts_;
    dxxx::SynthEngine engine_;
    dxxx::MidiDemoPlayer demoPlayer_;
    juce::MidiKeyboardState keyboardState_;

    mutable juce::SpinLock patchLock_;
    dxxx::DXXXPatch activePatch_;
    bool patchDirty_ = false;
    std::atomic<uint32_t> patchRevision_{1};

    std::vector<dxxx::DXXXPatch> presetBank_;
    int currentPresetIdx_ = 0;
    double currentSampleRate_ = 44100.0;
    std::atomic<bool> syncingFromPreset_{false};
    std::atomic<int> uiSustainRequest_{-1};

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DXXXAudioProcessor)
};
