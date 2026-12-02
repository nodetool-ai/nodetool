#pragma once

#include "synth/MoogParams.h"
#include "synth/MoogPresets.h"
#include "synth/MoogSynth.h"

#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_processors/juce_audio_processors.h>
#include <atomic>

namespace moogx {

class MoogXAudioProcessor : public juce::AudioProcessor
{
public:
    MoogXAudioProcessor();
    ~MoogXAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;

    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 2.5; }

    int getNumPrograms() override;
    int getCurrentProgram() override;
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getApvts() noexcept { return apvts_; }
    MoogSynth& getSynth() noexcept { return synth_; }
    const MoogSynth& getSynth() const noexcept { return synth_; }

    void applyFactoryPreset(int index);
    int getCurrentPresetIndex() const noexcept { return currentPreset_.load(std::memory_order_relaxed); }

    // Interactive UI keyboard & wheels injection (thread-safe via MidiMessageCollector / atomics)
    void injectUiNoteOn(int midiNote, float velocity);
    void injectUiNoteOff(int midiNote);
    void setUiPitchBend(float normalizedMinus1To1);
    float getPitchBendNormalized() const noexcept { return pitchBendNorm_.load(std::memory_order_relaxed); }

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    SynthParams readParamsFromApvts() const noexcept;
    void setParamValue(const char* id, float plainValue);

    juce::AudioProcessorValueTreeState apvts_;
    MoogSynth synth_;
    juce::MidiMessageCollector uiMidiCollector_;
    std::atomic<int> currentPreset_ { 0 };
    std::atomic<float> pitchBendNorm_ { 0.0f };
    double sampleRate_ = 48000.0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MoogXAudioProcessor)
};

} // namespace moogx
