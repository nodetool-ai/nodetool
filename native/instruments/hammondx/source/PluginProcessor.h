#pragma once

#include <JuceHeader.h>
#include "dsp/HammondEngine.h"
#include "Presets.h"
#include "ui/HostNoteDisplay.h"
#include <array>
#include <atomic>

class HammondXProcessor : public juce::AudioProcessor,
                          private juce::MidiKeyboardStateListener,
                          private juce::Timer {
public:
    HammondXProcessor();
    ~HammondXProcessor() override;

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
    int getCurrentProgram() override { return currentPresetIndex_; }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int index, const juce::String& newName) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    void loadPreset(int index);

    // Called from message thread (e.g., Editor timer) to sync audio-thread MIDI CC changes to APVTS/host
    void flushPendingMidiCcToHost();

private:
    // Message-thread flush so MIDI CC edits reach APVTS with the editor closed.
    void timerCallback() override { flushPendingMidiCcToHost(); }
public:

    juce::AudioProcessorValueTreeState& getAPVTS() { return apvts_; }
    juce::MidiKeyboardState& getKeyboardState() { return keyboardState_; }
    const HostHeldNotes& getHostHeldNotes() const { return hostHeldNotes_; }

    // Real-time lock-free telemetry for GUI
    float getHornAngle() const noexcept { return hornAngle_.load(std::memory_order_relaxed); }
    float getDrumAngle() const noexcept { return drumAngle_.load(std::memory_order_relaxed); }
    float getHornRpm() const noexcept { return hornRpm_.load(std::memory_order_relaxed); }
    float getDrumRpm() const noexcept { return drumRpm_.load(std::memory_order_relaxed); }
    float getMeterLevelL() const noexcept { return meterL_.load(std::memory_order_relaxed); }
    float getMeterLevelR() const noexcept { return meterR_.load(std::memory_order_relaxed); }

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    static constexpr int kStateSchemaVersion = 1;

    struct UiMidiEvent {
        bool isNoteOn = false;
        int channel = 1;
        int note = 60;
        float velocity = 0.0f;
    };

    void handleNoteOn(juce::MidiKeyboardState*, int midiChannel, int midiNoteNumber, float velocity) override;
    void handleNoteOff(juce::MidiKeyboardState*, int midiChannel, int midiNoteNumber, float velocity) override;

    void syncParamsFromAPVTS();
    void handleMidiMessage(const juce::MidiMessage& msg) noexcept;

    juce::AudioProcessorValueTreeState apvts_;
    juce::MidiKeyboardState keyboardState_;
    HostHeldNotes hostHeldNotes_;
    hammondx::HammondEngine engine_;

    double currentSampleRate_ = 44100.0;
    int currentPresetIndex_ = 0;

    // Sustain pedal state
    bool sustainDown_ = false;
    std::array<std::array<bool, 128>, 3> sustainedNotes_{};

    // Audio-thread-only MIDI CC override state (zero alloc / zero APVTS calls in processBlock!)
    bool audioCcLeslieActive_ = false;
    int audioCcLeslieSpeed_ = 1;
    float lastApvtsLeslieSpeed_ = -1.0f;

    bool audioCcSwellActive_ = false;
    float audioCcSwell_ = 0.86f;
    float lastApvtsSwell_ = -1.0f;

    std::array<bool, 9> audioCcDrawbarActive_{};
    std::array<float, 9> audioCcDrawbar_{};
    std::array<float, 9> lastApvtsDrawbar_{};

    // Lock-free atomic pending CC values flushed to APVTS on the message thread
    std::atomic<int> pendingCcLeslieSpeed_{-1};
    std::atomic<float> pendingCcSwell_{-1.0f};
    std::array<std::atomic<float>, 9> pendingCcDrawbar_{};

    // Lock-free SPSC queue for UI keyboard events
    static constexpr uint32_t kUiMidiQueueSize = 256;
    std::array<UiMidiEvent, kUiMidiQueueSize> uiMidiQueue_{};
    std::atomic<uint32_t> uiMidiWrite_{0};
    std::atomic<uint32_t> uiMidiRead_{0};

    // Cached atomic parameter pointers for zero-lookup audio thread sync
    std::array<std::atomic<float>*, 9> upperDrawbarParams_{};
    std::array<std::atomic<float>*, 9> lowerDrawbarParams_{};
    std::array<std::atomic<float>*, 2> pedalDrawbarParams_{};

    std::atomic<float>* percOnParam_ = nullptr;
    std::atomic<float>* percSoftParam_ = nullptr;
    std::atomic<float>* percFastParam_ = nullptr;
    std::atomic<float>* percThirdParam_ = nullptr;

    std::atomic<float>* vibratoModeParam_ = nullptr;
    std::atomic<float>* vibratoUpperParam_ = nullptr;
    std::atomic<float>* vibratoLowerParam_ = nullptr;

    std::atomic<float>* keyClickParam_ = nullptr;
    std::atomic<float>* leakageParam_ = nullptr;
    std::atomic<float>* generatorAgeParam_ = nullptr;
    std::atomic<float>* lowerFoldbackParam_ = nullptr;

    std::atomic<float>* swellParam_ = nullptr;
    std::atomic<float>* driveParam_ = nullptr;
    std::atomic<float>* bodyWarmthParam_ = nullptr;

    std::atomic<float>* leslieBypassParam_ = nullptr;
    std::atomic<float>* leslieSpeedParam_ = nullptr;
    std::atomic<float>* leslieHornLevelParam_ = nullptr;
    std::atomic<float>* leslieMicDistParam_ = nullptr;
    std::atomic<float>* leslieStereoWidthParam_ = nullptr;
    std::atomic<float>* leslieCabResParam_ = nullptr;

    std::atomic<float>* reverbMixParam_ = nullptr;
    std::atomic<float>* reverbDecayParam_ = nullptr;

    std::atomic<float>* splitEnabledParam_ = nullptr;
    std::atomic<float>* masterGainParam_ = nullptr;

    // UI Telemetry
    std::atomic<float> hornAngle_{0.0f};
    std::atomic<float> drumAngle_{0.0f};
    std::atomic<float> hornRpm_{48.0f};
    std::atomic<float> drumRpm_{41.0f};
    std::atomic<float> meterL_{0.0f};
    std::atomic<float> meterR_{0.0f};

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(HammondXProcessor)
};
