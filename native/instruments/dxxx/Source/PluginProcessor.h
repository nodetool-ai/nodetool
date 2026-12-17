#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>
#include "DSP/SynthEngine.h"
#include "UI/MidiDemoPlayer.h"
#include "UI/HostNoteDisplay.h"
#include <array>
#include <atomic>
#include <functional>
#include <mutex>
#include <vector>

class DXXXAudioProcessor : public juce::AudioProcessor,
                           private juce::MidiKeyboardStateListener {
public:
    DXXXAudioProcessor();
    ~DXXXAudioProcessor() override;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;
    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "DXXX"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 3.0; }

    int getNumPrograms() override;
    int getCurrentProgram() override;
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int index, const juce::String& newName) override;

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    const std::vector<dxxx::DXXXPatch>& getPresetBank() const { return presetBank_; }
    void loadPreset(int index);
    int  loadSysExFile(const juce::File& file);

    dxxx::DXXXPatch getCurrentPatchCopy() const;
    void applyPatchEdit(const std::function<void(dxxx::DXXXPatch&)>& mutator);

    void toggleDemoSong(dxxx::MidiDemoPlayer::DemoSong song);
    bool isDemoPlaying() const { return demoPlayer_.isPlaying(); }
    dxxx::MidiDemoPlayer::DemoSong getCurrentDemoSong() const { return demoPlayer_.getCurrentSong(); }

    void setUiSustainPedal(bool down);

    dxxx::SynthEngine& getEngine() { return engine_; }
    const dxxx::SynthEngine& getEngine() const { return engine_; }
    juce::MidiKeyboardState& getKeyboardState() { return keyboardState_; }
    const HostHeldNotes& getHostHeldNotes() const { return hostHeldNotes_; }
    juce::AudioProcessorValueTreeState& getAPVTS() { return apvts_; }

    uint32_t getPatchRevision() const { return patchRevision_.load(std::memory_order_relaxed); }

private:
    static constexpr int kStateSchemaVersion = 1;

    struct UiMidiEvent {
        bool isNoteOn = false;
        int note = 60;
        int velocity = 0;
    };

    // MidiKeyboardStateListener (called on UI thread; pushes lock-free to audio thread)
    void handleNoteOn(juce::MidiKeyboardState*, int midiChannel, int midiNoteNumber, float velocity) override;
    void handleNoteOff(juce::MidiKeyboardState*, int midiChannel, int midiNoteNumber, float velocity) override;

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();
    void cacheParameterPointers();
    void syncPatchToAPVTS(const dxxx::DXXXPatch& p);
    void pullAPVTSIntoPatch(dxxx::DXXXPatch& p) const noexcept;
    void publishPatchToAudio(const dxxx::DXXXPatch& p);

    static void serializePatchToXml(const dxxx::DXXXPatch& p, juce::XmlElement& parent);
    static bool deserializePatchFromXml(const juce::XmlElement& parent, dxxx::DXXXPatch& outPatch);

    juce::AudioProcessorValueTreeState apvts_;
    dxxx::SynthEngine engine_;
    dxxx::MidiDemoPlayer demoPlayer_;
    juce::MidiKeyboardState keyboardState_;
    HostHeldNotes hostHeldNotes_;

    // Cached raw APVTS atomic pointers (all 16 parameters)
    std::atomic<float>* pDacMode_       = nullptr;
    std::atomic<float>* pStereoSpread_  = nullptr;
    std::atomic<float>* pVibRate_       = nullptr;
    std::atomic<float>* pVibDepth_      = nullptr;
    std::atomic<float>* pVibStereo_     = nullptr;
    std::atomic<float>* pPreampDrive_   = nullptr;
    std::atomic<float>* pPreampBass_    = nullptr;
    std::atomic<float>* pPreampTreble_  = nullptr;
    std::atomic<float>* pCabSimEnabled_ = nullptr;
    std::atomic<float>* pChorusRate_    = nullptr;
    std::atomic<float>* pChorusDepth_   = nullptr;
    std::atomic<float>* pChorusMix_     = nullptr;
    std::atomic<float>* pReverbSize_    = nullptr;
    std::atomic<float>* pReverbDamp_    = nullptr;
    std::atomic<float>* pReverbMix_     = nullptr;
    std::atomic<float>* pMasterVolume_  = nullptr;

    // Non-RT patch shadow + lock-free SPSC queue to audio thread (zero locks/allocs in processBlock)
    mutable std::mutex uiPatchMutex_;
    dxxx::DXXXPatch uiPatch_;
    // Lock-free triple buffer: the producer owns slot back_, the consumer owns slot front_,
    // and patchMid_ holds the third slot index plus a dirty bit (kPatchDirty). The audio
    // thread always ends up with the latest published patch, however many edits happen.
    static constexpr uint32_t kPatchDirty = 4u;
    std::array<dxxx::DXXXPatch, 3> patchSlots_{};
    uint32_t patchBack_ = 0;   // producer only (under uiPatchMutex_)
    uint32_t patchFront_ = 2;  // consumer only (audio thread, or prepareToPlay)
    std::atomic<uint32_t> patchMid_{1};
    std::atomic<uint32_t> patchRevision_{1};

    // Lock-free SPSC queue for UI keyboard events (replaces MidiKeyboardState mutex in processBlock)
    static constexpr uint32_t kUiMidiQueueSize = 256;
    std::array<UiMidiEvent, kUiMidiQueueSize> uiMidiQueue_{};
    std::atomic<uint32_t> uiMidiWrite_{0};
    std::atomic<uint32_t> uiMidiRead_{0};

    // Pre-allocated scratch buffers for mono downmix
    std::vector<float> monoScratchL_;
    std::vector<float> monoScratchR_;

    std::vector<dxxx::DXXXPatch> presetBank_;
    int currentPresetIdx_ = 0;
    double currentSampleRate_ = 44100.0;
    std::atomic<bool> syncingFromPreset_{false};
    std::atomic<int> uiSustainRequest_{-1};

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DXXXAudioProcessor)
};
