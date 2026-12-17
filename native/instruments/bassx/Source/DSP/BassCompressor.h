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
        fastRelCoeff = 1.0 - std::exp(-1.0 / (sr * 0.045));
        slowRelCoeff = 1.0 - std::exp(-1.0 / (sr * 0.240));
        amtSmoother.prepare(sr, 12.0);
        lastPunch = -1.0f;
        atkCoeff = 1.0 - std::exp(-1.0 / (sr * 0.015));
        reset();
    }

    void reset() noexcept
    {
        scHPF.reset();
        fastGrDb = 0.0;
        slowGrDb = 0.0;
        gainReductionDb = 0.0f;
        amtSmoother.reset(0.0);
        amtSeeded = false;
    }

    inline double process(double x, const BassParameters& params) noexcept
    {
        const double targetAmt = clampd(static_cast<double>(params.compAmount), 0.0, 1.0);
        if (!amtSeeded)
        {
            amtSmoother.reset(targetAmt);
            amtSeeded = true;
        }
        else
        {
            amtSmoother.setTarget(targetAmt);
        }

        const double amt = amtSmoother.next();
        if (amt < 0.001 && fastGrDb > -0.005 && slowGrDb > -0.005)
        {
            fastGrDb = 0.0;
            slowGrDb = 0.0;
            gainReductionDb = 0.0f;
            return x;
        }

        // Cache attack coefficient only when compPunch changes (hoists std::exp out of inner loop)
        if (params.compPunch != lastPunch)
        {
            lastPunch = params.compPunch;
            const double attackMs = 3.5 + 30.5 * clampd(static_cast<double>(params.compPunch), 0.0, 1.0);
            atkCoeff = 1.0 - std::exp(-1.0 / (sampleRate * attackMs * 0.001));
        }

        // Sidechain detection filtered above 85 Hz so deep low end stays massive and un-pumped
        const double sc = std::fabs(scHPF.process(x)) * 0.75 + std::fabs(x) * 0.35;
        const double scDb = 20.0 * std::log10(std::max(sc, 1.0e-6));

        // Threshold drops from -6 dB to -26 dB, ratio rises from 2.2:1 to 7:1 as amt increases
        const double thresholdDb = -6.0 - 20.0 * amt;
        const double ratio = 2.2 + 4.8 * amt;
        constexpr double kneeDb = 6.0;

        // Instantaneous C1 quadratic soft-knee gain computer in dB domain
        double instGrDb = 0.0;
        const double overDb = scDb - thresholdDb;
        if (overDb > -kneeDb * 0.5)
        {
            if (overDb < kneeDb * 0.5)
            {
                const double t = overDb + kneeDb * 0.5;
                instGrDb = ((1.0 / ratio) - 1.0) * (t * t) / (2.0 * kneeDb);
            }
            else
            {
                instGrDb = ((1.0 / ratio) - 1.0) * overDb;
            }
        }
        instGrDb = clampd(instGrDb, -20.0, 0.0);

        // Dual-stage optical envelope smoothing in dB domain (negative values = more compression = attack)
        if (instGrDb < fastGrDb)
            fastGrDb += atkCoeff * (instGrDb - fastGrDb);
        else
            fastGrDb += fastRelCoeff * (instGrDb - fastGrDb);

        if (fastGrDb < slowGrDb)
            slowGrDb += (atkCoeff * 0.35) * (fastGrDb - slowGrDb);
        else
            slowGrDb += slowRelCoeff * (fastGrDb - slowGrDb);

        fastGrDb = flushDenormal(fastGrDb);
        slowGrDb = flushDenormal(slowGrDb);

        const double grDb = clampd(std::min(fastGrDb, slowGrDb * 0.85), -20.0, 0.0);
        gainReductionDb = static_cast<float>(-grDb);

        // Automatic musical makeup gain keeps perceived loudness punchy and consistent
        const double makeupDb = amt * 5.2;
        // exp(dB * ln(10)/20) avoids slower pow(10, ...)
        constexpr double kDbToLn = 0.1151292546497022842;
        const double totalGain = std::exp((grDb + makeupDb) * kDbToLn);

        return x * totalGain;
    }

    float getGainReductionDb() const noexcept { return gainReductionDb; }

private:
    double sampleRate = 48000.0;
    Biquad scHPF;
    double fastGrDb = 0.0;
    double slowGrDb = 0.0;
    double atkCoeff = 0.001;
    double fastRelCoeff = 0.0005;
    double slowRelCoeff = 0.0001;
    float lastPunch = -1.0f;
    ParamSmoother amtSmoother;
    bool amtSeeded = false;
    float gainReductionDb = 0.0f;
};

} // namespace bassx::dsp
