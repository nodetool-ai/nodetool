#pragma once

#include "dsp/DspSafety.h"
#include "dsp/MidiFilePlayer.h"
#include "dsp/PianoPresets.h"
#include "dsp/PianoSynth.h"
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>
#include <juce_dsp/juce_dsp.h>
#include <mutex>
#if NT_JUCE_IN_PROCESS
#include "nt/FrozenConvolution.h"
#endif

class PhysixPianoAudioProcessor final : public juce::AudioProcessor
{
public:
    PhysixPianoAudioProcessor();
    ~PhysixPianoAudioProcessor() override = default;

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
    double getTailLengthSeconds() const override { return 4.0; }

    int getNumPrograms() override { return static_cast<int>(physix::kFactoryPresets.size()); }
    int getCurrentProgram() override { return currentPresetIndex_; }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts_; }
    juce::MidiKeyboardState&            getKeyboardState() noexcept { return keyboardState_; }
    physix::MidiFilePlayer&             getMidiPlayer() noexcept { return midiPlayer_; }

    physix::SynthTelemetry getTelemetrySnapshot() const;
    physix::PianoParams    readCurrentParams() const;
    bool                   isMidiSustainActive() const noexcept { return midiSustainDown_.load(); }

    void         loadDefaultSpruceIR();
    bool         loadCustomIR(const juce::File& file);
    juce::String getLoadedIRName() const;

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    juce::AudioProcessorValueTreeState apvts_;
    juce::MidiKeyboardState            keyboardState_;
    physix::MidiFilePlayer             midiPlayer_;
    physix::PianoSynth                 synth_;

    // Dual partitioned convolution:
    //  1. 2D FDTD Spruce Soundboard (or user-loaded .wav IR)
    //  2. 88-String Sympathetic Open-Harp IR (smoothly gated by sustain pedal & sympatheticLevel)
#if NT_JUCE_IN_PROCESS
    nt::FrozenConvolution soundboardConv_, sympatheticConv_;
#else
    juce::dsp::Convolution soundboardConv_, sympatheticConv_;
#endif
    juce::AudioBuffer<float>           convScratch_;
    juce::AudioBuffer<float>           sympScratch_;
    float                              sympPedalEnv_ = 0.0f;
    mutable std::mutex                 irNameMutex_;
    juce::String                       loadedIRName_{ "2D Spruce FDTD IR" };

    // Cached lock-free APVTS parameter pointers (populated once in constructor; zero per-block lookups)
    static_assert(std::atomic<float>::is_always_lock_free, "APVTS atomic<float> must be lock-free");
    std::atomic<float>* pParadigm_        = nullptr;
    std::atomic<float>* pWgInterp_        = nullptr;
    std::atomic<float>* pHammerStiffness_ = nullptr;
    std::atomic<float>* pHammerNonlin_    = nullptr;
    std::atomic<float>* pHammerHyst_      = nullptr;
    std::atomic<float>* pStrikePos_       = nullptr;
    std::atomic<float>* pInharmonicity_   = nullptr;
    std::atomic<float>* pAirDamping_      = nullptr;
    std::atomic<float>* pViscoLoss_       = nullptr;
    std::atomic<float>* pUnisonDetune_    = nullptr;
    std::atomic<float>* pFdtdOversample_  = nullptr;
    std::atomic<float>* pBoardMix_        = nullptr;
    std::atomic<float>* pBoardDecay_      = nullptr;
    std::atomic<float>* pSympathetic_     = nullptr;
    std::atomic<float>* pSustain_         = nullptr;
    std::atomic<float>* pIrEnabled_       = nullptr;
    std::atomic<float>* pMasterGain_      = nullptr;

    physix::MidiFilePlayer::BlockEvents            midiPlayerEvents_{};
    physix_rt::TripleBuffer<physix::SynthTelemetry> telemetryBuffer_{};
    std::atomic<bool>                              midiSustainDown_{ false };
    int                                            currentPresetIndex_ = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(PhysixPianoAudioProcessor)
};
