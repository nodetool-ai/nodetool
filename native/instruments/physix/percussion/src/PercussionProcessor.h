#pragma once

#include "dsp/PercussionSynth.h"
#include "../../src/dsp/DspSafety.h"
#include "../../src/dsp/MidiFilePlayer.h"
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>

class PhysixPercussionAudioProcessor final : public juce::AudioProcessor
{
public:
    PhysixPercussionAudioProcessor();
    ~PhysixPercussionAudioProcessor() override = default;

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

    int getNumPrograms() override { return static_cast<int>(physix_perc::kPercPresets.size()); }
    int getCurrentProgram() override { return currentPresetIndex_; }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts_; }
    juce::MidiKeyboardState&            getKeyboardState() noexcept { return keyboardState_; }
    physix::MidiFilePlayer&             getMidiPlayer() noexcept { return midiPlayer_; }

    physix_perc::PercTelemetry getTelemetrySnapshot() const;
    physix_perc::PercParams    readCurrentParams() const;

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    juce::AudioProcessorValueTreeState apvts_;
    juce::MidiKeyboardState            keyboardState_;
    physix::MidiFilePlayer             midiPlayer_;
    physix_perc::PercussionSynth       synth_;

    static_assert(std::atomic<float>::is_always_lock_free, "APVTS atomic<float> must be lock-free");
    std::atomic<float>* pGeometry_       = nullptr;
    std::atomic<float>* pMalletHardness_ = nullptr;
    std::atomic<float>* pMalletNonlin_   = nullptr;
    std::atomic<float>* pStrikePosition_ = nullptr;
    std::atomic<float>* pMalletMass_     = nullptr;
    std::atomic<float>* pNonlinTension_  = nullptr;
    std::atomic<float>* pInharmonicWarp_ = nullptr;
    std::atomic<float>* pDamping_        = nullptr;
    std::atomic<float>* pSnareWireMix_   = nullptr;
    std::atomic<float>* pResonatorMix_   = nullptr;
    std::atomic<float>* pMotorRate_      = nullptr;
    std::atomic<float>* pRoomMix_        = nullptr;
    std::atomic<float>* pMasterGain_     = nullptr;

    physix::MidiFilePlayer::BlockEvents                midiPlayerEvents_{};
    physix_rt::TripleBuffer<physix_perc::PercTelemetry> telemetryBuffer_{};
    int                                                currentPresetIndex_ = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(PhysixPercussionAudioProcessor)
};
