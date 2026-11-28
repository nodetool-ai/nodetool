#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>

#include "DSP/BassCompressor.h"
#include "DSP/BassModelParams.h"
#include "DSP/BassVoiceEngine.h"
#include "DSP/CabinetModel.h"
#include "DSP/StudioEffects.h"
#include "DSP/TubeAmpModel.h"

#include <array>
#include <atomic>

class BassXAudioProcessor : public juce::AudioProcessor
{
public:
    static constexpr int kScopeSize = 512;

    BassXAudioProcessor();
    ~BassXAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;

    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "BassX"; }

    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 3.5; }

    int getNumPrograms() override;
    int getCurrentProgram() override;
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    // Parameter management & Presets
    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }
    const std::vector<bassx::dsp::BassPreset>& getPresets() const noexcept { return presets; }
    void applyPreset(int index);
    int getCurrentPresetIndex() const noexcept { return currentPresetIndex.load(); }

    // Interactive fretboard / keyboard auditioning
    juce::MidiKeyboardState& getKeyboardState() noexcept { return keyboardState; }
    void triggerNoteFromUI(int midiNote, float velocity);
    void releaseNoteFromUI(int midiNote);

    // Telemetry for Studio UI (lock-free atomic reads)
    struct TelemetrySnapshot
    {
        std::array<float, bassx::dsp::BassVoiceEngine::kNumStrings> stringAmp {};
        std::array<int, bassx::dsp::BassVoiceEngine::kNumStrings> stringFret {};
        std::array<bool, bassx::dsp::BassVoiceEngine::kNumStrings> stringHeld {};
        float outputPeakL = 0.0f;
        float outputPeakR = 0.0f;
        float compGainReductionDb = 0.0f;
    };

    TelemetrySnapshot getTelemetry() const noexcept;
    void copyScopeBuffer(std::array<float, kScopeSize>& dest) const noexcept;

    // Parameter ID constants
    struct ParamIDs
    {
        static constexpr const char* bassType      = "bassType";
        static constexpr const char* playStyle     = "playStyle";
        static constexpr const char* stringType    = "stringType";
        static constexpr const char* pluckPosition = "pluckPosition";
        static constexpr const char* brightness    = "brightness";
        static constexpr const char* sustain       = "sustain";
        static constexpr const char* fretBuzz      = "fretBuzz";
        static constexpr const char* stringAge     = "stringAge";
        static constexpr const char* fingerNoise   = "fingerNoise";
        static constexpr const char* bodyResonance = "bodyResonance";
        static constexpr const char* slideTimeMs   = "slideTimeMs";

        static constexpr const char* pickupBlend   = "pickupBlend";
        static constexpr const char* toneKnob      = "toneKnob";
        static constexpr const char* pickupHeight  = "pickupHeight";
        static constexpr const char* activeBass    = "activeBass";
        static constexpr const char* activeMid     = "activeMid";
        static constexpr const char* activeTreble  = "activeTreble";

        static constexpr const char* subOctave     = "subOctave";
        static constexpr const char* compAmount    = "compAmount";
        static constexpr const char* compPunch     = "compPunch";

        static constexpr const char* ampModel      = "ampModel";
        static constexpr const char* ampDrive      = "ampDrive";
        static constexpr const char* ampBass       = "ampBass";
        static constexpr const char* ampMid        = "ampMid";
        static constexpr const char* ampTreble     = "ampTreble";
        static constexpr const char* ultraLo       = "ultraLo";
        static constexpr const char* ultraHi       = "ultraHi";

        static constexpr const char* cabinetType   = "cabinetType";
        static constexpr const char* cabMix        = "cabMix";
        static constexpr const char* chorusMix     = "chorusMix";
        static constexpr const char* roomMix       = "roomMix";
        static constexpr const char* masterGain    = "masterGain";
    };

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();
    bassx::dsp::BassParameters readParameters() const noexcept;

private:
    void handleMidiMessage(const juce::MidiMessage& msg, const bassx::dsp::BassParameters& params) noexcept;

    juce::AudioProcessorValueTreeState apvts;
    std::vector<bassx::dsp::BassPreset> presets;
    std::atomic<int> currentPresetIndex { 0 };

    // Cached atomic parameter pointers for zero-overhead real-time audio reads
    std::atomic<float>* pBassType = nullptr;
    std::atomic<float>* pPlayStyle = nullptr;
    std::atomic<float>* pStringType = nullptr;
    std::atomic<float>* pPluckPosition = nullptr;
    std::atomic<float>* pBrightness = nullptr;
    std::atomic<float>* pSustain = nullptr;
    std::atomic<float>* pFretBuzz = nullptr;
    std::atomic<float>* pStringAge = nullptr;
    std::atomic<float>* pFingerNoise = nullptr;
    std::atomic<float>* pBodyResonance = nullptr;
    std::atomic<float>* pSlideTimeMs = nullptr;

    std::atomic<float>* pPickupBlend = nullptr;
    std::atomic<float>* pToneKnob = nullptr;
    std::atomic<float>* pPickupHeight = nullptr;
    std::atomic<float>* pActiveBass = nullptr;
    std::atomic<float>* pActiveMid = nullptr;
    std::atomic<float>* pActiveTreble = nullptr;

    std::atomic<float>* pSubOctave = nullptr;
    std::atomic<float>* pCompAmount = nullptr;
    std::atomic<float>* pCompPunch = nullptr;

    std::atomic<float>* pAmpModel = nullptr;
    std::atomic<float>* pAmpDrive = nullptr;
    std::atomic<float>* pAmpBass = nullptr;
    std::atomic<float>* pAmpMid = nullptr;
    std::atomic<float>* pAmpTreble = nullptr;
    std::atomic<float>* pUltraLo = nullptr;
    std::atomic<float>* pUltraHi = nullptr;

    std::atomic<float>* pCabinetType = nullptr;
    std::atomic<float>* pCabMix = nullptr;
    std::atomic<float>* pChorusMix = nullptr;
    std::atomic<float>* pRoomMix = nullptr;
    std::atomic<float>* pMasterGain = nullptr;

    // DSP Signal Chain
    bassx::dsp::BassVoiceEngine voiceEngine;
    bassx::dsp::AnalogSubOctaver subOctaver;
    bassx::dsp::BassCompressor compressor;
    bassx::dsp::TubeAmpModel tubeAmp;
    bassx::dsp::CabinetModel cabinet;
    bassx::dsp::StudioMasterChain masterChain;

    juce::MidiKeyboardState keyboardState;

    // Lock-free telemetry atomics
    std::array<std::atomic<float>, bassx::dsp::BassVoiceEngine::kNumStrings> teleStringAmp;
    std::array<std::atomic<int>, bassx::dsp::BassVoiceEngine::kNumStrings> teleStringFret;
    std::array<std::atomic<bool>, bassx::dsp::BassVoiceEngine::kNumStrings> teleStringHeld;
    std::atomic<float> telePeakL { 0.0f };
    std::atomic<float> telePeakR { 0.0f };
    std::atomic<float> teleCompGR { 0.0f };

    std::array<std::atomic<float>, kScopeSize> scopeRing;
    std::atomic<int> scopeWritePos { 0 };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(BassXAudioProcessor)
};
