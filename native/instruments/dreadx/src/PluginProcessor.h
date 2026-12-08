#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include "synth/DreadEngine.h"
#include "synth/DreadPresets.h"

#include <array>
#include <atomic>
#include <cstdint>

struct DreadUiMidiEvent {
    int note = 60;
    float velocity = 0.0f;
    bool isOn = false;
};

template <size_t Capacity>
class DreadUiMidiSpscQueue {
    static_assert((Capacity & (Capacity - 1)) == 0, "Capacity must be a power of two");

public:
    bool push(const DreadUiMidiEvent& ev) noexcept {
        const uint32_t w = writeIdx.load(std::memory_order_relaxed);
        const uint32_t next = (w + 1u) & kMask;
        if (next == readIdx.load(std::memory_order_acquire))
            return false;
        ring[w] = ev;
        writeIdx.store(next, std::memory_order_release);
        return true;
    }

    bool pop(DreadUiMidiEvent& out) noexcept {
        const uint32_t r = readIdx.load(std::memory_order_relaxed);
        if (r == writeIdx.load(std::memory_order_acquire))
            return false;
        out = ring[r];
        readIdx.store((r + 1u) & kMask, std::memory_order_release);
        return true;
    }

private:
    static constexpr uint32_t kMask = static_cast<uint32_t>(Capacity - 1);
    std::array<DreadUiMidiEvent, Capacity> ring{};
    std::atomic<uint32_t> writeIdx{0u};
    std::atomic<uint32_t> readIdx{0u};
};

class DreadXAudioProcessor : public juce::AudioProcessor {
public:
    DreadXAudioProcessor();
    ~DreadXAudioProcessor() override = default;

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

    int getNumPrograms() override { return dreadx::kNumPresets; }
    int getCurrentProgram() override { return currentProgramIndex.load(std::memory_order_relaxed); }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }
    const dreadx::DreadEngine& getEngine() const noexcept { return engine; }
    dreadx::DreadEngine& getEngine() noexcept { return engine; }

    // Lock-free SPSC UI virtual keyboard note injection
    void injectUiNoteOn(int midiNote, float velocity);
    void injectUiNoteOff(int midiNote);

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    struct CachedParamPtrs {
        std::atomic<float>* mode = nullptr;
        std::atomic<float>* dread = nullptr;
        std::atomic<float>* droneHold = nullptr;
        std::atomic<float>* layerMetal = nullptr;
        std::atomic<float>* layerDrone = nullptr;
        std::atomic<float>* layerTexture = nullptr;
        std::atomic<float>* bowPressure = nullptr;
        std::atomic<float>* sloshWarp = nullptr;
        std::atomic<float>* dissonance = nullptr;
        std::atomic<float>* metallicDecay = nullptr;
        std::atomic<float>* tapeCorrupt = nullptr;
        std::atomic<float>* abyssSize = nullptr;
        std::atomic<float>* ghostShift = nullptr;
        std::atomic<float>* fxMix = nullptr;
        std::atomic<float>* abyssFreeze = nullptr;
        std::atomic<float>* textureType = nullptr;
        std::atomic<float>* attack = nullptr;
        std::atomic<float>* masterGain = nullptr;
    };

    void cacheParameterPointers() noexcept;
    dreadx::DreadParams readCurrentParams() const noexcept;
    void applyPresetToAPVTS(const dreadx::DreadParams& p);
    void handleMidiMessage(const juce::MidiMessage& msg) noexcept;

    juce::AudioProcessorValueTreeState apvts;
    CachedParamPtrs paramPtrs;
    dreadx::DreadEngine engine;
    std::atomic<int> currentProgramIndex{0};

    DreadUiMidiSpscQueue<256> uiMidiQueue;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DreadXAudioProcessor)
};
