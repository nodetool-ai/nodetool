#pragma once
#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include <memory>
#include <vector>
#include <atomic>

namespace strata::dsp
{
    struct SampleData
    {
        juce::String name;
        juce::String category;
        juce::AudioBuffer<float> buffer;   // Always 2-channel stereo
        double sampleRate = 48000.0;
        int rootMidiNote = 60;             // C4 = 60, C3 = 48
        std::vector<float> waveformPeaks;  // Precomputed mono peak envelope (512 bins) for UI
    };

    /**
     * Manages 12 curated procedurally synthesized cinematic & orchestral sources
     * plus drag-and-drop user audio samples (WAV, AIFF, FLAC, MP3, OGG).
     */
    class SampleBank
    {
    public:
        static constexpr int kNumFactorySources = 12;
        static constexpr int kUserSourceIndex = 12;
        static constexpr int kPeakBins = 512;

        SampleBank();

        std::shared_ptr<const SampleData> getSample(int index) const;
        // Wait-free, lock-free audio-thread accessor (zero shared_ptr refcount or delete on audio thread)
        const SampleData* getSampleRaw(int index) const noexcept;
        bool loadUserSample(const juce::File& file, juce::String& errorOut);
        bool hasUserSample() const noexcept { return userSampleLoaded.load(); }
        juce::String getUserSampleName() const;

    private:
        std::array<std::shared_ptr<const SampleData>, kNumFactorySources> factorySamples;
        std::shared_ptr<const SampleData> userSample;
        std::vector<std::shared_ptr<const SampleData>> retiredUserSamples;
        std::atomic<const SampleData*> userSampleRaw { nullptr };
        // Hazard pointer: the sample the audio thread is using. loadUserSample frees a retired
        // sample on the message thread only when it differs from this pointer.
        mutable std::atomic<const SampleData*> audioHazard { nullptr };
        mutable juce::SpinLock userLock;
        std::atomic<bool> userSampleLoaded { false };
        juce::AudioFormatManager formatManager;

        static void computePeaks(SampleData& data);
        static void normalizeAndFadeEdges(juce::AudioBuffer<float>& buf, float targetPeak = 0.88f);

        static std::shared_ptr<SampleData> synthBowedGlass();
        static std::shared_ptr<SampleData> synthNordicStrings();
        static std::shared_ptr<SampleData> synthCathedralChoir();
        static std::shared_ptr<SampleData> synthFeltPiano();
        static std::shared_ptr<SampleData> synthSubmergedBrass();
        static std::shared_ptr<SampleData> synthMetallophone();
        static std::shared_ptr<SampleData> synthAnalogTapeDrift();
        static std::shared_ptr<SampleData> synthEolianHarp();
        static std::shared_ptr<SampleData> synthChamberViolins();
        static std::shared_ptr<SampleData> synthSoloCelloElegy();
        static std::shared_ptr<SampleData> synthAltoFlutesWinds();
        static std::shared_ptr<SampleData> synthContrabassTimpani();
    };
}
