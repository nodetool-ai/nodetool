#pragma once

#include "PianoParameters.h"
#include <array>
#include <string_view>

namespace physix
{

struct PianoPreset
{
    std::string_view  name;
    SynthesisParadigm paradigm           = SynthesisParadigm::Hybrid;
    WaveguideInterp   wgInterp           = WaveguideInterp::Lagrange4;
    float             hammerStiffness    = 1.0f;
    float             hammerNonlin       = 2.5f;
    float             hammerHyst         = 0.35f;
    float             strikePos          = 0.125f;
    float             inharmonicity      = 1.0f;
    float             airDamping         = 1.0f;
    float             viscoLoss          = 1.0f;
    float             unisonDetune       = 1.2f;
    bool              fdtdOversample     = true;
    float             boardMix           = 0.72f;
    float             boardDecay         = 1.0f;
    float             sympathetic        = 0.25f;
    bool              irEnabled          = true;
    float             masterGain         = 0.75f;
};

inline constexpr std::array<PianoPreset, 8> kFactoryPresets = {{
    {
        "Concert Grand (Hybrid)",
        SynthesisParadigm::Hybrid, WaveguideInterp::Lagrange4,
        2.00f, 2.85f, 0.22f, 0.112f,
        1.65f, 0.95f, 0.45f, 1.40f, true,
        0.52f, 1.05f, 0.25f, true, 0.78f
    },
    {
        "Intimate Felt Piano",
        SynthesisParadigm::Hybrid, WaveguideInterp::Lagrange4,
        0.35f, 2.15f, 0.85f, 0.165f,
        0.85f, 1.15f, 1.75f, 1.60f, true,
        0.82f, 1.15f, 0.38f, true, 0.88f
    },
    {
        "Bright Stage Grand",
        SynthesisParadigm::Hybrid, WaveguideInterp::Lagrange4,
        3.20f, 3.25f, 0.12f, 0.095f,
        2.10f, 0.85f, 0.25f, 1.65f, true,
        0.45f, 1.10f, 0.28f, true, 0.76f
    },
    {
        "Honky-Tonk Upright",
        SynthesisParadigm::Waveguide, WaveguideInterp::Lagrange4,
        1.90f, 2.90f, 0.25f, 0.115f,
        2.60f, 1.35f, 0.85f, 8.50f, true,
        0.58f, 0.80f, 0.22f, true, 0.75f
    },
    {
        "Commuted Spruce Grand",
        SynthesisParadigm::Commuted, WaveguideInterp::Lagrange4,
        1.25f, 2.50f, 0.35f, 0.125f,
        1.05f, 0.95f, 0.95f, 1.35f, true,
        0.70f, 1.05f, 0.32f, true, 0.78f
    },
    {
        "Crystal Modal Grand (TPT-SVF)",
        SynthesisParadigm::Modal, WaveguideInterp::Lagrange4,
        1.20f, 2.60f, 0.30f, 0.125f,
        1.35f, 0.85f, 0.80f, 1.00f, true,
        0.72f, 1.15f, 0.30f, true, 0.80f
    },
    {
        "FDTD Stiff Steel Piano",
        SynthesisParadigm::FDTD, WaveguideInterp::Lagrange4,
        1.35f, 2.60f, 0.35f, 0.125f,
        1.20f, 0.95f, 0.90f, 1.20f, true,
        0.70f, 1.05f, 0.25f, true, 0.82f
    },
    {
        "Prepared / Bell-Wire Piano",
        SynthesisParadigm::Modal, WaveguideInterp::Lagrange4,
        3.40f, 3.30f, 0.10f, 0.235f,
        4.20f, 0.60f, 0.45f, 2.50f, true,
        0.78f, 1.45f, 0.55f, true, 0.75f
    }
}};

} // namespace physix
