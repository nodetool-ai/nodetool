#pragma once

#include "BassModelParams.h"
#include "DspUtils.h"
#include <array>

namespace bassx::dsp {

// Zero-Latency Analog OC-2 Style Phase-Locked Sub-Octaver.
// Isolates the bass fundamental, tracks zero-crossings with hysteresis through a flip-flop
// frequency divider (f0 / 2), shapes it smoothly with a 2-pole sub lowpass, and envelopes it
// tightly to the original string dynamics -> pure, liquid analog sub weight!
class AnalogSubOctaver
{
public:
    void prepare(double sr) noexcept
    {
        sampleRate = sr;
        // Isolate fundamental cleanly for rock-solid flip-flop triggering
        detectLP1.configure(Biquad::Type::LowPass, sr, 145.0, 0.707);
        detectLP2.configure(Biquad::Type::LowPass, sr, 145.0, 0.707);
        detectHP.configure(Biquad::Type::HighPass, sr, 26.0, 0.707);

        // Smooth the divided square wave into a warm analog sine-like sub
        subShapeLP1.configure(Biquad::Type::LowPass, sr, 105.0, 0.85);
        subShapeLP2.configure(Biquad::Type::LowPass, sr, 130.0, 0.707);
        subSafeHP.configure(Biquad::Type::HighPass, sr, 24.0, 0.707);

        envAtk = 1.0 - std::exp(-1.0 / (sr * 0.008));
        envRel = 1.0 - std::exp(-1.0 / (sr * 0.045));
        mixSmoother.prepare(sr, 12.0);
        mixSeeded = false;
        reset();
    }

    void reset() noexcept
    {
        detectLP1.reset();
        detectLP2.reset();
        detectHP.reset();
        subShapeLP1.reset();
        subShapeLP2.reset();
        subSafeHP.reset();
        schmittHigh = false;
        subPolarity = 1.0;
        fundEnv = 0.0;
        mixSmoother.reset(0.0);
        mixSeeded = false;
    }

    inline double process(double x, double targetMix) noexcept
    {
        const double clampedMix = clampd(targetMix, 0.0, 1.0);
        if (!mixSeeded)
        {
            mixSmoother.reset(clampedMix);
            mixSeeded = true;
        }
        else
        {
            mixSmoother.setTarget(clampedMix);
        }
        const double mix = mixSmoother.next();
        if (mix < 1.0e-4)
            return x;

        const double fund = detectHP.process(detectLP2.process(detectLP1.process(x)));
        const double af = std::fabs(fund);
        fundEnv = flushDenormal(fundEnv + ((af > fundEnv) ? envAtk : envRel) * (af - fundEnv));

        // Adaptive Schmitt trigger hysteresis prevents false double-triggers on harmonics
        const double hyst = std::max(0.0015, fundEnv * 0.16);
        if (!schmittHigh && fund > hyst)
        {
            schmittHigh = true;
            subPolarity = -subPolarity; // Divide frequency by 2 on positive rising edge!
        }
        else if (schmittHigh && fund < -hyst)
        {
            schmittHigh = false;
        }

        // Gate sub smoothly when signal is quiet
        const double gate = clampd((fundEnv - 0.001) * 180.0, 0.0, 1.0);
        const double rawSub = subPolarity * fundEnv * gate * 1.45;
        const double smoothSub = subSafeHP.process(subShapeLP2.process(subShapeLP1.process(rawSub)));

        // Blend analog sub underneath original bass without losing punch
        return x + smoothSub * mix * 0.85;
    }

private:
    double sampleRate = 48000.0;
    Biquad detectLP1, detectLP2, detectHP;
    Biquad subShapeLP1, subShapeLP2, subSafeHP;

    bool schmittHigh = false;
    double subPolarity = 1.0;
    double fundEnv = 0.0;
    double envAtk = 0.01;
    double envRel = 0.001;
    ParamSmoother mixSmoother;
    bool mixSeeded = false;
};

// High-Passed Analog BBD Stereo Bass Chorus + Studio Early-Reflection Room + Mono-Low Tightener & Limiter.
class StudioMasterChain
{
public:
    struct StereoOut { float left = 0.0f; float right = 0.0f; };

    void prepare(double sr)
    {
        sampleRate = sr;

        // Crossover at 150 Hz so sub-bass stays 100% MONO and phase-coherent!
        xoverLow.configure(Biquad::Type::LowPass, sr, 150.0, 0.707);
        xoverHigh.configure(Biquad::Type::HighPass, sr, 150.0, 0.707);

        // Stereo BBD Chorus delay lines (~35 ms max)
        const int maxChorusSamples = static_cast<int>(sr * 0.045) + 32;
        chorusL.prepare(maxChorusSamples);
        chorusR.prepare(maxChorusSamples);
        chorusToneL.configure(Biquad::Type::LowPass, sr, 4800.0, 0.707);
        chorusToneR.configure(Biquad::Type::LowPass, sr, 4800.0, 0.707);

        // 4-line Hadamard FDN Studio Room (short, natural wooden studio ambience)
        constexpr std::array<double, 4> roomMs = { 13.7, 19.3, 27.1, 35.9 };
        for (int i = 0; i < 4; ++i)
        {
            roomDelayLen[i] = std::max(16, static_cast<int>(sr * roomMs[static_cast<size_t>(i)] * 0.001));
            roomLines[i].prepare(roomDelayLen[i] + 16);
            roomDamp[i].setCutoff(3200.0 - 300.0 * i, sr);
        }
        roomHPF.configure(Biquad::Type::HighPass, sr, 140.0, 0.707);

        dcL.prepare(sr, 12.0);
        dcR.prepare(sr, 12.0);

        limAtk = 1.0 - std::exp(-1.0 / (sr * 0.0008));
        limRel = 1.0 - std::exp(-1.0 / (sr * 0.065));

        // Precompute quadrature rotation step for 0.62 Hz chorus LFO (zero per-sample sin/cos!)
        const double lfoOmega = kTwoPi * 0.62 / sr;
        lfoStepCos = std::cos(lfoOmega);
        lfoStepSin = std::sin(lfoOmega);

        chorusMixSmoother.prepare(sr, 12.0);
        roomMixSmoother.prepare(sr, 12.0);
        masterGainSmoother.prepare(sr, 12.0);
        smoothersSeeded = false;
        lastMasterGainDb = -999.0f;

        reset();
    }

    void reset() noexcept
    {
        xoverLow.reset();
        xoverHigh.reset();
        chorusL.clear();
        chorusR.clear();
        chorusToneL.reset();
        chorusToneR.reset();
        for (int i = 0; i < 4; ++i)
        {
            roomLines[i].clear();
            roomDamp[i].reset();
        }
        roomHPF.reset();
        dcL.reset();
        dcR.reset();
        lfoCos = 1.0;
        lfoSin = 0.0;
        limEnv = 0.0;
        chorusMixSmoother.reset(0.0);
        roomMixSmoother.reset(0.0);
        masterGainSmoother.reset(1.0);
        smoothersSeeded = false;
        lastMasterGainDb = -999.0f;
    }

    inline StereoOut process(double monoInput, const BassParameters& params) noexcept
    {
        // Smooth continuous parameters (hoisting dbToGain std::pow out of sample loop)
        const double targetChorus = clampd(static_cast<double>(params.chorusMix), 0.0, 1.0);
        const double targetRoom   = clampd(static_cast<double>(params.roomMix), 0.0, 1.0);
        if (params.masterGainDb != lastMasterGainDb || !smoothersSeeded)
        {
            lastMasterGainDb = params.masterGainDb;
            const double mg = static_cast<double>(dbToGain(params.masterGainDb));
            if (!smoothersSeeded)
                masterGainSmoother.reset(mg);
            else
                masterGainSmoother.setTarget(mg);
        }
        if (!smoothersSeeded)
        {
            chorusMixSmoother.reset(targetChorus);
            roomMixSmoother.reset(targetRoom);
            smoothersSeeded = true;
        }
        else
        {
            chorusMixSmoother.setTarget(targetChorus);
            roomMixSmoother.setTarget(targetRoom);
        }

        const double cMix = chorusMixSmoother.next();
        const double rMix = roomMixSmoother.next();
        const double masterGain = masterGainSmoother.next();

        // Complementary phase-coherent crossover at 150 Hz:
        // lowMono + highMono == monoInput with ZERO phase notch at 150 Hz!
        const double lowMono = xoverLow.process(monoInput);
        const double highMono = monoInput - lowMono;

        double hiL = highMono;
        double hiR = highMono;

        // 1. High-Passed Analog BBD Stereo Bass Chorus (Cubic Hermite + quadrature oscillator)
        if (cMix > 1.0e-4)
        {
            const double nextCos = lfoCos * lfoStepCos - lfoSin * lfoStepSin;
            const double nextSin = lfoSin * lfoStepCos + lfoCos * lfoStepSin;
            const double invNorm = 1.5 - 0.5 * (nextCos * nextCos + nextSin * nextSin);
            lfoCos = nextCos * invNorm;
            lfoSin = nextSin * invNorm;

            const double baseMs = 9.5;
            const double depthMs = 3.2;
            const double dL = (baseMs + depthMs * lfoSin) * 0.001 * sampleRate;
            const double dR = (baseMs + depthMs * lfoCos) * 0.001 * sampleRate;

            chorusL.push(highMono);
            chorusR.push(highMono);

            const double wetL = chorusToneL.process(chorusL.readHermite(dL));
            const double wetR = chorusToneR.process(chorusR.readHermite(dR));

            hiL = highMono * (1.0 - 0.35 * cMix) + wetL * (0.65 * cMix);
            hiR = highMono * (1.0 - 0.35 * cMix) + wetR * (0.65 * cMix);
        }

        // 2. Algorithmic Studio Room Early Reflections (high-passed so lows stay tight!)
        double roomL = 0.0;
        double roomR = 0.0;
        if (rMix > 1.0e-4)
        {
            const double rIn = roomHPF.process(monoInput) * 0.45;
            std::array<double, 4> d {};
            for (int i = 0; i < 4; ++i)
                d[i] = roomDamp[i].process(roomLines[i].readLinear(static_cast<double>(roomDelayLen[i])));

            // Normalized 4x4 Hadamard orthogonal feedback matrix (feedback 0.46 -> warm tight studio room)
            constexpr double fb = 0.46 * 0.5;
            const double h0 = (d[0] + d[1] + d[2] + d[3]) * fb;
            const double h1 = (d[0] - d[1] + d[2] - d[3]) * fb;
            const double h2 = (d[0] + d[1] - d[2] - d[3]) * fb;
            const double h3 = (d[0] - d[1] - d[2] + d[3]) * fb;

            roomLines[0].push(rIn + h0);
            roomLines[1].push(-rIn + h1);
            roomLines[2].push(rIn + h2);
            roomLines[3].push(-rIn + h3);

            roomL = (d[0] + d[2]) * 0.55;
            roomR = (d[1] + d[3]) * 0.55;
        }

        // Recombine phase-coherent mono sub + stereo highs + studio room
        double outL = (lowMono + hiL + roomL * rMix * 0.72) * masterGain;
        double outR = (lowMono + hiR + roomR * rMix * 0.72) * masterGain;

        outL = dcL.process(outL);
        outR = dcR.process(outR);

        // 3. Smooth Studio Safety Limiter (prevents any harsh digital clipping while staying transparent)
        const double peak = std::max(std::fabs(outL), std::fabs(outR));
        limEnv = flushDenormal(limEnv + ((peak > limEnv) ? limAtk : limRel) * (peak - limEnv));
        constexpr double ceiling = 0.88;
        const double limGain = (limEnv > ceiling) ? (ceiling / limEnv) : 1.0;

        outL = fastTanh(outL * limGain * 1.02) * 0.98;
        outR = fastTanh(outR * limGain * 1.02) * 0.98;

        return { static_cast<float>(outL), static_cast<float>(outR) };
    }

private:
    double sampleRate = 48000.0;
    Biquad xoverLow, xoverHigh;

    WaveguideDelay chorusL, chorusR;
    Biquad chorusToneL, chorusToneR;
    double lfoCos = 1.0;
    double lfoSin = 0.0;
    double lfoStepCos = 1.0;
    double lfoStepSin = 0.0;
    ParamSmoother chorusMixSmoother;
    ParamSmoother roomMixSmoother;
    ParamSmoother masterGainSmoother;
    bool smoothersSeeded = false;
    float lastMasterGainDb = -999.0f;

    std::array<WaveguideDelay, 4> roomLines;
    std::array<int, 4> roomDelayLen { 600, 900, 1200, 1600 };
    std::array<OnePoleLP, 4> roomDamp;
    Biquad roomHPF;

    DCBlocker dcL, dcR;
    double limEnv = 0.0;
    double limAtk = 0.02;
    double limRel = 0.0005;
};

} // namespace bassx::dsp
