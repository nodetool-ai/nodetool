#pragma once

#include "BassModelParams.h"
#include "DspUtils.h"
#include <array>

namespace bassx::dsp {

// Parallel 10-mode physical body & acoustic cavity modal resonator.
// Driven by the bridge reaction force + pluck mechanical transient.
// Models:
//  - Solid-body alder/ash/maple neck & body resonances (punchy low-mid wood growl)
//  - Carved spruce/maple acoustic upright double bass (Helmholtz A0 air mode ~64 Hz,
//    main top-plate dipole T1 ~112 Hz, back-plate ~175 Hz, bridge hill ~300-650 Hz)
class BodyResonator
{
public:
    static constexpr int kNumModes = 10;

    void prepare(double sr) noexcept
    {
        sampleRate = sr;
        currentType = static_cast<BassType>(-1);
        dcBlock.prepare(sr, 18.0);
        reset();
    }

    void reset() noexcept
    {
        for (auto& m : modes)
            m.filter.reset();
        dcBlock.reset();
    }

    inline double process(double bridgeForce, double directTransient, const BassParameters& params) noexcept
    {
        if (params.bassType != currentType)
            configureForType(params.bassType);

        const double mix = clampd(static_cast<double>(params.bodyResonance), 0.0, 1.0);
        if (mix < 0.002)
            return 0.0;

        // Combine bridge driving force with direct mechanical body impulse
        const double input = bridgeForce * 0.72 + directTransient * 0.95;

        double sum = 0.0;
        for (size_t i = 0; i < static_cast<size_t>(kNumModes); ++i)
            sum += modes[i].filter.process(input) * modes[i].gain;

        return dcBlock.process(sum) * mix * outputTrim;
    }

private:
    struct Mode
    {
        Biquad filter;
        double gain = 0.0;
    };

    void configureForType(BassType type) noexcept
    {
        currentType = type;

        struct ModeSpec { double freq; double q; double gain; };
        std::array<ModeSpec, kNumModes> specs {};

        switch (type)
        {
            case BassType::Upright:
                // Authentic carved double bass modal spectrum:
                // A0 Helmholtz cavity (~64 Hz), T1 top plate (~112 Hz), B1 back plate (~176 Hz),
                // wood body modes & bridge hill
                specs = {{
                    {   63.5, 5.2,  1.55 },  // A0 Helmholtz f-hole air resonance (huge warm bloom!)
                    {  112.0, 6.0,  1.25 },  // T1 main spruce top dipole
                    {  176.0, 7.2,  0.95 },  // B1 maple back resonance
                    {  245.0, 8.5,  0.72 },  // Lower bout cross mode
                    {  342.0, 9.5,  0.65 },  // Bridge-post coupling mode
                    {  495.0, 10.5, 0.48 },  // Mid-wood woody knock
                    {  710.0, 11.0, 0.36 },  // Fingerboard / ebony scoop resonance
                    { 1020.0, 12.0, 0.24 },  // Upper spruce brightness
                    { 1480.0, 10.0, 0.16 },  // Air / bow-region wood sheen
                    { 2150.0,  8.5, 0.10 }   // Subtle percussive click body
                }};
                outputTrim = 0.62;
                break;

            case BassType::PBass:
                // Alder solid-body + chunky maple neck resonance (warm Motown woody punch)
                specs = {{
                    {   88.0, 3.8,  0.75 },
                    {  154.0, 5.5,  0.62 },
                    {  242.0, 7.0,  0.55 },
                    {  385.0, 8.2,  0.46 },
                    {  560.0, 9.0,  0.34 },
                    {  810.0, 9.5,  0.26 },
                    { 1180.0, 10.0, 0.18 },
                    { 1640.0, 9.0,  0.14 },
                    { 2280.0, 8.0,  0.10 },
                    { 3100.0, 7.0,  0.07 }
                }};
                outputTrim = 0.34;
                break;

            case BassType::JBass:
                // Ash/alder offset body + slender maple neck (singing midrange growl)
                specs = {{
                    {   82.0, 4.0,  0.68 },
                    {  142.0, 5.8,  0.58 },
                    {  268.0, 7.5,  0.52 },
                    {  440.0, 8.5,  0.54 },
                    {  690.0, 9.5,  0.42 },
                    {  980.0, 10.0, 0.32 },
                    { 1380.0, 10.0, 0.24 },
                    { 1890.0, 9.0,  0.18 },
                    { 2550.0, 8.0,  0.13 },
                    { 3450.0, 7.0,  0.09 }
                }};
                outputTrim = 0.32;
                break;

            case BassType::MusicMan:
                // Dense swamp ash body (tight punchy lows, crisp snap)
                specs = {{
                    {   76.0, 4.2,  0.72 },
                    {  135.0, 6.0,  0.56 },
                    {  225.0, 7.5,  0.44 },
                    {  410.0, 8.5,  0.42 },
                    {  680.0, 9.5,  0.35 },
                    { 1050.0, 10.5, 0.30 },
                    { 1520.0, 10.0, 0.24 },
                    { 2180.0, 9.0,  0.20 },
                    { 2980.0, 8.0,  0.16 },
                    { 4100.0, 7.0,  0.11 }
                }};
                outputTrim = 0.30;
                break;

            case BassType::Modern5:
                // Neck-through mahogany/maple extended range (tight B0 focus, clean hi-fi wood)
                specs = {{
                    {   68.0, 3.6,  0.80 },
                    {  126.0, 5.2,  0.60 },
                    {  215.0, 6.8,  0.48 },
                    {  360.0, 8.0,  0.40 },
                    {  590.0, 9.0,  0.34 },
                    {  920.0, 10.0, 0.28 },
                    { 1340.0, 10.0, 0.22 },
                    { 1880.0, 9.0,  0.17 },
                    { 2620.0, 8.0,  0.13 },
                    { 3650.0, 7.0,  0.09 }
                }};
                outputTrim = 0.30;
                break;
        }

        for (size_t i = 0; i < static_cast<size_t>(kNumModes); ++i)
        {
            modes[i].filter.configure(Biquad::Type::BandPass, sampleRate, specs[i].freq, specs[i].q);
            modes[i].filter.reset();
            modes[i].gain = specs[i].gain;
        }
    }

    double sampleRate = 48000.0;
    BassType currentType = static_cast<BassType>(-1);
    std::array<Mode, kNumModes> modes;
    DCBlocker dcBlock;
    double outputTrim = 0.32;
};

} // namespace bassx::dsp
