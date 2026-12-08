#pragma once

#include "ElastoPlasticBow.h"
#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace physix_strings
{

// Orchestral String Corpus & Concert Hall Resonator
// Combines:
//  1. 16 Stereo TPT-SVF Acoustic Body Modes (A0 Helmholtz, B1-, B1+, Bridge Hill)
//     supporting Full Orchestra (blended Bass/Cello/Viola/Violin formants) or individual sections
//  2. Stereo Early Stage Reflections (floor + back wall + canopy)
//  3. Lush 8-Channel Walsh-Hadamard Concert Hall FDN (RT60 ~ 2.1 s, warm air absorption)
class StringBodyResonator
{
public:
    static constexpr int kNumModes = 16;
    static constexpr int kFdnOrder = 8;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        configured_ = false; // Always retune all 32 body SVFs when sample rate changes
        initHallFdn();
        configureInstrument(currentInst_);
        reset();
    }

    void reset()
    {
        for (auto& m : modesL_) { m.s1 = 0.0; m.s2 = 0.0; }
        for (auto& m : modesR_) { m.s1 = 0.0; m.s2 = 0.0; }
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            std::fill(fdnBuf_[i].begin(), fdnBuf_[i].end(), 0.0);
            fdnWrite_[i] = 0;
            fdnLp_[i]    = 0.0;
        }
        hallWarmL_ = 0.0;
        hallWarmR_ = 0.0;
    }

    void configureInstrument(StringInstrument inst)
    {
        if (configured_ && inst == currentInst_)
            return;
        configured_  = true;
        currentInst_ = inst;

        struct ModeSpec { double freq; double q; double gain; };
        std::array<ModeSpec, kNumModes> specs{};

        if (inst == StringInstrument::FullOrchestra)
        {
            // Blended Symphonic String Corpus: Bass A0 (66 Hz), Cello A0/B1 (108/182/252 Hz),
            // Viola/Violin A0/B1 (285/455/548 Hz), lush mid-wood warmth, and smooth Bridge Hill (1.6-2.9 kHz)
            specs = {{
                {   66.0,  8.5, 0.95 }, // Contrabass A0
                {  108.0,  9.5, 1.05 }, // Cello A0
                {  180.0, 12.0, 1.05 }, // Cello B1-
                {  252.0, 13.0, 1.00 }, // Cello B1+ / Viola A0
                {  288.0, 11.0, 0.92 }, // Violin A0
                {  385.0, 12.0, 0.85 }, // Viola B1-
                {  462.0, 14.0, 0.95 }, // Violin B1-
                {  548.0, 14.0, 0.92 }, // Violin B1+
                {  720.0, 10.0, 0.65 }, // Corpus mid-wood
                {  960.0,  9.0, 0.58 },
                { 1280.0,  8.0, 0.55 },
                { 1620.0,  5.5, 0.78 }, // Cello Bridge Hill
                { 2120.0,  5.0, 0.76 }, // Viola Bridge Hill
                { 2680.0,  5.0, 0.82 }, // Violin Bridge Hill
                { 3550.0,  5.5, 0.42 }, // Silky upper air
                { 4900.0,  5.0, 0.22 }
            }};
        }
        else if (inst == StringInstrument::Violin)
        {
            specs = {{
                {  278.0, 11.0, 0.95 }, {  340.0,  9.0, 0.45 }, {  462.0, 18.0, 1.10 }, {  545.0, 19.0, 1.12 },
                {  680.0, 13.0, 0.65 }, {  850.0, 11.0, 0.58 }, { 1080.0, 10.0, 0.52 }, { 1380.0,  9.0, 0.48 },
                { 1760.0,  8.0, 0.50 }, { 2180.0,  6.5, 0.65 }, { 2560.0,  5.2, 0.95 }, { 2950.0,  5.5, 0.88 },
                { 3450.0,  6.0, 0.55 }, { 4200.0,  6.0, 0.35 }, { 5200.0,  5.5, 0.22 }, { 6400.0,  5.0, 0.14 }
            }};
        }
        else if (inst == StringInstrument::Viola)
        {
            specs = {{
                {  228.0, 10.0, 1.00 }, {  295.0,  9.0, 0.55 }, {  378.0, 16.0, 1.10 }, {  448.0, 17.0, 1.12 },
                {  580.0, 13.0, 0.68 }, {  750.0, 11.0, 0.58 }, {  980.0, 10.0, 0.52 }, { 1260.0,  9.0, 0.50 },
                { 1620.0,  7.5, 0.56 }, { 1980.0,  5.8, 0.78 }, { 2280.0,  5.2, 0.90 }, { 2650.0,  5.5, 0.72 },
                { 3200.0,  5.8, 0.45 }, { 3950.0,  5.5, 0.28 }, { 4900.0,  5.0, 0.18 }, { 5900.0,  5.0, 0.10 }
            }};
        }
        else if (inst == StringInstrument::Cello)
        {
            specs = {{
                {  106.0, 10.0, 1.15 }, {  140.0,  9.0, 0.55 }, {  178.0, 16.0, 1.22 }, {  248.0, 17.0, 1.18 },
                {  335.0, 13.0, 0.74 }, {  455.0, 11.0, 0.62 }, {  620.0, 10.0, 0.55 }, {  840.0,  9.0, 0.52 },
                { 1120.0,  7.5, 0.56 }, { 1420.0,  5.8, 0.78 }, { 1680.0,  5.2, 0.92 }, { 2020.0,  5.5, 0.74 },
                { 2550.0,  5.8, 0.46 }, { 3250.0,  5.5, 0.28 }, { 4100.0,  5.0, 0.16 }, { 5100.0,  5.0, 0.10 }
            }};
        }
        else // Contrabass
        {
            specs = {{
                {   62.0,  9.5, 1.25 }, {   84.0,  8.5, 0.65 }, {  105.0, 14.0, 1.28 }, {  148.0, 15.0, 1.18 },
                {  205.0, 12.0, 0.78 }, {  285.0, 10.0, 0.64 }, {  395.0,  9.0, 0.56 }, {  540.0,  8.5, 0.52 },
                {  740.0,  7.0, 0.58 }, {  960.0,  5.5, 0.82 }, { 1180.0,  5.2, 0.88 }, { 1480.0,  5.5, 0.66 },
                { 1880.0,  5.5, 0.40 }, { 2450.0,  5.0, 0.22 }, { 3150.0,  5.0, 0.14 }, { 3950.0,  5.0, 0.08 }
            }};
        }

        for (size_t i = 0; i < kNumModes; ++i)
        {
            // Subtle stereo corpus asymmetry (+0.8% / -0.8% mode spread L vs R for rich 3D stage width)
            auto setupMode = [&](Mode& m, double freqScale)
            {
                const double f = std::min(specs[i].freq * freqScale, 0.42 * fs_);
                const double g = std::tan(kPi * f / fs_);
                const double r = 1.0 / std::max(1.5, specs[i].q);
                m.a1   = 1.0 / (1.0 + g * (g + r));
                m.a2   = g * m.a1;
                m.a3   = g * m.a2;
                m.gain = specs[i].gain * 0.17;
            };
            setupMode(modesL_[i], 0.992);
            setupMode(modesR_[i], 1.008);
        }

        hallWarmAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(6800.0, 0.42 * fs_) / fs_);
    }

    // Process stereo stage bridge signal through dual-stereo body corpus + 8-ch Concert Hall FDN
    void process(double inL, double inR, double bodyMix, double roomMix, double& outL, double& outR) noexcept
    {
        double bL = 0.0, bR = 0.0;
        for (size_t i = 0; i < kNumModes; ++i)
        {
            auto& mL = modesL_[i];
            const double v3L = inL - mL.s2;
            const double v1L = mL.a1 * mL.s1 + mL.a2 * v3L;
            const double v2L = mL.s2 + mL.a2 * mL.s1 + mL.a3 * v3L;
            mL.s1 = physix_rt::flushDenormal(2.0 * v1L - mL.s1);
            mL.s2 = physix_rt::flushDenormal(2.0 * v2L - mL.s2);
            bL += v1L * mL.gain;

            auto& mR = modesR_[i];
            const double v3R = inR - mR.s2;
            const double v1R = mR.a1 * mR.s1 + mR.a2 * v3R;
            const double v2R = mR.s2 + mR.a2 * mR.s1 + mR.a3 * v3R;
            mR.s1 = physix_rt::flushDenormal(2.0 * v1R - mR.s1);
            mR.s2 = physix_rt::flushDenormal(2.0 * v2R - mR.s2);
            bR += v1R * mR.gain;
        }

        const double dryW = 1.0 - 0.68 * bodyMix;
        const double sigL = dryW * inL * 0.45 + bodyMix * bL;
        const double sigR = dryW * inR * 0.45 + bodyMix * bR;

        // 8-Channel Walsh-Hadamard Concert Hall FDN (lush 2.1s symphony hall bloom!)
        std::array<double, kFdnOrder> x{};
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            const int size = static_cast<int>(fdnBuf_[i].size());
            int rIdx = fdnWrite_[i] - fdnDelays_[i];
            if (rIdx < 0) rIdx += size;
            const double d = fdnBuf_[i][static_cast<size_t>(rIdx)];
            // Air & velvet-seat high-frequency hall absorption (SR-invariant)
            fdnLp_[i] = physix_rt::flushDenormal((1.0 - fdnLpCoeff_[i]) * d + fdnLpCoeff_[i] * fdnLp_[i]);
            x[i] = fdnLp_[i] * fdnGain_[i];
        }

        auto butterfly = [](double& a, double& b) noexcept
        {
            const double s = a + b, d = a - b;
            a = s; b = d;
        };
        for (size_t i = 0; i < 8; i += 2) butterfly(x[i], x[i + 1]);
        for (size_t i = 0; i < 8; i += 4) { butterfly(x[i], x[i + 2]); butterfly(x[i + 1], x[i + 3]); }
        for (size_t i = 0; i < 4; ++i)    butterfly(x[i], x[i + 4]);

        constexpr double kNorm = 0.35355339059327376; // 1 / sqrt(8)
        double hallL = 0.0, hallR = 0.0;
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            const double mixed = x[i] * kNorm;
            const double sign  = (i & 1) ? -1.0 : 1.0;
            const double feed  = ((i < 4) ? sigL : sigR) * 0.38 * sign;
            fdnBuf_[i][static_cast<size_t>(fdnWrite_[i])] = mixed + feed;
            if (++fdnWrite_[i] >= static_cast<int>(fdnBuf_[i].size()))
                fdnWrite_[i] = 0;

            if (i < 4) hallL += mixed * sign;
            else       hallR += mixed * sign;
        }

        hallWarmL_ = physix_rt::flushDenormal(hallWarmL_ + hallWarmAlpha_ * (hallL - hallWarmL_));
        hallWarmR_ = physix_rt::flushDenormal(hallWarmR_ + hallWarmAlpha_ * (hallR - hallWarmR_));

        outL = sigL + roomMix * hallWarmL_ * 0.65;
        outR = sigR + roomMix * hallWarmR_ * 0.65;
    }

private:
    struct Mode
    {
        double a1 = 0.0, a2 = 0.0, a3 = 0.0;
        double s1 = 0.0, s2 = 0.0;
        double gain = 0.1;
    };

    void initHallFdn()
    {
        // Concert hall mutually prime reflection delays (23 ms .. 73 ms -> rich, dense symphonic hall!)
        static constexpr std::array<double, kFdnOrder> kDelayMs = {
            23.3, 29.7, 36.1, 43.9, 51.3, 58.7, 65.9, 73.1
        };
        constexpr double targetRt60 = 2.15;
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            const int smp = std::max(64, static_cast<int>(std::round(kDelayMs[i] * 0.001 * fs_)));
            fdnDelays_[i]  = smp;
            fdnBuf_[i].assign(static_cast<size_t>(smp + 8), 0.0);
            fdnWrite_[i]   = 0;
            fdnLp_[i]      = 0.0;
            fdnGain_[i]    = std::pow(10.0, -3.0 * (kDelayMs[i] * 0.001) / targetRt60);
            fdnLpCoeff_[i] = physix_rt::fdnLpFromRef48k(0.24 + 0.035 * static_cast<double>(i), fs_);
        }
    }

    double           fs_            = 48000.0;
    bool             configured_    = false;
    StringInstrument currentInst_   = StringInstrument::FullOrchestra;
    double           hallWarmAlpha_ = 0.4;
    double           hallWarmL_     = 0.0;
    double           hallWarmR_     = 0.0;

    std::array<Mode, kNumModes>                modesL_{};
    std::array<Mode, kNumModes>                modesR_{};
    std::array<std::vector<double>, kFdnOrder> fdnBuf_{};
    std::array<int, kFdnOrder>                 fdnDelays_{};
    std::array<int, kFdnOrder>                 fdnWrite_{};
    std::array<double, kFdnOrder>              fdnGain_{};
    std::array<double, kFdnOrder>              fdnLp_{};
    std::array<double, kFdnOrder>              fdnLpCoeff_{};
};

} // namespace physix_strings
