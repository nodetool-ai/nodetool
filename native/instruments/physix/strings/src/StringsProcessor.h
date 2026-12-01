#pragma once

#include "dsp/BowedStringSynth.h"
#include "../../src/dsp/MidiFilePlayer.h"
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>
#include <mutex>

class PhysixStringsAudioProcessor final : public juce::AudioProcessor
{
public:
    PhysixStringsAudioProcessor();
    ~PhysixStringsAudioProcessor() override = default;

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

    int getNumPrograms() override { return static_cast<int>(physix_strings::kBowedPresets.size()); }
    int getCurrentProgram() override { return currentPresetIndex_; }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts_; }
    juce::MidiKeyboardState&            getKeyboardState() noexcept { return keyboardState_; }
    physix::MidiFilePlayer&             getMidiPlayer() noexcept { return midiPlayer_; }

    physix_strings::BowedTelemetry getTelemetrySnapshot() const;
    physix_strings::BowedParams    readCurrentParams() const;

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    juce::AudioProcessorValueTreeState apvts_;
    juce::MidiKeyboardState            keyboardState_;
    physix::MidiFilePlayer             midiPlayer_;
    physix_strings::BowedStringSynth   synth_;

    mutable std::mutex             telemetryMutex_;
    physix_strings::BowedTelemetry latestTelemetry_;
    int                            currentPresetIndex_ = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(PhysixStringsAudioProcessor)
};
