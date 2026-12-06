#pragma once

#include "DspSafety.h"
#include "PianoHammer.h"
#include "PianoParameters.h"
#include <algorithm>
#include <array>
#include <cmath>

namespace physix
{

// Paradigm III: Direct Spatiotemporal Discretization (Energy-Balanced Explicit FDTD)
// Solves the lossy Euler-Bernoulli stiff string PDE on a discrete 1D lattice:
//   d_tt u = c^2 d_xx u - kappa^2 d_xxxx u - 2*sigma0 d_t. u + 2*sigma1 d_t- d_xx u + (1/(mu*h)) J F
// with exact CFL stability bound:
//   h_min = sqrt( (c^2 k^2 + 4*sigma1*k + sqrt((c^2 k^2 + 4*sigma1*k)^2 + 16*kappa^2*k^2)) / 2 )
// and simply-supported boundary conditions (u = u_xx = 0).
class FdtdStiffString
{
public:
    static constexpr int kMaxGridPoints = 256;

    void prepare(double sampleRate)
    {
        baseFs_ = std::max(8000.0, sampleRate);
        energyPole_ = physix_rt::expDecayPole(0.00416, baseFs_);
        reset();
    }

    void reset()
    {
        uPrev_.fill(0.0);
        uCurr_.fill(0.0);
        uNext_.fill(0.0);
        energyEstimate_ = 0.0;
        lastOutput_     = 0.0;
        damperEngaged_  = false;
    }

    void noteOn(const NotePhysicalSpec& spec, const PianoParams& params)
    {
        spec_          = spec;
        damperEngaged_ = false;
        reset();
        configureGrid(params);
    }

    void setDamper(bool engaged, const PianoParams& params)
    {
        damperEngaged_ = engaged;
        updateDampingOnly(params);
    }

    void updateParameters(const NotePhysicalSpec& spec, const PianoParams& params)
    {
        // Only update damping/pickup without resizing grid mid-note to preserve CFL energy stability
        spec_.sigma0 = spec.sigma0;
        spec_.sigma1 = std::min(spec.sigma1, maxSigma1_ * 0.25);
        updateDampingOnly(params);
    }

    void updateParameters(const PianoParams& params)
    {
        // Only update damping/pickup without resizing grid mid-note to preserve energy stability
        updateDampingOnly(params);
    }

    double step(PianoHammer& hammer, double sympatheticForce = 0.0)
    {
        double outAccum = 0.0;

        for (int s = 0; s < subSteps_; ++s)
        {
            outAccum += stepSingle(hammer, sympatheticForce);
        }

        lastOutput_ = outAccum / static_cast<double>(subSteps_);
        return lastOutput_;
    }

    // Export normalized string displacement profile for real-time GUI visualization
    void copyDisplacementProfile(float* dest, int numBins) const noexcept
    {
        if (N_ < 2 || numBins <= 0)
            return;

        for (int i = 0; i < numBins; ++i)
        {
            const double pos = (static_cast<double>(i) / static_cast<double>(std::max(1, numBins - 1)))
                               * static_cast<double>(N_);
            const int l0 = std::clamp(static_cast<int>(std::floor(pos)), 0, N_);
            const int l1 = std::min(l0 + 1, N_);
            const double frac = pos - static_cast<double>(l0);
            const double val  = (1.0 - frac) * uCurr_[static_cast<size_t>(l0)]
                                + frac * uCurr_[static_cast<size_t>(l1)];
            dest[i] = static_cast<float>(val);
        }
    }

    double getCourantNumber() const noexcept { return courant_; }
    int    getGridPoints() const noexcept { return N_; }
    double getEnergyEstimate() const noexcept { return energyEstimate_; }
    double getLastOutput() const noexcept { return lastOutput_; }
    double getInternalSampleRate() const noexcept { return baseFs_ * subSteps_; }
    bool   isOversampled2x() const noexcept { return subSteps_ == 2; }

private:
    void configureGrid(const PianoParams& params)
    {
        // Tune nominal wave speed c so first partial matches spec_.f0
        const double f1 = spec_.f0 / std::sqrt(1.0 + spec_.B);
        c_     = 2.0 * spec_.length * f1;
        kappa_ = (c_ * spec_.length / kPi) * std::sqrt(spec_.B);

        // Include worst-case damped sigma1 when sizing the grid so engaging the damper
        // later can NEVER violate the CFL stability condition!
        constexpr int kMaxSubSteps = 16;
        maxSigma1_ = spec_.sigma1 * 4.0;
        subSteps_ = params.fdtdOversample2x ? 2 : 1;
        N_ = 6;
        bool foundGrid = false;
        for (; subSteps_ <= kMaxSubSteps; ++subSteps_)
        {
            k_ = 1.0 / getInternalSampleRate();
            const double term1 = c_ * c_ * k_ * k_ + 4.0 * maxSigma1_ * k_;
            const double hMin = std::sqrt(0.5 * (term1 + std::hypot(term1, 4.0 * kappa_ * k_)));
            const double intervals = spec_.length / (1.005 * hMin);
            if (intervals >= 6.0)
            {
                N_ = static_cast<int>(std::min(intervals, static_cast<double>(kMaxGridPoints - 2)));
                foundGrid = true;
                break;
            }
        }
        if (!foundGrid)
        {
            subSteps_ = kMaxSubSteps;
            k_ = 1.0 / getInternalSampleRate();
            const double term1 = c_ * c_ * k_ * k_ + 4.0 * maxSigma1_ * k_;
            const double hMin = std::sqrt(0.5 * (term1 + std::hypot(term1, 4.0 * kappa_ * k_)));
            const double intervals = spec_.length / (1.005 * hMin);
            N_ = std::clamp(static_cast<int>(std::floor(intervals)), 4, kMaxGridPoints - 2);
            // Guarantee CFL bound holds even under extreme artificial stiffness/damping
            const double hTarget = spec_.length / static_cast<double>(N_);
            const double maxKappa = std::max(0.0, (hTarget * hTarget / (2.0 * k_)) * 0.85);
            kappa_ = std::min(kappa_, maxKappa);
            const double maxS1Bound = std::max(0.0, (hTarget * hTarget - c_ * c_ * k_ * k_) / (5.0 * k_));
            maxSigma1_ = std::min(maxSigma1_, maxS1Bound);
            spec_.sigma1 = std::min(spec_.sigma1, maxSigma1_ * 0.25);
        }
        h_ = spec_.length / static_cast<double>(N_);

        courant_ = (c_ * k_) / h_;

        // Hammer strike interpolation indices
        const double xhPos = std::clamp(params.strikePosition, 0.06, 0.48) * static_cast<double>(N_);
        strikeIdx_  = std::clamp(static_cast<int>(std::floor(xhPos)), 1, N_ - 2);
        strikeFrac_ = std::clamp(xhPos - static_cast<double>(strikeIdx_), 0.0, 1.0);

        updateDampingOnly(params);
    }

    void updateDampingOnly(const PianoParams& params)
    {
        const double sigma0 = spec_.sigma0 + (damperEngaged_ ? 38.0 : 0.0);
        const double sigma1 = spec_.sigma1 * (damperEngaged_ ? 4.0 : 1.0);

        const double lambda2 = (c_ * k_ / h_) * (c_ * k_ / h_);
        const double muS2    = (kappa_ * k_ / (h_ * h_)) * (kappa_ * k_ / (h_ * h_));
        const double s1      = (2.0 * sigma1 * k_) / (h_ * h_);
        const double invDen  = 1.0 / (1.0 + sigma0 * k_);

        a0_ = (2.0 - 2.0 * lambda2 - 6.0 * muS2 - 2.0 * s1) * invDen;
        a1_ = (lambda2 + 4.0 * muS2 + s1) * invDen;
        a2_ = (-muS2) * invDen;
        b0_ = (-(1.0 - sigma0 * k_) + 2.0 * s1) * invDen;
        b1_ = (-s1) * invDen;

        forceGain_ = (k_ * k_ / (spec_.mu * h_)) * invDen;

        // Pickup observation index
        const double xpPos = std::clamp(params.pickupPosition, 0.50, 0.95) * static_cast<double>(N_);
        pickupIdx_ = std::clamp(static_cast<int>(std::round(xpPos)), 1, N_ - 1);
    }

    double stepSingle(PianoHammer& hammer, double sympatheticForce)
    {
        // 1. Compute unforced next displacement uNext[1 .. N-1]
        //    Simply-supported boundaries: u[0] = u[N] = 0, u[-1] = -u[1], u[N+1] = -u[N-1]
        uNext_[0] = 0.0;
        uNext_[static_cast<size_t>(N_)] = 0.0;

        for (int l = 1; l < N_; ++l)
        {
            const double uL   = uCurr_[static_cast<size_t>(l)];
            const double uLm1 = uCurr_[static_cast<size_t>(l - 1)];
            const double uLp1 = uCurr_[static_cast<size_t>(l + 1)];

            const double uLm2 = (l == 1) ? -uCurr_[1] : uCurr_[static_cast<size_t>(l - 2)];
            const double uLp2 = (l == N_ - 1) ? -uCurr_[static_cast<size_t>(N_ - 1)] : uCurr_[static_cast<size_t>(l + 2)];

            const double upL   = uPrev_[static_cast<size_t>(l)];
            const double upLm1 = uPrev_[static_cast<size_t>(l - 1)];
            const double upLp1 = uPrev_[static_cast<size_t>(l + 1)];

            uNext_[static_cast<size_t>(l)] =
                a0_ * uL + a1_ * (uLp1 + uLm1) + a2_ * (uLp2 + uLm2)
                + b0_ * upL + b1_ * (upLp1 + upLm1);
        }

        // 2. Implicit Newton-Raphson hammer coupling at strike point
        const double w0 = 1.0 - strikeFrac_;
        const double w1 = strikeFrac_;

        const double uFreeStrike = w0 * uNext_[static_cast<size_t>(strikeIdx_)]
                                 + w1 * uNext_[static_cast<size_t>(strikeIdx_ + 1)];
        const double complianceAs = forceGain_ * (w0 * w0 + w1 * w1);

        const double force = hammer.step(uFreeStrike, complianceAs) + sympatheticForce;

        uNext_[static_cast<size_t>(strikeIdx_)]     += forceGain_ * w0 * force;
        uNext_[static_cast<size_t>(strikeIdx_ + 1)] += forceGain_ * w1 * force;

        // 3. Read velocity at pickup point (bridge-adjacent)
        const double vel = (uNext_[static_cast<size_t>(pickupIdx_)]
                          - uPrev_[static_cast<size_t>(pickupIdx_)]) / (2.0 * k_);
        const double Z0  = std::sqrt(spec_.tension * spec_.mu);
        const double out = vel * Z0 * 0.048;

        // 4. Rotate state buffers (uPrev <- uCurr <- uNext)
        double eAcc = 0.0;
        for (int l = 1; l < N_; ++l)
        {
            const double v = (uNext_[static_cast<size_t>(l)] - uCurr_[static_cast<size_t>(l)]) / k_;
            eAcc += v * v;
            uPrev_[static_cast<size_t>(l)] = uCurr_[static_cast<size_t>(l)];
            uCurr_[static_cast<size_t>(l)] = physix_rt::flushDenormal(uNext_[static_cast<size_t>(l)]);
        }

        energyEstimate_ = physix_rt::flushDenormal(energyPole_ * energyEstimate_ + (1.0 - energyPole_) * (eAcc / static_cast<double>(N_)));
        return out;
    }

    double baseFs_ = 48000.0;
    double k_      = 1.0 / 48000.0;
    NotePhysicalSpec spec_{};
    int subSteps_ = 2;
    bool damperEngaged_ = false;

    int    N_       = 40;
    double h_       = 0.02;
    double c_       = 300.0;
    double kappa_   = 0.5;
    double courant_ = 0.95;

    // Stencil coefficients
    double a0_        = 0.0;
    double a1_        = 0.0;
    double a2_        = 0.0;
    double b0_        = 0.0;
    double b1_        = 0.0;
    double forceGain_ = 0.0;

    int    strikeIdx_  = 4;
    double strikeFrac_ = 0.0;
    int    pickupIdx_  = 32;

    double energyEstimate_ = 0.0;
    double energyPole_     = 0.995;
    double maxSigma1_      = 0.004;
    double lastOutput_     = 0.0;

    std::array<double, kMaxGridPoints> uPrev_{};
    std::array<double, kMaxGridPoints> uCurr_{};
    std::array<double, kMaxGridPoints> uNext_{};
};

} // namespace physix
