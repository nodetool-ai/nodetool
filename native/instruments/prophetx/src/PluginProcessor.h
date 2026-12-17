#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>

#include "synth/ProphetParams.h"
#include "synth/ProphetPresets.h"
#include "synth/ProphetSynth.h"

#include <array>
#include <atomic>

namespace prophetx
{

class ProphetXAudioProcessor : public juce::AudioProcessor
{
public:
    static constexpr int kScopeSize = 512;

    ProphetXAudioProcessor();
    ~ProphetXAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;

    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "PROPHET-X 5"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 2.5; }

    int getNumPrograms() override { return static_cast<int>(factoryPresets.size()); }
    int getCurrentProgram() override { return currentPresetIndex.load(std::memory_order_relaxed); }
    void setCurrentProgram(int index) override { applyFactoryPreset(index); }
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    // Presets
    void applyFactoryPreset(int index);
    int getCurrentPresetIndex() const noexcept { return currentPresetIndex.load(std::memory_order_relaxed); }
    const std::array<ProphetPreset, 16>& getFactoryPresets() const noexcept { return factoryPresets; }

    // UI performance wheels (thread-safe)
    void setPitchBendFromUi(float normMinus1To1) noexcept;
    void setModWheelFromUi(float norm0To1) noexcept;
    float getPitchBend() const noexcept { return uiPitchBend.load(std::memory_order_relaxed); }
    float getModWheel() const noexcept { return uiModWheel.load(std::memory_order_relaxed); }

    // Live metering / oscilloscope / voices
    void copyScopeData(std::array<float, kScopeSize>& leftOut,
                       std::array<float, kScopeSize>& rightOut) const noexcept;
    uint32_t getActiveVoiceMask() const noexcept { return synth.getActiveVoiceMask(); }
    int getActiveVoiceLimit() const noexcept { return synth.getActiveVoiceLimit(); }

    juce::AudioProcessorValueTreeState apvts;
    juce::MidiKeyboardState keyboardState;

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    ProphetParams readParamsFromApvts() const noexcept;
    void handleMidiMessage(const juce::MidiMessage& msg) noexcept;

    ProphetSynth synth;
    std::array<ProphetPreset, 16> factoryPresets;
    std::atomic<int> currentPresetIndex{ 0 };

    std::atomic<float> uiPitchBend{ 0.0f };
    std::atomic<float> uiModWheel{ 0.0f };
    std::atomic<bool> pitchBendDirty{ false };
    std::atomic<bool> modWheelDirty{ false };

    // Lock-free stereo oscilloscope ring buffer (atomic arrays + release/acquire head index)
    static_assert(std::atomic<float>::is_always_lock_free, "scope atomics must be lock-free");
    std::array<std::atomic<float>, kScopeSize> scopeL{};
    std::array<std::atomic<float>, kScopeSize> scopeR{};
    std::atomic<int> scopeWritePos{ 0 };

    // Cached raw parameter pointers for zero-overhead real-time reads
    struct RawParamPtrs
    {
        std::atomic<float>* filterRev = nullptr;
        std::atomic<float>* vintage = nullptr;
        std::atomic<float>* voiceMode = nullptr;
        std::atomic<float>* unison = nullptr;
        std::atomic<float>* unisonDetune = nullptr;
        std::atomic<float>* glide = nullptr;
        std::atomic<float>* velocitySens = nullptr;
        std::atomic<float>* masterVolume = nullptr;

        std::atomic<float>* polyFiltEnv = nullptr;
        std::atomic<float>* polyOscB = nullptr;
        std::atomic<float>* polyDestFreqA = nullptr;
        std::atomic<float>* polyDestPwA = nullptr;
        std::atomic<float>* polyDestFilter = nullptr;

        std::atomic<float>* lfoFreq = nullptr;
        std::atomic<float>* lfoSaw = nullptr;
        std::atomic<float>* lfoTri = nullptr;
        std::atomic<float>* lfoSqr = nullptr;
        std::atomic<float>* wheelSourceMix = nullptr;
        std::atomic<float>* wheelInitial = nullptr;
        std::atomic<float>* wheelDestFreqA = nullptr;
        std::atomic<float>* wheelDestFreqB = nullptr;
        std::atomic<float>* wheelDestPwA = nullptr;
        std::atomic<float>* wheelDestPwB = nullptr;
        std::atomic<float>* wheelDestFilter = nullptr;

        std::atomic<float>* oscAFreq = nullptr;
        std::atomic<float>* oscASaw = nullptr;
        std::atomic<float>* oscAPulse = nullptr;
        std::atomic<float>* oscAPw = nullptr;
        std::atomic<float>* oscASync = nullptr;

        std::atomic<float>* oscBFreq = nullptr;
        std::atomic<float>* oscBFine = nullptr;
        std::atomic<float>* oscBSaw = nullptr;
        std::atomic<float>* oscBTri = nullptr;
        std::atomic<float>* oscBPulse = nullptr;
        std::atomic<float>* oscBPw = nullptr;
        std::atomic<float>* oscBLoFreq = nullptr;
        std::atomic<float>* oscBKbd = nullptr;

        std::atomic<float>* mixOscA = nullptr;
        std::atomic<float>* mixOscB = nullptr;
        std::atomic<float>* mixNoise = nullptr;

        std::atomic<float>* filterCutoff = nullptr;
        std::atomic<float>* filterRes = nullptr;
        std::atomic<float>* filterEnvAmt = nullptr;
        std::atomic<float>* filterKbd = nullptr;
        std::atomic<float>* filterAttack = nullptr;
        std::atomic<float>* filterDecay = nullptr;
        std::atomic<float>* filterSustain = nullptr;
        std::atomic<float>* filterRelease = nullptr;

        std::atomic<float>* ampAttack = nullptr;
        std::atomic<float>* ampDecay = nullptr;
        std::atomic<float>* ampSustain = nullptr;
        std::atomic<float>* ampRelease = nullptr;

        std::atomic<float>* fxChorusOn = nullptr;
        std::atomic<float>* fxChorusMix = nullptr;
        std::atomic<float>* fxDelayOn = nullptr;
        std::atomic<float>* fxDelayTime = nullptr;
        std::atomic<float>* fxDelayFeedback = nullptr;
        std::atomic<float>* fxDelayMix = nullptr;
        std::atomic<float>* fxReverbOn = nullptr;
        std::atomic<float>* fxReverbSize = nullptr;
        std::atomic<float>* fxReverbMix = nullptr;
    } raw;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(ProphetXAudioProcessor)
};

} // namespace prophetx
