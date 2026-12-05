#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include "Parameters.h"
#include "DSP/SampleBank.h"
#include "DSP/GranularEngine.h"
#include "DSP/Modulation.h"
#include "DSP/CinematicEffects.h"
#include "Presets/FactoryPresets.h"
#include <array>
#include <atomic>
#include <cstdint>

namespace strata
{
    struct StrataUiMidiEvent
    {
        int note = 60;
        float velocity = 0.0f;
        bool isOn = false;
    };

    template <size_t Capacity>
    class StrataUiMidiSpscQueue
    {
        static_assert((Capacity & (Capacity - 1)) == 0, "Capacity must be a power of two");

    public:
        bool push(const StrataUiMidiEvent& ev) noexcept
        {
            const uint32_t w = writeIdx.load(std::memory_order_relaxed);
            const uint32_t next = (w + 1u) & kMask;
            if (next == readIdx.load(std::memory_order_acquire))
                return false;
            ring[w] = ev;
            writeIdx.store(next, std::memory_order_release);
            return true;
        }

        bool pop(StrataUiMidiEvent& out) noexcept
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
        std::array<StrataUiMidiEvent, Capacity> ring {};
        std::atomic<uint32_t> writeIdx { 0u };
        std::atomic<uint32_t> readIdx { 0u };
    };

    class StrataAudioProcessor : public juce::AudioProcessor
    {
    public:
        StrataAudioProcessor();
        ~StrataAudioProcessor() override;

        void prepareToPlay(double sampleRate, int samplesPerBlock) override;
        void releaseResources() override;
        bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
        void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

        juce::AudioProcessorEditor* createEditor() override;
        bool hasEditor() const override { return true; }

        const juce::String getName() const override { return "STRATA"; }
        bool acceptsMidi() const override { return true; }
        bool producesMidi() const override { return false; }
        bool isMidiEffect() const override { return false; }
        double getTailLengthSeconds() const override { return 8.0; }

        int getNumPrograms() override;
        int getCurrentProgram() override { return currentPresetIndex.load(std::memory_order_relaxed); }
        void setCurrentProgram(int index) override;
        const juce::String getProgramName(int index) override;
        void changeProgramName(int, const juce::String&) override {}

        void getStateInformation(juce::MemoryBlock& destData) override;
        void setStateInformation(const void* data, int sizeInBytes) override;

        // Public API for Editor & Tests
        juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }
        juce::MidiKeyboardState& getKeyboardState() noexcept { return keyboardState; }
        const std::array<std::atomic<bool>, 128>& getHostHeldNotes() const noexcept { return hostHeldNotes; }
        const dsp::SampleBank& getSampleBank() const noexcept { return sampleBank; }
        std::shared_ptr<const dsp::SampleData> getCurrentSample() const;
        bool loadUserSampleFile(const juce::File& file, juce::String& errorOut);

        void triggerAuditionNote(int midiNote, float velocity = 0.85f);
        void releaseAuditionNote(int midiNote);

        // Lock-free UI telemetry
        void copyVisualGrains(std::array<dsp::GrainVisualPoint, dsp::GranularEngine::kVisualGrainSlots>& dest) const noexcept
        {
            engine.copyVisualGrains(dest);
        }
        float getPlayheadPosition() const noexcept { return engine.getPlayheadPosition(); }
        int getActiveGrainCount() const noexcept { return engine.getActiveGrainCount(); }
        int getActiveVoiceCount() const noexcept { return engine.getActiveVoiceCount(); }
        int getCurrentPulseStep() const noexcept { return engine.getCurrentPulseStep(); }
        float getEffectiveXY_X() const noexcept { return uiEffectiveX.load(std::memory_order_relaxed); }
        float getEffectiveXY_Y() const noexcept { return uiEffectiveY.load(std::memory_order_relaxed); }
        float getOutputLevelL() const noexcept { return uiMeterL.load(std::memory_order_relaxed); }
        float getOutputLevelR() const noexcept { return uiMeterR.load(std::memory_order_relaxed); }

    private:
        struct KeyboardSpscBridge : public juce::MidiKeyboardStateListener
        {
            explicit KeyboardSpscBridge(StrataUiMidiSpscQueue<256>& q) : queue(q) {}
            void handleNoteOn(juce::MidiKeyboardState*, int, int midiNoteNumber, float velocity) override
            {
                queue.push({ std::clamp(midiNoteNumber, 0, 127), std::clamp(velocity, 0.05f, 1.0f), true });
            }
            void handleNoteOff(juce::MidiKeyboardState*, int, int midiNoteNumber, float) override
            {
                queue.push({ std::clamp(midiNoteNumber, 0, 127), 0.0f, false });
            }
            StrataUiMidiSpscQueue<256>& queue;
        };

        float getParam(const char* id) const noexcept;
        void handleMidiMessage(const juce::MidiMessage& msg) noexcept;

        static constexpr int kModControlInterval = 16;

        juce::AudioProcessorValueTreeState apvts;
        dsp::SampleBank sampleBank;
        dsp::GranularEngine engine;
        dsp::CinematicEffects effects;
        dsp::DriftLfo lfo1, lfo2;

        // Deterministic fixed-interval modulation state (prime block-size invariant!)
        double orbitPhase = 0.0;
        double currentSampleRate = 48000.0;
        int modCountdown = 0;
        bool modPrimed = false;
        float cachedLfo1Val = 0.0f;
        float cachedLfo2Val = 0.0f;
        float cachedEffX = 0.5f;
        float cachedEffY = 0.5f;

        // MIDI performance state
        float midiModWheel = 0.0f;
        float midiAftertouch = 0.0f;
        float midiPitchBendSemi = 0.0f;
        bool sustainPedalDown = false;
        std::array<bool, 128> sustainedNotes {};

        // Lock-free SPSC queue for GUI audition & on-screen keyboard events (zero audio-thread locks!)
        juce::MidiKeyboardState keyboardState;
        std::array<std::atomic<bool>, 128> hostHeldNotes {}; // host MIDI notes for UI display
        StrataUiMidiSpscQueue<256> uiMidiQueue;
        KeyboardSpscBridge keyboardBridge { uiMidiQueue };
        std::atomic<int> currentPresetIndex { 0 };
        int lastSourceIndex = -1;
        const dsp::SampleData* lastSamplePtr = nullptr;

        // UI telemetry
        std::atomic<float> uiEffectiveX { 0.42f };
        std::atomic<float> uiEffectiveY { 0.55f };
        std::atomic<float> uiMeterL { 0.0f };
        std::atomic<float> uiMeterR { 0.0f };

        JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(StrataAudioProcessor)
    };
}
