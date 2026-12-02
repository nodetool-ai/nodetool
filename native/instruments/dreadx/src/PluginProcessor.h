#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include "synth/DreadEngine.h"
#include "synth/DreadPresets.h"

class DreadXAudioProcessor : public juce::AudioProcessor {
public:
    DreadXAudioProcessor();
    ~DreadXAudioProcessor() override = default;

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
    double getTailLengthSeconds() const override { return 4.5; }

    int getNumPrograms() override { return dreadx::kNumPresets; }
    int getCurrentProgram() override { return currentProgramIndex; }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }
    const dreadx::DreadEngine& getEngine() const noexcept { return engine; }
    dreadx::DreadEngine& getEngine() noexcept { return engine; }

    // Thread-safe UI virtual keyboard note injection
    void injectUiNoteOn(int midiNote, float velocity);
    void injectUiNoteOff(int midiNote);

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    dreadx::DreadParams readCurrentParams() const noexcept;
    void applyPresetToAPVTS(const dreadx::DreadParams& p);

    juce::AudioProcessorValueTreeState apvts;
    dreadx::DreadEngine engine;
    int currentProgramIndex = 0;

    // Lock-free-ish FIFO via spinlock for UI keyboard events
    juce::SpinLock uiMidiLock;
    juce::MidiBuffer pendingUiMidi;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DreadXAudioProcessor)
};
