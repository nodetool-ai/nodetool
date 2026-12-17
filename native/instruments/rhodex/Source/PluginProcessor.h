#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>

#include "DSP/RhodesParameters.h"
#include "DSP/VintageEffects.h"

#include <array>
#include <atomic>

class RhodexAudioProcessor : public juce::AudioProcessor,
                             private juce::MidiKeyboardStateListener {
public:
    RhodexAudioProcessor();
    ~RhodexAudioProcessor() override;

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

    int getNumPrograms() override;
    int getCurrentProgram() override;
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int index, const juce::String& newName) override;

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    void loadFactoryPreset(int index);

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }
    juce::MidiKeyboardState& getKeyboardState() noexcept { return keyboardState; }
    // Notes held by host MIDI (written on audio thread, read by the editor for display)
    const std::array<std::atomic<bool>, 128>& getHostHeldNotes() const noexcept { return hostHeldNotes; }

    // Lock-free telemetry for UI oscilloscope & indicators
    static constexpr int kScopeSize = 512;
    void copyScopeBuffer(std::array<float, kScopeSize>& destL, std::array<float, kScopeSize>& destR) const noexcept;
    float getPeakL() const noexcept { return meterPeakL.load(std::memory_order_relaxed); }
    float getPeakR() const noexcept { return meterPeakR.load(std::memory_order_relaxed); }
    float getLampL() const noexcept { return lampL.load(std::memory_order_relaxed); }
    float getLampR() const noexcept { return lampR.load(std::memory_order_relaxed); }
    int   getActiveVoices() const noexcept { return activeVoices.load(std::memory_order_relaxed); }
    bool  isSustainPedalDown() const noexcept { return sustainDown.load(std::memory_order_relaxed); }
    bool  isTremoloEnabled() const noexcept { return tremoloEnabledAtomic.load(std::memory_order_relaxed); }

private:
    static constexpr int kStateSchemaVersion = 1;

    struct UiMidiEvent {
        bool isNoteOn = false;
        int note = 60;
        float velocity = 0.0f;
    };

    void handleNoteOn(juce::MidiKeyboardState*, int midiChannel, int midiNoteNumber, float velocity) override;
    void handleNoteOff(juce::MidiKeyboardState*, int midiChannel, int midiNoteNumber, float velocity) override;

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();
    rhodex::RhodesParams readParamsFromAPVTS() const noexcept;

    juce::AudioProcessorValueTreeState apvts;
    juce::MidiKeyboardState keyboardState;
    std::array<std::atomic<bool>, 128> hostHeldNotes{};
    rhodex::dsp::RhodexEngine engine;
    double currentSampleRate = 44100.0;
    int currentPresetIndex = 0;

    // Lock-free SPSC queue for UI keyboard events
    static constexpr uint32_t kUiMidiQueueSize = 256;
    std::array<UiMidiEvent, kUiMidiQueueSize> uiMidiQueue{};
    std::atomic<uint32_t> uiMidiWrite{ 0 };
    std::atomic<uint32_t> uiMidiRead{ 0 };

    // Raw atomic parameter pointers for zero-allocation audio-thread reads
    std::atomic<float>* pModel = nullptr;
    std::atomic<float>* pVoicing = nullptr;
    std::atomic<float>* pBark = nullptr;
    std::atomic<float>* pBell = nullptr;
    std::atomic<float>* pHammerHardness = nullptr;
    std::atomic<float>* pDecay = nullptr;
    std::atomic<float>* pRelease = nullptr;
    std::atomic<float>* pMechNoise = nullptr;
    std::atomic<float>* pAge = nullptr;
    std::atomic<float>* pStereoWidth = nullptr;
    std::atomic<float>* pVelocityCurve = nullptr;

    std::atomic<float>* pBass = nullptr;
    std::atomic<float>* pMid = nullptr;
    std::atomic<float>* pTreble = nullptr;
    std::atomic<float>* pTubeDrive = nullptr;
    std::atomic<float>* pCabType = nullptr;

    std::atomic<float>* pTremoloOn = nullptr;
    std::atomic<float>* pTremoloRate = nullptr;
    std::atomic<float>* pTremoloDepth = nullptr;
    std::atomic<float>* pTremoloStereo = nullptr;

    std::atomic<float>* pPhaserOn = nullptr;
    std::atomic<float>* pPhaserRate = nullptr;
    std::atomic<float>* pPhaserDepth = nullptr;
    std::atomic<float>* pPhaserFeedback = nullptr;
    std::atomic<float>* pPhaserMix = nullptr;

    std::atomic<float>* pChorusOn = nullptr;
    std::atomic<float>* pChorusRate = nullptr;
    std::atomic<float>* pChorusDepth = nullptr;
    std::atomic<float>* pChorusMix = nullptr;

    std::atomic<float>* pReverbOn = nullptr;
    std::atomic<float>* pReverbMix = nullptr;
    std::atomic<float>* pReverbSize = nullptr;
    std::atomic<float>* pReverbDamping = nullptr;

    std::atomic<float>* pVolume = nullptr;

    // Lock-free scope & metering
    std::array<std::atomic<float>, kScopeSize> scopeL{};
    std::array<std::atomic<float>, kScopeSize> scopeR{};
    std::atomic<int> scopeWritePos{ 0 };
    std::atomic<float> meterPeakL{ 0.0f };
    std::atomic<float> meterPeakR{ 0.0f };
    std::atomic<float> lampL{ 0.5f };
    std::atomic<float> lampR{ 0.5f };
    std::atomic<int> activeVoices{ 0 };
    std::atomic<bool> sustainDown{ false };
    std::atomic<bool> tremoloEnabledAtomic{ true };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(RhodexAudioProcessor)
};
