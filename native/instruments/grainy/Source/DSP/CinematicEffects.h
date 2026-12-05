#pragma once
#include <juce_audio_basics/juce_audio_basics.h>
#include <array>
#include <vector>

namespace strata::dsp
{
    struct EffectsParams
    {
        float tapeWarmth    = 0.30f;
        float delayMix      = 0.24f;
        int   delayTimeDiv  = 3;       // 0=1/4, 1=1/4D, 2=1/8, 3=1/8D, 4=1/8T, 5=1/16
        float delayFeedback = 0.45f;
        float reverbMix     = 0.42f;
        float reverbDecay   = 0.82f;
        float reverbDamp    = 0.40f;
        float shimmerAmount = 0.25f;
        bool  reverbFreeze  = false;
        float stereoWidth   = 1.15f;
        float masterGainDb  = -3.0f;
        double bpm          = 120.0;
    };

    /**
     * Boutique Cinematic Effects Chain:
     * 1. Analog Tape Warmth (subtle wow/flutter + soft odd/even saturation)
     * 2. Tempo-Synced Dark Stereo Ping-Pong Diffusion Delay
     * 3. 8x8 Householder FDN Reverb with Allpass Diffusion, Slow LFO Modulation,
     *    Freeze Mode, and Integrated Octave-Up Granular Shimmer Pitch-Shifter
     * 4. Mid/Side Stereo Width + Gentle Master Soft-Clip Limiter
     */
    class CinematicEffects
    {
    public:
        void prepare(double sampleRate, int maxBlockSize);
        void reset();
        void process(juce::AudioBuffer<float>& buffer, const EffectsParams& params);
        void processSlice(juce::AudioBuffer<float>& buffer, const EffectsParams& params,
                          int startSample, int numSamples);

    private:
        static inline float flushDenormal(float x) noexcept
        {
            return (std::abs(x) < 1.0e-20f || !std::isfinite(x)) ? 0.0f : x;
        }

        struct DelayLine
        {
            std::vector<float> buf;
            int writePos = 0;
            int mask = 0;

            void init(int minSize);
            void clear();
            inline void push(float x) noexcept
            {
                buf[static_cast<size_t>(writePos)] = flushDenormal(x);
                writePos = (writePos + 1) & mask;
            }
            inline float readLinear(float delaySamples) const noexcept
            {
                const float maxD = static_cast<float>(mask - 2);
                const float d = std::clamp(delaySamples, 1.0f, maxD);
                const float readIdx = static_cast<float>(writePos) - d;
                const int i0 = static_cast<int>(std::floor(readIdx)) & mask;
                const int i1 = (i0 + 1) & mask;
                const float frac = readIdx - std::floor(readIdx);
                return buf[static_cast<size_t>(i0)] + frac * (buf[static_cast<size_t>(i1)] - buf[static_cast<size_t>(i0)]);
            }
        };

        struct AllpassDiffuser
        {
            DelayLine line;
            float delaySamples = 142.0f;
            float coeff = 0.5f;

            void init(int size, float d, float g)
            {
                line.init(size);
                delaySamples = d;
                coeff = g;
            }
            void clear() { line.clear(); }
            inline float process(float x) noexcept
            {
                const float delayed = line.readLinear(delaySamples);
                const float v = flushDenormal(x - coeff * delayed);
                line.push(v);
                return flushDenormal(delayed + coeff * v);
            }
        };

        // Dual-tap crossfaded Hann-windowed granular pitch-shifter (+12st octave shimmer)
        struct OctaveShimmerShifter
        {
            DelayLine line;
            float phaseA = 0.0f;
            float phaseB = 0.5f;
            float windowSamples = 2048.0f;
            float hpState = 0.0f;
            float lpState = 0.0f;
            float hpAlpha = 0.045f;
            float lpAlpha = 0.38f;

            void init(double sr);
            void clear();
            float process(float in) noexcept;
        };

        static constexpr int kNumFdnLines = 8;

        double sampleRate = 48000.0;

        // Precomputed SR-invariant 1-pole filter coefficients
        float delaySmoothAlpha = 0.0015f;
        float delayLpAlpha = 0.36f;
        float delayHpAlpha = 0.012f;
        float fdnHpAlpha = 0.0035f;
        float shimmerDcAlpha = 0.01f;

        // Tape warmth
        DelayLine tapeL, tapeR;
        double tapeWowPhase = 0.0;
        double tapeFlutterPhase = 0.0;
        float tapeLpL = 0.0f, tapeLpR = 0.0f;

        // Stereo ping-pong delay
        DelayLine pingL, pingR;
        float delayLpL = 0.0f, delayLpR = 0.0f;
        float delayHpL = 0.0f, delayHpR = 0.0f;
        float smoothedDelaySamples = 12000.0f;

        // Input allpass diffusers (4 stereo stages)
        std::array<AllpassDiffuser, 4> diffL;
        std::array<AllpassDiffuser, 4> diffR;

        // 8x8 Householder FDN
        std::array<DelayLine, kNumFdnLines> fdnLines;
        std::array<float, kNumFdnLines> fdnBaseDelays {};
        std::array<float, kNumFdnLines> fdnDampState {};
        std::array<float, kNumFdnLines> fdnHpState {};
        std::array<double, kNumFdnLines> fdnModPhase {};
        std::array<double, kNumFdnLines> fdnModRate {};

        // Stereo octave shimmer pitch shifters
        OctaveShimmerShifter shimmerL, shimmerR;
        float shimmerDcL = 0.0f, shimmerDcR = 0.0f;
    };
}
