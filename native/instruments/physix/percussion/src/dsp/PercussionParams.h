#pragma once

#include <cstdint>

namespace physix_perc
{

inline constexpr double kPi    = 3.14159265358979323846;
inline constexpr double kTwoPi = 6.28318530717958647692;

enum class PercGeometry : int
{
    MarimbaBar      = 0,
    VibraphoneBar   = 1,
    TimpaniMembrane = 2,
    VonKarmanPlate  = 3,
    SnareDrum       = 4,
    TubularBell     = 5
};

struct PercParams
{
    PercGeometry geometry       = PercGeometry::MarimbaBar;
    double       malletHardness = 0.42; // 0.05 (soft yarn) .. 1.0 (hard acrylic/brass)
    double       malletNonlin   = 2.20; // Hertzian exponent p (1.5 .. 3.5)
    double       strikePosition = 0.25; // Normalized radial/bar offset x_h: 0.0 = dead center, 1.0 = rim/edge
    double       malletMass     = 0.45; // Normalized mallet head mass (0.10 .. 1.00)
    double       nonlinTension  = 0.22; // Foppl-von Karman cubic stretching & shimmer cascade (0.0 .. 1.0)
    double       snareWireMix   = 0.00; // Unilateral snare-wire collision rattle mix (0.0 .. 1.0)
    double       damping        = 0.35; // Global modal decay damping (0.05 .. 1.0)
    double       inharmonicWarp = 0.00; // Continuous modal ratio warping (-0.50 .. +0.50)
    double       resonatorMix   = 0.65; // Helmholtz tube / kettle cavity / shell coupling (0.0 .. 1.0)
    double       motorRate      = 5.60; // Vibraphone butterfly-valve motor rate (Hz)
    double       roomMix        = 0.42; // Concert Hall FDN mix (0.0 .. 1.0)
    double       masterGain     = 0.80; // Master output gain (0.0 .. 1.5)
};

} // namespace physix_perc
