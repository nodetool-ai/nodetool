#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include "DSP/DrumEngine.h"

#include <array>
#include <atomic>

class DrumXAudioProcessor final : public juce::AudioProcessor {
public:
    DrumXAudioProcessor();
    ~DrumXAudioProcessor() override = default;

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
    double getTailLengthSeconds() const override { return 3.0; }

    int getNumPrograms() override { return drumx::DrumEngine::kNumKitPresets; }
    int getCurrentProgram() override { return currentKitIdx; }
    void setCurrentProgram(int index) override { applyKitPreset(index); }
    const juce::String getProgramName(int index) override {
        return engine.getKitPreset(index).name;
    }
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    // Parameter ID helpers
    static juce::String voiceParamId(int voiceIdx, const char* suffix);
    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

    // Thread-safe UI actions
    void triggerPadFromUI(int voiceIdx, float velocity = 0.92f) noexcept;
    void applyKitPreset(int presetIdx);
    void applyPatternPreset(int patternIdx);
    void randomizePattern();
    void clearPattern();

    juce::AudioProcessorValueTreeState apvts;
    drumx::DrumEngine engine;
    int currentKitIdx = 0;
    int currentPatternIdx = 0;

private:
    void syncParametersToEngine();
    void pushKitPresetToApvts(const drumx::KitPreset& preset);

    // Lock-free pending UI pad trigger queue (velocity > 0 means trigger on audio thread)
    std::array<std::atomic<float>, drumx::NumVoices> pendingUiVelocity{};

    // Kit hi-hat pedal tightness handed to the audio thread (< 0 means none pending)
    std::atomic<float> pendingHihatPedal{-1.0f};

    // Cached raw parameter pointers for zero-overhead audio-thread reads
    struct VoiceParamPtrs {
        std::atomic<float>* tune = nullptr;
        std::atomic<float>* decay = nullptr;
        std::atomic<float>* tone = nullptr;
        std::atomic<float>* body = nullptr;
        std::atomic<float>* snap = nullptr;
        std::atomic<float>* pitchEnv = nullptr;
        std::atomic<float>* drive = nullptr;
        std::atomic<float>* level = nullptr;
        std::atomic<float>* pan = nullptr;
        std::atomic<float>* roomSend = nullptr;
        std::atomic<float>* muted = nullptr;
        std::atomic<float>* solo = nullptr;
    };

    std::array<VoiceParamPtrs, drumx::NumVoices> voicePtrs;
    std::atomic<float>* roomMixPtr = nullptr;
    std::atomic<float>* roomSizePtr = nullptr;
    std::atomic<float>* roomDampPtr = nullptr;

    std::atomic<float>* masterPunchPtr = nullptr;
    std::atomic<float>* masterGluePtr = nullptr;
    std::atomic<float>* masterCompMixPtr = nullptr;
    std::atomic<float>* masterTapePtr = nullptr;
    std::atomic<float>* masterSubPtr = nullptr;
    std::atomic<float>* masterOutPtr = nullptr;

    std::atomic<float>* seqBpmPtr = nullptr;
    std::atomic<float>* seqSwingPtr = nullptr;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DrumXAudioProcessor)
};
