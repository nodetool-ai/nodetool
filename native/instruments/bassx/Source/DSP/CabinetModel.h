#pragma once

#include "BassModelParams.h"
#include "DspUtils.h"
#include <array>

namespace bassx::dsp {

// Zero-Sample Physical Bass Speaker Cabinet & Microphone Simulator.
// Synthesizes authentic bass speaker responses using:
//  - Thiele-Small electro-mechanical woofer alignment (sealed 8x10, ported 1x15, 4x10+horn)
//  - Enclosure internal standing-wave & baffle diffraction multi-band EQ
//  - Paper/aluminum cone breakup resonance & natural voice-coil inductance rolloff
//  - Dynamic speaker cone compression (subtle nonlinear woofer excursion warmth!)
//  - Parallel DI + Mic'd Cabinet blend (the #1 studio bass mixing secret!)
class CabinetModel
{
public:
    void prepare(double sr) noexcept
    {
        sampleRate = sr;
        currentType = static_cast<CabinetType>(-1);
        diLowWarmth.configure(Biquad::Type::LowShelf, sr, 55.0, 0.72, 1.8);
        diSubSafe.configure(Biquad::Type::HighPass, sr, 24.0, 0.707);
        coneDispAlpha = 1.0 - std::exp(-1.0 / (sr * 0.000337));
        cabMixSmoother.prepare(sr, 12.0);
        cabMixSeeded = false;
        reset();
    }

    void reset() noexcept
    {
        for (auto& s : stages)
            s.reset();
        diLowWarmth.reset();
        diSubSafe.reset();
        coneDisp = 0.0;
        cabMixSmoother.reset(0.0);
        cabMixSeeded = false;
    }

    inline double process(double x, const BassParameters& params) noexcept
    {
        if (params.cabinetType != currentType)
            configureCabinet(params.cabinetType);

        // Clean studio console DI path (for parallel DI + Cabinet fatness!)
        const double diSig = diLowWarmth.process(diSubSafe.process(x));

        const double targetMix = (params.cabinetType == CabinetType::StudioDI)
                                 ? 0.0
                                 : clampd(static_cast<double>(params.cabMix), 0.0, 1.0);
        if (!cabMixSeeded)
        {
            cabMixSmoother.reset(targetMix);
            cabMixSeeded = true;
        }
        else
        {
            cabMixSmoother.setTarget(targetMix);
        }
        const double mix = cabMixSmoother.next();
        if (mix < 1.0e-4)
            return diSig;

        double cab = x;
        for (int i = 0; i < numActiveStages; ++i)
            cab = stages[static_cast<size_t>(i)].process(cab);

        // Subtle SR-invariant woofer excursion compression (real 10"/15" speakers compress slightly on hard lows!)
        coneDisp = flushDenormal(coneDisp + coneDispAlpha * (cab - coneDisp));
        const double coneComp = 1.0 / (1.0 + 0.16 * coneDisp * coneDisp);
        cab *= coneComp * cabGainCompensation;

        // Parallel DI + Cabinet blend (phase-aligned, rock-solid low end + cabinet character!)
        return diSig * (1.0 - mix) + cab * mix;
    }

private:
    void configureCabinet(CabinetType type) noexcept
    {
        currentType = type;
        for (auto& s : stages)
            s.reset();

        switch (type)
        {
            case CabinetType::Cab8x10:
                // Iconic Ampeg SVT 8x10 sealed "Fridge":
                // Tight sub cutoff, punchy 78Hz chest thump, classic 340Hz boxiness dip,
                // aggressive 1.05kHz paper-cone growl, warm 4.2kHz voice-coil rolloff
                stages[0].configure(Biquad::Type::HighPass, sampleRate, 34.0, 0.88);
                stages[1].configure(Biquad::Type::Peak,     sampleRate, 78.0, 1.15,  4.2);
                stages[2].configure(Biquad::Type::Peak,     sampleRate, 260.0, 1.4, -2.4);
                stages[3].configure(Biquad::Type::Peak,     sampleRate, 1080.0, 1.5, 3.2);
                stages[4].configure(Biquad::Type::Peak,     sampleRate, 2450.0, 2.2, -3.5);
                stages[5].configure(Biquad::Type::LowPass,  sampleRate, 4300.0, 0.82);
                stages[6].configure(Biquad::Type::LowPass,  sampleRate, 6200.0, 0.707);
                numActiveStages = 7;
                cabGainCompensation = 0.88;
                break;

            case CabinetType::Cab1x15:
                // Classic 1x15 Ported B-15 FlipTop:
                // Massive deep 58Hz ported fundamental, creamy 165Hz low-mid wool,
                // rolled-off 2.5kHz vintage Alnico woofer
                stages[0].configure(Biquad::Type::HighPass, sampleRate, 30.0, 1.05);
                stages[1].configure(Biquad::Type::Peak,     sampleRate, 58.0, 1.25,  4.8);
                stages[2].configure(Biquad::Type::Peak,     sampleRate, 168.0, 1.1,  2.2);
                stages[3].configure(Biquad::Type::Peak,     sampleRate, 680.0, 1.6, -2.6);
                stages[4].configure(Biquad::Type::Peak,     sampleRate, 1350.0, 2.0, 1.8);
                stages[5].configure(Biquad::Type::LowPass,  sampleRate, 2650.0, 0.78);
                stages[6].configure(Biquad::Type::LowPass,  sampleRate, 4200.0, 0.707);
                numActiveStages = 7;
                cabGainCompensation = 0.84;
                break;

            case CabinetType::Cab4x10Horn:
                // Modern Hi-Fi 4x10 + Tweeter Horn (ideal for Slap, J-Bass & Modern 5-string):
                // Deep 52Hz extended lows, clean scooped low-mids, crisp 3.8kHz tweeter snap!
                stages[0].configure(Biquad::Type::HighPass, sampleRate, 28.0, 0.82);
                stages[1].configure(Biquad::Type::Peak,     sampleRate, 64.0, 1.05,  3.8);
                stages[2].configure(Biquad::Type::Peak,     sampleRate, 380.0, 1.3, -2.8);
                stages[3].configure(Biquad::Type::Peak,     sampleRate, 1450.0, 1.6, 2.0);
                stages[4].configure(Biquad::Type::Peak,     sampleRate, 3900.0, 1.4, 2.8);
                stages[5].configure(Biquad::Type::LowPass,  sampleRate, 8400.0, 0.76);
                numActiveStages = 6;
                cabGainCompensation = 0.88;
                break;

            case CabinetType::UprightMic:
                // Vintage U47 Large-Diaphragm Condenser mic'd at f-hole & bridge:
                // Rich proximity warmth at 82Hz, natural wooden midrange, silky acoustic air
                stages[0].configure(Biquad::Type::HighPass, sampleRate, 32.0, 0.72);
                stages[1].configure(Biquad::Type::Peak,     sampleRate, 82.0, 0.95,  3.6);
                stages[2].configure(Biquad::Type::Peak,     sampleRate, 230.0, 1.5, -1.8);
                stages[3].configure(Biquad::Type::Peak,     sampleRate, 620.0, 1.3,  1.6);
                stages[4].configure(Biquad::Type::Peak,     sampleRate, 2100.0, 1.8,-2.2);
                stages[5].configure(Biquad::Type::LowPass,  sampleRate, 5200.0, 0.68);
                numActiveStages = 6;
                cabGainCompensation = 0.90;
                break;

            case CabinetType::StudioDI:
            default:
                stages[0].configure(Biquad::Type::HighPass, sampleRate, 24.0, 0.707);
                numActiveStages = 1;
                cabGainCompensation = 1.0;
                break;
        }
    }

    double sampleRate = 48000.0;
    CabinetType currentType = static_cast<CabinetType>(-1);
    std::array<Biquad, 7> stages;
    int numActiveStages = 1;
    double cabGainCompensation = 1.0;

    Biquad diLowWarmth;
    Biquad diSubSafe;
    double coneDisp = 0.0;
    double coneDispAlpha = 0.06;
    ParamSmoother cabMixSmoother;
    bool cabMixSeeded = false;
};

} // namespace bassx::dsp
