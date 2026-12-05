#pragma once

#include "dsp/BrassSynth.h"
#include "../../src/dsp/DspSafety.h"
#include "../../src/dsp/MidiFilePlayer.h"
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>

class PhysixBrassAudioProcessor final : public juce::AudioProcessor
{
public:
    PhysixBrassAudioProcessor();
    ~PhysixBrassAudioProcessor() override = default;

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

    int getNumPrograms() override { return static_cast<int>(physix_brass::kBrassPresets.size()); }
    int getCurrentProgram() override { return currentPresetIndex_; }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts_; }
    juce::MidiKeyboardState&            getKeyboardState() noexcept { return keyboardState_; }
    physix::MidiFilePlayer&             getMidiPlayer() noexcept { return midiPlayer_; }

    physix_brass::BrassTelemetry getTelemetrySnapshot() const;
    physix_brass::BrassParams    readCurrentParams() const;

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    juce::AudioProcessorValueTreeState apvts_;
    juce::MidiKeyboardState            keyboardState_;
    physix::MidiFilePlayer             midiPlayer_;
    physix_brass::BrassSynth           synth_;

    static_assert(std::atomic<float>::is_always_lock_free, "APVTS atomic<float> must be lock-free");
    std::atomic<float>* pInstrument_     = nullptr;
    std::atomic<float>* pBreathPressure_ = nullptr;
    std::atomic<float>* pLipTension_     = nullptr;
    std::atomic<float>* pCuivreDrive_    = nullptr;
    std::atomic<float>* pEnsembleSpread_ = nullptr;
    std::atomic<float>* pAttackSec_      = nullptr;
    std::atomic<float>* pReleaseSec_     = nullptr;
    std::atomic<float>* pVibratoRate_    = nullptr;
    std::atomic<float>* pVibratoDepth_   = nullptr;
    std::atomic<float>* pFlareBright_    = nullptr;
    std::atomic<float>* pSlideGlideSec_  = nullptr;
    std::atomic<float>* pRoomMix_        = nullptr;
    std::atomic<float>* pMasterGain_     = nullptr;

    physix::MidiFilePlayer::BlockEvents                  midiPlayerEvents_{};
    physix_rt::TripleBuffer<physix_brass::BrassTelemetry> telemetryBuffer_{};
    int                                                  currentPresetIndex_ = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(PhysixBrassAudioProcessor)
};
