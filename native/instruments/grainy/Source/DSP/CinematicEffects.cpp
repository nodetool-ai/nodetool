#include "CinematicEffects.h"
#include <cmath>
#include <algorithm>

namespace strata::dsp
{
    namespace
    {
        constexpr double kTwoPi = 6.28318530717958647692;
        constexpr float  kPi    = 3.14159265358979323846f;

        int nextPow2(int n)
        {
            int p = 1;
            while (p < n) p <<= 1;
            return p;
        }

        double delayDivToBeats(int div) noexcept
        {
            switch (div)
            {
                case 0: return 1.0;        // 1/4
                case 1: return 1.5;        // 1/4D
                case 2: return 0.5;        // 1/8
                case 3: return 0.75;       // 1/8D
                case 4: return 1.0 / 3.0;  // 1/8T
                case 5: return 0.25;       // 1/16
                default: return 0.75;
            }
        }
    }

    void CinematicEffects::DelayLine::init(int minSize)
    {
        const int sz = nextPow2(std::max(64, minSize));
        buf.assign(static_cast<size_t>(sz), 0.0f);
        mask = sz - 1;
        writePos = 0;
    }

    void CinematicEffects::DelayLine::clear()
    {
        std::fill(buf.begin(), buf.end(), 0.0f);
        writePos = 0;
    }

    void CinematicEffects::OctaveShimmerShifter::init(double sr)
    {
        const double safeSr = std::max(8000.0, sr);
        // 55 ms granular shimmer window, uncapped up to 192 kHz (10560 samples @ 192 kHz)
        windowSamples = static_cast<float>(std::clamp(safeSr * 0.055, 512.0, 16384.0));
        line.init(static_cast<int>(windowSamples) * 2 + 128);
        // SR-invariant bandpass input filter (~350 Hz HPF, ~3650 Hz LPF matching 48 kHz original)
        hpAlpha = 1.0f - static_cast<float>(std::exp(-kTwoPi * 350.0 / safeSr));
        lpAlpha = 1.0f - static_cast<float>(std::exp(-kTwoPi * 3650.0 / safeSr));
        clear();
    }

    void CinematicEffects::OctaveShimmerShifter::clear()
    {
        line.clear();
        phaseA = 0.0f;
        phaseB = 0.5f;
        hpState = 0.0f;
        lpState = 0.0f;
    }

    float CinematicEffects::OctaveShimmerShifter::process(float in) noexcept
    {
        // SR-invariant band-limited input to shimmer with denormal flushing
        hpState = flushDenormal(hpState + hpAlpha * (in - hpState));
        const float hpOut = in - hpState;
        lpState = flushDenormal(lpState + lpAlpha * (hpOut - lpState));

        line.push(lpState);

        // For +12 semitones (2x speed), read pointer advances 1 sample faster per sample than write,
        // meaning delay decreases at rate 1.0 sample/sample over windowSamples.
        const float inc = 1.0f / windowSamples;
        phaseA += inc;
        if (phaseA >= 1.0f) phaseA -= 1.0f;
        phaseB += inc;
        if (phaseB >= 1.0f) phaseB -= 1.0f;

        const float dA = (1.0f - phaseA) * windowSamples + 4.0f;
        const float dB = (1.0f - phaseB) * windowSamples + 4.0f;

        // Hann crossfade window (sum of two 0.5-shifted sin^2 windows = constant 1.0!)
        const float wA = std::sin(kPi * phaseA);
        const float wB = std::sin(kPi * phaseB);

        const float tapA = line.readLinear(dA) * (wA * wA);
        const float tapB = line.readLinear(dB) * (wB * wB);
        return flushDenormal(tapA + tapB);
    }

    void CinematicEffects::prepare(double sr, int /*maxBlockSize*/)
    {
        sampleRate = std::max(8000.0, sr);
        const double srScale = sampleRate / 48000.0;

        // Precompute exact SR-invariant 1-pole filter & smoother coefficients
        delaySmoothAlpha = 1.0f - static_cast<float>(std::exp(-1.0 / (0.014 * sampleRate)));
        delayLpAlpha     = 1.0f - static_cast<float>(std::exp(-kTwoPi * 3400.0 / sampleRate));
        delayHpAlpha     = 1.0f - static_cast<float>(std::exp(-kTwoPi * 92.0 / sampleRate));
        fdnHpAlpha       = 1.0f - static_cast<float>(std::exp(-kTwoPi * 27.0 / sampleRate));
        shimmerDcAlpha   = 1.0f - static_cast<float>(std::exp(-kTwoPi * 76.0 / sampleRate));

        // Tape modulation buffer (~40ms)
        tapeL.init(static_cast<int>(sampleRate * 0.04) + 64);
        tapeR.init(static_cast<int>(sampleRate * 0.04) + 64);

        // Stereo delay buffer (up to 2.5 seconds)
        const int maxDelay = static_cast<int>(sampleRate * 2.5) + 128;
        pingL.init(maxDelay);
        pingR.init(maxDelay);
        smoothedDelaySamples = static_cast<float>(sampleRate * 0.375);

        // Input diffusers (mutually prime acoustic lengths)
        const float diffLensL[4] = { 173.0f, 311.0f, 521.0f, 769.0f };
        const float diffLensR[4] = { 197.0f, 349.0f, 557.0f, 811.0f };
        const float diffCoeffs[4] = { 0.58f, 0.54f, 0.50f, 0.46f };
        for (int i = 0; i < 4; ++i)
        {
            const float dL = diffLensL[i] * static_cast<float>(srScale);
            const float dR = diffLensR[i] * static_cast<float>(srScale);
            diffL[static_cast<size_t>(i)].init(static_cast<int>(dL) + 64, dL, diffCoeffs[i]);
            diffR[static_cast<size_t>(i)].init(static_cast<int>(dR) + 64, dR, diffCoeffs[i]);
        }

        // 8x8 FDN mutually prime delay lengths (in samples @ 48kHz, spanning ~34ms to ~92ms)
        static constexpr float kPrimes48k[kNumFdnLines] = {
            1657.0f, 2029.0f, 2417.0f, 2857.0f,
            3259.0f, 3671.0f, 4057.0f, 4421.0f
        };
        static constexpr double kModRates[kNumFdnLines] = {
            0.23, 0.31, 0.19, 0.37, 0.27, 0.41, 0.21, 0.35
        };

        for (int i = 0; i < kNumFdnLines; ++i)
        {
            const float d = kPrimes48k[i] * static_cast<float>(srScale);
            fdnBaseDelays[static_cast<size_t>(i)] = d;
            fdnLines[static_cast<size_t>(i)].init(static_cast<int>(d) + static_cast<int>(256.0 * srScale) + 64);
            fdnModRate[static_cast<size_t>(i)] = kModRates[i];
            fdnModPhase[static_cast<size_t>(i)] = static_cast<double>(i) * 0.785398;
        }

        shimmerL.init(sampleRate);
        shimmerR.init(sampleRate);
        reset();
    }

    void CinematicEffects::reset()
    {
        tapeL.clear();
        tapeR.clear();
        tapeWowPhase = 0.0;
        tapeFlutterPhase = 0.0;
        tapeLpL = tapeLpR = 0.0f;

        pingL.clear();
        pingR.clear();
        delayLpL = delayLpR = 0.0f;
        delayHpL = delayHpR = 0.0f;
        smoothedDelaySamples = static_cast<float>(sampleRate * 0.375);

        for (auto& d : diffL) d.clear();
        for (auto& d : diffR) d.clear();
        for (int i = 0; i < kNumFdnLines; ++i)
        {
            fdnLines[static_cast<size_t>(i)].clear();
            fdnDampState[static_cast<size_t>(i)] = 0.0f;
            fdnHpState[static_cast<size_t>(i)] = 0.0f;
            fdnModPhase[static_cast<size_t>(i)] = static_cast<double>(i) * 0.785398;
        }
        shimmerL.clear();
        shimmerR.clear();
        shimmerDcL = shimmerDcR = 0.0f;
    }

    void CinematicEffects::process(juce::AudioBuffer<float>& buffer, const EffectsParams& params)
    {
        processSlice(buffer, params, 0, buffer.getNumSamples());
    }

    void CinematicEffects::processSlice(juce::AudioBuffer<float>& buffer, const EffectsParams& params,
                                        int startSample, int numSamples)
    {
        if (numSamples <= 0 || buffer.getNumChannels() < 2)
            return;

        auto* L = buffer.getWritePointer(0) + startSample;
        auto* R = buffer.getWritePointer(1) + startSample;

        const float sr = static_cast<float>(sampleRate);
        const double bpm = std::clamp(params.bpm, 40.0, 240.0);
        const float targetDelaySamples = std::clamp(
            static_cast<float>((delayDivToBeats(params.delayTimeDiv) * 60.0 / bpm) * sampleRate),
            64.0f, sr * 2.2f);
        const float stereoDelayOffset = 0.00025f * sr; // 0.25 ms (~12 samples @ 48 kHz)

        const float delayFb = std::clamp(params.delayFeedback, 0.0f, 0.88f);
        const float delayMix = std::clamp(params.delayMix, 0.0f, 1.0f);
        const float warmth = std::clamp(params.tapeWarmth, 0.0f, 1.0f);

        // Hoisted SR-invariant Tape Warmth constants
        const float tapeDrive = 1.0f + warmth * 1.45f;
        const float invTanhTapeDrive = (warmth > 0.001f) ? (1.0f / std::tanh(tapeDrive)) : 1.0f;
        const double tapeLpHz = std::min(14500.0 - static_cast<double>(warmth) * 9200.0, sampleRate * 0.44);
        const float tapeLpAlpha = 1.0f - static_cast<float>(std::exp(-kTwoPi * tapeLpHz / sampleRate));

        // Reverb FDN parameters (SR-invariant damping & hoisted equal-power dry/wet trig)
        const bool freeze = params.reverbFreeze;
        const float revMix = std::clamp(params.reverbMix, 0.0f, 1.0f);
        const float revDecay = freeze ? 0.9992f : std::clamp(params.reverbDecay, 0.15f, 0.985f);
        const double dampHz = freeze
            ? 13000.0
            : (18000.0 - static_cast<double>(std::clamp(params.reverbDamp, 0.0f, 1.0f)) * 16100.0);
        const float dampAlpha = 1.0f - static_cast<float>(std::exp(-kTwoPi * std::min(dampHz, sampleRate * 0.44) / sampleRate));
        const float shimAmt = freeze ? 0.0f : std::clamp(params.shimmerAmount, 0.0f, 1.0f);
        const float revDryGain = std::cos(revMix * (kPi * 0.42f));
        const float revWetGain = std::sin(revMix * (kPi * 0.5f)) * 1.15f;

        const float width = std::clamp(params.stereoWidth, 0.0f, 1.5f);
        const float masterLin = std::pow(10.0f, std::clamp(params.masterGainDb, -36.0f, 12.0f) / 20.0f);

        const double wowInc = kTwoPi * 0.48 / sampleRate;
        const double flutterInc = kTwoPi * 5.7 / sampleRate;
        const float modExcursion = static_cast<float>(sampleRate * 0.00055); // ~0.55ms lush FDN modulation

        for (int n = 0; n < numSamples; ++n)
        {
            float inL = L[n];
            float inR = R[n];

            // ---- 1. Analog Tape Warmth ----
            if (warmth > 0.001f)
            {
                tapeWowPhase += wowInc;
                if (tapeWowPhase >= kTwoPi) tapeWowPhase -= kTwoPi;
                tapeFlutterPhase += flutterInc;
                if (tapeFlutterPhase >= kTwoPi) tapeFlutterPhase -= kTwoPi;

                const float modL = 0.004f * sr + warmth * (0.0009f * sr * static_cast<float>(std::sin(tapeWowPhase))
                                                         + 0.00018f * sr * static_cast<float>(std::sin(tapeFlutterPhase)));
                const float modR = 0.004f * sr + warmth * (0.0009f * sr * static_cast<float>(std::sin(tapeWowPhase + 1.3))
                                                         + 0.00018f * sr * static_cast<float>(std::sin(tapeFlutterPhase + 2.1)));
                tapeL.push(inL);
                tapeR.push(inR);
                const float tL = tapeL.readLinear(modL);
                const float tR = tapeR.readLinear(modR);

                // Warm tape saturation + SR-invariant head-bump lowpass
                const float satL = std::tanh(tL * tapeDrive) * invTanhTapeDrive;
                const float satR = std::tanh(tR * tapeDrive) * invTanhTapeDrive;

                tapeLpL = flushDenormal(tapeLpL + tapeLpAlpha * (satL - tapeLpL));
                tapeLpR = flushDenormal(tapeLpR + tapeLpAlpha * (satR - tapeLpR));

                inL = inL * (1.0f - warmth * 0.65f) + tapeLpL * (warmth * 0.65f);
                inR = inR * (1.0f - warmth * 0.65f) + tapeLpR * (warmth * 0.65f);
            }

            // ---- 2. Tempo-Synced Dark Stereo Ping-Pong Delay ----
            smoothedDelaySamples += delaySmoothAlpha * (targetDelaySamples - smoothedDelaySamples);
            if (delayMix > 0.001f || delayFb > 0.001f)
            {
                const float tapL = pingL.readLinear(smoothedDelaySamples);
                const float tapR = pingR.readLinear(smoothedDelaySamples * 0.75f + stereoDelayOffset);

                // SR-invariant dark tape damping + HPF in feedback loop
                delayLpL = flushDenormal(delayLpL + delayLpAlpha * (tapL - delayLpL));
                delayLpR = flushDenormal(delayLpR + delayLpAlpha * (tapR - delayLpR));
                delayHpL = flushDenormal(delayHpL + delayHpAlpha * (delayLpL - delayHpL));
                delayHpR = flushDenormal(delayHpR + delayHpAlpha * (delayLpR - delayHpR));

                const float fbL = delayLpL - delayHpL;
                const float fbR = delayLpR - delayHpR;

                // Cross-coupled ping-pong injection
                pingL.push(std::tanh((inL * 0.7f + inR * 0.3f) + fbR * delayFb));
                pingR.push(std::tanh((inR * 0.7f + inL * 0.3f) + fbL * delayFb));

                inL += tapL * delayMix * 0.68f;
                inR += tapR * delayMix * 0.68f;
            }

            // ---- 3. 8x8 Householder FDN Shimmer Reverb ----
            if (revMix > 0.001f || freeze)
            {
                // Diffuse stereo input through 4 cascaded Schroeder allpass stages
                float dInL = freeze ? 0.0f : inL * 0.45f;
                float dInR = freeze ? 0.0f : inR * 0.45f;
                for (int i = 0; i < 4; ++i)
                {
                    dInL = diffL[static_cast<size_t>(i)].process(dInL);
                    dInR = diffR[static_cast<size_t>(i)].process(dInR);
                }

                // Read 8 modulated FDN lines
                float tap[kNumFdnLines];
                float sum = 0.0f;
                for (int i = 0; i < kNumFdnLines; ++i)
                {
                    fdnModPhase[static_cast<size_t>(i)] += kTwoPi * fdnModRate[static_cast<size_t>(i)] / sampleRate;
                    if (fdnModPhase[static_cast<size_t>(i)] >= kTwoPi)
                        fdnModPhase[static_cast<size_t>(i)] -= kTwoPi;

                    const float modDelay = fdnBaseDelays[static_cast<size_t>(i)]
                        + modExcursion * static_cast<float>(std::sin(fdnModPhase[static_cast<size_t>(i)]));

                    float v = fdnLines[static_cast<size_t>(i)].readLinear(modDelay);

                    // SR-invariant air absorption low-pass damping + subtle DC-blocking HPF
                    fdnDampState[static_cast<size_t>(i)] = flushDenormal(
                        fdnDampState[static_cast<size_t>(i)] + dampAlpha * (v - fdnDampState[static_cast<size_t>(i)]));
                    float damped = fdnDampState[static_cast<size_t>(i)];

                    fdnHpState[static_cast<size_t>(i)] = flushDenormal(
                        fdnHpState[static_cast<size_t>(i)] + fdnHpAlpha * (damped - fdnHpState[static_cast<size_t>(i)]));
                    damped -= fdnHpState[static_cast<size_t>(i)];

                    tap[i] = damped;
                    sum += damped;
                }

                // Compute stereo wet output from alternating FDN taps for lush decorrelated field
                const float wetL = (tap[0] + tap[2] - tap[4] + tap[6]) * 0.38f;
                const float wetR = (tap[1] - tap[3] + tap[5] + tap[7]) * 0.38f;

                // Shimmer pitch-shifter (+12st octave up) fed from FDN wet field & injected back
                float sFeedL = 0.0f, sFeedR = 0.0f;
                if (shimAmt > 0.001f)
                {
                    const float shL = shimmerL.process(wetL + dInL * 0.25f);
                    const float shR = shimmerR.process(wetR + dInR * 0.25f);
                    shimmerDcL = flushDenormal(shimmerDcL + shimmerDcAlpha * (shL - shimmerDcL));
                    shimmerDcR = flushDenormal(shimmerDcR + shimmerDcAlpha * (shR - shimmerDcR));
                    sFeedL = (shL - shimmerDcL) * shimAmt * 0.42f;
                    sFeedR = (shR - shimmerDcR) * shimAmt * 0.42f;
                }

                // Householder unitary mixing matrix: H(x)_i = x_i - (2/N) * sum(x)
                const float householderTerm = (2.0f / static_cast<float>(kNumFdnLines)) * sum;
                for (int i = 0; i < kNumFdnLines; ++i)
                {
                    const float mixed = (tap[i] - householderTerm) * revDecay;
                    const float inject = ((i & 1) == 0) ? (dInL + sFeedL) : (dInR + sFeedR);
                    // Gentle saturation inside feedback loop keeps infinite/freeze tails silk-smooth
                    fdnLines[static_cast<size_t>(i)].push(std::tanh((mixed + inject * 0.55f) * 0.85f) / 0.85f);
                }

                // Hoisted equal-power dry/wet crossfade
                inL = inL * revDryGain + wetL * revWetGain;
                inR = inR * revDryGain + wetR * revWetGain;
            }

            // ---- 4. Mid/Side Stereo Width + Gentle Master Soft Limiter ----
            const float mid  = 0.5f * (inL + inR);
            const float side = 0.5f * (inL - inR) * width;
            float outL = (mid + side) * masterLin;
            float outR = (mid - side) * masterLin;

            // Smooth transparent soft-clipping ceiling at -0.3 dBFS
            if (std::abs(outL) > 0.72f) outL = 0.72f * (outL > 0 ? 1.0f : -1.0f) + 0.24f * std::tanh((std::abs(outL) - 0.72f) / 0.24f) * (outL > 0 ? 1.0f : -1.0f);
            if (std::abs(outR) > 0.72f) outR = 0.72f * (outR > 0 ? 1.0f : -1.0f) + 0.24f * std::tanh((std::abs(outR) - 0.72f) / 0.24f) * (outR > 0 ? 1.0f : -1.0f);

            L[n] = flushDenormal(outL);
            R[n] = flushDenormal(outR);
        }
    }
}
