#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include "Parameters.h"
#include "DSP/SampleBank.h"
#include "DSP/GranularEngine.h"
#include "DSP/Modulation.h"
#include "DSP/CinematicEffects.h"
#include "Presets/FactoryPresets.h"
#include <atomic>

namespace strata
{
    class StrataAudioProcessor : public juce::AudioProcessor
    {
    public:
        StrataAudioProcessor();
        ~StrataAudioProcessor() override = default;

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
        int getCurrentProgram() override { return currentPresetIndex.load(); }
        void setCurrentProgram(int index) override;
        const juce::String getProgramName(int index) override;
        void changeProgramName(int, const juce::String&) override {}

        void getStateInformation(juce::MemoryBlock& destData) override;
        void setStateInformation(const void* data, int sizeInBytes) override;

        // Public API for Editor & Tests
        juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }
        juce::MidiKeyboardState& getKeyboardState() noexcept { return keyboardState; }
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
        float getParam(const char* id) const noexcept;

        juce::AudioProcessorValueTreeState apvts;
        dsp::SampleBank sampleBank;
        dsp::GranularEngine engine;
        dsp::CinematicEffects effects;
        dsp::DriftLfo lfo1, lfo2;

        // Orbit Lissajous oscillator phase
        double orbitPhase = 0.0;
        double currentSampleRate = 48000.0;

        // MIDI performance state
        float midiModWheel = 0.0f;
        float midiAftertouch = 0.0f;
        float midiPitchBendSemi = 0.0f;
        bool sustainPedalDown = false;
        std::array<bool, 128> sustainedNotes {};

        // Thread-safe GUI audition & on-screen keyboard state
        juce::MidiKeyboardState keyboardState;
        juce::MidiMessageCollector midiCollector;
        std::atomic<int> currentPresetIndex { 0 };
        int lastSourceIndex = -1;
        bool lastUserSampleReady = false;

        // UI telemetry
        std::atomic<float> uiEffectiveX { 0.42f };
        std::atomic<float> uiEffectiveY { 0.55f };
        std::atomic<float> uiMeterL { 0.0f };
        std::atomic<float> uiMeterR { 0.0f };

        JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(StrataAudioProcessor)
    };
}
