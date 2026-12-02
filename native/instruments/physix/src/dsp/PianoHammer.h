#pragma once

#include "PianoParameters.h"
#include <algorithm>
#include <cmath>

namespace physix
{

// Nonlinear Hunt-Crossley Hertzian Piano Hammer with Local Scalar Newton-Raphson
// delay-free loop solver (Section VI of the treatise):
//   F_H(eta, eta_dot) = K * [eta]_+^p * max(0, 1 + alpha * eta_dot)
//   m_H * u_H'' = -F_H
//
// Coupled implicitly with any linear discrete string resonator exposing:
//   u_s^{n+1} = u_s_free^{n+1} + A_s * F^n
// where A_s = du_s^{n+1} / dF^n is the instantaneous driving-point compliance.
class PianoHammer
{
public:
    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        k_  = 1.0 / fs_;
        reset();
    }

    void reset()
    {
        uPrev_      = -0.0002;
        uCurr_      = -0.0002;
        etaPrev_    = 0.0;
        lastForce_  = 0.0;
        active_     = false;
        hasStruck_  = false;
    }

    // Strike the string with MIDI velocity in [0, 1]
    void trigger(double velocity01, const NotePhysicalSpec& spec, const PianoParams& params)
    {
        mass_  = std::max(1.0e-4, spec.hammerMass);
        p_     = std::clamp(params.hammerNonlinearity, 1.5, 3.8);
        alpha_ = std::clamp(params.hammerHysteresis, 0.0, 2.0) * 0.18;

        // Register-calibrated wool-felt compression scale:
        // Soft thick felt in bass (~2.8 mm -> ~3.5 ms contact), firm felt in mid (~1.6 mm -> ~2 ms),
        // hard dense felt in treble (~0.8 mm -> ~0.8 ms crisp contact & full treble projection)
        const double keyNorm = std::clamp((static_cast<double>(spec.midiNote) - 21.0) / 87.0, 0.0, 1.0);
        const double refEta  = 0.0028 * std::pow(0.28, keyNorm);
        const double targetForceAtRef = (12.0 + 36.0 * std::pow(keyNorm, 1.4))
                                        * (0.40 + 0.60 * params.hammerStiffness);
        K_ = targetForceAtRef / std::pow(refEta, p_);

        // Map velocity [0, 1] to realistic hammer strike speed [0.40 .. 4.9 m/s]
        const double v = 0.40 + 4.50 * std::pow(std::clamp(velocity01, 0.02, 1.0), 1.42);

        // Start just touching the string (uCurr = 0, uPrev = -v * k)
        uCurr_     = 0.0;
        uPrev_     = -v * k_;
        etaPrev_   = 0.0;
        lastForce_ = 0.0;
        active_    = true;
        hasStruck_ = false;
    }

    // Solve the implicit delay-free loop via safeguarded Local Scalar Newton-Raphson.
    // Returns contact force F^n >= 0 and updates hammer state to n+1.
    double step(double uStringFreeNext, double stringComplianceAs)
    {
        if (!active_)
        {
            lastForce_ = 0.0;
            return 0.0;
        }

        const double Ah = (k_ * k_) / mass_;
        const double Atot = Ah + std::max(0.0, stringComplianceAs);

        // Free (unforced) next hammer position
        const double uHFreeNext = 2.0 * uCurr_ - uPrev_;
        const double etaFree    = uHFreeNext - uStringFreeNext;

        double etaNext = etaFree;
        double force   = 0.0;

        if (etaFree > 0.0)
        {
            hasStruck_ = true;

            // Solve g(eta) = eta - etaFree + Atot * F(eta, (eta - etaPrev)/k) = 0
            // Guaranteed root in [0, etaFree] since g(0) = -etaFree < 0 and g(etaFree) >= 0.
            double lo = 0.0;
            double hi = etaFree;
            double eta = std::clamp(etaPrev_ > 0.0 ? etaPrev_ : 0.5 * etaFree, lo, hi);

            auto evalForceAndDeriv = [&](double e, double& fOut, double& dfOut)
            {
                if (e <= 0.0)
                {
                    fOut = 0.0;
                    dfOut = 0.0;
                    return;
                }
                const double ePowPm1 = std::pow(e, p_ - 1.0);
                const double ePowP   = ePowPm1 * e;
                const double etaDot  = (e - etaPrev_) * fs_;
                const double hyst    = 1.0 + alpha_ * etaDot;

                if (hyst <= 0.0)
                {
                    fOut  = 0.0;
                    dfOut = 0.0;
                    return;
                }

                fOut  = K_ * ePowP * hyst;
                dfOut = K_ * (p_ * ePowPm1 * hyst + ePowP * alpha_ * fs_);
            };

            // 6 safeguarded Newton-Raphson iterations (converges to ~1e-12 in 3-5 iterations)
            for (int iter = 0; iter < 6; ++iter)
            {
                double f = 0.0, df = 0.0;
                evalForceAndDeriv(eta, f, df);

                const double g  = eta - etaFree + Atot * f;
                const double dg = 1.0 + Atot * df;

                if (g < 0.0)
                    lo = eta;
                else
                    hi = eta;

                if (std::abs(g) <= 1.0e-12 * (1.0 + etaFree))
                    break;

                double nextEta = eta - g / std::max(1.0e-12, dg);
                // Safeguard: fall back to bisection if Newton step leaves bracket
                if (nextEta <= lo || nextEta >= hi || !std::isfinite(nextEta))
                    nextEta = 0.5 * (lo + hi);

                eta = nextEta;
            }

            etaNext = eta;
            double dfUnused = 0.0;
            evalForceAndDeriv(etaNext, force, dfUnused);

            // Physical passivity clamp to prevent numerical blowup under extreme user params
            const double maxForce = 2500.0;
            force = std::clamp(force, 0.0, maxForce);
        }

        // Advance hammer kinematics
        const double uHNext = uHFreeNext - Ah * force;
        uPrev_     = uCurr_;
        uCurr_     = uHNext;
        etaPrev_   = etaNext;
        lastForce_ = force;

        // Deactivate hammer once it has struck and rebounded clear of the string
        if (hasStruck_ && etaNext < -0.0025 && (uCurr_ - uPrev_) < 0.0)
        {
            active_ = false;
        }

        return force;
    }

    double getLastForce() const noexcept { return lastForce_; }
    bool   isActive() const noexcept { return active_; }

private:
    double fs_        = 48000.0;
    double k_         = 1.0 / 48000.0;
    double mass_      = 0.008;
    double K_         = 1.0e9;
    double p_         = 2.5;
    double alpha_     = 0.05;

    double uPrev_     = 0.0;
    double uCurr_     = 0.0;
    double etaPrev_   = 0.0;
    double lastForce_ = 0.0;
    bool   active_    = false;
    bool   hasStruck_ = false;
};

} // namespace physix
