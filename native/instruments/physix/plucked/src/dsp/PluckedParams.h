#pragma once

#include <cmath>

namespace physix_plucked
{

inline constexpr double kPi    = 3.14159265358979323846;
inline constexpr double kTwoPi = 6.28318530717958647692;

enum class PluckedInstrument : int
{
    SteelGuitar    = 0,
    NylonClassical = 1,
    ConcertHarp    = 2,
    Harpsichord    = 3,
    SlapBass       = 4
};

struct PluckedParams
{
    PluckedInstrument instrument       = PluckedInstrument::SteelGuitar;
    double            pluckPosition    = 0.22;  // x_p in [0.06, 0.48] fraction from bridge
    double            plectrumHardness = 0.55;  // [0.0 = soft finger flesh .. 1.0 = hard pick / quill]
    double            tensionMod       = 0.38;  // [0.0 .. 1.0] Kirchhoff-Carrier tension pitch-glide
    double            fretBuzz         = 0.14;  // [0.0 .. 1.0] Unilateral fretboard collision intensity
    double            stringBright     = 0.68;  // [0.10 .. 1.00]
    double            decayScale       = 0.68;  // [0.15 .. 1.00]
    double            stiffness        = 0.35;  // [0.0 .. 1.0] Euler-Bernoulli dispersion
    double            sympatheticMix   = 0.28;  // [0.0 .. 1.0] Open-string / bridge coupling
    double            bodyMix          = 0.80;  // [0.0 .. 1.0] Soundboard corpus mix
    double            bodySize         = 1.00;  // [0.80 .. 1.25] Soundboard formant scale
    double            roomMix          = 0.34;  // [0.0 .. 1.0] Stereo 4-ch Hadamard room FDN
    double            masterGain       = 0.82;  // [0.0 .. 1.50]
    bool              palmMute         = false; // Right-hand palm-mute bridge damping
};

} // namespace physix_plucked
