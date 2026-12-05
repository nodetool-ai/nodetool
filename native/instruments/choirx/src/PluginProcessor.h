#pragma once

#include "synth/ChoirParams.h"
#include "synth/ChoirPresets.h"
#include "synth/ChoirSynth.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>

#include <array>
#include <atomic>
#include <cstdint>

namespace choirx
{

struct UiMidiEvent
{
    enum class Type : uint8_t
    {
        NoteOn,
        NoteOff,
        SustainPedal,
        AllNotesOff
    };

    Type type = Type::NoteOff;
    int note = 60;
    float velocity = 0.0f;
    bool isOn = false;
};

template <size_t Capacity>
class UiMidiSpscQueue
{
    static_assert((Capacity & (Capacity - 1)) == 0, "Capacity must be a power of two");

public:
    bool push(const UiMidiEvent& ev) noexcept
    {
        const uint32_t w = writeIdx.load(std::memory_order_relaxed);
        const uint32_t next = (w + 1u) & kMask;
        if (next == readIdx.load(std::memory_order_acquire))
            return false;
        ring[w] = ev;
        writeIdx.store(next, std::memory_order_release);
        return true;
    }

    bool pop(UiMidiEvent& out) noexcept
    {
        const uint32_t r = readIdx.load(std::memory_order_relaxed);
        if (r == writeIdx.load(std::memory_order_acquire))
            return false;
        out = ring[r];
        readIdx.store((r + 1u) & kMask, std::memory_order_release);
        return true;
    }

private:
    static constexpr uint32_t kMask = static_cast<uint32_t>(Capacity - 1);
    std::array<UiMidiEvent, Capacity> ring {};
    std::atomic<uint32_t> writeIdx { 0u };
    std::atomic<uint32_t> readIdx { 0u };
};

class ChoirXAudioProcessor : public juce::AudioProcessor
{
public:
    ChoirXAudioProcessor();
    ~ChoirXAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;
    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "CHOIRX"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 4.5; }

    int getNumPrograms() override { return static_cast<int>(getFactoryPresets().size()); }
    int getCurrentProgram() override { return currentPresetIndex.load(std::memory_order_relaxed); }
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getApvts() noexcept { return apvts; }
    const juce::AudioProcessorValueTreeState& getApvts() const noexcept { return apvts; }
    ChoirSynth& getSynth() noexcept { return synth; }
    const ChoirSynth& getSynth() const noexcept { return synth; }

    void applyFactoryPreset(int index);
    void pushUiNoteOn(int midiNote, float velocity);
    void pushUiNoteOff(int midiNote);
    void pushUiSustainPedal(bool down);
    void pushUiAllNotesOff();

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    struct CachedParamPtrs
    {
        std::atomic<float>* voiceType = nullptr;
        std::atomic<float>* ensembleSize = nullptr;
        std::atomic<float>* vowelX = nullptr;
        std::atomic<float>* vowelY = nullptr;
        std::atomic<float>* vowelModDepth = nullptr;
        std::atomic<float>* vowelModSource = nullptr;
        std::atomic<float>* vowelModRate = nullptr;
        std::atomic<float>* tractShift = nullptr;
        std::atomic<float>* softness = nullptr;
        std::atomic<float>* effort = nullptr;
        std::atomic<float>* breath = nullptr;
        std::atomic<float>* whisper = nullptr;
        std::atomic<float>* ensembleSpread = nullptr;
        std::atomic<float>* stageWidth = nullptr;
        std::atomic<float>* vibDepth = nullptr;
        std::atomic<float>* vibRate = nullptr;
        std::atomic<float>* vibDelay = nullptr;
        std::atomic<float>* attack = nullptr;
        std::atomic<float>* decay = nullptr;
        std::atomic<float>* sustain = nullptr;
        std::atomic<float>* release = nullptr;
        std::atomic<float>* legato = nullptr;
        std::atomic<float>* glide = nullptr;
        std::atomic<float>* spaceMode = nullptr;
        std::atomic<float>* reverbSize = nullptr;
        std::atomic<float>* reverbDamp = nullptr;
        std::atomic<float>* shimmer = nullptr;
        std::atomic<float>* reverbMix = nullptr;
        std::atomic<float>* dynamics = nullptr;
        std::atomic<float>* masterVol = nullptr;
    };

    void cacheParameterPointers() noexcept;
    SynthParams readParamsFromApvts() const noexcept;
    void handleMidiMessage(const juce::MidiMessage& msg) noexcept;

    juce::AudioProcessorValueTreeState apvts;
    CachedParamPtrs paramPtrs;
    ChoirSynth synth;

    std::atomic<int> currentPresetIndex { 0 };
    UiMidiSpscQueue<256> uiMidiQueue;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(ChoirXAudioProcessor)
};

} // namespace choirx
