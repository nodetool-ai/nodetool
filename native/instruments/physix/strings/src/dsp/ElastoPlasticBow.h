#pragma once

#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <cmath>

namespace physix_strings
{

constexpr double kPi    = 3.14159265358979323846;
constexpr double kTwoPi = 6.28318530717958647692;

enum class StringInstrument : int
{
    FullOrchestra = 0, // Auto-mapped Contrabasses -> Celli -> Violas -> Violins
    Cello         = 1,
    Violin        = 2,
    Viola         = 3,
    Contrabass    = 4
};

enum class PlayMode : int
{
    Arco      = 0, // Continuous elasto-plastic bowing
    Pizzicato = 1  // Plucked orchestral string section
};

struct BowedParams
{
    StringInstrument instrument = StringInstrument::FullOrchestra;
    PlayMode         playMode   = PlayMode::Arco;

    // Bowing mechanics
    double bowForce    = 0.44;  // Normal bow force F_b [0.08 .. 1.4]
    double bowVelocity = 0.34;  // Target bow speed v_b (m/s) [0.08 .. 0.9]
    double bowPosition = 0.12;  // Normalized bow point beta (bridge=0 .. nut=1) [0.045 .. 0.32]
    double rosinGrip   = 0.52;  // Static/dynamic friction contrast [0.1 .. 1.0]
    double attackSec   = 0.24;  // Bow attack ramp time (s) [0.015 .. 1.4]
    double releaseSec  = 0.42;  // Bow lift release time (s) [0.04 .. 1.6]

    // Ensemble & Expression
    double ensembleSpread = 0.78; // Multi-player detune, async vibrato & onset spread [0.15 .. 1.0]
    double vibratoRate    = 5.2;  // Hz [0.0 .. 8.5]
    double vibratoDepth   = 0.24; // Semitones [0.0 .. 0.85]
    double stringBright   = 0.62; // String damping brightness [0.1 .. 1.0]
    double bodyMix        = 0.84; // Acoustic body modal mix [0.0 .. 1.0]
    double roomMix        = 0.48; // Concert hall ambience [0.0 .. 1.0]
    double masterGain     = 0.78;
};

// Dynamic Elasto-Plastic Bow-String Friction Model (Dupont / Serafin / Willemsen)
// Resolves the implicit delay-free loop between incoming string waves and nonlinear
// bristle friction via Local Scalar Newton-Raphson Iteration per sample:
//   z_ss(v) = sgn(v) / sigma0 * (mu_d + (mu_s - mu_d) * exp(-(v / v_s)^2))
//   z_dot   = v * (1 - alpha(z, v) * z / z_ss(v))
//   F_f     = F_b * (sigma0 * z + sigma1 * z_dot + sigma2 * v)
class ElastoPlasticBow
{
public:
    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        k_  = 1.0 / fs_;
        zDecay_ = physix_rt::expDecayPole(0.00207, fs_);
        reset();
    }

    void reset()
    {
        z_          = 0.0;
        lastVRel_   = 0.0;
        lastForce_  = 0.0;
        isSticking_ = false;
    }

    // Solve implicit coupling: v_rel = v_h + Y_eff * F_f(v_rel)
    // where v_h = v_string_incoming - v_bow, and Y_eff = 1/(2*Z_tr) + 1/(2*Z_tor).
    // Returns friction force F_f acting on the string (positive opposes v_rel).
    double solve(double vIncoming, double vBow, double bowForceN, double yEff, double rosinGrip) noexcept
    {
        if (bowForceN <= 1.0e-5)
        {
            z_ = physix_rt::flushDenormal(z_ * zDecay_);
            lastVRel_   = vIncoming - vBow;
            lastForce_  = 0.0;
            isSticking_ = false;
            return 0.0;
        }

        // Physical rosin bristle parameters (Serafin / Willemsen)
        const double muD    = 0.30;
        const double muS    = muD + 0.35 + 0.55 * std::clamp(rosinGrip, 0.0, 1.0); // 0.65 .. 1.20
        const double vS     = 0.10;   // Stribeck velocity (m/s)
        const double sigma0 = 1.0e4;  // Bristle stiffness (1/m)
        const double sigma1 = 0.001 * std::sqrt(sigma0); // Bristle damping
        const double sigma2 = 0.08;   // Viscous rosin slip damping
        const double zBaRatio = 0.70; // Break-away threshold z_ba / |z_ss|

        const double vH = vIncoming - vBow; // free relative velocity if F_f = 0

        auto evalFriction = [&](double vRel, double& zNextOut, double& fOut) noexcept
        {
            const double av = std::abs(vRel);
            const double mu = muD + (muS - muD) * std::exp(-(vRel * vRel) / (vS * vS));
            const double zSSAbs = mu / sigma0;
            const double zBa    = zBaRatio * zSSAbs;

            // Adhesion map alpha(z, v): 0 in elastic regime, smooth cosine transition to 1 in macro-slip
            double alpha = 0.0;
            if (vRel * z_ > 0.0)
            {
                const double az = std::abs(z_);
                if (az >= zSSAbs)
                    alpha = 1.0;
                else if (az > zBa)
                    alpha = 0.5 * (1.0 - std::cos(kPi * (az - zBa) / std::max(1.0e-9, zSSAbs - zBa)));
            }

            // Implicit semi-Euler bristle update: z_next = (z_prev + k * vRel) / (1 + k * alpha * |vRel| / zSSAbs)
            const double denom = 1.0 + k_ * alpha * av / std::max(1.0e-9, zSSAbs);
            const double zNext = (z_ + k_ * vRel) / denom;
            const double zDot  = (zNext - z_) * fs_;

            zNextOut = zNext;
            fOut     = bowForceN * (sigma0 * zNext + sigma1 * zDot + sigma2 * vRel);
        };

        // Solve g(vRel) = vRel - vH + yEff * F(vRel) = 0 via safeguarded Newton-Raphson
        // Note: as vRel -> +inf, g -> +inf; as vRel -> -inf, g -> -inf.
        // Bracket around [min(vH, 0) - margin, max(vH, 0) + margin]
        const double maxF = bowForceN * (muS + 1.5);
        double lo = std::min(vH, -0.5) - yEff * maxF - 0.5;
        double hi = std::max(vH,  0.5) + yEff * maxF + 0.5;
        double v  = std::clamp(lastVRel_, lo, hi);

        double zSol = z_;
        double fSol = 0.0;

        for (int iter = 0; iter < 6; ++iter)
        {
            double z0 = 0.0, f0 = 0.0;
            evalFriction(v, z0, f0);
            const double g = v - vH + yEff * f0;

            if (g < 0.0) lo = v;
            else         hi = v;

            if (std::abs(g) < 1.0e-7)
            {
                zSol = z0;
                fSol = f0;
                break;
            }

            // Finite-difference derivative dg/dv (smooth & branch-safe)
            const double eps = 1.0e-5;
            double z1 = 0.0, f1 = 0.0;
            evalFriction(v + eps, z1, f1);
            const double dg = 1.0 + yEff * (f1 - f0) / eps;

            double nextV = (std::abs(dg) > 1.0e-9) ? (v - g / dg) : (0.5 * (lo + hi));
            if (nextV <= lo || nextV >= hi || !std::isfinite(nextV))
                nextV = 0.5 * (lo + hi);
            v = nextV;
            zSol = z0;
            fSol = f0;
        }

        evalFriction(v, zSol, fSol);
        z_          = physix_rt::flushDenormal(std::clamp(zSol, -0.01, 0.01));
        lastVRel_   = v;
        lastForce_  = std::clamp(fSol, -25.0, 25.0);
        isSticking_ = (std::abs(v) < 0.045);

        // Return force applied TO the string (-F_f opposes v_string - v_bow)
        return -lastForce_;
    }

    double getLastVRel() const noexcept  { return lastVRel_; }
    double getLastForce() const noexcept { return lastForce_; }
    bool   isSticking() const noexcept   { return isSticking_; }

private:
    double fs_         = 48000.0;
    double k_          = 1.0 / 48000.0;
    double zDecay_     = 0.99;
    double z_          = 0.0;
    double lastVRel_   = 0.0;
    double lastForce_  = 0.0;
    bool   isSticking_ = false;
};

} // namespace physix_strings
