#pragma once

#include "synth/GuitarEngine.h"
#include "synth/GuitarPresets.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>

namespace guitarx
{

class GuitarXAudioProcessor : public juce::AudioProcessor
{
public:
    GuitarXAudioProcessor();
    ~GuitarXAudioProcessor() override = default;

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

    int getNumPrograms() override { return static_cast<int>(getFactoryPresets().size()); }
    int getCurrentProgram() override { return currentPresetIndex.load(); }
    void setCurrentProgram(int index) override { applyFactoryPreset(index); }
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    void applyFactoryPreset(int index);

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }
    juce::MidiKeyboardState& getKeyboardState() noexcept { return keyboardState; }
    GuitarTelemetry& getTelemetry() noexcept { return engine.getTelemetry(); }
    int getCurrentPresetIndex() const noexcept { return currentPresetIndex.load(); }

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    GuitarParameters readParameters() const noexcept;

    juce::AudioProcessorValueTreeState apvts;
    juce::MidiKeyboardState keyboardState;
    GuitarEngine engine;
    std::atomic<int> currentPresetIndex{0};

    // Cached raw parameter pointers for lock-free audio-thread reads
    std::atomic<float>* pGuitarBody = nullptr;
    std::atomic<float>* pPickupPos = nullptr;
    std::atomic<float>* pPlayMode = nullptr;
    std::atomic<float>* pStrumMs = nullptr;
    std::atomic<float>* pSwellMs = nullptr;
    std::atomic<float>* pGuitarTone = nullptr;
    std::atomic<float>* pPalmMute = nullptr;

    std::atomic<float>* pAmpModel = nullptr;
    std::atomic<float>* pAmpGain = nullptr;
    std::atomic<float>* pAmpBass = nullptr;
    std::atomic<float>* pAmpMid = nullptr;
    std::atomic<float>* pAmpTreble = nullptr;
    std::atomic<float>* pAmpPresence = nullptr;
    std::atomic<float>* pAmpNoise = nullptr;
    std::atomic<float>* pFeedback = nullptr;
    std::atomic<float>* pCabModel = nullptr;
    std::atomic<float>* pMaster = nullptr;

    std::atomic<float>* pTremEnabled = nullptr;
    std::atomic<float>* pTremRate = nullptr;
    std::atomic<float>* pTremDepth = nullptr;

    std::atomic<float>* pChorusEnabled = nullptr;
    std::atomic<float>* pChorusRate = nullptr;
    std::atomic<float>* pChorusDepth = nullptr;

    std::atomic<float>* pDelayEnabled = nullptr;
    std::atomic<float>* pDelayTimeMs = nullptr;
    std::atomic<float>* pDelayFeedback = nullptr;
    std::atomic<float>* pDelayMix = nullptr;

    std::atomic<float>* pReverbEnabled = nullptr;
    std::atomic<float>* pReverbMode = nullptr;
    std::atomic<float>* pReverbDecay = nullptr;
    std::atomic<float>* pReverbMix = nullptr;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(GuitarXAudioProcessor)
};

} // namespace guitarx
