#pragma once

#include "DspSafety.h"
#include "PianoHammer.h"
#include "PianoParameters.h"
#include <algorithm>
#include <array>
#include <cmath>

namespace physix
{

// Paradigm II: Spectral Decomposition & Modal Synthesis Piano String
// Parallel bank of up to 48 Zero-Delay-Feedback State Variable Filters (TPT-SVF)
// with exact Euler-Bernoulli stiff-string eigenfrequencies:
//   f_k = k * f_1 * sqrt(1 + B * k^2)
// Kelvin-Voigt proportional damping:
//   gamma_k = sigma_0 + sigma_1 * (k * pi / L)^2
// and exact spatial projection weights phi_k(x_h) * phi_k(x_p).
class ModalString
{
public:
    static constexpr int kMaxModes = 48;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        k_  = 1.0 / fs_;
        energyPole_ = physix_rt::expDecayPole(0.00416, fs_);
        reset();
    }

    void reset()
    {
        for (auto& m : modes_)
        {
            m.s1 = 0.0;
            m.s2 = 0.0;
        }
        energyEstimate_ = 0.0;
        lastOutput_     = 0.0;
        damperEngaged_  = false;
    }

    void noteOn(const NotePhysicalSpec& spec, const PianoParams& params)
    {
        spec_          = spec;
        damperEngaged_ = false;
        reset();
        updateCoefficients(params);
    }

    void setDamper(bool engaged, const PianoParams& params)
    {
        damperEngaged_ = engaged;
        updateCoefficients(params);
    }

    // Audio-rate safe coefficient update (TPT-SVF preserves state norm!)
    void updateCoefficients(const NotePhysicalSpec& spec, const PianoParams& params)
    {
        spec_ = spec;
        updateCoefficients(params);
    }

    void updateCoefficients(const PianoParams& params)
    {
        const double maxFreq = 0.44 * fs_;
        const double xh = std::clamp(params.strikePosition, 0.04, 0.49);
        const double xp = std::clamp(params.pickupPosition, 0.50, 0.96);

        // Tune f1 so fundamental partial k=1 matches spec_.f0 exactly
        const double f1 = spec_.f0 / std::sqrt(1.0 + spec_.B);

        const double effectiveSigma0 = spec_.sigma0 + (damperEngaged_ ? 38.0 : 0.0);
        const double effectiveSigma1 = spec_.sigma1 * (damperEngaged_ ? 6.0 : 1.0);
        const double invMuL          = 2.0 / std::max(1.0e-6, spec_.mu * spec_.length);

        activeModes_ = 0;
        for (int idx = 0; idx < kMaxModes; ++idx)
        {
            const int k = idx + 1;
            const double fk = static_cast<double>(k) * f1
                              * std::sqrt(1.0 + spec_.B * static_cast<double>(k * k));

            if (fk >= maxFreq)
                break;

            auto& m = modes_[static_cast<size_t>(activeModes_)];

            const double wk    = kTwoPi * fk;
            const double betaK = (static_cast<double>(k) * kPi) / spec_.length;
            const double gamma = effectiveSigma0 + effectiveSigma1 * betaK * betaK;

            // TPT-SVF trapezoidal integrator coefficients
            const double g = std::tan(kPi * fk / fs_);
            const double r = std::clamp((2.0 * gamma) / std::max(1.0, wk), 1.0e-5, 1.8);

            m.a1 = 1.0 / (1.0 + g * (g + r));
            m.a2 = g * m.a1;
            m.a3 = g * m.a2;

            // Spatial eigenfunctions phi_k(x) = sin(k * pi * x)
            m.phiStrike = std::sin(static_cast<double>(k) * kPi * xh);
            m.phiPickup = std::sin(static_cast<double>(k) * kPi * xp);

            // Force-to-displacement gain: 2 / (mu * L * omega_k^2) * phi_k(x_h)
            m.inputGain  = invMuL * m.phiStrike / (wk * wk);
            m.outputGain = m.phiPickup * wk; // velocity-proportional bridge radiation

            ++activeModes_;
        }
    }

    // Step modal bank with exact implicit Newton-Raphson hammer coupling
    double step(PianoHammer& hammer, double sympatheticForce = 0.0)
    {
        // 1. Compute free (unforced) string displacement at strike point and total compliance A_s
        double uFreeTotal = 0.0;
        double complianceTotal = 0.0;

        for (int i = 0; i < activeModes_; ++i)
        {
            const auto& m = modes_[static_cast<size_t>(i)];
            // For x = 0: v2_free = s2 + a2 * s1 - a3 * s2
            const double qFree = m.s2 + m.a2 * m.s1 - m.a3 * m.s2;
            uFreeTotal      += m.phiStrike * qFree;
            complianceTotal += m.phiStrike * m.a3 * m.inputGain;
        }

        // 2. Solve delay-free loop with nonlinear Hunt-Crossley hammer
        const double force = hammer.step(uFreeTotal, complianceTotal) + sympatheticForce;

        // 3. Advance all TPT-SVF modes in parallel
        double out = 0.0;
        double energy = 0.0;

        for (int i = 0; i < activeModes_; ++i)
        {
            auto& m = modes_[static_cast<size_t>(i)];
            const double x  = m.inputGain * force;
            const double v3 = x - m.s2;
            const double v1 = m.a1 * m.s1 + m.a2 * v3; // bandpass (velocity-like)
            const double v2 = m.s2 + m.a2 * m.s1 + m.a3 * v3; // lowpass (displacement)

            m.s1 = physix_rt::flushDenormal(2.0 * v1 - m.s1);
            m.s2 = physix_rt::flushDenormal(2.0 * v2 - m.s2);

            out    += m.outputGain * v1;
            energy += v1 * v1;
        }

        // Scale output to match waveguide/FDTD loudness
        lastOutput_     = out * 0.22;
        energyEstimate_ = physix_rt::flushDenormal(energyPole_ * energyEstimate_ + (1.0 - energyPole_) * energy);
        return lastOutput_;
    }

    int    getActiveModeCount() const noexcept { return activeModes_; }
    double getEnergyEstimate() const noexcept { return energyEstimate_; }
    double getLastOutput() const noexcept { return lastOutput_; }

private:
    struct Mode
    {
        double a1         = 0.0;
        double a2         = 0.0;
        double a3         = 0.0;
        double phiStrike  = 0.0;
        double phiPickup  = 0.0;
        double inputGain  = 0.0;
        double outputGain = 0.0;
        double s1         = 0.0;
        double s2         = 0.0;
    };

    double fs_ = 48000.0;
    double k_  = 1.0 / 48000.0;
    NotePhysicalSpec spec_{};
    int    activeModes_    = 0;
    bool   damperEngaged_  = false;
    double energyEstimate_ = 0.0;
    double energyPole_     = 0.995;
    double lastOutput_     = 0.0;

    std::array<Mode, kMaxModes> modes_{};
};

} // namespace physix
