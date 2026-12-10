#pragma once
#include "SampleBank.h"
#include "WindowFunctions.h"
#include "PitchQuantizer.h"
#include "ZdfFilter.h"
#include "Modulation.h"
#include <array>
#include <atomic>
#include <memory>

namespace strata::dsp
{
    struct GrainVisualPoint
    {
        float position = 0.0f;     // 0..1 along sample timeline
        float pitchNorm = 0.5f;    // 0..1 vertical height (0.5 = unison)
        float amplitude = 0.0f;    // 0..1 current envelope glow
        float pan = 0.5f;          // 0..1 stereo color coding
        bool active = false;
    };

    struct GranularParams
    {
        int engineMode = 0;         // 0 = Cloud, 1 = Pulse
        bool holdMode = false;

        float position = 0.25f;
        float posSpray = 0.12f;
        float scanSpeed = 0.1f;
        float grainSizeMs = 200.0f;
        float density = 16.0f;
        WindowType windowType = WindowType::BlackmanHarris;
        float reverseProb = 0.15f;
        float stereoSpread = 0.7f;
        float pitchSemi = 0.0f;
        float pitchSpray = 0.0f;
        ScaleType pitchScale = ScaleType::OctavesAndFifths;
        float harmonicHalo = 0.2f;

        int pulseDivision = 2;      // 0=1/2, 1=1/4, 2=1/8, 3=1/8D, 4=1/8T, 5=1/16
        float pulseSwing = 0.0f;
        std::array<float, 8> pulseSteps { 1, 0.5f, 0.8f, 0.4f, 0.9f, 0.5f, 0.75f, 0.3f };

        float subLevel = 0.25f;
        int subOctave = 1;          // 0=-2oct, 1=-1oct, 2=0oct
        float filterCutoff = 6800.0f;
        float filterRes = 0.15f;
        FilterMode filterMode = FilterMode::Lowpass;
        float filterDrive = 0.15f;
        float filterEnvAmt = 0.2f;

        float envAttack = 0.8f;
        float envDecay = 1.6f;
        float envSustain = 0.8f;
        float envRelease = 2.5f;

        // Expressive & macro modulations already computed by processor
        float modWheel = 0.0f;      // 0..1
        float aftertouch = 0.0f;    // 0..1
        float pitchBendSemi = 0.0f; // -2..+2
        double bpm = 120.0;
    };

    /**
     * Polyphonic Cinematic Granular Synthesizer Engine (8 voices, 128 grains max).
     * Zero allocations during audio processing.
     */
    class GranularEngine
    {
    public:
        static constexpr int kMaxVoices = 8;
        static constexpr int kMaxGrains = 128;
        static constexpr int kVisualGrainSlots = 64;

        GranularEngine();

        void prepare(double sampleRate, int maxBlockSize);
        void reset();

        void setSample(std::shared_ptr<const SampleData> newSample);
        void setSampleRaw(const SampleData* newSample) noexcept;

        void noteOn(int midiNote, float velocity);
        void noteOff(int midiNote);
        void setHoldMode(bool enabled);
        void allNotesOff();

        void process(juce::AudioBuffer<float>& output,
                     const GranularParams& params,
                     int startSample, int numSamples);

        // Lock-free telemetry for the UI
        void copyVisualGrains(std::array<GrainVisualPoint, kVisualGrainSlots>& dest) const noexcept;
        float getPlayheadPosition() const noexcept { return uiPlayheadPos.load(std::memory_order_relaxed); }
        int getActiveGrainCount() const noexcept { return uiActiveGrains.load(std::memory_order_relaxed); }
        int getActiveVoiceCount() const noexcept { return uiActiveVoices.load(std::memory_order_relaxed); }
        int getCurrentPulseStep() const noexcept { return uiPulseStep.load(std::memory_order_relaxed); }

    private:
        struct Grain
        {
            bool active = false;
            int voiceIndex = -1;
            double readPos = 0.0;       // Fractional sample index in source buffer
            double increment = 1.0;     // Playback rate (negative if reversed)
            float phase = 0.0f;         // 0..1 envelope phase
            float phaseInc = 0.001f;
            float gainL = 0.5f;
            float gainR = 0.5f;
            float ampScale = 1.0f;
            float pitchOffsetSemi = 0.0f;
            float pan = 0.5f;
            int haasOffsetSamples = 0;  // Stereo micro-delay offset on right channel
            WindowType window = WindowType::BlackmanHarris;
        };

        struct Voice
        {
            bool active = false;
            bool heldByKey = false;
            bool latched = false;
            int midiNote = 60;
            float velocity = 1.0f;
            uint64_t age = 0;

            double scanOffset = 0.0;        // Dynamic playhead drift offset (0..1)
            double grainTriggerAccum = 0.0; // Samples until next Cloud grain
            double pulseSampleAccum = 0.0;  // Samples until next Pulse step
            int pulseStepIndex = 0;

            double subPhase = 0.0;
            uint32_t filterUpdateCounter = 0u;
            CinematicEnvelope ampEnv;
            ZdfFilter filter;
        };

        void spawnGrain(int voiceIdx, const GranularParams& params, float velocityAccent,
                        const SampleData& sample);
        static inline float hermiteSample(const float* data, int numSamples, double pos) noexcept;

        float nextRandom() noexcept;
        float nextBipolar() noexcept { return nextRandom() * 2.0f - 1.0f; }

        double sampleRate = 48000.0;
        std::shared_ptr<const SampleData> ownedSample;
        const SampleData* activeSampleRaw = nullptr;
        std::array<Voice, kMaxVoices> voices;
        std::array<Grain, kMaxGrains> grains;
        uint64_t voiceAgeCounter = 0;
        uint32_t rngState = 0x5EED1234u;
        bool lastHoldState = false;

        // UI telemetry (wait-free SPSC triple-buffer for race-free grain visualization).
        // Audio thread owns visualWriteIdx; UI thread owns visualReadIdx;
        // visualMidState holds the middle slot index in bits 0..1 and a dirty bit in bit 2.
        static constexpr uint32_t kVisualIndexMask = 3u;
        static constexpr uint32_t kVisualDirtyBit  = 4u;
        std::array<std::array<GrainVisualPoint, kVisualGrainSlots>, 3> visualBuffers {};
        int visualWriteIdx = 0;
        mutable int visualReadIdx = 1;
        mutable std::atomic<uint32_t> visualMidState { 2u };
        std::atomic<float> uiPlayheadPos { 0.25f };
        std::atomic<int> uiActiveGrains { 0 };
        std::atomic<int> uiActiveVoices { 0 };
        std::atomic<int> uiPulseStep { 0 };
    };
}
