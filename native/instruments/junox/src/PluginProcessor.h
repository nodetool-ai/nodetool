#pragma once

#include "synth/JunoParams.h"
#include "synth/JunoPresets.h"
#include "synth/JunoSynth.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>
#include <atomic>

namespace junox
{

class JunoXAudioProcessor final : public juce::AudioProcessor
{
public:
    JunoXAudioProcessor();
    ~JunoXAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;

    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "JUNO-X 60"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 4.0; }

    int getNumPrograms() override { return static_cast<int>(getFactoryPresets().size()); }
    int getCurrentProgram() override { return currentPresetIndex.load(std::memory_order_relaxed); }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getApvts() noexcept { return apvts; }
    juce::MidiKeyboardState& getKeyboardState() noexcept { return keyboardState; }
    const JunoSynth& getSynth() const noexcept { return synth; }

    void applyFactoryPreset(int index);
    void setUiPitchBend(float normalized) noexcept { uiPitchBend.store(normalized, std::memory_order_relaxed); }
    void setUiModWheel(float normalized) noexcept { uiModWheel.store(normalized, std::memory_order_relaxed); }
    void setUiLfoTrigger(bool pressed) noexcept { uiLfoTrigger.store(pressed, std::memory_order_relaxed); }

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    JunoParamValues readParametersFromApvts() const noexcept;

    juce::AudioProcessorValueTreeState apvts;
    juce::MidiKeyboardState keyboardState;
    JunoSynth synth;

    std::atomic<int> currentPresetIndex{ 0 };
    std::atomic<float> uiPitchBend{ 0.0f };
    std::atomic<float> uiModWheel{ 0.0f };
    std::atomic<bool> uiLfoTrigger{ false };

    float midiPitchBend = 0.0f;
    float midiModWheel = 0.0f;

    // Cached atomic parameter pointers for zero-lookup audio-thread reading
    std::atomic<float>* pBendDco = nullptr;
    std::atomic<float>* pBendVcf = nullptr;
    std::atomic<float>* pBendLfo = nullptr;
    std::atomic<float>* pLfoTrig = nullptr;
    std::atomic<float>* pMasterTune = nullptr;
    std::atomic<float>* pTranspose = nullptr;
    std::atomic<float>* pPortamento = nullptr;

    std::atomic<float>* pArpOn = nullptr;
    std::atomic<float>* pArpHold = nullptr;
    std::atomic<float>* pArpMode = nullptr;
    std::atomic<float>* pArpRange = nullptr;
    std::atomic<float>* pArpRate = nullptr;
    std::atomic<float>* pArpSync = nullptr;

    std::atomic<float>* pLfoRate = nullptr;
    std::atomic<float>* pLfoDelay = nullptr;
    std::atomic<float>* pLfoTrigMode = nullptr;

    std::atomic<float>* pDcoRange = nullptr;
    std::atomic<float>* pDcoLfo = nullptr;
    std::atomic<float>* pDcoPwm = nullptr;
    std::atomic<float>* pDcoPwmMode = nullptr;
    std::atomic<float>* pDcoPulseOn = nullptr;
    std::atomic<float>* pDcoSawOn = nullptr;
    std::atomic<float>* pDcoSubLevel = nullptr;
    std::atomic<float>* pDcoNoiseLevel = nullptr;

    std::atomic<float>* pHpfFreq = nullptr;

    std::atomic<float>* pVcfFreq = nullptr;
    std::atomic<float>* pVcfRes = nullptr;
    std::atomic<float>* pVcfEnvPol = nullptr;
    std::atomic<float>* pVcfEnv = nullptr;
    std::atomic<float>* pVcfLfo = nullptr;
    std::atomic<float>* pVcfKybd = nullptr;

    std::atomic<float>* pVcaMode = nullptr;
    std::atomic<float>* pVcaLevel = nullptr;

    std::atomic<float>* pEnvA = nullptr;
    std::atomic<float>* pEnvD = nullptr;
    std::atomic<float>* pEnvS = nullptr;
    std::atomic<float>* pEnvR = nullptr;

    std::atomic<float>* pChorusMode = nullptr;

    std::atomic<float>* pAnalogAge = nullptr;
    std::atomic<float>* pChorusNoise = nullptr;
    std::atomic<float>* pUnison = nullptr;
    std::atomic<float>* pVelocitySens = nullptr;
    std::atomic<float>* pMasterVol = nullptr;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(JunoXAudioProcessor)
};

} // namespace junox
