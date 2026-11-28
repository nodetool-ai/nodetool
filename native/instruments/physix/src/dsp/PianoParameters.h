#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace physix
{

constexpr double kPi = 3.14159265358979323846;
constexpr double kTwoPi = 6.28318530717958647692;

enum class SynthesisParadigm : int
{
    Waveguide = 0, // Paradigm I: Bidirectional Digital Waveguide + Dispersion Allpass + Coupled Unison
    Modal     = 1, // Paradigm II: TPT-SVF Modal Bank with Exact Euler-Bernoulli Eigenfrequencies
    FDTD      = 2, // Paradigm III: Energy-Balanced Explicit FDTD Stiff String PDE
    Hybrid    = 3, // Section VII: Nonlinear Hammer + Coupled Waveguide + Modal/FDN & 2D IR Soundboard
    Commuted  = 4  // Smith-Karjalainen Commuted Synthesis: Soundboard/Hammer IR -> 3-String Waveguide
};

enum class WaveguideInterp : int
{
    Lagrange4 = 0, // 4th-order Lagrange FIR (fdelay4)
    ThiranAP  = 1  // 1st-order Thiran Allpass IIR
};

struct PianoParams
{
    SynthesisParadigm paradigm = SynthesisParadigm::Hybrid;
    WaveguideInterp wgInterp   = WaveguideInterp::Lagrange4;

    // Hammer parameters (Hunt-Crossley Hertzian contact)
    double hammerStiffness    = 1.0;   // Multiplier around realistic piano felt stiffness [0.15 .. 4.0]
    double hammerNonlinearity = 2.5;   // Hertzian exponent p [1.5 .. 3.8]
    double hammerHysteresis   = 0.35;  // Hunt-Crossley velocity damping alpha [0.0 .. 1.5]
    double strikePosition     = 0.125; // Normalized strike point x_h in (0.04 .. 0.5)

    // String physical parameters
    double inharmonicityScale = 1.0;   // Multiplier on realistic grand piano B(note) [0.0 .. 5.0]
    double airDamping         = 1.0;   // Multiplier on sigma_0 [0.2 .. 4.0]
    double viscoelasticLoss   = 1.0;   // Multiplier on sigma_1 [0.1 .. 4.0]
    double unisonDetuneCents  = 1.2;   // Detuning between coupled unison strings [0.0 .. 12.0]
    double pickupPosition     = 0.88;  // Normalized bridge/pickup observation point [0.5 .. 0.96]
    bool   fdtdOversample2x   = true;  // 2x oversampling for FDTD to reduce numerical dispersion

    // Soundboard & Pedals
    double soundboardMix      = 0.55;  // Wet mix of modal soundboard resonator [0.0 .. 1.0]
    double soundboardDecay    = 1.0;   // Multiplier on soundboard decay [0.3 .. 2.5]
    double sympatheticLevel   = 0.25;  // Sympathetic string resonance when sustain is down [0.0 .. 1.0]
    bool   sustainPedal       = false; // Damper pedal state
    double masterGain         = 0.75;  // Output gain [0.0 .. 1.5]
};

struct NotePhysicalSpec
{
    int    midiNote = 60;
    double f0       = 261.625565; // Target fundamental frequency (Hz)
    double length   = 0.62;       // Physical string length L (m)
    double mu       = 0.006;      // Linear mass density rho*A (kg/m)
    double tension  = 650.0;      // String tension T (N)
    double B        = 0.00035;    // Euler-Bernoulli inharmonicity coefficient B
    double sigma0   = 0.65;       // Frequency-independent air damping (1/s)
    double sigma1   = 0.00045;    // Kelvin-Voigt viscoelastic damping (m^2/s)
    double hammerMass      = 0.008;  // Hammer head mass (kg)
    double hammerStiffness = 2.5e9;  // Base felt stiffness K (N / m^p)
    int    unisonCount     = 2;      // Number of coupled strings (1 in deep bass, 2 otherwise)
};

// Realistic concert grand piano scaling across 88 keys (MIDI 21 = A0 .. MIDI 108 = C8)
inline NotePhysicalSpec computePianoSpec(int midiNote, const PianoParams& params)
{
    NotePhysicalSpec spec;
    spec.midiNote = std::clamp(midiNote, 21, 108);

    // Equal temperament with subtle Railsback stretch (realistic piano tuning)
    const double semitonesFromA4 = static_cast<double>(spec.midiNote - 69);
    const double railsbackCents  = 0.00035 * semitonesFromA4 * semitonesFromA4 * semitonesFromA4 / 12.0;
    spec.f0 = 440.0 * std::pow(2.0, (semitonesFromA4 + railsbackCents / 100.0) / 12.0);

    // Normalized key position t in [0, 1] from A0 (21) to C8 (108)
    const double t = static_cast<double>(spec.midiNote - 21) / 87.0;

    // String length: ~1.95 m at A0 down to ~0.055 m at C8
    spec.length = 1.95 * std::pow(0.028, std::pow(t, 0.88));

    // Nominal tension: ~800 N in bass/mid, ~650 N in treble
    spec.tension = 850.0 - 200.0 * t;

    // Linear mass density mu = T / (4 L^2 f0^2)
    const double c = 2.0 * spec.length * spec.f0;
    spec.mu = spec.tension / (c * c);

    // Realistic grand piano inharmonicity curve B(n):
    // ~0.00018 in bass, minimum ~0.00012 in low-mid, rising to ~0.012 in high treble
    const double baseB = 0.00012 + 0.00022 * std::exp(-6.0 * t) + 0.011 * std::pow(t, 3.8);
    spec.B = std::clamp(baseB * params.inharmonicityScale, 0.0, 0.045);

    // Frequency-independent damping sigma_0 (1/s) calibrated to Yamaha C5 decay curves:
    // A2: -10 dB/2s, C4: -25 dB/2s, A4: -33 dB/2s, C6: -35 dB/2s
    const double baseSigma0 = 0.24 + 2.15 * std::pow(t, 1.85);
    spec.sigma0 = std::clamp(baseSigma0 * params.airDamping, 0.05, 18.0);

    // Viscoelastic damping sigma_1 (m^2/s) scaled with length^2 so upper partial decay is balanced
    const double baseSigma1 = (0.00015 + 0.0008 * (1.0 - t)) * (spec.length * spec.length);
    spec.sigma1 = std::clamp(baseSigma1 * params.viscoelasticLoss, 1.0e-7, 0.05);

    // Hammer mass: ~11.5 g in bass down to ~4.5 g in treble
    spec.hammerMass = 0.0115 - 0.0070 * t;

    // Hammer felt stiffness scales up in treble (harder, denser felt)
    // Normalized to work cleanly with our string displacement scale
    spec.hammerStiffness = (1.2e8 + 2.2e9 * std::pow(t, 1.7)) * params.hammerStiffness;

    // Single wound string in lowest bass, coupled unison strings above
    spec.unisonCount = (spec.midiNote < 34) ? 1 : 2;

    return spec;
}

} // namespace physix
