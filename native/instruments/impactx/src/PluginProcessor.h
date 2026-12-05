#pragma once

#include "synth/ImpactEngine.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <array>
#include <atomic>

namespace impactx
{

class ImpactXAudioProcessor : public juce::AudioProcessor
{
public:
    ImpactXAudioProcessor();
    ~ImpactXAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;

    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "IMPACTX"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 4.5; }

    int getNumPrograms() override { return kNumPresets; }
    int getCurrentProgram() override { return currentPreset_.load(std::memory_order_relaxed); }
    void setCurrentProgram(int index) override { applyFactoryPreset(index); }
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    // Factory presets & pad selection
    void applyFactoryPreset(int presetIndex);
    int getSelectedPad() const noexcept { return selectedPad_.load(std::memory_order_relaxed); }
    void setSelectedPad(int padIndex) noexcept;

    // UI -> Audio thread lock-free audition triggers
    void triggerPadFromUI(int padIndex, float velocity = 0.90f) noexcept;

    // Step sequencer editing
    StepPattern getStepPatternCopy() const;
    void cycleSequencerStep(int padIndex, int stepIndex);
    void setSequencerStep(int padIndex, int stepIndex, float velocity);
    void clearSequencerLane(int padIndex);
    void resetSequencerPattern();

    // Live UI telemetry snapshot & editor visibility gating
    TelemetrySnapshot getTelemetrySnapshot() const noexcept;
    void setEditorOpen(bool open) noexcept { engine_.setTelemetryEnabled(open); }

    // Parameter ID helpers
    static juce::String padParamId(int padIndex, const char* suffix);

    juce::AudioProcessorValueTreeState apvts;

private:
    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();
    void syncParametersToEngine() noexcept;

    struct PadParamPtrs
    {
        std::atomic<float>* tune = nullptr;
        std::atomic<float>* decay = nullptr;
        std::atomic<float>* punch = nullptr;
        std::atomic<float>* flam = nullptr;
        std::atomic<float>* drive = nullptr;
        std::atomic<float>* pan = nullptr;
        std::atomic<float>* send = nullptr;
        std::atomic<float>* level = nullptr;
        std::atomic<float>* mute = nullptr;
        std::atomic<float>* solo = nullptr;
        std::atomic<float>* character = nullptr;
    };

    std::array<PadParamPtrs, kNumPads> padParamPtrs_{};
    std::atomic<float>* stageSpacePtr_ = nullptr;
    std::atomic<float>* subWeightPtr_ = nullptr;
    std::atomic<float>* slamCompPtr_ = nullptr;
    std::atomic<float>* stageSizePtr_ = nullptr;
    std::atomic<float>* stageMixPtr_ = nullptr;
    std::atomic<float>* outputGainPtr_ = nullptr;
    std::atomic<float>* chromaTargetPtr_ = nullptr;
    std::atomic<float>* bpmPtr_ = nullptr;
    std::atomic<float>* intensityPtr_ = nullptr;
    std::atomic<float>* seqPlayPtr_ = nullptr;

    ImpactEngine engine_;
    std::atomic<int> currentPreset_{ 0 };
    std::atomic<int> selectedPad_{ 0 };

    // Lock-free SPSC ring buffer for UI pad hits
    struct UiTriggerEvent
    {
        int padIndex = 0;
        float velocity = 0.9f;
    };
    static constexpr int kTriggerQueueSize = 64;
    std::array<UiTriggerEvent, kTriggerQueueSize> triggerQueue_{};
    std::atomic<int> triggerWrite_{ 0 };
    std::atomic<int> triggerRead_{ 0 };

    // Lock-free atomic sequencer pattern bridge (zero SpinLock on audio thread)
    std::array<std::array<std::atomic<float>, kNumSteps>, kNumPads> sharedPatternAtomic_{};
    std::atomic<bool> patternDirty_{ false };

    // Lock-free wait-free triple-buffered telemetry snapshot
    static constexpr int kTelemetryDirty = 4;   // set by the writer when a new snapshot is published
    static constexpr int kTelemetryIdxMask = 3;
    std::array<TelemetrySnapshot, 3> telemetrySlots_{};
    int telemetryWriteIdx_ = 0;
    mutable std::atomic<int> telemetrySharedIdx_{ 1 };
    mutable int telemetryReadIdx_ = 2;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(ImpactXAudioProcessor)
};

} // namespace impactx
