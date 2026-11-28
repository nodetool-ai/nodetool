#pragma once

#include "BassModelParams.h"
#include "DspUtils.h"

namespace bassx::dsp {

// Studio Optical/FET Bass Compressor (LA-2A / 1176 inspired).
// Features:
//  - Sidechain 85 Hz HPF so deep B0/E1 fundamentals don't cause pumping
//  - Program-dependent dual-stage optical release (tight transient recovery + smooth sustain)
//  - Variable Punch attack control (clamping vs punchy finger/slap attack)
//  - Soft-knee gain computer + automatic musical makeup gain
class BassCompressor
{
public:
    void prepare(double sr) noexcept
    {
        sampleRate = sr;
        scHPF.configure(Biquad::Type::HighPass, sr, 85.0, 0.707);
        reset();
    }

    void reset() noexcept
    {
        scHPF.reset();
        fastEnv = 0.0;
        slowEnv = 0.0;
        gainReductionDb = 0.0f;
    }

    inline double process(double x, const BassParameters& params) noexcept
    {
        const double amt = clampd(static_cast<double>(params.compAmount), 0.0, 1.0);
        if (amt < 0.005)
        {
            gainReductionDb = 0.0f;
            return x;
        }

        // Sidechain detection filtered above 85 Hz so deep low end stays massive and un-pumped
        const double sc = std::fabs(scHPF.process(x)) * 0.75 + std::fabs(x) * 0.35;

        // Attack controlled by compPunch: 0 = 3.5 ms (tight studio clamp), 1 = 34 ms (punchy snap)
        const double attackMs = 3.5 + 30.5 * clampd(static_cast<double>(params.compPunch), 0.0, 1.0);
        const double fastRelMs = 45.0;
        const double slowRelMs = 240.0;

        const double atkCoeff = 1.0 - std::exp(-1.0 / (sampleRate * attackMs * 0.001));
        const double fastRelCoeff = 1.0 - std::exp(-1.0 / (sampleRate * fastRelMs * 0.001));
        const double slowRelCoeff = 1.0 - std::exp(-1.0 / (sampleRate * slowRelMs * 0.001));

        // Dual-stage optical envelope follower
        if (sc > fastEnv)
            fastEnv += atkCoeff * (sc - fastEnv);
        else
            fastEnv += fastRelCoeff * (sc - fastEnv);

        if (fastEnv > slowEnv)
            slowEnv += (atkCoeff * 0.35) * (fastEnv - slowEnv);
        else
            slowEnv += slowRelCoeff * (fastEnv - slowEnv);

        const double env = std::max(fastEnv, slowEnv * 0.85);
        const double envDb = 20.0 * std::log10(std::max(env, 1.0e-6));

        // Threshold drops from -6 dB to -26 dB, ratio rises from 2.2:1 to 7:1 as amt increases
        const double thresholdDb = -6.0 - 20.0 * amt;
        const double ratio = 2.2 + 4.8 * amt;
        constexpr double kneeDb = 6.0;

        double grDb = 0.0;
        const double overDb = envDb - thresholdDb;
        if (overDb > -kneeDb * 0.5)
        {
            if (overDb < kneeDb * 0.5)
            {
                const double t = overDb + kneeDb * 0.5;
                grDb = ((1.0 / ratio) - 1.0) * (t * t) / (2.0 * kneeDb);
            }
            else
            {
                grDb = ((1.0 / ratio) - 1.0) * overDb;
            }
        }

        // Clamp extreme reduction
        grDb = clampd(grDb, -20.0, 0.0);
        gainReductionDb = static_cast<float>(-grDb);

        // Automatic musical makeup gain keeps perceived loudness punchy and consistent
        const double makeupDb = amt * 5.2;
        const double totalGain = std::pow(10.0, (grDb + makeupDb) * 0.05);

        return x * totalGain;
    }

    float getGainReductionDb() const noexcept { return gainReductionDb; }

private:
    double sampleRate = 48000.0;
    Biquad scHPF;
    double fastEnv = 0.0;
    double slowEnv = 0.0;
    float gainReductionDb = 0.0f;
};

} // namespace bassx::dsp
