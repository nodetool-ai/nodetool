#pragma once

#include "DspUtils.h"
#include <cmath>

namespace prophetx::dsp
{

// Dual-Character 24 dB/oct 4-Pole Resonant Low-Pass Analog VCF
//
// Models both legendary Prophet-5 filter revisions with 4x oversampled Zero-Delay Feedback (ZDF)
// nonlinear OTA ladder stages:
//   - REV 2 (SSM2040): Dave Rossum's discrete-OTA core. Creamy warm internal saturation,
//                      gentle even-harmonic bias, lush bass retention under high resonance,
//                      liquid self-oscillation.
//   - REV 3 (CEM3320): Curtis integrated 4-pole VCF. Tighter, punchier, higher clean headroom
//                      per stage, crisper resonant bite and sharper brass edge.
class ProphetFilter
{
public:
    enum class Revision : int
    {
        Rev2_SSM2040 = 0,
        Rev3_CEM3320 = 1
    };

    void prepare(double sampleRate, uint32_t noiseSeed = 0x20403320u) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        osSr = sr * static_cast<double>(kOversample);
        initialSeed = noiseSeed;
        // SR-invariant 4th-order Butterworth decimation LPF at 0.43 * sr (0.1075 * osSr)
        designDecimationFilter(sr * 0.43, osSr);
        reset();
    }

    void reset() noexcept
    {
        rng.seed(initialSeed);
        s1 = s2 = s3 = s4 = 0.0;
        prevInput = 0.0;
        decBiquad[0].reset();
        decBiquad[1].reset();
    }

    // Process one audio sample with 4x oversampling
    // cutoffHz: desired filter cutoff in Hz (20 .. 20000)
    // resonance: normalized [0, 1] (self-oscillates cleanly near >= 0.94)
    float process(float input, float cutoffHz, float resonance, Revision rev) noexcept
    {
        // Clamp cutoff safely below Nyquist of oversampled rate (with headroom for audio-rate FM)
        const double maxFc = std::min(22000.0, osSr * 0.42);
        const double fc = clampd(static_cast<double>(cutoffHz), 16.0, maxFc);
        const double g = std::tan(kPi * fc / osSr);
        const double G = g / (1.0 + g);
        const double G2 = G * G;
        const double G3 = G2 * G;
        const double G4 = G2 * G2;

        const double r = clampd(static_cast<double>(resonance), 0.0, 1.0);
        // Musical resonance taper: fine control around brass/vocal sweet spot, smooth self-oscillation at top
        const double resCurve = std::pow(r, 0.88);

        double k = 0.0;
        double stageDrive = 1.0;
        double invStageDrive = 1.0;
        double inputDrive = 1.0;
        double bassComp = 0.0;
        double asymBias = 0.0;
        double fbSatScale = 1.0;

        if (rev == Revision::Rev2_SSM2040)
        {
            // SSM2040: warmer, creamier OTA differential saturation, lush bass retention, singing self-oscillation
            k = resCurve * 4.24;
            stageDrive = 0.90;
            invStageDrive = 1.0 / stageDrive;
            inputDrive = 1.38;
            bassComp = 0.34 * resCurve;
            asymBias = 0.075;
            fbSatScale = 0.72;
        }
        else
        {
            // CEM3320: punchier, tighter, higher linear OTA headroom, crisper brass resonance
            k = resCurve * 4.20;
            stageDrive = 0.42;
            invStageDrive = 1.0 / stageDrive;
            inputDrive = 0.88;
            bassComp = 0.02 * resCurve;
            asymBias = 0.005;
            fbSatScale = 0.82;
        }

        // Tiny analog thermal floor so filter self-oscillates reliably even with zero oscillator input
        const double thermalNoise = static_cast<double>(rng.nextBipolar()) * 1.5e-6;
        const double inNow = static_cast<double>(input) * inputDrive + thermalNoise;

        double outAccum = 0.0;

        // 4x oversampled linear interpolation of input + decimation
        for (int os = 0; os < kOversample; ++os)
        {
            const double alpha = static_cast<double>(os + 1) * (1.0 / static_cast<double>(kOversample));
            const double x = prevInput + alpha * (inNow - prevInput);

            // Zero-delay feedback prediction:
            // Linearized state sum S = G^3*s1 + G^2*s2 + G*s3 + s4
            const double S = G3 * s1 + G2 * s2 + G * s3 + s4;

            // Bass compensation adds slight feed-forward of input proportional to resonance
            // (restores fundamental warmth in Rev2 SSM2040)
            const double xComp = x * (1.0 + bassComp);

            // Solve feedback loop with soft saturation on the feedback path
            double u = (xComp - k * S) / (1.0 + k * G4);

            // Soft nonlinear OTA input stage (with subtle Rev2 even-harmonic asymmetry)
            const double uAsym = u + asymBias * (u * u) / (1.0 + std::abs(u));
            const double uSat = fastTanhD(uAsym * fbSatScale) / fbSatScale;

            // 4 cascaded nonlinear 1-pole ZDF OTA stages
            const double y1 = tickStage(uSat, s1, G, stageDrive, invStageDrive);
            const double y2 = tickStage(y1,   s2, G, stageDrive, invStageDrive);
            const double y3 = tickStage(y2,   s3, G, stageDrive, invStageDrive);
            const double y4 = tickStage(y3,   s4, G, stageDrive, invStageDrive);

            // SR-invariant 4th-order Butterworth anti-aliasing decimation filter at 4x rate
            double dec = decBiquad[0].process(y4);
            dec = decBiquad[1].process(dec);
            outAccum = dec;
        }

        prevInput = inNow;
        s1 = flushDenormal(s1);
        s2 = flushDenormal(s2);
        s3 = flushDenormal(s3);
        s4 = flushDenormal(s4);

        // Normalize output gain slightly between Rev 2 and Rev 3 so switching feels level-matched
        const double outGain = (rev == Revision::Rev2_SSM2040) ? 0.96 : 1.06;
        return static_cast<float>(outAccum * outGain);
    }

private:
    static constexpr int kOversample = 4;

    static double tickStage(double x, double& s, double G, double drive, double invDrive) noexcept
    {
        // Authentic OTA differential-pair transconductance saturation: I_out = I_abc * tanh((V_in - V_cap) / 2Vt)
        const double diff = x - s;
        const double satDiff = fastTanhD(diff * drive) * invDrive;
        const double v = satDiff * G;
        const double y = v + s;
        s = y + v;
        return y;
    }

    struct DecimBiquad
    {
        double b0 = 1.0, b1 = 0.0, b2 = 0.0;
        double a1 = 0.0, a2 = 0.0;
        double z1 = 0.0, z2 = 0.0;

        void reset() noexcept { z1 = z2 = 0.0; }

        inline double process(double x) noexcept
        {
            const double y = b0 * x + z1;
            z1 = flushDenormal(b1 * x - a1 * y + z2);
            z2 = flushDenormal(b2 * x - a2 * y);
            return y;
        }
    };

    void designDecimationFilter(double cutoffHz, double fs) noexcept
    {
        constexpr double qs[2] = { 0.541196100146197, 1.3065629648763766 };
        const double w0 = kTwoPi * cutoffHz / fs;
        const double cosW = std::cos(w0);
        const double sinW = std::sin(w0);
        for (int i = 0; i < 2; ++i)
        {
            const double alpha = sinW / (2.0 * qs[i]);
            const double a0 = 1.0 + alpha;
            decBiquad[i].b0 = ((1.0 - cosW) * 0.5) / a0;
            decBiquad[i].b1 = (1.0 - cosW) / a0;
            decBiquad[i].b2 = ((1.0 - cosW) * 0.5) / a0;
            decBiquad[i].a1 = (-2.0 * cosW) / a0;
            decBiquad[i].a2 = (1.0 - alpha) / a0;
        }
    }

    double sr = 48000.0;
    double osSr = 192000.0;
    uint32_t initialSeed = 0x20403320u;

    double s1 = 0.0, s2 = 0.0, s3 = 0.0, s4 = 0.0;
    double prevInput = 0.0;
    DecimBiquad decBiquad[2];
    FastRng rng;
};

} // namespace prophetx::dsp
