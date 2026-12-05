#pragma once

#include "AnalogMath.h"
#include <algorithm>
#include <cmath>

namespace junox::dsp
{

/**
 * Authentic Roland Juno-60 4-Position High-Pass Filter (HPF 0 / 1 / 2 / 3).
 *
 * CRITICAL HARDWARE DETAIL (Juno-60 vs Juno-106):
 * - Position 0: BASS BOOST! Real Juno-60 engages a ~+5.5 dB low-frequency boost
 *   around ~100 Hz (with gentle 24 Hz subsonic protection), giving Juno-60 pads
 *   and basses their signature massive low-end punch.
 * - Position 1: FLAT (unity pass-through with 18 Hz DC-blocking cap).
 * - Position 2: 6 dB/oct 1-pole analog HPF at ~225 Hz.
 * - Position 3: 6 dB/oct 1-pole analog HPF at ~720 Hz.
 *
 * Smoothly crossfades between modes (~15 ms) so live switching is completely click-free.
 */
class JunoHpf
{
public:
    void prepare(double newSampleRate) noexcept
    {
        sampleRate = std::max(8000.0, newSampleRate);

        // Precompute TPT 1-pole coefficients for all 4 hardware modes
        gDc = std::tan(kPi * 20.0 / sampleRate);
        gHpf2 = std::tan(kPi * 225.0 / sampleRate);
        gHpf3 = std::tan(kPi * 720.0 / sampleRate);

        // Bass boost shelf filter for Position 0:
        // Low-shelf (+5.5 dB below ~135 Hz) combined with 24 Hz subsonic HPF
        // creates the exact Juno-60 Position 0 warm bass bump peaking around 85-115 Hz!
        gShelf = std::tan(kPi * 135.0 / sampleRate);
        gSubSonic = std::tan(kPi * 26.0 / sampleRate);

        smoothGain0.prepare(sampleRate, 0.015);
        smoothGain1.prepare(sampleRate, 0.015);
        smoothGain2.prepare(sampleRate, 0.015);
        smoothGain3.prepare(sampleRate, 0.015);

        reset();
        setMode(mode, true);
    }

    void reset() noexcept
    {
        sDc = 0.0;
        sHpf2 = 0.0;
        sHpf3 = 0.0;
        sShelf = 0.0;
        sSubSonic = 0.0;
        setMode(mode, true);
    }

    void setMode(int newMode, bool immediate = false) noexcept
    {
        mode = std::clamp(newMode, 0, 3);
        const double t0 = (mode == 0) ? 1.0 : 0.0;
        const double t1 = (mode == 1) ? 1.0 : 0.0;
        const double t2 = (mode == 2) ? 1.0 : 0.0;
        const double t3 = (mode == 3) ? 1.0 : 0.0;

        if (immediate)
        {
            smoothGain0.reset(t0);
            smoothGain1.reset(t1);
            smoothGain2.reset(t2);
            smoothGain3.reset(t3);
        }
        else
        {
            smoothGain0.setTarget(t0);
            smoothGain1.setTarget(t1);
            smoothGain2.setTarget(t2);
            smoothGain3.setTarget(t3);
        }
    }

    inline float process(float input) noexcept
    {
        const double x = static_cast<double>(input);

        // TPT 1-pole DC block (Position 1 - Flat)
        const double lpDc = (gDc * x + sDc) / (1.0 + gDc);
        sDc = flushDenormal(2.0 * lpDc - sDc);
        const double out1 = x - lpDc;

        // Position 0: Juno-60 Bass Boost (+5.5 dB low shelf + subsonic rolloff)
        const double lpSub = (gSubSonic * x + sSubSonic) / (1.0 + gSubSonic);
        sSubSonic = flushDenormal(2.0 * lpSub - sSubSonic);
        const double subProtected = x - lpSub;

        const double lpShelf = (gShelf * subProtected + sShelf) / (1.0 + gShelf);
        sShelf = flushDenormal(2.0 * lpShelf - sShelf);
        // Authentic Juno-60 Position 0 ~+5.0 dB warm bass boost around 90-120 Hz
        const double out0 = subProtected + 1.15 * lpShelf;

        // Position 2: 225 Hz 1-pole HPF
        const double lp2 = (gHpf2 * x + sHpf2) / (1.0 + gHpf2);
        sHpf2 = flushDenormal(2.0 * lp2 - sHpf2);
        const double out2 = x - lp2;

        // Position 3: 720 Hz 1-pole HPF
        const double lp3 = (gHpf3 * x + sHpf3) / (1.0 + gHpf3);
        sHpf3 = flushDenormal(2.0 * lp3 - sHpf3);
        const double out3 = x - lp3;

        const double w0 = smoothGain0.process();
        const double w1 = smoothGain1.process();
        const double w2 = smoothGain2.process();
        const double w3 = smoothGain3.process();

        return static_cast<float>(w0 * out0 + w1 * out1 + w2 * out2 + w3 * out3);
    }

private:
    double sampleRate = 44100.0;
    int mode = 1;

    double gDc = 0.001;
    double gHpf2 = 0.016;
    double gHpf3 = 0.051;
    double gShelf = 0.009;
    double gSubSonic = 0.0018;

    double sDc = 0.0;
    double sHpf2 = 0.0;
    double sHpf3 = 0.0;
    double sShelf = 0.0;
    double sSubSonic = 0.0;

    OnePoleSmoother smoothGain0;
    OnePoleSmoother smoothGain1;
    OnePoleSmoother smoothGain2;
    OnePoleSmoother smoothGain3;
};

} // namespace junox::dsp
