#pragma once

#include "synth/ChoirParams.h"
#include "synth/ChoirPresets.h"
#include "synth/ChoirSynth.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>

#include <atomic>
#include <mutex>

namespace choirx
{

class ChoirXAudioProcessor : public juce::AudioProcessor
{
public:
    ChoirXAudioProcessor();
    ~ChoirXAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;
    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "CHOIRX"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 4.5; }

    int getNumPrograms() override { return static_cast<int>(getFactoryPresets().size()); }
    int getCurrentProgram() override { return currentPresetIndex.load(std::memory_order_relaxed); }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getApvts() noexcept { return apvts; }
    const juce::AudioProcessorValueTreeState& getApvts() const noexcept { return apvts; }
    ChoirSynth& getSynth() noexcept { return synth; }
    const ChoirSynth& getSynth() const noexcept { return synth; }

    void applyFactoryPreset(int index);
    void pushUiNoteOn(int midiNote, float velocity);
    void pushUiNoteOff(int midiNote);

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    SynthParams readParamsFromApvts() const noexcept;

    juce::AudioProcessorValueTreeState apvts;
    ChoirSynth synth;

    std::atomic<int> currentPresetIndex { 0 };
    juce::MidiBuffer pendingUiMidi;
    std::mutex uiMidiMutex;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(ChoirXAudioProcessor)
};

} // namespace choirx
