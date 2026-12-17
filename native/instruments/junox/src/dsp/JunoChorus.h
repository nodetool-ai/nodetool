#pragma once

#include "AnalogMath.h"
#include <algorithm>
#include <cmath>
#include <vector>

namespace junox::dsp
{

/**
 * Authentic Roland Juno-60 MN3009 Dual-BBD Analog Stereo Chorus.
 *
 * Models the iconic Panasonic MN3009 256-stage Bucket Brigade Device stereo chorus:
 * - Mode 0 (OFF): Pure dry mono-to-stereo bypass
 * - Mode 1 (I):   0.513 Hz triangle LFO, 1.66 ms .. 5.35 ms (lush wide stereo swirl)
 * - Mode 2 (II):  0.863 Hz triangle LFO, 1.54 ms .. 5.15 ms (deeper, richer motion)
 * - Mode 3 (I+II): 9.75 Hz fast shimmer LFO, 2.75 ms .. 3.65 ms (classic hidden rotary/Leslie!)
 *
 * Circuit details modeled without samples:
 * - Pre-BBD high-shelf pre-emphasis (+2.2 dB @ 3.5 kHz) + 2-pole Butterworth anti-aliasing LPF (~10.5 kHz)
 * - Dual independent BBD delay lines driven in 180-degree anti-phase (+LFO left, -LFO right)
 * - Cubic Hermite fractional delay interpolation (zero zipper noise, smooth pitch modulation)
 * - Subtle BBD bucket soft-saturation + Post-BBD 3-pole Butterworth reconstruction LPF (~10.5 kHz)
 *   + matched de-emphasis
 * - Authentic controllable BBD analog noise floor (defaults to realistic subtle -82 dB)
 * - Click-free smooth crossfading between chorus modes
 */
class JunoChorus
{
public:
    enum class Mode
    {
        Off = 0,
        Chorus1 = 1,
        Chorus2 = 2,
        Chorus12 = 3
    };

    void prepare(double newSampleRate) noexcept
    {
        sampleRate = std::max(8000.0, newSampleRate);
        invSampleRate = 1.0 / sampleRate;

        // Allocate circular delay buffer (enough for 30 ms at up to 384 kHz)
        const size_t minSize = static_cast<size_t>(std::ceil(sampleRate * 0.030)) + 16;
        size_t pow2 = 64;
        while (pow2 < minSize)
            pow2 <<= 1;
        bufferMask = pow2 - 1;
        delayBufL.assign(pow2, 0.0f);
        delayBufR.assign(pow2, 0.0f);
        writeIndex = 0;

        // Design Pre-BBD anti-aliasing 2-pole Butterworth LPF at 10.5 kHz
        const double bbdCutoff = std::min(10500.0, 0.42 * sampleRate);
        designBiquadLpf(preLpfCoeff, bbdCutoff, 0.70710678);

        // Design Post-BBD reconstruction 2-pole Butterworth + 1-pole LPF at 10.2 kHz
        const double postCutoff = std::min(10200.0, 0.41 * sampleRate);
        designBiquadLpf(postLpfCoeff, postCutoff, 0.70710678);
        postOnePoleG = std::tan(kPi * postCutoff / sampleRate);

        // Pre-emphasis / De-emphasis shelf around 3.2 kHz (analog BBD noise-reduction trick)
        emphG = std::tan(kPi * std::min(3200.0, 0.35 * sampleRate) / sampleRate);

        // Smoothers for click-free mode switching
        wetMixSmooth.prepare(sampleRate, 0.025);
        delayMinSmooth.prepare(sampleRate, 0.035);
        delayMaxSmooth.prepare(sampleRate, 0.035);
        lfoRateSmooth.prepare(sampleRate, 0.035);
        sineBlendSmooth.prepare(sampleRate, 0.035);

        rngL.seed(0x3009AAULL);
        rngR.seed(0x3009BBULL);

        reset();
        setMode(mode, true);
    }

    void reset() noexcept
    {
        std::fill(delayBufL.begin(), delayBufL.end(), 0.0f);
        std::fill(delayBufR.begin(), delayBufR.end(), 0.0f);
        writeIndex = 0;
        lfoPhase = 0.0;
        preLpfState = {};
        postLpfStateL = {};
        postLpfStateR = {};
        post1L = post1R = 0.0;
        preEmphState = 0.0;
        deEmphL = deEmphR = 0.0;
        rngL.seed(0x3009AAULL);
        rngR.seed(0x3009BBULL);
        setMode(mode, true);
    }

    void setMode(Mode newMode, bool immediate = false) noexcept
    {
        mode = newMode;

        double targetWet = 0.0;
        double targetMinMs = 1.66;
        double targetMaxMs = 5.35;
        double targetRate = 0.513;
        double targetSineBlend = 0.0;

        switch (mode)
        {
            case Mode::Off:
                targetWet = 0.0;
                break;

            case Mode::Chorus1:
                targetWet = 0.62;
                targetMinMs = 1.66;
                targetMaxMs = 5.35;
                targetRate = 0.513;
                targetSineBlend = 0.08; // Nearly pure analog triangle
                break;

            case Mode::Chorus2:
                targetWet = 0.68;
                targetMinMs = 1.54;
                targetMaxMs = 5.15;
                targetRate = 0.863;
                targetSineBlend = 0.10;
                break;

            case Mode::Chorus12:
                // Classic Juno-60 I+II simultaneous press: fast ~9.75 Hz rotary/vibrato shimmer
                targetWet = 0.66;
                targetMinMs = 2.75;
                targetMaxMs = 3.65;
                targetRate = 9.75;
                targetSineBlend = 0.75; // Smoother rounded triangle/sine at fast rate
                break;
        }

        if (immediate)
        {
            wetMixSmooth.reset(targetWet);
            delayMinSmooth.reset(targetMinMs);
            delayMaxSmooth.reset(targetMaxMs);
            lfoRateSmooth.reset(targetRate);
            sineBlendSmooth.reset(targetSineBlend);
        }
        else
        {
            wetMixSmooth.setTarget(targetWet);
            if (mode != Mode::Off)
            {
                delayMinSmooth.setTarget(targetMinMs);
                delayMaxSmooth.setTarget(targetMaxMs);
                lfoRateSmooth.setTarget(targetRate);
                sineBlendSmooth.setTarget(targetSineBlend);
            }
        }
    }

    // bbdNoiseAmount in [0, 1]; default ~0.35 gives authentic subtle -82 dB MN3009 air
    inline void processSample(float monoIn, float& outL, float& outR, float bbdNoiseAmount = 0.35f) noexcept
    {
        const double wetGain = wetMixSmooth.process();
        const double minMs = delayMinSmooth.process();
        const double maxMs = delayMaxSmooth.process();
        const double rateHz = lfoRateSmooth.process();
        const double sineBlend = sineBlendSmooth.process();

        // Advance Chorus LFO
        lfoPhase += rateHz * invSampleRate;
        if (lfoPhase >= 1.0)
            lfoPhase -= 1.0;

        // Triangle wave in [-1, 1] blended slightly with sine for Mode I+II
        const double tri = (lfoPhase < 0.5) ? (4.0 * lfoPhase - 1.0) : (3.0 - 4.0 * lfoPhase);
        const double sinVal = std::sin(kTwoPi * (lfoPhase - 0.25));
        const double lfo = (1.0 - sineBlend) * tri + sineBlend * sinVal;

        // 1. Pre-emphasis (+2.2 dB above 3.2 kHz)
        const double x = static_cast<double>(monoIn);
        const double lpPre = (emphG * x + preEmphState) / (1.0 + emphG);
        preEmphState = flushDenormal(2.0 * lpPre - preEmphState);
        const double hpPre = x - lpPre;
        const double emphasized = x + 0.28 * hpPre;

        // 2. Anti-aliasing LPF before entering the BBD chips
        const double bbdIn = processBiquad(emphasized, preLpfCoeff, preLpfState);

        // 3. Clean MN3009 BBD headroom (linear on chords, soft-knee only on hot overdrive) + low noise floor
        const double noiseScale = static_cast<double>(std::clamp(bbdNoiseAmount, 0.0f, 1.0f)) * 0.00018;
        const double bbdClean = softKneeLimit(bbdIn, 0.95, 1.45);
        const double inL = bbdClean + noiseScale * rngL.nextBipolar();
        const double inR = bbdClean + noiseScale * rngR.nextBipolar();

        // Write into dual BBD buffers
        delayBufL[writeIndex] = static_cast<float>(inL);
        delayBufR[writeIndex] = static_cast<float>(inR);

        // Read with 180-degree ANTI-PHASE modulation (Left: +lfo, Right: -lfo)
        const double centerMs = 0.5 * (minMs + maxMs);
        const double depthMs = 0.5 * (maxMs - minMs);

        const double delaySamplesL = (centerMs + depthMs * lfo) * 0.001 * sampleRate;
        const double delaySamplesR = (centerMs - depthMs * lfo) * 0.001 * sampleRate;

        const double rawWetL = readHermite(delayBufL, delaySamplesL);
        const double rawWetR = readHermite(delayBufR, delaySamplesR);

        writeIndex = (writeIndex + 1) & bufferMask;

        // 4. Post-BBD reconstruction filter (2-pole Butterworth + 1-pole LPF)
        double filtL = processBiquad(rawWetL, postLpfCoeff, postLpfStateL);
        double filtR = processBiquad(rawWetR, postLpfCoeff, postLpfStateR);

        const double lp1L = (postOnePoleG * filtL + post1L) / (1.0 + postOnePoleG);
        post1L = flushDenormal(2.0 * lp1L - post1L);
        filtL = lp1L;

        const double lp1R = (postOnePoleG * filtR + post1R) / (1.0 + postOnePoleG);
        post1R = flushDenormal(2.0 * lp1R - post1R);
        filtR = lp1R;

        // 5. De-emphasis (complementary -2.2 dB above 3.2 kHz to restore flat response & hush BBD hiss)
        const double lpDeL = (emphG * filtL + deEmphL) / (1.0 + emphG);
        deEmphL = flushDenormal(2.0 * lpDeL - deEmphL);
        const double wetL = filtL - 0.22 * (filtL - lpDeL);

        const double lpDeR = (emphG * filtR + deEmphR) / (1.0 + emphG);
        deEmphR = flushDenormal(2.0 * lpDeR - deEmphR);
        const double wetR = filtR - 0.22 * (filtR - lpDeR);

        // 6. Authentic Juno-60 wet/dry cross-sum with equal-power loudness compensation
        // Keeps overall level consistent when toggling Chorus OFF / I / II / I+II without clipping!
        const double dryGain = 1.0 - 0.34 * wetGain;
        const double wetOutGain = 0.88 * wetGain;
        outL = static_cast<float>(dryGain * x + wetOutGain * wetL);
        outR = static_cast<float>(dryGain * x + wetOutGain * wetR);
    }

private:
    struct BiquadCoeff { double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0; };
    struct BiquadState { double z1 = 0, z2 = 0; };

    void designBiquadLpf(BiquadCoeff& c, double fc, double q) noexcept
    {
        const double w0 = kTwoPi * fc / sampleRate;
        const double cosw = std::cos(w0);
        const double sinw = std::sin(w0);
        const double alpha = sinw / (2.0 * q);
        const double a0 = 1.0 + alpha;

        c.b0 = ((1.0 - cosw) * 0.5) / a0;
        c.b1 = (1.0 - cosw) / a0;
        c.b2 = c.b0;
        c.a1 = (-2.0 * cosw) / a0;
        c.a2 = (1.0 - alpha) / a0;
    }

    static inline double processBiquad(double x, const BiquadCoeff& c, BiquadState& st) noexcept
    {
        const double y = c.b0 * x + st.z1;
        st.z1 = flushDenormal(c.b1 * x - c.a1 * y + st.z2);
        st.z2 = flushDenormal(c.b2 * x - c.a2 * y);
        return y;
    }

    // 4-point Cubic Hermite interpolation for silky pitch-modulated BBD readout
    inline double readHermite(const std::vector<float>& buf, double delaySamples) const noexcept
    {
        const double clamped = std::clamp(delaySamples, 2.0, static_cast<double>(bufferMask - 4));
        const double readPos = static_cast<double>(writeIndex) - clamped;
        const auto idxInt = static_cast<int64_t>(std::floor(readPos));
        const double frac = readPos - static_cast<double>(idxInt);

        const size_t i0 = static_cast<size_t>(idxInt - 1) & bufferMask;
        const size_t i1 = static_cast<size_t>(idxInt) & bufferMask;
        const size_t i2 = static_cast<size_t>(idxInt + 1) & bufferMask;
        const size_t i3 = static_cast<size_t>(idxInt + 2) & bufferMask;

        const double y0 = static_cast<double>(buf[i0]);
        const double y1 = static_cast<double>(buf[i1]);
        const double y2 = static_cast<double>(buf[i2]);
        const double y3 = static_cast<double>(buf[i3]);

        const double c0 = y1;
        const double c1 = 0.5 * (y2 - y0);
        const double c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
        const double c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);

        return ((c3 * frac + c2) * frac + c1) * frac + c0;
    }

    double sampleRate = 44100.0;
    double invSampleRate = 1.0 / 44100.0;
    Mode mode = Mode::Off;

    std::vector<float> delayBufL;
    std::vector<float> delayBufR;
    size_t bufferMask = 0;
    size_t writeIndex = 0;

    double lfoPhase = 0.0;

    BiquadCoeff preLpfCoeff;
    BiquadState preLpfState;
    BiquadCoeff postLpfCoeff;
    BiquadState postLpfStateL;
    BiquadState postLpfStateR;

    double postOnePoleG = 0.5;
    double post1L = 0.0;
    double post1R = 0.0;

    double emphG = 0.2;
    double preEmphState = 0.0;
    double deEmphL = 0.0;
    double deEmphR = 0.0;

    OnePoleSmoother wetMixSmooth;
    OnePoleSmoother delayMinSmooth;
    OnePoleSmoother delayMaxSmooth;
    OnePoleSmoother lfoRateSmooth;
    OnePoleSmoother sineBlendSmooth;

    FastNoiseRng rngL;
    FastNoiseRng rngR;
};

} // namespace junox::dsp
