#pragma once

#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace physix_brass
{

inline constexpr double kPi     = 3.14159265358979323846;
inline constexpr double kTwoPi  = 6.28318530717958647692;
inline constexpr double kRhoAir = 1.225; // Air density at 15 C (kg/m^3)

enum class WindInstrument : int
{
    BrassEnsemble = 0,
    FrenchHorn    = 1,
    Trumpet       = 2,
    Trombone      = 3,
    Clarinet      = 4,
    Flute         = 5
};

struct BrassParams
{
    WindInstrument instrument     = WindInstrument::BrassEnsemble;
    double         breathPressure = 0.72;  // Normalized blowing pressure [0.15 .. 1.35]
    double         lipTension     = 0.50;  // Embouchure / reed stiffness [0.0 .. 1.0]
    double         flareBright    = 0.65;  // Bell cutoff / cuivré brightness [0.10 .. 1.0]
    double         ensembleSpread = 0.78;  // Multi-player orchestral spread [0.0 .. 1.0]
    double         attackSec      = 0.085; // Breath attack time (s)
    double         releaseSec     = 0.22;  // Breath release time (s)
    double         vibratoRate    = 5.2;   // Vibrato LFO rate (Hz)
    double         vibratoDepth   = 0.14;  // Vibrato depth (semitones)
    double         slideGlideSec  = 0.035; // Portamento / trombone slide time (s)
    double         cuivreDrive    = 0.50;  // Fortissimo wave steepening / cuivré [0.0 .. 1.0]
    double         roomMix        = 0.48;  // Concert hall FDN mix [0.0 .. 1.0]
    double         masterGain     = 0.80;  // Master output level [0.0 .. 1.5]
};

// Lightweight 4th-order Lagrange fractional delay line used by the Air-Jet exciter & horn bore.
class FractionalDelayLine
{
public:
    void prepare(int maxSamples)
    {
        int size = 16;
        while (size < maxSamples + 16)
            size <<= 1;
        buf_.assign(static_cast<size_t>(size), 0.0);
        mask_ = size - 1;
        reset();
    }

    void reset()
    {
        std::fill(buf_.begin(), buf_.end(), 0.0);
        writePos_ = 0;
    }

    void push(double x) noexcept
    {
        buf_[static_cast<size_t>(writePos_)] = x;
        writePos_ = (writePos_ + 1) & mask_;
    }

    double read(double delaySamples) const noexcept
    {
        const double d = std::clamp(delaySamples, 2.0, static_cast<double>(mask_ - 6));
        int i0 = static_cast<int>(std::floor(d)) - 2;
        if (i0 < 0) i0 = 0;
        const double f = d - static_cast<double>(i0);

        const double y0 = tap(i0);
        const double y1 = tap(i0 + 1);
        const double y2 = tap(i0 + 2);
        const double y3 = tap(i0 + 3);
        const double y4 = tap(i0 + 4);

        const double f0 = f;
        const double f1 = f - 1.0;
        const double f2 = f - 2.0;
        const double f3 = f - 3.0;
        const double f4 = f - 4.0;

        return ((f1 * f2 * f3 * f4) / 24.0) * y0
             - ((f0 * f2 * f3 * f4) / 6.0)  * y1
             + ((f0 * f1 * f3 * f4) / 4.0)  * y2
             - ((f0 * f1 * f2 * f4) / 6.0)  * y3
             + ((f0 * f1 * f2 * f3) / 24.0) * y4;
    }

private:
    double tap(int delayInt) const noexcept
    {
        return buf_[static_cast<size_t>((writePos_ - 1 - delayInt) & mask_)];
    }

    std::vector<double> buf_;
    int mask_     = 0;
    int writePos_ = 0;
};

// ============================================================================
// 1. Physical Brass Lip-Reed Oscillator (Outward-Striking Mass-Spring-Damper +
//    Exact Closed-Form Quasi-Stationary Bernoulli Flow + Cuivré Steepening)
// ============================================================================
class LipReedExciter
{
public:
    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        baseCuivreDelaySamples_ = std::max(4.0, (4.0 / 48000.0) * fs_);
        cuivreModDepthSamples_  = (1.15 / 48000.0) * fs_;
        cuivreMaxDelaySamples_  = baseCuivreDelaySamples_ + (2.2 / 48000.0) * fs_;
        cuivreDcPole_           = physix_rt::dcPoleFromCutoff(30.6, fs_);
        steepDelay_.prepare(std::max(64, static_cast<int>(std::ceil(cuivreMaxDelaySamples_)) + 16));
        cachedFLip_ = -1.0;
        cachedLipQ_ = -1.0;
        reset();
    }

    double getBaseCuivreDelaySamples() const noexcept { return baseCuivreDelaySamples_; }

    void reset()
    {
        s1_          = 0.0;
        s2_          = 0.0;
        lipY_        = 0.18;
        lipVy_       = 0.0;
        lastPb_      = 0.0;
        lastFlow_    = 0.0;
        cuivreDcX_   = 0.0;
        cuivreDcY_   = 0.0;
        steepDelay_.reset();
    }

    // Analytical phase lead (in samples) introduced by the outward-striking lip oscillator
    // at target frequency f0 so the bore length can compensate accurately.
    double computePhaseCompensationSamples(double f0, double lipTension, double lipQ) const noexcept
    {
        const double ratio = 0.82 + 0.12 * std::clamp(lipTension, 0.0, 1.0); // fL / f0 in [0.82 .. 0.94]
        const double denomRe = 1.0 - ratio * ratio;
        const double denomIm = ratio / std::max(1.5, lipQ);
        const double phaseRad = std::atan2(denomIm, denomRe); // positive phase lead
        return (phaseRad / kTwoPi) * (fs_ / std::max(25.0, f0));
    }

    // Steps the 2nd-order lip-reed ODE and solves exact quasi-stationary Bernoulli flow
    // U = w * y_open * sgn(dp) * sqrt(2 * |dp| / rho) coupled to incoming wave pMinus.
    // Returns outgoing pressure wave pPlus entering the brass bore.
    double process(double pMouth,
                   double pMinus,
                   double f0,
                   double lipTension,
                   double lipQ,
                   double zBore,
                   double lipWidth,
                   double breathNoise) noexcept
    {
        // 1. Tune outward-striking lip natural frequency slightly below f0 so
        //    Re(H_{y/p_b}(j*w0)) > 0, giving robust self-sustained energy transfer.
        const double tensionRatio = 0.82 + 0.12 * std::clamp(lipTension, 0.0, 1.0);
        const double fLip = std::clamp(f0 * tensionRatio, 20.0, 0.36 * fs_);

        // 2. Unconditionally stable TPT 2-pole mass-spring-damper lip ODE (cached when fLip & lipQ steady):
        //    y'' + (wL/Q)*y' + wL^2*(y - y0) = wL^2 * gamma * (pMouth - pBore)
        if (std::abs(fLip - cachedFLip_) > 1.0e-4 || std::abs(lipQ - cachedLipQ_) > 1.0e-5)
        {
            cachedFLip_ = fLip;
            cachedLipQ_ = lipQ;
            const double g  = std::tan(kPi * fLip / fs_);
            const double r  = 1.0 / std::max(1.5, lipQ);
            cachedA1_ = 1.0 / (1.0 + g * (g + r));
            cachedA2_ = g * cachedA1_;
            cachedA3_ = g * cachedA2_;
        }

        // Resting lip aperture shrinks slightly as player tightens embouchure
        const double y0 = 0.24 - 0.06 * std::clamp(lipTension, 0.0, 1.0);
        const double dpPrev = std::clamp(pMouth - lastPb_, -3.0, 3.0);
        const double drive  = y0 + 0.72 * dpPrev;

        // TPT state-variable update (v2 = lowpass displacement y, v1 = scaled velocity)
        const double v3 = drive - s2_;
        const double v1 = cachedA1_ * s1_ + cachedA2_ * v3;
        const double v2 = s2_ + cachedA2_ * s1_ + cachedA3_ * v3;
        s1_ = physix_rt::flushDenormal(2.0 * v1 - s1_);
        s2_ = physix_rt::flushDenormal(2.0 * v2 - s2_);

        // Soft viscoelastic lip-contact limit (lips compress smoothly when slamming shut)
        lipY_  = std::clamp(v2, -0.35, 1.65);
        lipVy_ = std::clamp(v1, -2.5, 2.5);

        // Smooth C-infinity positive aperture height y_open >= 0
        const double yOpen = 0.5 * (lipY_ + std::sqrt(lipY_ * lipY_ + 0.0036));

        // 3. Exact analytical solution of Bernoulli flow coupled to waveguide impedance Z0:
        //    p_b = 2*p^- + Z0*U,  dp = p_m - p_b,  U = w * y_open * sgn(dp) * sqrt(2*|dp|/rho)
        //    => dp + K * sgn(dp) * sqrt(|dp|) = d0,  where d0 = p_m - 2*p^-.
        //    Exact positive root s = sqrt(|dp|) = (-K + sqrt(K^2 + 4*|d0|)) / 2.
        const double d0 = pMouth - 2.0 * pMinus;
        const double kCoeff = zBore * lipWidth * yOpen * std::sqrt(2.0 / kRhoAir);
        const double absD0  = std::abs(d0);
        const double sRoot  = 0.5 * (-kCoeff + std::sqrt(kCoeff * kCoeff + 4.0 * absD0));
        const double zFlow  = (d0 >= 0.0 ? 1.0 : -1.0) * kCoeff * sRoot;

        // Small swept piston velocity flow + embouchure attack turbulence
        const double zPiston = 0.035 * zBore * lipVy_ * std::min(1.0, pMouth * 1.4);
        const double zNoise  = breathNoise * (0.045 + 0.08 * yOpen) * pMouth;

        const double pBore = std::clamp(2.0 * pMinus + zFlow + zPiston + zNoise, -2.8, 2.8);
        const double pPlus = std::clamp(pBore - pMinus, -2.4, 2.4);

        lastPb_   = pBore;
        lastFlow_ = zFlow / std::max(0.05, zBore);
        return pPlus;
    }

    // Nonlinear acoustic wave steepening (Cuivré / brassy fortissimo shock-front saturation):
    // High-pressure crests propagate slightly faster than troughs (Burgers steepening),
    // generating authentic brassy upper harmonics that radiate brilliantly from the bell.
    double applyCuivreSteepening(double pWave, double breathPressure, double flareBright, double cuivreDrive) noexcept
    {
        const double intensity = std::clamp((breathPressure - 0.25) * 1.15, 0.0, 1.2)
                               * (0.28 + 0.72 * std::clamp(flareBright, 0.0, 1.0))
                               * (0.15 + 0.85 * std::clamp(cuivreDrive, 0.0, 1.0));

        steepDelay_.push(pWave);
        // Time-based pressure-dependent wave speed modulation (SR-invariant in ms, clamped safely)
        const double modSamples = std::clamp(
            baseCuivreDelaySamples_ - intensity * cuivreModDepthSamples_ * std::tanh(pWave * 1.35),
            2.1, cuivreMaxDelaySamples_);
        const double steeped = steepDelay_.read(modSamples);

        // Smooth asymmetric brassy harmonic enrichment (even + odd partials)
        const double shaped = steeped
                            + intensity * 0.22 * (steeped * steeped - 0.18 * steeped * steeped * steeped);
        const double bounded = 1.65 * std::tanh(shaped / 1.65);

        // Block any DC introduced by asymmetric steepening (SR-invariant)
        const double hp = physix_rt::flushDenormal(bounded - cuivreDcX_ + cuivreDcPole_ * cuivreDcY_);
        cuivreDcX_ = bounded;
        cuivreDcY_ = hp;
        return hp;
    }

    double getLipDisplacement() const noexcept { return lipY_; }
    double getBorePressure() const noexcept    { return lastPb_; }
    double getLastFlow() const noexcept        { return lastFlow_; }

private:
    double fs_        = 48000.0;
    double baseCuivreDelaySamples_ = 4.0;
    double cuivreModDepthSamples_  = 1.15;
    double cuivreMaxDelaySamples_  = 6.2;
    double cuivreDcPole_           = 0.996;
    double cachedFLip_             = -1.0;
    double cachedLipQ_             = -1.0;
    double cachedA1_               = 0.0;
    double cachedA2_               = 0.0;
    double cachedA3_               = 0.0;
    double s1_        = 0.0;
    double s2_        = 0.0;
    double lipY_      = 0.18;
    double lipVy_     = 0.0;
    double lastPb_    = 0.0;
    double lastFlow_  = 0.0;
    double cuivreDcX_ = 0.0;
    double cuivreDcY_ = 0.0;
    FractionalDelayLine steepDelay_;
};

// ============================================================================
// 2. Physical Single-Reed Exciter (Clarinet)
//    Inward-striking cane reed + cubic/Bernoulli nonlinear pressure-flow curve
//    operating with an odd-harmonic cylindrical bore reflection.
// ============================================================================
class SingleReedExciter
{
public:
    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        reedAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(3400.0, 0.40 * fs_) / fs_);
        reset();
    }

    void reset()
    {
        reedDisp_ = 0.0;
        lastPb_   = 0.0;
        lastDp_   = 0.0;
        reedLp_   = 0.0;
    }

    double process(double pMouth,
                   double pMinus,
                   double reedStiffness,
                   double zBore,
                   double breathNoise) noexcept
    {
        // Reed beating pressure pClose scales with embouchure/reed stiffness [0.0 .. 1.0]
        const double pClose = 0.88 + 0.55 * std::clamp(reedStiffness, 0.0, 1.0);
        const double gReed  = (0.68 - 0.14 * std::clamp(reedStiffness, 0.0, 1.0)) * zBore;

        // Solve dp + Z0*U(dp) = d0 where d0 = pMouth - 2*pMinus
        // with smooth Bernoulli + reed closure: U(dp) = g * h(dp) * sgn(dp) * sqrt(2*|dp|/rho)
        const double d0 = pMouth - 2.0 * pMinus;
        double dp = std::clamp(lastDp_, -2.0, 2.0);

        // 4 damped Newton-Raphson iterations converge cleanly to the exact operating point
        constexpr double kSqrt2OverRho = 1.2777531299998799; // sqrt(2 / 1.225)
        for (int iter = 0; iter < 4; ++iter)
        {
            const double absDp  = std::abs(dp);
            const double sq     = std::sqrt(absDp + 1.0e-5);
            const double sgn    = (dp >= 0.0) ? 1.0 : -1.0;

            // Smooth reed opening h(dp) in [0, 1.25] (beats softly against lay at dp >= pClose)
            const double rawH   = 1.0 - dp / pClose;
            const double h      = 0.5 * (rawH + std::sqrt(rawH * rawH + 0.008));
            const double dhDdp  = -0.5 * (1.0 + rawH / std::sqrt(rawH * rawH + 0.008)) / pClose;

            const double zU     = gReed * h * sgn * sq * kSqrt2OverRho;
            const double dzUDdp = gReed * kSqrt2OverRho
                                * (dhDdp * sgn * sq + h * 0.5 / sq);

            const double fVal   = dp + zU - d0;
            const double dfVal  = std::max(0.22, 1.0 + dzUDdp); // guard slope for unconditional stability
            dp -= std::clamp(fVal / dfVal, -0.45, 0.45);
        }

        // Mild reed inertia low-pass (~2.8 kHz cane damping)
        const double absDp = std::abs(dp);
        const double rawH  = 1.0 - dp / pClose;
        const double h     = 0.5 * (rawH + std::sqrt(rawH * rawH + 0.008));
        const double zFlow = gReed * h * ((dp >= 0.0) ? 1.0 : -1.0)
                           * std::sqrt(absDp + 1.0e-5) * kSqrt2OverRho;

        reedLp_ = physix_rt::flushDenormal(reedLp_ + reedAlpha_ * (zFlow - reedLp_));

        const double pBore = std::clamp(2.0 * pMinus + reedLp_ + breathNoise * 0.035 * pMouth, -2.2, 2.2);
        const double pPlus = std::clamp(pBore - pMinus, -1.8, 1.8);

        lastDp_   = dp;
        lastPb_   = pBore;
        reedDisp_ = h - 0.5;
        return pPlus;
    }

    double getReedDisplacement() const noexcept { return reedDisp_; }
    double getBorePressure() const noexcept     { return lastPb_; }

private:
    double fs_        = 48000.0;
    double reedAlpha_ = 0.36;
    double reedDisp_  = 0.0;
    double lastPb_   = 0.0;
    double lastDp_   = 0.0;
    double reedLp_   = 0.0;
};

// ============================================================================
// 3. Physical Air-Jet Delay Exciter (Concert Flute)
//    Bickley jet tanh nonlinearity + embouchure transit delay + breath chiff.
// ============================================================================
class AirJetExciter
{
public:
    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        cachedBpFc_ = -1.0;
        jetDelay_.prepare(static_cast<int>(fs_ / 40.0) + 64);
        reset();
    }

    void reset()
    {
        jetDelay_.reset();
        jetDisp_    = 0.0;
        lastPb_     = 0.0;
        breathBpS1_ = 0.0;
        breathBpS2_ = 0.0;
    }

    double process(double pMouth,
                   double pEmbouchure,
                   double f0,
                   double embouchureOffset,
                   double breathNoise) noexcept
    {
        // Band-pass filtered breath chiff (1.6 kHz .. 4.2 kHz airy flute edge tone; cached tan)
        const double bpFc = std::clamp(1800.0 + 1400.0 * embouchureOffset, 800.0, 0.38 * fs_);
        if (std::abs(bpFc - cachedBpFc_) > 1.0e-3)
        {
            cachedBpFc_ = bpFc;
            const double g = std::tan(kPi * bpFc / fs_);
            const double r = 0.55;
            bpA1_ = 1.0 / (1.0 + g * (g + r));
            bpA2_ = g * bpA1_;
            bpA3_ = g * bpA2_;
        }
        const double v3   = breathNoise - breathBpS2_;
        const double v1   = bpA1_ * breathBpS1_ + bpA2_ * v3;
        const double v2   = breathBpS2_ + bpA2_ * breathBpS1_ + bpA3_ * v3;
        breathBpS1_ = physix_rt::flushDenormal(2.0 * v1 - breathBpS1_);
        breathBpS2_ = physix_rt::flushDenormal(2.0 * v2 - breathBpS2_);
        const double chiff = v1 * (0.14 + 0.22 * pMouth);

        // Jet travel delay across the embouchure window: ~0.50 period so -tanh(x_del)
        // injects zero phase shift at f0 and negative feedback at DC!
        const double jetFrac  = 0.46 + 0.08 * std::clamp(embouchureOffset, 0.0, 1.0);
        const double delaySmp = std::max(2.5, jetFrac * (fs_ / std::max(80.0, f0)));

        // Deflect the air jet by the acoustic pressure/velocity at the embouchure
        const double deflect = pEmbouchure * (1.75 + 0.45 * pMouth) + chiff * 0.55;
        jetDelay_.push(deflect);
        const double delayedJet = jetDelay_.read(delaySmp);

        // Physical Bickley jet velocity profile integral (tanh + mild asymmetry for 2nd harmonic):
        // With far-end inverting reflection (-1) + 1.0*T0 bore + 0.5*T0 jet delay, total loop phase
        // with +tanh is -pi - 3*pi*(f/f0) = -4*pi = 0 at f0 (and negative feedback -1 at DC!).
        const double jetDrive = std::tanh(delayedJet) + 0.085 * std::tanh(2.1 * delayedJet);
        const double jetAmp   = std::clamp(pMouth, 0.0, 1.4) * 0.42;
        const double pInject  = jetAmp * jetDrive + chiff * 0.16 * pMouth;

        jetDisp_ = std::tanh(delayedJet);
        lastPb_  = pEmbouchure;
        return std::clamp(pInject, -1.6, 1.6);
    }

    double getJetDisplacement() const noexcept { return jetDisp_; }
    double getBorePressure() const noexcept    { return lastPb_; }

private:
    double fs_         = 48000.0;
    double cachedBpFc_ = -1.0;
    double bpA1_       = 0.0;
    double bpA2_       = 0.0;
    double bpA3_       = 0.0;
    double jetDisp_    = 0.0;
    double lastPb_     = 0.0;
    double breathBpS1_ = 0.0;
    double breathBpS2_ = 0.0;
    FractionalDelayLine jetDelay_;
};

} // namespace physix_brass
