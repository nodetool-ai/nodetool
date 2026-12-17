#pragma once

#include "PluckedParams.h"
#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace physix_plucked
{

// Instrument-Specific TPT-SVF Acoustic Body Resonator + Stereo 4-Channel Hadamard Room FDN
// Models:
//  - Steel / Nylon Guitar: Helmholtz soundhole A0 (~98-105 Hz), main spruce top T(1,1) (~195-215 Hz),
//    back plate (~260 Hz), dipole & upper wood modes (380-2800 Hz)
//  - Concert Harp: tall tapered spruce soundboard resonances (75-1800+ Hz)
//  - Harpsichord: thin lively spruce soundboard + crisp quill-pluck presence (160-4200 Hz)
//  - Slap Bass: punchy bass cabinet / magnetic pickup resonance
class PluckedBodyResonator
{
public:
    static constexpr int kNumModes = 14;
    static constexpr int kFdnOrder = 4;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        initRoomFdn();
        configured_ = false;
        configure(PluckedInstrument::SteelGuitar, 1.0);
        reset();
    }

    void reset() noexcept
    {
        for (auto& m : modesL_) { m.s1 = 0.0; m.s2 = 0.0; }
        for (auto& m : modesR_) { m.s1 = 0.0; m.s2 = 0.0; }
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            std::fill(fdnBuf_[i].begin(), fdnBuf_[i].end(), 0.0);
            fdnWrite_[i] = 0;
            fdnLp_[i]    = 0.0;
        }
        roomWarmL_ = 0.0;
        roomWarmR_ = 0.0;
    }

    void configure(PluckedInstrument inst, double bodySize) noexcept
    {
        const double clampedSize = std::clamp(bodySize, 0.80, 1.25);
        if (configured_ && inst == currentInst_ && std::abs(clampedSize - currentSize_) < 1.0e-4)
            return;

        configured_  = true;
        currentInst_ = inst;
        currentSize_ = clampedSize;
        const double freqScale = 1.0 / clampedSize;

        struct ModeSpec { double freq; double q; double gain; };
        std::array<ModeSpec, kNumModes> specs{};

        if (inst == PluckedInstrument::SteelGuitar)
        {
            // Dreadnought spruce top + rosewood back/sides
            directDryScale_ = 0.42;
            specs = {{
                {  101.0, 11.5, 1.15 }, // Helmholtz soundhole A0
                {  198.0, 15.0, 1.25 }, // Main spruce top T(1,1)
                {  258.0, 13.5, 0.98 }, // Back plate coupling mode
                {  385.0, 12.0, 0.78 }, // Cross-dipole T(2,1)
                {  472.0, 13.0, 0.72 }, // Longitudinal dipole T(1,2)
                {  610.0, 11.0, 0.60 }, // Mid-wood plate
                {  780.0, 10.0, 0.56 },
                { 1010.0,  9.5, 0.52 },
                { 1290.0,  8.5, 0.54 },
                { 1640.0,  7.5, 0.62 }, // Acoustic presence
                { 2060.0,  6.8, 0.64 },
                { 2520.0,  6.2, 0.56 },
                { 3120.0,  5.8, 0.40 },
                { 4150.0,  5.2, 0.24 }
            }};
        }
        else if (inst == PluckedInstrument::NylonClassical)
        {
            // Spanish fan-braced cedar/spruce classical guitar
            directDryScale_ = 0.36;
            specs = {{
                {   98.0, 11.0, 1.22 }, // Warm Helmholtz A0
                {  208.0, 15.5, 1.28 }, // Main cedar top T(1,1)
                {  266.0, 13.0, 1.02 }, // Back plate mode
                {  375.0, 12.0, 0.84 }, // Warm dipole
                {  458.0, 12.5, 0.76 },
                {  585.0, 11.0, 0.64 },
                {  740.0, 10.0, 0.58 },
                {  940.0,  9.0, 0.54 },
                { 1180.0,  8.2, 0.50 },
                { 1480.0,  7.5, 0.48 },
                { 1860.0,  6.8, 0.44 },
                { 2320.0,  6.0, 0.34 },
                { 2880.0,  5.5, 0.22 },
                { 3650.0,  5.0, 0.12 }
            }};
        }
        else if (inst == PluckedInstrument::ConcertHarp)
        {
            // Tall tapered Sitka spruce concert harp soundboard (75 - 1800+ Hz)
            directDryScale_ = 0.40;
            specs = {{
                {   76.0, 10.5, 1.18 }, // Deep tapered column/box air mode
                {  118.0, 12.0, 1.15 }, // Lower soundboard fundamental
                {  168.0, 13.5, 1.12 },
                {  235.0, 14.0, 1.04 },
                {  318.0, 13.0, 0.92 },
                {  425.0, 12.0, 0.82 },
                {  555.0, 11.0, 0.74 },
                {  720.0, 10.0, 0.68 },
                {  930.0,  9.0, 0.64 },
                { 1180.0,  8.0, 0.62 },
                { 1480.0,  7.2, 0.58 },
                { 1820.0,  6.5, 0.52 },
                { 2380.0,  5.8, 0.36 },
                { 3250.0,  5.2, 0.22 }
            }};
        }
        else if (inst == PluckedInstrument::Harpsichord)
        {
            // Thin lively spruce soundboard + crisp quill-pluck upper brilliance (160 - 4200 Hz)
            directDryScale_ = 0.48;
            specs = {{
                {  164.0, 13.0, 0.96 }, // Thin soundboard low mode
                {  228.0, 14.5, 1.05 },
                {  312.0, 14.0, 0.98 },
                {  424.0, 13.0, 0.90 },
                {  568.0, 12.0, 0.82 },
                {  745.0, 11.0, 0.76 },
                {  985.0, 10.0, 0.74 },
                { 1320.0,  9.0, 0.76 },
                { 1750.0,  8.0, 0.80 },
                { 2280.0,  7.2, 0.84 }, // Baroque quill brilliance
                { 2860.0,  6.8, 0.78 },
                { 3480.0,  6.2, 0.66 },
                { 4180.0,  5.8, 0.50 },
                { 5200.0,  5.2, 0.30 }
            }};
        }
        else // SlapBass
        {
            // Punchy magnetic pickup + 4x10 ported bass cabinet resonance
            directDryScale_ = 0.68;
            specs = {{
                {   62.0,  6.5, 1.15 }, // Bass cabinet port thump
                {  108.0,  7.0, 1.12 }, // Low-end punch
                {  175.0,  7.5, 0.88 },
                {  275.0,  6.8, 0.58 }, // Slight low-mid scoop for slap clarity
                {  430.0,  6.5, 0.44 },
                {  650.0,  6.5, 0.48 },
                {  920.0,  6.0, 0.66 }, // Growl
                { 1320.0,  5.5, 0.78 }, // Finger/thumb pop snap
                { 1850.0,  5.2, 0.86 }, // Metallic fret-clank presence
                { 2480.0,  5.0, 0.88 },
                { 3200.0,  4.8, 0.76 },
                { 4050.0,  4.6, 0.56 },
                { 5000.0,  4.5, 0.36 },
                { 6200.0,  4.5, 0.20 }
            }};
        }

        for (size_t i = 0; i < kNumModes; ++i)
        {
            auto setupMode = [&](Mode& m, double stereoScale)
            {
                const double f = std::clamp(specs[i].freq * freqScale * stereoScale, 28.0, 0.42 * fs_);
                const double g = std::tan(kPi * f / fs_);
                const double r = 1.0 / std::max(1.5, specs[i].q);
                m.a1   = 1.0 / (1.0 + g * (g + r));
                m.a2   = g * m.a1;
                m.a3   = g * m.a2;
                m.gain = specs[i].gain * 0.19;
            };
            // Subtle stereo soundboard radiation asymmetry (+/- 0.7%)
            setupMode(modesL_[i], 0.993);
            setupMode(modesR_[i], 1.007);
        }

        roomWarmAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(7400.0, 0.42 * fs_) / fs_);
    }

    void process(double inL, double inR, double bodyMix, double roomMix, double& outL, double& outR) noexcept
    {
        double bL = 0.0;
        double bR = 0.0;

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

        const double bm   = std::clamp(bodyMix, 0.0, 1.0);
        const double dryW = (1.0 - 0.58 * bm) * directDryScale_ + (1.0 - bm) * 0.45;
        const double sigL = dryW * inL + bm * bL;
        const double sigR = dryW * inR + bm * bR;

        // Stereo 4-Channel Hadamard Room FDN
        std::array<double, kFdnOrder> x{};
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            const int size = static_cast<int>(fdnBuf_[i].size());
            int rIdx = fdnWrite_[i] - fdnDelays_[i];
            if (rIdx < 0)
                rIdx += size;
            const double d = fdnBuf_[i][static_cast<size_t>(rIdx)];
            fdnLp_[i] = physix_rt::flushDenormal((1.0 - fdnLpCoeff_[i]) * d + fdnLpCoeff_[i] * fdnLp_[i]);
            x[i] = fdnLp_[i] * fdnGain_[i];
        }

        // 4x4 Walsh-Hadamard orthogonal mixing matrix (1/sqrt(4) = 0.5)
        const double a0 = x[0] + x[1];
        const double a1 = x[0] - x[1];
        const double a2 = x[2] + x[3];
        const double a3 = x[2] - x[3];

        const std::array<double, kFdnOrder> mixed = {
            0.5 * (a0 + a2),
            0.5 * (a1 + a3),
            0.5 * (a0 - a2),
            0.5 * (a1 - a3)
        };

        const std::array<double, kFdnOrder> feeds = {
             sigL * 0.42,
            -sigR * 0.42,
             sigR * 0.42,
            -sigL * 0.42
        };

        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            fdnBuf_[i][static_cast<size_t>(fdnWrite_[i])] = mixed[i] + feeds[i];
            if (++fdnWrite_[i] >= static_cast<int>(fdnBuf_[i].size()))
                fdnWrite_[i] = 0;
        }

        const double roomRawL = (mixed[0] - mixed[1] + 0.5 * mixed[2]) * 0.58;
        const double roomRawR = (mixed[2] - mixed[3] + 0.5 * mixed[0]) * 0.58;

        roomWarmL_ = physix_rt::flushDenormal(roomWarmL_ + roomWarmAlpha_ * (roomRawL - roomWarmL_));
        roomWarmR_ = physix_rt::flushDenormal(roomWarmR_ + roomWarmAlpha_ * (roomRawR - roomWarmR_));

        const double rm = std::clamp(roomMix, 0.0, 1.0);
        outL = sigL + rm * roomWarmL_ * 0.72;
        outR = sigR + rm * roomWarmR_ * 0.72;
    }

private:
    struct Mode
    {
        double a1   = 0.0;
        double a2   = 0.0;
        double a3   = 0.0;
        double s1   = 0.0;
        double s2   = 0.0;
        double gain = 0.1;
    };

    void initRoomFdn()
    {
        // Mutually prime acoustic chamber / studio room delays (19.7 .. 44.9 ms)
        static constexpr std::array<double, kFdnOrder> kDelayMs = {
            19.7, 27.1, 35.3, 44.9
        };
        constexpr double targetRt60 = 1.48;
        for (size_t i = 0; i < kFdnOrder; ++i)
        {
            const int smp = std::max(64, static_cast<int>(std::round(kDelayMs[i] * 0.001 * fs_)));
            fdnDelays_[i]  = smp;
            fdnBuf_[i].assign(static_cast<size_t>(smp + 8), 0.0);
            fdnWrite_[i]   = 0;
            fdnLp_[i]      = 0.0;
            fdnGain_[i]    = std::pow(10.0, -3.0 * (kDelayMs[i] * 0.001) / targetRt60);
            fdnLpCoeff_[i] = physix_rt::fdnLpFromRef48k(0.22 + 0.05 * static_cast<double>(i), fs_);
        }
    }

    double            fs_             = 48000.0;
    bool              configured_     = false;
    PluckedInstrument currentInst_    = PluckedInstrument::SteelGuitar;
    double            currentSize_    = 1.0;
    double            directDryScale_ = 0.42;
    double            roomWarmAlpha_  = 0.45;
    double            roomWarmL_      = 0.0;
    double            roomWarmR_      = 0.0;

    std::array<Mode, kNumModes>                modesL_{};
    std::array<Mode, kNumModes>                modesR_{};
    std::array<std::vector<double>, kFdnOrder> fdnBuf_{};
    std::array<int, kFdnOrder>                 fdnDelays_{};
    std::array<int, kFdnOrder>                 fdnWrite_{};
    std::array<double, kFdnOrder>              fdnGain_{};
    std::array<double, kFdnOrder>              fdnLp_{};
    std::array<double, kFdnOrder>              fdnLpCoeff_{};
};

} // namespace physix_plucked
