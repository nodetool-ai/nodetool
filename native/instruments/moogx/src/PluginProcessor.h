#pragma once

#include "synth/MoogParams.h"
#include "synth/MoogPresets.h"
#include "synth/MoogSynth.h"

#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_processors/juce_audio_processors.h>
#include <array>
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

    // Lock-free held-note state for the editor keyboard (written on the audio thread)
    bool isNoteHeldForUi(int midiNote) const noexcept
    {
        return midiNote >= 0 && midiNote < 128
            && uiHeldNotes_[static_cast<size_t>(midiNote)].load(std::memory_order_relaxed);
    }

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
    std::array<std::atomic<bool>, 128> uiHeldNotes_ {};
    std::atomic<int> currentPreset_ { 0 };
    std::atomic<float> pitchBendNorm_ { 0.0f };
    double sampleRate_ = 48000.0;

    // Cached atomic APVTS parameter pointers (all 52 parameters, zero lookups on audio thread)
    static_assert(std::atomic<float>::is_always_lock_free, "APVTS atomics must be lock-free");
    std::atomic<float>* pMasterTune_ = nullptr;
    std::atomic<float>* pGlideTime_ = nullptr;
    std::atomic<float>* pGlideOn_ = nullptr;
    std::atomic<float>* pDecaySwitchOn_ = nullptr;
    std::atomic<float>* pModMix_ = nullptr;
    std::atomic<float>* pModWheel_ = nullptr;
    std::atomic<float>* pOscModOn_ = nullptr;
    std::atomic<float>* pFilterModOn_ = nullptr;
    std::atomic<float>* pLfoRate_ = nullptr;
    std::atomic<float>* pModAltSource_ = nullptr;
    std::atomic<float>* pAnalogDrift_ = nullptr;

    std::atomic<float>* pOsc1Range_ = nullptr;
    std::atomic<float>* pOsc1Wave_ = nullptr;
    std::atomic<float>* pOsc2Range_ = nullptr;
    std::atomic<float>* pOsc2Freq_ = nullptr;
    std::atomic<float>* pOsc2Wave_ = nullptr;
    std::atomic<float>* pOsc3Range_ = nullptr;
    std::atomic<float>* pOsc3Freq_ = nullptr;
    std::atomic<float>* pOsc3Wave_ = nullptr;
    std::atomic<float>* pOsc3KbdCtrl_ = nullptr;

    std::atomic<float>* pMixOsc1Vol_ = nullptr;
    std::atomic<float>* pMixOsc1On_ = nullptr;
    std::atomic<float>* pMixOsc2Vol_ = nullptr;
    std::atomic<float>* pMixOsc2On_ = nullptr;
    std::atomic<float>* pMixOsc3Vol_ = nullptr;
    std::atomic<float>* pMixOsc3On_ = nullptr;
    std::atomic<float>* pMixNoiseVol_ = nullptr;
    std::atomic<float>* pMixNoiseOn_ = nullptr;
    std::atomic<float>* pNoisePink_ = nullptr;
    std::atomic<float>* pMixOverloadVol_ = nullptr;
    std::atomic<float>* pMixOverloadOn_ = nullptr;

    std::atomic<float>* pFilterCutoff_ = nullptr;
    std::atomic<float>* pFilterEmphasis_ = nullptr;
    std::atomic<float>* pFilterContour_ = nullptr;
    std::atomic<float>* pFilterKbd1_ = nullptr;
    std::atomic<float>* pFilterKbd2_ = nullptr;
    std::atomic<float>* pFilterBassComp_ = nullptr;

    std::atomic<float>* pFEnvAttack_ = nullptr;
    std::atomic<float>* pFEnvDecay_ = nullptr;
    std::atomic<float>* pFEnvSustain_ = nullptr;

    std::atomic<float>* pAEnvAttack_ = nullptr;
    std::atomic<float>* pAEnvDecay_ = nullptr;
    std::atomic<float>* pAEnvSustain_ = nullptr;

    std::atomic<float>* pMainVolume_ = nullptr;
    std::atomic<float>* pA440On_ = nullptr;
    std::atomic<float>* pVoiceMode_ = nullptr;
    std::atomic<float>* pNotePriority_ = nullptr;
    std::atomic<float>* pRetriggerMode_ = nullptr;

    std::atomic<float>* pDelayMix_ = nullptr;
    std::atomic<float>* pDelayTime_ = nullptr;
    std::atomic<float>* pDelayFeedback_ = nullptr;
    std::atomic<float>* pReverbMix_ = nullptr;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MoogXAudioProcessor)
};

} // namespace moogx
