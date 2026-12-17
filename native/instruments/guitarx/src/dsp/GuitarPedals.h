#pragma once

#include "DspUtils.h"
#include "../synth/GuitarParams.h"

namespace guitarx
{

// Cinematic Guitar Pedalboard:
// 1. Optical / Bias Tremolo (Spaghetti Western / Twin Noir vibe)
// 2. Stereo Analog Chorus / Vibrato (Indie / Shoegaze width)
// 3. Analog Tape / BBD Stereo Delay (dark feedback, wow/flutter, tape saturation)
// 4. Dual-Mode Reverb:
//    - Mode 0: Authentic Dispersive 3-Spring Surf Tank (allpass drip/chirp on sharp transients!)
//    - Mode 1: Lush 8-Line Hadamard FDN Ambient Shimmer Hall (+1 octave pitch-shifted feedback!)
class GuitarPedals
{
public:
    void prepare(double sr)
    {
        sampleRate = sr;

        // Chorus delay lines (up to 40 ms)
        const size_t chorusMax = static_cast<size_t>(sr * 0.045) + 16;
        chorusDelayL.prepare(chorusMax);
        chorusDelayR.prepare(chorusMax);

        // Stereo Tape Delay (up to 1.25 s)
        const size_t delayMax = static_cast<size_t>(sr * 1.25) + 32;
        tapeDelayL.prepare(delayMax);
        tapeDelayR.prepare(delayMax);

        // 3-Spring Tank delay lines (~31ms, ~37ms, ~43ms scaled to SR)
        static constexpr double kSpringMs[3] = { 31.3, 37.9, 44.7 };
        for (int i = 0; i < 3; ++i)
            springLines[i].prepare(static_cast<size_t>(sr * kSpringMs[i] * 0.001) + 32);

        // Shimmer 8-line FDN prime-spaced delay lengths (~37ms..109ms)
        static constexpr double kFdnMs[8] = { 37.3, 43.9, 53.1, 61.7, 71.9, 83.3, 97.1, 109.7 };
        for (int i = 0; i < 8; ++i)
        {
            fdnLengths[i] = kFdnMs[i] * 0.001 * sr;
            fdnLines[i].prepare(static_cast<size_t>(fdnLengths[i]) + 64);
        }

        // Dual-window octave-up granular delay buffer for Shimmer Hall (~90 ms)
        shimmerBufSize = static_cast<size_t>(sr * 0.090) + 64;
        shimmerDelay.prepare(shimmerBufSize + 32);

        // SR-invariant delay time smoother (~14 ms) and pedal bypass/mix smoothers (12 ms)
        delaySmoothCoeff = 1.0 - std::exp(-1.0 / (sr * 0.014));
        tremDepthSmoother.prepare(sr, 12.0);
        chorusMixSmoother.prepare(sr, 12.0);
        delayMixSmoother.prepare(sr, 12.0);
        reverbMixSmoother.prepare(sr, 12.0);

        reset();
    }

    void reset() noexcept
    {
        tremPhase = 0.0;
        chorusPhase = 0.0;
        wowPhase = 0.0;
        flutterPhase = 0.0;
        shimmerPhase = 0.0;
        fdnModPhase = 0.0;

        chorusDelayL.clear();
        chorusDelayR.clear();
        tapeDelayL.clear();
        tapeDelayR.clear();
        tapeLpL.reset();
        tapeLpR.reset();
        tapeHpL.reset();
        tapeHpR.reset();
        tapeLpL.setLowpass(2900.0, sampleRate);
        tapeLpR.setLowpass(2750.0, sampleRate);
        tapeHpL.setLowpass(115.0, sampleRate);
        tapeHpR.setLowpass(115.0, sampleRate);

        for (int i = 0; i < 3; ++i)
        {
            springLines[i].clear();
            springLp[i].reset();
            springLp[i].setLowpass(3400.0 - 250.0 * i, sampleRate);
        }
        for (int i = 0; i < kSpringDispStages; ++i)
        {
            springDispL[i].reset();
            springDispR[i].reset();
            // Dispersive allpass coefficients create authentic spring-reverb chirp/drip!
            springDispL[i].setCoefficient(0.68 - 0.02 * i);
            springDispR[i].setCoefficient(0.66 - 0.02 * i);
        }
        springBandpassL.reset();
        springBandpassR.reset();
        springBandpassL.setBandpass(1350.0, 0.65, sampleRate);
        springBandpassR.setBandpass(1480.0, 0.65, sampleRate);
        springState[0] = springState[1] = springState[2] = 0.0;

        for (int i = 0; i < 8; ++i)
        {
            fdnLines[i].clear();
            fdnLp[i].reset();
            fdnLp[i].setLowpass(5800.0 - 280.0 * i, sampleRate);
            fdnState[i] = 0.0;
        }
        shimmerDelay.clear();
        shimmerLp.reset();
        shimmerLp.setLowpass(6400.0, sampleRate);
        shimmerHp.reset();
        shimmerHp.setLowpass(260.0, sampleRate);

        smoothedDelaySamples = 0.36 * sampleRate;
        delayTimeSeeded = false;
        tremDepthSmoother.reset(0.0);
        chorusMixSmoother.reset(0.0);
        delayMixSmoother.reset(0.0);
        reverbMixSmoother.reset(0.0);
        mixSmoothersSeeded = false;
    }

    void processStereo(float monoIn, float& outL, float& outR, const GuitarParameters& params) noexcept
    {
        double L = static_cast<double>(monoIn);
        double R = L;

        const double targetTremDepth = params.tremEnabled ? clampd(static_cast<double>(params.tremDepth), 0.0, 1.0) : 0.0;
        const double targetChorusDepth = params.chorusEnabled ? clampd(static_cast<double>(params.chorusDepth), 0.0, 1.0) : 0.0;
        const double targetChorusMix = (targetChorusDepth > 0.005) ? (0.48 * (0.45 + 0.55 * targetChorusDepth)) : 0.0;
        const double targetDelayMix = params.delayEnabled ? clampd(static_cast<double>(params.delayMix), 0.0, 0.85) : 0.0;
        const double targetReverbMix = params.reverbEnabled ? clampd(static_cast<double>(params.reverbMix), 0.0, 0.88) : 0.0;

        if (!mixSmoothersSeeded)
        {
            tremDepthSmoother.reset(targetTremDepth);
            chorusMixSmoother.reset(targetChorusMix);
            delayMixSmoother.reset(targetDelayMix);
            reverbMixSmoother.reset(targetReverbMix);
            mixSmoothersSeeded = true;
        }
        else
        {
            tremDepthSmoother.setTarget(targetTremDepth);
            chorusMixSmoother.setTarget(targetChorusMix);
            delayMixSmoother.setTarget(targetDelayMix);
            reverbMixSmoother.setTarget(targetReverbMix);
        }

        const double depth = tremDepthSmoother.next();
        const double cMix  = chorusMixSmoother.next();
        const double dMix  = delayMixSmoother.next();
        const double rMix  = reverbMixSmoother.next();

        // ============================================================
        // 1. Optical / Bias Tremolo (Spaghetti Western / Vintage Amp)
        // ============================================================
        if (depth > 1.0e-4)
        {
            const double rate = clampd(static_cast<double>(params.tremRate), 0.3, 14.0);
            tremPhase += kTwoPi * rate / sampleRate;
            if (tremPhase >= kTwoPi) tremPhase -= kTwoPi;

            // Classic Fender optocoupler shape: slightly asymmetrical rounded wave
            const double lfo = 0.5 * (1.0 - std::cos(tremPhase));
            const double shaped = std::pow(lfo, 0.78);
            const double gain = 1.0 - depth * 0.90 * shaped;
            L *= gain;
            R *= gain;
        }

        // ============================================================
        // 2. Stereo Analog BBD Chorus / Vibrato (Cubic Hermite)
        // ============================================================
        chorusDelayL.push(L);
        chorusDelayR.push(R);
        if (cMix > 1.0e-4)
        {
            const double cRate = clampd(static_cast<double>(params.chorusRate), 0.08, 6.0);
            const double cDepth = clampd(static_cast<double>(params.chorusDepth), 0.0, 1.0);
            chorusPhase += kTwoPi * cRate / sampleRate;
            if (chorusPhase >= kTwoPi) chorusPhase -= kTwoPi;

            // Quadrature L/R modulation for wide analog chorus stereo field
            const double baseMs = 9.5;
            const double modMs = 4.8 * cDepth;
            const double dL = (baseMs + modMs * std::sin(chorusPhase)) * 0.001 * sampleRate;
            const double dR = (baseMs + modMs * std::cos(chorusPhase)) * 0.001 * sampleRate;

            const double wetL = chorusDelayL.readHermite(dL);
            const double wetR = chorusDelayR.readHermite(dR);
            L = L * (1.0 - cMix * 0.4) + wetL * cMix;
            R = R * (1.0 - cMix * 0.4) + wetR * cMix;
        }

        // ============================================================
        // 3. Analog Tape / BBD Stereo Ping-Pong Delay (Cubic Hermite + SR-invariant smoother)
        // ============================================================
        if (dMix > 1.0e-4)
        {
            const double targetDelay = clampd(static_cast<double>(params.delayTimeMs), 55.0, 1100.0) * 0.001 * sampleRate;
            if (!delayTimeSeeded)
            {
                smoothedDelaySamples = targetDelay;
                delayTimeSeeded = true;
            }
            else
            {
                smoothedDelaySamples += (targetDelay - smoothedDelaySamples) * delaySmoothCoeff;
            }

            // Subtle analog tape wow & flutter
            wowPhase += kTwoPi * 0.55 / sampleRate;
            flutterPhase += kTwoPi * 5.8 / sampleRate;
            if (wowPhase >= kTwoPi) wowPhase -= kTwoPi;
            if (flutterPhase >= kTwoPi) flutterPhase -= kTwoPi;
            const double mod = (0.00075 * std::sin(wowPhase) + 0.00018 * std::sin(flutterPhase)) * sampleRate;

            const double readL = tapeDelayL.readHermite(std::max(4.0, smoothedDelaySamples + mod));
            const double readR = tapeDelayR.readHermite(std::max(4.0, smoothedDelaySamples * 0.75 - mod));

            // Dark analog tape feedback path with gentle saturation
            const double fb = clampd(static_cast<double>(params.delayFeedback), 0.0, 0.88);
            const double darkL = tapeLpL.processLP(tapeHpL.processHP(std::tanh(readL * 1.15) / 1.15));
            const double darkR = tapeLpR.processLP(tapeHpR.processHP(std::tanh(readR * 1.15) / 1.15));

            // Cross-coupled stereo ping-pong feedback
            tapeDelayL.push(flushDenormal(L + darkR * fb));
            tapeDelayR.push(flushDenormal(R + darkL * fb));

            L += darkL * dMix;
            R += darkR * dMix;
        }
        else
        {
            tapeDelayL.push(0.0);
            tapeDelayR.push(0.0);
        }

        // ============================================================
        // 4. Dual-Mode Reverb: Surf 3-Spring Tank vs Post-Rock Shimmer Hall
        // ============================================================
        if (rMix > 1.0e-4)
        {
            double revL = 0.0;
            double revR = 0.0;

            if (params.reverbMode == static_cast<int>(ReverbModeType::Spring))
                processSpringTank(L, R, revL, revR, params.reverbDecay);
            else
                processShimmerHall(L, R, revL, revR, params.reverbDecay);

            // Dry/wet crossfade that keeps guitar body punchy even in big ambient washes
            const double dryGain = 1.0 - rMix * 0.42;
            L = L * dryGain + revL * rMix;
            R = R * dryGain + revR * rMix;
        }

        outL = static_cast<float>(flushDenormal(L));
        outR = static_cast<float>(flushDenormal(R));
    }

private:
    // Authentic Dispersive 3-Spring Surf Tank (allpass dispersion chain produces iconic spring drip!)
    void processSpringTank(double inL, double inR, double& outL, double& outR, float decayParam) noexcept
    {
        const double mono = 0.5 * (inL + inR);

        // Feed input through dispersive allpass chains (high frequencies travel slower -> spring drip!)
        double dispL = mono;
        double dispR = mono;
        for (int i = 0; i < kSpringDispStages; ++i)
        {
            dispL = springDispL[i].process(dispL);
            dispR = springDispR[i].process(dispR);
        }

        const double fb = 0.48 + 0.44 * clampd(static_cast<double>(decayParam), 0.05, 0.96);
        static constexpr double kSpringMs[3] = { 30.7, 37.3, 44.1 };

        // Read 3 physical spring lengths with coupled reflection matrix
        double r[3];
        for (int i = 0; i < 3; ++i)
            r[i] = springLines[i].readLinear(kSpringMs[i] * 0.001 * sampleRate);

        const double sum = (r[0] + r[1] + r[2]) * 0.3333;
        for (int i = 0; i < 3; ++i)
        {
            const double coupled = (r[i] * 0.68 - sum * 0.42);
            const double damped = springLp[i].processLP(coupled);
            const double excite = (i == 1 ? dispR : dispL) * 0.55;
            springLines[i].push(flushDenormal(std::tanh((excite + damped * fb) * 1.1) / 1.1));
        }

        // Metallic tank pickup coloration + stereo spring tap spread
        const double rawL = r[0] * 0.58 + r[2] * 0.42 - r[1] * 0.25;
        const double rawR = r[1] * 0.58 + r[2] * 0.42 - r[0] * 0.25;
        outL = rawL * 0.55 + springBandpassL.process(rawL) * 0.65;
        outR = rawR * 0.55 + springBandpassR.process(rawR) * 0.65;
    }

    // Lush 8-Line Hadamard FDN Ambient Shimmer Hall with +1 Octave Pitch Shifter in feedback!
    void processShimmerHall(double inL, double inR, double& outL, double& outR, float decayParam) noexcept
    {
        fdnModPhase += kTwoPi * 0.31 / sampleRate;
        if (fdnModPhase >= kTwoPi) fdnModPhase -= kTwoPi;

        const double fb = 0.58 + 0.38 * clampd(static_cast<double>(decayParam), 0.05, 0.96);

        double x[8];
        for (int i = 0; i < 8; ++i)
        {
            const double mod = std::sin(fdnModPhase + static_cast<double>(i) * 0.785) * (0.0006 * sampleRate);
            x[i] = fdnLines[i].readHermite(std::max(16.0, fdnLengths[i] + mod));
        }

        // 8x8 normalized Hadamard orthogonal diffusion matrix (fast Walsh-Hadamard transform!)
        double h[8];
        for (int i = 0; i < 8; ++i) h[i] = x[i];
        // Stage 1 (stride 1)
        for (int i = 0; i < 8; i += 2) { double a = h[i], b = h[i+1]; h[i] = a + b; h[i+1] = a - b; }
        // Stage 2 (stride 2)
        for (int i = 0; i < 8; i += 4)
        {
            double a0 = h[i], a1 = h[i+1], b0 = h[i+2], b1 = h[i+3];
            h[i] = a0 + b0; h[i+1] = a1 + b1; h[i+2] = a0 - b0; h[i+3] = a1 - b1;
        }
        // Stage 3 (stride 4)
        constexpr double kNorm = 0.35355339059327376; // 1 / sqrt(8)
        for (int i = 0; i < 4; ++i)
        {
            double a = h[i], b = h[i+4];
            h[i]   = (a + b) * kNorm;
            h[i+4] = (a - b) * kNorm;
        }

        // Real-time dual-window +1 octave pitch shifter (reads at 2x speed with overlapping Hann windows)
        const double shimmerFeed = (x[0] + x[2] + x[4] + x[6]) * 0.25;
        shimmerDelay.push(flushDenormal(shimmerFeed));

        const double winSamples = std::min(static_cast<double>(shimmerBufSize - 16), 0.068 * sampleRate);
        // To shift pitch UP by +1 octave (2x speed), read pointer moves backward at 1 sample/sample
        // so delay decreases from winSamples down to 2 at rate 1.0/sample!
        shimmerPhase += 1.0 / winSamples;
        if (shimmerPhase >= 1.0) shimmerPhase -= 1.0;
        const double ph2 = (shimmerPhase >= 0.5) ? (shimmerPhase - 0.5) : (shimmerPhase + 0.5);

        const double delayA = 4.0 + (1.0 - shimmerPhase) * (winSamples - 8.0);
        const double delayB = 4.0 + (1.0 - ph2)          * (winSamples - 8.0);
        const double winA = 0.5 - 0.5 * std::cos(kTwoPi * shimmerPhase);
        const double winB = 0.5 - 0.5 * std::cos(kTwoPi * ph2);

        double octUp = shimmerDelay.readHermite(delayA) * winA + shimmerDelay.readHermite(delayB) * winB;
        octUp = shimmerLp.processLP(shimmerHp.processHP(octUp));

        const double shimmerAmt = 0.22 + 0.26 * clampd(static_cast<double>(decayParam), 0.0, 1.0);

        for (int i = 0; i < 8; ++i)
        {
            const double dryIn = ((i & 1) == 0 ? inL : inR) * 0.35;
            const double shimIn = octUp * shimmerAmt * ((i & 2) ? 0.55 : -0.45);
            const double damped = fdnLp[i].processLP(h[i] * fb + shimIn);
            fdnLines[i].push(flushDenormal(std::tanh((dryIn + damped) * 0.95) / 0.95));
        }

        outL = (x[0] + x[2] - x[4] + x[6]) * 0.42 + octUp * 0.22;
        outR = (x[1] - x[3] + x[5] + x[7]) * 0.42 - octUp * 0.18;
    }

    static constexpr int kSpringDispStages = 6;

    double sampleRate = 48000.0;
    double tremPhase = 0.0;
    double chorusPhase = 0.0;
    double wowPhase = 0.0;
    double flutterPhase = 0.0;
    double shimmerPhase = 0.0;
    double fdnModPhase = 0.0;
    double smoothedDelaySamples = 17280.0;
    double delaySmoothCoeff = 0.0015;
    bool delayTimeSeeded = false;
    ParamSmoother tremDepthSmoother;
    ParamSmoother chorusMixSmoother;
    ParamSmoother delayMixSmoother;
    ParamSmoother reverbMixSmoother;
    bool mixSmoothersSeeded = false;

    FracDelayLine<double> chorusDelayL, chorusDelayR;
    FracDelayLine<double> tapeDelayL, tapeDelayR;
    OnePole tapeLpL, tapeLpR, tapeHpL, tapeHpR;

    std::array<FracDelayLine<double>, 3> springLines;
    std::array<OnePole, 3> springLp;
    std::array<FirstOrderAllpass, kSpringDispStages> springDispL, springDispR;
    Biquad springBandpassL, springBandpassR;
    std::array<double, 3> springState{};

    std::array<FracDelayLine<double>, 8> fdnLines;
    std::array<double, 8> fdnLengths{};
    std::array<OnePole, 8> fdnLp;
    std::array<double, 8> fdnState{};
    FracDelayLine<double> shimmerDelay;
    size_t shimmerBufSize = 4096;
    OnePole shimmerLp, shimmerHp;
};

} // namespace guitarx
