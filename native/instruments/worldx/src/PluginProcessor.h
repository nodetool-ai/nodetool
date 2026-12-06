#pragma once

#include "synth/WorldEngine.h"
#include "synth/WorldParameters.h"
#include "synth/WorldPresets.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <atomic>

namespace worldx
{

class WorldXAudioProcessor : public juce::AudioProcessor
{
public:
    WorldXAudioProcessor();
    ~WorldXAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;
    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "WORLDX"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 3.0; }

    int getNumPrograms() override { return kNumFactoryPresets; }
    int getCurrentProgram() override { return currentPresetIndex.load(); }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }
    const juce::AudioProcessorValueTreeState& getAPVTS() const noexcept { return apvts; }

    void applyFactoryPreset(int index);
    SynthParams readCurrentParams() const noexcept;

    // Thread-safe UI interaction for virtual 5-octave keyboard
    void triggerUiNoteOn(int midiNote, float velocity);
    void triggerUiNoteOff(int midiNote);

    VisualizerSnapshot getVisualizerSnapshot() const;

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    void handleMidiMessage(const juce::MidiMessage& msg) noexcept;

    juce::AudioProcessorValueTreeState apvts;
    WorldEngine engine;
    std::atomic<int> currentPresetIndex{0};

    // Cached atomic parameter pointers (20 params) for zero-overhead lock-free audio reads
    std::atomic<float>* pInstrument = nullptr;
    std::atomic<float>* pScale = nullptr;
    std::atomic<float>* pRootNote = nullptr;
    std::atomic<float>* pSpaceType = nullptr;
    std::atomic<float>* pExpression = nullptr;
    std::atomic<float>* pExciter = nullptr;
    std::atomic<float>* pBodyRes = nullptr;
    std::atomic<float>* pJawari = nullptr;
    std::atomic<float>* pVibratoDepth = nullptr;
    std::atomic<float>* pVibratoRate = nullptr;
    std::atomic<float>* pGlideSec = nullptr;
    std::atomic<float>* pLegatoMode = nullptr;
    std::atomic<float>* pSympathetic = nullptr;
    std::atomic<float>* pDroneLevel = nullptr;
    std::atomic<float>* pReverbMix = nullptr;
    std::atomic<float>* pReverbDecay = nullptr;
    std::atomic<float>* pEchoMix = nullptr;
    std::atomic<float>* pEchoTime = nullptr;
    std::atomic<float>* pEchoFeedback = nullptr;
    std::atomic<float>* pMasterGainDb = nullptr;

    juce::MidiKeyboardState keyboardState;
    mutable juce::SpinLock snapshotLock;
    VisualizerSnapshot latestSnapshot;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(WorldXAudioProcessor)
};

} // namespace worldx
