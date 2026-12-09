#pragma once

#include "PercussionParams.h"
#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace physix_perc
{

// Positive bottom-head displacement is toward the wires.
inline double snarePenetration(double head, double wire, double clearance) noexcept
{
    return std::max(0.0, head - wire - clearance);
}

// Portable, allocation-free Bessel function of the first kind J_m(x) for integer m >= 0, x >= 0.
// Uses convergent power series for x <= 10 and Hankel asymptotic expansion for x > 10.
inline double besselJ(int m, double x) noexcept
{
    if (m < 0)
        return (m & 1) ? -besselJ(-m, x) : besselJ(-m, x);
    if (x < 0.0)
        return (m & 1) ? -besselJ(m, -x) : besselJ(m, -x);
    if (x < 1.0e-12)
        return (m == 0) ? 1.0 : 0.0;

    if (x <= 12.0)
    {
        const double halfX = 0.5 * x;
        double term = 1.0;
        for (int i = 1; i <= m; ++i)
            term *= halfX / static_cast<double>(i);

        const double negSq = -(halfX * halfX);
        double sum = term;
        for (int k = 1; k <= 32; ++k)
        {
            term *= negSq / (static_cast<double>(k) * static_cast<double>(k + m));
            sum += term;
            if (std::abs(term) < 1.0e-14 * (std::abs(sum) + 1.0e-18))
                break;
        }
        return sum;
    }

    const double mu = 4.0 * static_cast<double>(m) * static_cast<double>(m);
    const double phase = x - (0.5 * static_cast<double>(m) + 0.25) * kPi;
    const double inv8x = 1.0 / (8.0 * x);
    const double inv8x2 = inv8x * inv8x;
    const double p = 1.0 - (mu - 1.0) * (mu - 9.0) * 0.5 * inv8x2;
    const double q = (mu - 1.0) * inv8x
                   - (mu - 1.0) * (mu - 9.0) * (mu - 25.0) * (1.0 / 6.0) * inv8x2 * inv8x;
    return std::sqrt(2.0 / (kPi * x)) * (p * std::cos(phase) - q * std::sin(phase));
}

// 32-Mode Parallel Zero-Delay-Feedback TPT-SVF Nonlinear Modal Resonator Voice
// Supports:
//  - Euler-Bernoulli Free-Free Bars (Marimba arch-cut & Vibraphone + Helmholtz tube + motor)
//  - Circular Membranes with exact Bessel zeros J_m(alpha_mn)=0 (Timpani kettle air-loading & Snare)
//  - Foppl-von Karman Nonlinear Thin Plates (real-time cubic tension pitch glide & u^3 shimmer cascade)
//  - Cylindrical Shell Tubular Bells (doublet-split cathedral chime ratios)
//  - Hertzian nonlinear mallet exciter with velocity- & hardness-dependent contact duration
//  - Spatial strike projection phi_k(x_h) annihilating nodal modes at dead center
//  - Unilateral snare-wire collision rattle model
class NonlinearModalBody
{
public:
    static constexpr int kNumModes = 32;
    static constexpr int kNumWires = 4;

    void prepare(double sampleRate, uint32_t seed = 0x13579BDFu) noexcept
    {
        fs_ = std::max(8000.0, sampleRate);
        // SR-invariant modal energy envelope (~0.58ms attack, ~8.3ms release; matches 0.035/0.0025 @ 48k)
        energyAttAlpha_ = 1.0 - std::exp(-1.0 / (0.000585 * fs_));
        energyRelAlpha_ = 1.0 - std::exp(-1.0 / (0.00832 * fs_));
        wireDcPole_     = physix_rt::dcPoleFromCutoff(25.0, fs_);
        declickPole_    = physix_rt::expDecayPole(0.005, fs_);
        chokePole_      = physix_rt::expDecayPole(0.020, fs_);
        initialSeed_    = seed ? seed : 0x13579BDFu;
        rngState_       = initialSeed_;
        reset();
    }

    void reset() noexcept
    {
        for (auto& m : modes_)
        {
            m.s1 = 0.0;
            m.s2 = 0.0;
            m.energy = 0.0;
        }
        tube_.s1 = 0.0;
        tube_.s2 = 0.0;
        tube2_.s1 = 0.0;
        tube2_.s2 = 0.0;
        for (auto& w : wires_)
        {
            w.y = 0.0;
            w.vy = 0.0;
            w.s1 = 0.0;
            w.s2 = 0.0;
        }
        botDelay_.fill(0.0);
        botDelayIdx_      = 0;
        contactSamples_   = 0;
        contactLength_    = 1;
        contactAmp_       = 0.0;
        contactExp_       = 2.2;
        contactClickAmp_  = 0.0;
        motorPhase_       = 0.0;
        smoothEnergy_     = 0.0;
        totalEnergy_      = 0.0;
        pitchGlideCents_  = 0.0;
        glideRatio_       = 1.0;
        strikeVel_        = 0.0;
        wireDcXL_         = 0.0;
        wireDcYL_         = 0.0;
        wireDcXR_         = 0.0;
        wireDcYR_         = 0.0;
        lastOutL_         = 0.0;
        lastOutR_         = 0.0;
        declickL_         = 0.0;
        declickR_         = 0.0;
        choking_          = false;
        chokeEnv_         = 1.0;
        active_           = false;
        rngState_         = initialSeed_;
    }

    void forceDamp() noexcept
    {
        if (active_)
            choking_ = true;
    }

    void trigger(int midiNote, double velocity01, const PercParams& p) noexcept
    {
        const bool wasActive = active_;
        const double vel = std::clamp(velocity01, 0.02, 1.0);
        strikeVel_       = vel;
        midiNote_        = midiNote;
        geometry_        = p.geometry;
        active_          = true;

        // MIDI note to fundamental frequency, with idiomatic octave ergonomics per geometry
        double f0 = 440.0 * std::pow(2.0, (static_cast<double>(midiNote) - 69.0) / 12.0);
        if (geometry_ == PercGeometry::TimpaniMembrane)
            f0 = std::clamp(f0 * 0.5, 42.0, 320.0);   // Orchestral timpani register (~F2..C4 mapped nicely)
        else if (geometry_ == PercGeometry::VonKarmanPlate)
            f0 = std::clamp(f0 * 0.5, 38.0, 420.0);   // Deep tam-tam to bright cymbal register
        else if (geometry_ == PercGeometry::SnareDrum)
            f0 = std::clamp(115.0 + (static_cast<double>(midiNote) - 48.0) * 3.8, 95.0, 310.0);
        else
            f0 = std::clamp(f0, 32.0, 3520.0);
        baseFreq_ = f0;

        configureModes(p);
        configureResonator(p);
        configureWires();

        // Hertzian mallet contact mechanics with nonlinear felt/yarn core compression:
        // tau_c ~ (m_h / K_eff(h, v0))^(1/(p+1)) * v0^(-(p-1)/(p+1))
        const double hardness = std::clamp(p.malletHardness, 0.05, 1.0);
        const double mass     = std::clamp(p.malletMass, 0.10, 1.0);
        const double expP     = std::clamp(p.malletNonlin, 1.5, 3.5);

        // Soft yarn/felt mallets stiffen dramatically at high velocity as the inner core compresses
        const double velComp    = std::pow(vel, 0.85 + 0.45 * (expP - 1.5));
        const double effHard    = std::clamp(hardness * (0.20 + 1.25 * velComp), 0.04, 0.98);
        const double baseTauMs  = 0.16 + 5.8 * std::pow(1.0 - 0.92 * effHard, 2.20) * std::pow(mass, 0.35);
        const double velFactor  = std::pow(vel, -(expP - 1.0) / (expP + 1.0));
        const double tauSec     = std::clamp(baseTauMs * 0.001 * velFactor, 0.00016, 0.0110);

        contactLength_  = std::max(4, static_cast<int>(std::round(tauSec * fs_)));
        contactSamples_ = 0;
        contactExp_     = expP;

        // Normalize pulse area so total impulse scales smoothly with velocity^(1 + 0.18*(p-1.5))
        // Compute integral of sin^p(pi*u) over [0,1] numerically (fast, exact, 16-point)
        double areaSum = 0.0;
        constexpr int kQuad = 16;
        for (int i = 0; i < kQuad; ++i)
        {
            const double u = (static_cast<double>(i) + 0.5) / static_cast<double>(kQuad);
            areaSum += std::pow(std::sin(kPi * u), expP);
        }
        const double pulseArea = std::max(0.05, areaSum / static_cast<double>(kQuad))
                               * static_cast<double>(contactLength_);

        // Velocity-dependent force impulse + contact hardness click
        const double velCurve = std::pow(vel, 0.95 + 0.15 * (expP - 1.5));
        contactAmp_      = (1.10 * velCurve) / pulseArea;
        contactClickAmp_ = 0.18 * effHard * std::pow(vel, 1.45);

        // Smooth anti-click retrigger/voice-steal: capture previous output into 5 ms decay residual
        // and reset modal states cleanly (no 55% instant step discontinuity!)
        if (wasActive)
        {
            declickL_ += lastOutL_;
            declickR_ += lastOutR_;
        }
        for (auto& m : modes_)
        {
            m.s1 = 0.0;
            m.s2 = 0.0;
            m.lastDisp = 0.0;
            m.energy   = 0.0;
        }
        tube_.s1  = 0.0; tube_.s2  = 0.0;
        tube2_.s1 = 0.0; tube2_.s2 = 0.0;
        choking_  = false;
        chokeEnv_ = 1.0;

        // Randomize motor starting phase slightly for natural stereo vibraphone movement
        if (motorPhase_ == 0.0)
            motorPhase_ = nextRand01() * kTwoPi;
    }

    void updateLiveParams(const PercParams& p) noexcept
    {
        if (!active_)
            return;
        // Recompute base Qs & ratios smoothly if user drags knobs while sounding
        const double damp = std::clamp(p.damping, 0.05, 1.0);
        const double warp = std::clamp(p.inharmonicWarp, -0.5, 0.5);
        for (int k = 0; k < kNumModes; ++k)
        {
            auto& m = modes_[static_cast<size_t>(k)];
            const double warpedRatio = std::pow(std::max(0.2, m.rawRatio), 1.0 + 0.32 * warp);
            m.baseFreq = std::clamp(baseFreq_ * warpedRatio, 18.0, 0.43 * fs_);
            m.baseG    = std::tan(kPi * m.baseFreq / fs_);
            // Scale decay Q inversely with global damping
            const double dampScale = 0.32 + 2.4 * damp;
            m.baseQ = std::clamp(m.nominalQ / dampScale, 4.0, 1800.0);
        }
    }

    void step(const PercParams& p, double& outL, double& outR) noexcept
    {
        if (!active_)
        {
            outL = 0.0;
            outR = 0.0;
            return;
        }

        // 1. Hertzian nonlinear mallet force pulse F(t) = A * sin^p(pi * t / tau_c)
        double malletForce = 0.0;
        double clickForce  = 0.0;
        if (contactSamples_ < contactLength_)
        {
            const double u = (static_cast<double>(contactSamples_) + 0.5)
                           / static_cast<double>(contactLength_);
            const double env = std::pow(std::sin(kPi * u), contactExp_);
            malletForce = contactAmp_ * env;
            clickForce  = contactClickAmp_ * env * nextRandBipolar();
            ++contactSamples_;
        }

        const double nonlinAmt = std::clamp(p.nonlinTension, 0.0, 1.0);
        const double resMix    = std::clamp(p.resonatorMix, 0.0, 1.0);
        const double snareMix  = std::clamp(p.snareWireMix, 0.0, 1.0);

        // 2. Compute Foppl-von Karman cubic tension pitch glide from instantaneous modal energy E(t)
        // Plate/membrane stretching raises modal stiffness proportional to u^2 -> downward glide as E(t) decays!
        double glideDepth = 0.0;
        if (geometry_ == PercGeometry::VonKarmanPlate)
            glideDepth = 0.145 * nonlinAmt;      // Up to ~+230 cents dramatic tam-tam pitch swoop!
        else if (geometry_ == PercGeometry::TimpaniMembrane)
            glideDepth = 0.095 * nonlinAmt;      // Iconic fortissimo timpani tension pitch glide!
        else if (geometry_ == PercGeometry::SnareDrum)
            glideDepth = 0.055 * nonlinAmt;
        else
            glideDepth = 0.025 * nonlinAmt;      // Subtle bar/bell large-amplitude hardening

        const double energyDrive = std::tanh(smoothEnergy_ * 1.15);
        glideRatio_ = 1.0 + glideDepth * energyDrive;

        // 3. Nonlinear Foppl-von Karman u^3 energy cascade from low modes -> upper shimmering modes
        double uLow = 0.0;
        double uMid = 0.0;
        for (int k = 0; k < 6; ++k)
            uLow += modes_[static_cast<size_t>(k)].lastDisp * modes_[static_cast<size_t>(k)].cascadeWeight;
        for (int k = 6; k < 14; ++k)
            uMid += modes_[static_cast<size_t>(k)].lastDisp * modes_[static_cast<size_t>(k)].cascadeWeight;

        const double uLowSafe = std::clamp(uLow, -2.5, 2.5);
        const double uMidSafe = std::clamp(uMid, -2.5, 2.5);
        const double cubicCore = uLowSafe * uLowSafe * uLowSafe
                               + 0.45 * uLowSafe * uLowSafe * uMidSafe;

        // Geometry-specific cascade strength (strongest on thin von Karman plates!)
        double cascadeScale = 0.0;
        if (geometry_ == PercGeometry::VonKarmanPlate)
            cascadeScale = 0.95 * nonlinAmt;
        else if (geometry_ == PercGeometry::TimpaniMembrane || geometry_ == PercGeometry::SnareDrum)
            cascadeScale = 0.16 * nonlinAmt;
        else
            cascadeScale = 0.05 * nonlinAmt;

        // Soft-bounded cubic shimmer injection (scales as u^3 so pp stays dark while ff blooms!)
        const double cascadeForce = cascadeScale * std::tanh(cubicCore * 1.6);
        // Passive energy-transfer damping on low modes to conserve energy during cascade
        const double lowTransferDamp = 0.004 * cascadeScale * energyDrive;

        // 4. Advance all 32 ZDF TPT-SVF modal oscillators (audio-rate modulation safe!)
        double sumL        = 0.0;
        double sumR        = 0.0;
        double headDisp    = 0.0;
        double instEnergy  = 0.0;

        for (int k = 0; k < kNumModes; ++k)
        {
            auto& m = modes_[static_cast<size_t>(k)];
            if (m.inactive)
                continue;

            // Instantaneous frequency with von Karman tension glide; reuse cached baseG when steady
            double g = m.baseG;
            if (std::abs(glideRatio_ - 1.0) > 1.0e-5)
            {
                const double modeGlide = 1.0 + (glideRatio_ - 1.0) * (1.0 + 0.018 * static_cast<double>(k));
                const double fInst     = std::clamp(m.baseFreq * modeGlide, 18.0, 0.43 * fs_);
                g = std::tan(kPi * fInst / fs_);
            }
            const double invQ      = (1.0 / m.baseQ) + (k < 6 ? lowTransferDamp : 0.0);
            const double a1        = 1.0 / (1.0 + g * (g + invQ));
            const double a2        = g * a1;
            const double a3        = g * a2;

            // Frequency-normalized impulse injection (1 / (2*g)) keeps unit-impulse modal velocity = 1.0
            const double malletExc = malletForce * m.strikeGain;
            double uIn = malletExc / std::max(2.0 * g, 2.0e-4);

            // Bandlimited contact micro-click (continuous excitation scaled by 1/sqrt(Q))
            if (clickForce != 0.0)
                uIn += clickForce * m.clickGain * (4.0 / std::sqrt(m.baseQ));

            // Continuous Foppl-von Karman cubic energy cascade into upper modes (Q-normalized!)
            if (k >= 6 && cascadeScale > 1.0e-5)
            {
                const double shimmerSign = (k & 1) ? 1.0 : -1.0;
                const double highBoost   = 0.70 + 0.08 * static_cast<double>(k - 6);
                uIn += cascadeForce * shimmerSign * highBoost * m.cascadeRecv * (5.2 / m.baseQ);
            }

            const double v3 = uIn - m.s2;
            const double v1 = a1 * m.s1 + a2 * v3;           // Bandpass = modal velocity
            const double v2 = m.s2 + a2 * m.s1 + a3 * v3;    // Lowpass  = modal displacement (quadrature)
            m.s1 = physix_rt::flushDenormal(2.0 * v1 - m.s1);
            m.s2 = physix_rt::flushDenormal(2.0 * v2 - m.s2);

            // Lyapunov safety guard against any numerical extreme
            if (!std::isfinite(m.s1) || !std::isfinite(m.s2))
            {
                m.s1 = 0.0;
                m.s2 = 0.0;
                m.lastDisp = 0.0;
                m.energy   = 0.0;
                continue;
            }

            // Soft energy ceiling per mode for unconditional stability
            const double eMode = v1 * v1 + v2 * v2;
            if (eMode > 16.0)
            {
                const double scale = 4.0 / std::sqrt(eMode);
                m.s1 *= scale;
                m.s2 *= scale;
            }

            m.lastDisp = v2;
            m.energy   = eMode;
            instEnergy += eMode * m.energyWeight;

            const double rad = v1 * m.outGain;
            sumL += rad * m.panL;
            sumR += rad * m.panR;

            if (k < 10)
                headDisp += v2 * m.headWeight;
        }

        // Track instantaneous smoothed modal energy (SR-invariant: ~0.6ms attack / ~8.3ms release)
        totalEnergy_ = instEnergy;
        const double eAlpha = (instEnergy > smoothEnergy_) ? energyAttAlpha_ : energyRelAlpha_;
        smoothEnergy_ += eAlpha * (instEnergy - smoothEnergy_);
        if (std::abs(smoothEnergy_) < 1.0e-24) smoothEnergy_ = 0.0;

        // 5. Coupled Helmholtz Resonator Tube / Kettle Cavity / Shell Body
        double resOut = 0.0;
        if (resMix > 1.0e-4)
        {
            const double monoBody = 0.5 * (sumL + sumR);
            const double r1 = stepSvfBp(tube_, monoBody);
            const double r2 = stepSvfBp(tube2_, monoBody);
            resOut = r1 * tubeGain1_ + r2 * tubeGain2_;

            // Vibraphone rotating butterfly valve motor tremolo!
            if (geometry_ == PercGeometry::VibraphoneBar)
            {
                const double rate = std::clamp(p.motorRate, 0.0, 14.0);
                motorPhase_ += kTwoPi * rate / fs_;
                if (motorPhase_ >= kTwoPi) motorPhase_ -= kTwoPi;
                // Butterfly disc closes/opens tube aperture twice per shaft revolution (smooth acoustic tremolo)
                const double valve = 0.55 + 0.45 * std::sin(motorPhase_);
                resOut *= valve;
                // Also subtle amplitude modulation on dry fundamental bar radiation near the tube opening
                const double barMod = 1.0 - 0.16 * resMix * (1.0 - valve);
                sumL *= barMod;
                sumR *= barMod;
            }
        }

        // 6. Unilateral Snare-Wire Collision Model
        double wireL = 0.0;
        double wireR = 0.0;
        if (snareMix > 1.0e-4)
        {
            // Delay head displacement through drum shell air column (~0.45 ms) to bottom resonant head
            const uint32_t delaySamples = static_cast<uint32_t>(std::clamp(static_cast<int>(std::lround(0.00045 * fs_)), 1, kBotDelaySize - 2));
            botDelay_[static_cast<size_t>(botDelayIdx_)] = headDisp;
            const uint32_t rIdx = (static_cast<uint32_t>(botDelayIdx_) - delaySamples) & kBotDelayMask;
            const double botDisp = botDelay_[static_cast<size_t>(rIdx)];
            botDelayIdx_ = static_cast<int>((static_cast<uint32_t>(botDelayIdx_) + 1u) & kBotDelayMask);

            // Advance 4 unilateral mass-spring snare wire clusters
            const double dt = 1.0 / fs_;
            for (int j = 0; j < kNumWires; ++j)
            {
                auto& w = wires_[static_cast<size_t>(j)];
                // Unilateral penetration: contact only when bottom head exceeds wire position + clearance
                const double pen = snarePenetration(botDisp, w.y, w.clearance);
                double impactForce = 0.0;
                if (pen > 0.0)
                {
                    const double pClamp = std::min(pen, 1.5);
                    impactForce = w.contactStiff * pClamp * std::sqrt(pClamp); // Hertzian p=1.5 unilateral collision
                    // Wire gets kicked upward by head impact + coiled strand chatter
                    w.vy += impactForce * dt * 12.0;
                }
                // Gravity/tension preload pulls wire back against bottom head
                const double acc = -w.springK * w.y - w.damp * w.vy - w.preload;
                w.vy += acc * dt;
                w.y  += w.vy * dt;
                if (w.y < 0.0)
                {
                    // Re-seating click against bottom snare head
                    if (w.vy < -0.02)
                        impactForce += std::min(0.6, -w.vy * 0.8);
                    w.y  = 0.0;
                    w.vy = -0.25 * w.vy;
                }
                w.y  = std::clamp(w.y, 0.0, 2.0);
                w.vy = std::clamp(w.vy, -25.0, 25.0);

                // Inject unilateral collision burst (modulated by steel strand micro-jitter) into wire resonator
                const double burst = impactForce * (0.35 + 0.65 * nextRandBipolar());
                const double wireSig = stepSvfBp(w, burst) * 0.22;
                if (j & 1) wireR += wireSig;
                else       wireL += wireSig;
            }
            // Cross-blend slightly for realistic stereo snare bed + SR-invariant DC blocker
            const double wL = (wireL * 0.78 + wireR * 0.22) * snareMix * 0.85;
            const double wR = (wireR * 0.78 + wireL * 0.22) * snareMix * 0.85;
            const double hpWL = physix_rt::flushDenormal(wL - wireDcXL_ + wireDcPole_ * wireDcYL_);
            wireDcXL_ = wL;
            wireDcYL_ = hpWL;
            const double hpWR = physix_rt::flushDenormal(wR - wireDcXR_ + wireDcPole_ * wireDcYR_);
            wireDcXR_ = wR;
            wireDcYR_ = hpWR;
            wireL = hpWL;
            wireR = hpWR;
        }

        // Mix modal radiation + coupled resonator + snare wire bed
        const double resGain = resMix * 0.42;
        double rawL = sumL + resOut * resGain * 0.96 + wireL;
        double rawR = sumR + resOut * resGain * 1.04 + wireR;

        if (choking_)
        {
            rawL *= chokeEnv_;
            rawR *= chokeEnv_;
            chokeEnv_ *= chokePole_;
            if (chokeEnv_ < 1.0e-5)
            {
                reset();
                outL = 0.0;
                outR = 0.0;
                return;
            }
        }

        if (std::abs(declickL_) > 1.0e-7 || std::abs(declickR_) > 1.0e-7)
        {
            rawL += declickL_;
            rawR += declickR_;
            declickL_ *= declickPole_;
            declickR_ *= declickPole_;
        }
        else
        {
            declickL_ = 0.0;
            declickR_ = 0.0;
        }

        lastOutL_ = rawL;
        lastOutR_ = rawR;
        outL = rawL;
        outR = rawR;

        // Check voice silence for automatic deactivation
        if (contactSamples_ >= contactLength_ && totalEnergy_ < 1.0e-9 && smoothEnergy_ < 1.0e-8
            && std::abs(declickL_) < 1.0e-7 && std::abs(declickR_) < 1.0e-7)
        {
            active_   = false;
            lastOutL_ = 0.0;
            lastOutR_ = 0.0;
        }
    }

    bool   isActive() const noexcept          { return active_; }
    int    getMidiNote() const noexcept       { return midiNote_; }
    double getTotalEnergy() const noexcept    { return smoothEnergy_; }
    double getPitchGlideCents() const noexcept { return 1200.0 * std::log2(std::max(1.0e-6, glideRatio_)); }

    void copyModeEnergies(std::array<float, 24>& dst) const noexcept
    {
        for (size_t i = 0; i < 24; ++i)
            dst[i] = static_cast<float>(std::sqrt(std::max(0.0, modes_[i].energy)));
    }

private:
    struct Mode
    {
        double rawRatio      = 1.0;
        double baseFreq      = 220.0;
        double nominalQ      = 100.0;
        double baseQ         = 100.0;
        double strikeGain    = 0.0;
        double clickGain     = 0.0;
        double outGain       = 0.1;
        double panL          = 0.707;
        double panR          = 0.707;
        double cascadeWeight = 0.0;
        double cascadeRecv   = 0.0;
        double energyWeight  = 0.0;
        double headWeight    = 0.0;
        double s1            = 0.0;
        double s2            = 0.0;
        double baseG         = 0.05;
        double lastDisp      = 0.0;
        double energy        = 0.0;
        bool   inactive      = false;
    };

    struct SimpleSvf
    {
        double a1 = 0.0, a2 = 0.0, a3 = 0.0;
        double s1 = 0.0, s2 = 0.0;
        double invQ = 0.1;
    };

    struct SnareWire
    {
        double y            = 0.0;
        double vy           = 0.0;
        double clearance    = 0.008;
        double contactStiff = 32.0;
        double springK      = 18000.0;
        double damp         = 220.0;
        double preload      = 1.2;
        double a1 = 0.0, a2 = 0.0, a3 = 0.0;
        double s1 = 0.0, s2 = 0.0;
        double invQ = 0.35;
    };

    template <typename FilterT>
    static double stepSvfBp(FilterT& f, double in) noexcept
    {
        const double v3 = in - f.s2;
        const double v1 = f.a1 * f.s1 + f.a2 * v3;
        const double v2 = f.s2 + f.a2 * f.s1 + f.a3 * v3;
        f.s1 = physix_rt::flushDenormal(2.0 * v1 - f.s1);
        f.s2 = physix_rt::flushDenormal(2.0 * v2 - f.s2);
        if (!std::isfinite(f.s1) || !std::isfinite(f.s2))
        {
            f.s1 = 0.0;
            f.s2 = 0.0;
            return 0.0;
        }
        // Unit-gain (0 dB peak at resonance) bandpass output = v1 / Q
        return v1 * f.invQ;
    }

    void setupSvf(SimpleSvf& f, double freq, double q) noexcept
    {
        const double fc = std::clamp(freq, 20.0, 0.43 * fs_);
        const double g  = std::tan(kPi * fc / fs_);
        const double r  = 1.0 / std::max(0.7, q);
        f.a1   = 1.0 / (1.0 + g * (g + r));
        f.a2   = g * f.a1;
        f.a3   = g * f.a2;
        f.invQ = r;
    }

    void configureResonator(const PercParams& p) noexcept
    {
        if (geometry_ == PercGeometry::MarimbaBar)
        {
            // Closed-open Helmholtz resonator tube tuned to f0 + weak 3*f0 overblown pipe mode
            setupSvf(tube_,  baseFreq_,       16.0);
            setupSvf(tube2_, baseFreq_ * 3.0, 12.0);
            tubeGain1_ = 0.95;
            tubeGain2_ = 0.22;
        }
        else if (geometry_ == PercGeometry::VibraphoneBar)
        {
            // High-Q aluminum resonator tube with rotating butterfly valve
            setupSvf(tube_,  baseFreq_,       26.0);
            setupSvf(tube2_, baseFreq_ * 3.0, 15.0);
            tubeGain1_ = 1.10;
            tubeGain2_ = 0.16;
        }
        else if (geometry_ == PercGeometry::TimpaniMembrane)
        {
            // Hemispherical copper kettle Helmholtz & internal air cavity resonance
            setupSvf(tube_,  baseFreq_ * 1.02, 11.0);
            setupSvf(tube2_, baseFreq_ * 1.50,  8.5);
            tubeGain1_ = 0.85;
            tubeGain2_ = 0.42;
        }
        else if (geometry_ == PercGeometry::SnareDrum)
        {
            // Cylindrical maple/brass drum shell air cavity (~180-340 Hz)
            setupSvf(tube_,  baseFreq_ * 1.15,  7.5);
            setupSvf(tube2_, baseFreq_ * 2.40,  6.0);
            tubeGain1_ = 0.65;
            tubeGain2_ = 0.35;
        }
        else if (geometry_ == PercGeometry::VonKarmanPlate)
        {
            // Central boss & rim air diffraction coupling
            setupSvf(tube_,  baseFreq_ * 1.00,  6.0);
            setupSvf(tube2_, baseFreq_ * 2.15,  5.5);
            tubeGain1_ = 0.45;
            tubeGain2_ = 0.35;
        }
        else // TubularBell
        {
            // Internal air column inside hollow brass chime tube
            setupSvf(tube_,  baseFreq_ * 1.00, 18.0);
            setupSvf(tube2_, baseFreq_ * 2.00, 14.0);
            tubeGain1_ = 0.72;
            tubeGain2_ = 0.38;
        }
        (void)p;
    }

    void configureWires() noexcept
    {
        static constexpr std::array<double, kNumWires> kWireFreqs = { 2450.0, 3850.0, 5650.0, 8100.0 };
        static constexpr std::array<double, kNumWires> kWireQs    = { 3.2, 2.8, 2.5, 2.2 };
        static constexpr std::array<double, kNumWires> kClear     = { 0.004, 0.007, 0.011, 0.016 };
        static constexpr std::array<double, kNumWires> kStiff     = { 34.0, 29.0, 25.0, 21.0 };

        for (size_t j = 0; j < kNumWires; ++j)
        {
            auto& w = wires_[j];
            w.clearance    = kClear[j];
            w.contactStiff = kStiff[j];
            w.springK      = 15000.0 + 4200.0 * static_cast<double>(j);
            w.damp         = 190.0 + 45.0 * static_cast<double>(j);
            w.preload      = 0.8 + 0.35 * static_cast<double>(j);

            const double fc = std::clamp(kWireFreqs[j], 400.0, 0.43 * fs_);
            const double g  = std::tan(kPi * fc / fs_);
            const double r  = 1.0 / kWireQs[j];
            w.a1   = 1.0 / (1.0 + g * (g + r));
            w.a2   = g * w.a1;
            w.a3   = g * w.a2;
            w.invQ = r * 1.4; // Crisp snare strand presence
        }
    }

    void configureModes(const PercParams& p) noexcept
    {
        const double strikePos = std::clamp(p.strikePosition, 0.0, 1.0);
        const double warp      = std::clamp(p.inharmonicWarp, -0.5, 0.5);
        const double damp      = std::clamp(p.damping, 0.05, 1.0);
        const double resMix    = std::clamp(p.resonatorMix, 0.0, 1.0);

        // Exact Bessel zeros alpha_{m,n} of J_m(alpha) = 0, ordered by ratio alpha_{m,n}/alpha_{0,1}
        struct BesselMode { int m; double alpha; double ratio; };
        static constexpr std::array<BesselMode, kNumModes> kBesselModes = {{
            { 0,  2.4048, 1.0000 }, { 1,  3.8317, 1.5933 }, { 2,  5.1356, 2.1355 }, { 0,  5.5201, 2.2954 },
            { 3,  6.3802, 2.6531 }, { 1,  7.0156, 2.9173 }, { 4,  7.5883, 3.1555 }, { 2,  8.4172, 3.5001 },
            { 0,  8.6537, 3.5985 }, { 5,  8.7715, 3.6475 }, { 3,  9.7610, 4.0589 }, { 6,  9.9361, 4.1318 },
            { 1, 10.1735, 4.2304 }, { 4, 11.0647, 4.6011 }, { 7, 11.0864, 4.6101 }, { 2, 11.6198, 4.8319 },
            { 0, 11.7915, 4.9033 }, { 8, 12.2251, 5.0836 }, { 5, 12.3386, 5.1308 }, { 3, 13.0152, 5.4121 },
            { 1, 13.3237, 5.5404 }, { 9, 13.3543, 5.5532 }, { 6, 13.5893, 5.6509 }, { 4, 14.3725, 5.9766 },
            { 10,14.4755, 6.0194 }, { 2, 14.7960, 6.1527 }, { 7, 14.8213, 6.1632 }, { 0, 14.9309, 6.2088 },
            { 11,15.5898, 6.4828 }, { 5, 15.7002, 6.5287 }, { 8, 16.0378, 6.6691 }, { 3, 16.2235, 6.7463 }
        }};

        // Exact Timpani preferred (m,1) modes with copper kettle air-loading shift
        // Relative to perceived pitch f0 = f_{1,1}
        struct TimpaniSpec { int m; double alpha; double airRatio; double openRatio; double amp; double qScale; };
        static constexpr std::array<TimpaniSpec, kNumModes> kTimpaniModes = {{
            { 0,  2.4048, 0.840, 0.6276, 0.42, 0.28 }, // (0,1) heavily damped kettle-stiffened thump
            { 1,  3.8317, 1.000, 1.0000, 1.15, 1.00 }, // (1,1) preferred fundamental!
            { 2,  5.1356, 1.500, 1.3403, 0.92, 0.92 }, // (2,1) fifth
            { 3,  6.3802, 1.996, 1.6651, 0.72, 0.80 }, // (3,1) octave
            { 4,  7.5883, 2.462, 1.9804, 0.56, 0.68 }, // (4,1) major 10th
            { 5,  8.7715, 2.945, 2.2892, 0.44, 0.58 }, // (5,1) 12th
            { 0,  5.5201, 1.441, 1.4406, 0.36, 0.45 }, // (0,2) axisymmetric overtone (strong at center!)
            { 1,  7.0156, 1.832, 1.8309, 0.34, 0.48 }, // (1,2)
            { 2,  8.4172, 2.198, 2.1967, 0.30, 0.44 }, // (2,2)
            { 0,  8.6537, 2.259, 2.2584, 0.28, 0.38 }, // (0,3)
            { 6,  9.9361, 3.410, 2.5931, 0.32, 0.45 }, // (6,1)
            { 3,  9.7610, 2.550, 2.5474, 0.24, 0.36 }, // (3,2)
            { 1, 10.1735, 2.656, 2.6551, 0.22, 0.35 }, // (1,3)
            { 7, 11.0864, 3.875, 2.8933, 0.24, 0.36 }, // (7,1)
            { 4, 11.0647, 2.888, 2.8877, 0.18, 0.32 }, // (4,2)
            { 2, 11.6198, 3.033, 3.0325, 0.17, 0.30 }, // (2,3)
            { 0, 11.7915, 3.078, 3.0774, 0.18, 0.28 }, // (0,4)
            { 8, 12.2251, 4.340, 3.1905, 0.16, 0.30 }, // (8,1)
            { 5, 12.3386, 3.220, 3.2201, 0.14, 0.28 },
            { 3, 13.0152, 3.397, 3.3967, 0.13, 0.26 },
            { 1, 13.3237, 3.478, 3.4772, 0.12, 0.25 },
            { 9, 13.3543, 4.810, 3.4852, 0.12, 0.25 },
            { 6, 13.5893, 3.547, 3.5465, 0.11, 0.24 },
            { 4, 14.3725, 3.751, 3.7509, 0.10, 0.22 },
            { 2, 14.7960, 3.862, 3.8615, 0.09, 0.20 },
            { 0, 14.9309, 3.897, 3.8967, 0.09, 0.20 },
            { 7, 14.8213, 3.868, 3.8681, 0.08, 0.19 },
            { 5, 15.7002, 4.098, 4.0975, 0.08, 0.18 },
            { 8, 16.0378, 4.186, 4.1856, 0.07, 0.17 },
            { 3, 16.2235, 4.234, 4.2340, 0.07, 0.16 },
            { 1, 16.4706, 4.299, 4.2985, 0.06, 0.15 },
            { 6, 17.0038, 4.438, 4.4377, 0.06, 0.15 }
        }};

        // Exact Euler-Bernoulli free-free bar ratios (beta_k/beta_1)^2 + arch-cut & lateral/torsional modes
        // Bending modes: 1.000, 2.7565, 5.4039, 8.9330, 13.344, 18.638, ...
        static constexpr std::array<double, kNumModes> kMarimbaArchRatios = {
            1.0000, 4.0000, 9.9800, 2.7565, 6.2400, 13.344, 17.850, 5.4039,
            8.9330, 11.420, 15.180, 18.638, 21.400, 24.814, 27.900, 31.873,
            2.0100, 3.1200, 4.8800, 7.1500, 9.1800, 12.250, 14.600, 16.950,
            19.800, 22.900, 26.200, 29.500, 33.400, 36.800, 40.500, 44.200
        };
        static constexpr std::array<double, kNumModes> kVibeArchRatios = {
            1.0000, 4.0000, 9.6000, 2.7565, 6.4500, 13.344, 16.820, 5.4039,
            8.9330, 11.950, 15.300, 18.638, 21.850, 24.814, 28.100, 31.873,
            2.0020, 3.9960, 7.2200, 9.6120, 12.800, 14.900, 17.600, 20.400,
            23.100, 26.500, 29.900, 33.200, 37.100, 41.000, 45.200, 49.600
        };

        // Dense 2D Foppl-von Karman thin bronze plate (Tam-Tam / Symphonic Gong) mode ratios
        // Irregular Chladni modal clusters spanning low hum to shimmering high bronze partials
        static constexpr std::array<double, kNumModes> kPlateRatios = {
            0.742, 1.000, 1.018, 1.315, 1.584, 1.892, 2.176, 2.485,
            2.830, 3.195, 3.612, 4.045, 4.510, 5.022, 5.568, 6.140,
            6.775, 7.420, 8.110, 8.835, 9.590, 10.38, 11.24, 12.15,
            13.08, 14.05, 15.12, 16.22, 17.40, 18.65, 19.95, 21.35
        };

        // Cathedral Tubular Bell (Hollow Cylindrical Chime) with doublet-split cathedral beating
        static constexpr std::array<double, kNumModes> kBellRatios = {
            0.5000, 0.8930, 1.0000, 1.0018, 1.5000, 1.5024, 2.0000, 2.0031,
            2.7565, 2.7610, 3.6480, 3.6540, 4.6850, 4.6920, 5.8200, 5.8310,
            7.0800, 8.4600, 9.9500, 11.550, 13.260, 15.080, 17.020, 19.050,
            2.3800, 3.1900, 4.1800, 5.2900, 6.4800, 7.8200, 9.2500, 10.800
        };

        const double dampScale = 0.32 + 2.4 * damp;

        for (int k = 0; k < kNumModes; ++k)
        {
            auto& m = modes_[static_cast<size_t>(k)];
            m.inactive      = false;
            m.cascadeWeight = 0.0;
            m.cascadeRecv   = 0.0;
            m.headWeight    = 0.0;
            m.clickGain     = 0.0;

            double rawRatio   = 1.0;
            double nomQ       = 120.0;
            double amp        = 0.5;
            double spatialPhi = 1.0;

            if (geometry_ == PercGeometry::MarimbaBar || geometry_ == PercGeometry::VibraphoneBar)
            {
                const bool isVibe = (geometry_ == PercGeometry::VibraphoneBar);
                rawRatio = isVibe ? kVibeArchRatios[static_cast<size_t>(k)]
                                  : kMarimbaArchRatios[static_cast<size_t>(k)];

                // Free-free bar spatial projection:
                // Center strike (strikePos = 0) annihilates antisymmetric even modes (k=1,3,5...)!
                // Wait: in kMarimbaArchRatios, k=0 is mode 1 (symmetric, 1.0), k=1 is mode 2 (arch-cut 4.0,
                // which is the 2nd bending mode -> ANTISYMMETRIC with a node at the exact center!),
                // k=2 is mode 3 (symmetric, 10.0), k=3 is lateral/torsional (antisymmetric).
                const int barOrder = k + 1;
                if ((barOrder & 1) == 1)
                {
                    // Symmetric odd mode: maximum at center (strikePos = 0), node around strikePos ~ 0.55
                    spatialPhi = std::cos(0.5 * kPi * static_cast<double>(barOrder) * strikePos * 0.88);
                }
                else
                {
                    // Antisymmetric even mode: ZERO at exact center (strikePos = 0), strong off-center!
                    spatialPhi = std::sin(0.5 * kPi * static_cast<double>(barOrder) * strikePos * 0.92);
                }

                // Rosewood marimba vs aluminum vibraphone amplitude & decay profile
                if (k == 0)      { amp = 1.10; nomQ = isVibe ? 950.0 : 195.0; }
                else if (k == 1) { amp = 0.95; nomQ = isVibe ? 760.0 : 210.0; }
                else if (k == 2) { amp = 0.68; nomQ = isVibe ? 580.0 : 165.0; }
                else if (k < 8)  { amp = (isVibe ? 0.32 : 0.42) / (1.0 + 0.22 * static_cast<double>(k - 2));
                                   nomQ = isVibe ? (380.0 / (1.0 + 0.14 * static_cast<double>(k)))
                                                 : (105.0 / (1.0 + 0.16 * static_cast<double>(k))); }
                else             { amp = (isVibe ? 0.15 : 0.20) / (1.0 + 0.22 * static_cast<double>(k - 6));
                                   nomQ = isVibe ? (180.0 / (1.0 + 0.12 * static_cast<double>(k - 6)))
                                                 : (52.0 / (1.0 + 0.10 * static_cast<double>(k - 6))); }

                m.clickGain     = (k >= 3 && k <= 15) ? (isVibe ? 0.08 : 0.18) : 0.03;
                m.cascadeWeight = (k < 4) ? 0.35 : 0.0;
                m.cascadeRecv   = (k >= 6) ? 0.15 : 0.0;
                m.energyWeight  = (k == 0) ? 0.60 : 0.12;
                m.headWeight    = (k < 4) ? 0.25 : 0.0;
            }
            else if (geometry_ == PercGeometry::TimpaniMembrane)
            {
                const auto& ts = kTimpaniModes[static_cast<size_t>(k)];
                // Kettle air-loading shifts ratios from open Bessel to harmonic timpani intervals!
                rawRatio = ts.openRatio + resMix * (ts.airRatio - ts.openRatio);

                // Exact circular drumhead spatial projection: J_m(alpha_{m,n} * r_h)
                // At r_h = 0 (center), J_m(0) = 0 for ALL m > 0!
                const double rH = strikePos * 0.90;
                spatialPhi = besselJ(ts.m, ts.alpha * rH);

                amp  = ts.amp;
                nomQ = 260.0 * ts.qScale;
                m.clickGain     = (k >= 4 && k <= 18) ? 0.12 : 0.04;
                m.cascadeWeight = (k <= 3) ? 0.45 : 0.08;
                m.cascadeRecv   = (k >= 6) ? 0.32 : 0.0;
                m.energyWeight  = (k <= 5) ? 0.45 : 0.08;
                m.headWeight    = (k <= 5) ? (0.45 * ts.amp) : 0.05;
            }
            else if (geometry_ == PercGeometry::SnareDrum)
            {
                const auto& bm = kBesselModes[static_cast<size_t>(k)];
                rawRatio = bm.ratio;
                const double rH = strikePos * 0.92;
                // L2-orthonormal circular membrane eigenfunction with finite stick-tip smoothing on high axisymmetric rings
                const double normFactor = (bm.m == 0)
                                        ? (k == 0 ? 1.15 : 0.45)
                                        : (0.519147 / std::max(0.22, std::abs(besselJ(bm.m + 1, bm.alpha))));
                spatialPhi = besselJ(bm.m, bm.alpha * rH) * normFactor;

                amp  = 1.05 / (1.0 + 0.14 * static_cast<double>(k));
                nomQ = 52.0 / (1.0 + 0.06 * static_cast<double>(k));
                m.clickGain     = (k >= 3 && k <= 20) ? 0.24 : 0.06;
                m.cascadeWeight = (k < 4) ? 0.35 : 0.08;
                m.cascadeRecv   = (k >= 6) ? 0.25 : 0.0;
                m.energyWeight  = (k < 6) ? 0.35 : 0.08;
                // Strong bottom-head coupling from axisymmetric & low drumhead modes
                m.headWeight    = (bm.m == 0) ? 0.72 : (bm.m == 1 ? 0.42 : 0.18);
            }
            else if (geometry_ == PercGeometry::VonKarmanPlate)
            {
                rawRatio = kPlateRatios[static_cast<size_t>(k)];
                // Circular free-edge plate Chladni nodal projection (m = k % 7)
                const int nodalM = (k == 0 || k == 1) ? 0 : (1 + ((k - 1) % 6));
                const double alphaApprox = 2.4 + 1.15 * static_cast<double>(k);
                const double rH = strikePos * 0.92;
                spatialPhi = (nodalM == 0)
                           ? std::max(0.22, std::abs(besselJ(0, alphaApprox * rH * 0.5)))
                           : besselJ(nodalM, alphaApprox * rH);

                // Low bronze modes carry initial mallet energy; upper modes bloom via u^3 cascade!
                if (k < 6)
                {
                    amp  = 1.08 / (1.0 + 0.14 * static_cast<double>(k));
                    nomQ = 640.0 / (1.0 + 0.08 * static_cast<double>(k));
                }
                else
                {
                    amp  = 0.32 / (1.0 + 0.11 * static_cast<double>(k - 5));
                    nomQ = 480.0 / (1.0 + 0.06 * static_cast<double>(k - 5));
                }

                m.clickGain     = (k >= 4) ? 0.08 : 0.02;
                m.cascadeWeight = (k < 6) ? 0.78 : (k < 14 ? 0.36 : 0.0);
                m.cascadeRecv   = (k >= 6) ? (0.85 + 0.04 * static_cast<double>(k - 6)) : 0.0;
                m.energyWeight  = (k < 6) ? 0.75 : 0.18;
                m.headWeight    = (k < 6) ? 0.35 : 0.05;
            }
            else // TubularBell
            {
                rawRatio = kBellRatios[static_cast<size_t>(k)];
                // Hollow tube strike position near top lip vs mid-tube
                const int order = (k / 2) + 1;
                spatialPhi = ((order & 1) == 1)
                           ? std::cos(0.45 * kPi * static_cast<double>(order) * strikePos)
                           : std::sin(0.50 * kPi * static_cast<double>(order) * (0.35 + 0.65 * strikePos));

                if (k == 0)      { amp = 0.45; nomQ = 980.0; } // Hum
                else if (k == 1) { amp = 0.28; nomQ = 540.0; } // Sub-partial
                else if (k <= 7) { amp = 0.92 / (1.0 + 0.12 * static_cast<double>(k - 2)); nomQ = 1150.0 - 55.0 * static_cast<double>(k); }
                else if (k < 16) { amp = 0.44 / (1.0 + 0.16 * static_cast<double>(k - 7)); nomQ = 620.0 / (1.0 + 0.12 * static_cast<double>(k - 7)); }
                else             { amp = 0.18 / (1.0 + 0.18 * static_cast<double>(k - 15)); nomQ = 260.0 / (1.0 + 0.12 * static_cast<double>(k - 15)); }

                m.clickGain     = (k >= 6 && k <= 20) ? 0.16 : 0.03;
                m.cascadeWeight = (k >= 2 && k <= 7) ? 0.32 : 0.0;
                m.cascadeRecv   = (k >= 8) ? 0.22 : 0.0;
                m.energyWeight  = (k <= 7) ? 0.40 : 0.08;
                m.headWeight    = (k <= 5) ? 0.20 : 0.0;
            }

            // Apply continuous inharmonic ratio warping
            const double warpedRatio = std::pow(std::max(0.2, rawRatio), 1.0 + 0.32 * warp);
            const double freq = baseFreq_ * warpedRatio;

            m.rawRatio = rawRatio;
            m.baseFreq = freq;
            m.nominalQ = nomQ;
            m.baseQ    = std::clamp(nomQ / dampScale, 4.0, 1800.0);
            m.baseG    = std::tan(kPi * std::clamp(freq, 18.0, 0.43 * fs_) / fs_);

            if (freq >= 0.435 * fs_ || freq < 16.0)
            {
                m.inactive = true;
                m.s1 = 0.0;
                m.s2 = 0.0;
                m.energy = 0.0;
                continue;
            }

            // Spatial strike projection phi_k(x_h) applies to both mallet force and contact click
            m.strikeGain = spatialPhi * amp;
            m.clickGain *= std::abs(spatialPhi);

            // Acoustic radiation efficiency weighting (rises gently toward coincidence band ~2-4 kHz)
            const double nyqTaper = std::clamp((0.435 * fs_ - freq) / (0.08 * fs_), 0.0, 1.0);
            const double radBoost = 1.0 + 0.38 * std::min(freq / 1200.0, 2.2);
            m.outGain = 0.24 * nyqTaper * radBoost * (0.65 + 0.35 * amp);

            // Stereo modal radiation spread (alternating spatial lobes across L/R for 3D acoustic body!)
            const double modePan = 0.5 + 0.28 * std::sin(static_cast<double>(k) * 1.91);
            m.panL = std::cos(modePan * 0.5 * kPi);
            m.panR = std::sin(modePan * 0.5 * kPi);
        }
    }

    double nextRand01() noexcept
    {
        rngState_ = rngState_ * 1664525u + 1013904223u;
        return static_cast<double>(rngState_ >> 8) * (1.0 / 16777216.0);
    }

    double nextRandBipolar() noexcept
    {
        return 2.0 * nextRand01() - 1.0;
    }

    static constexpr int kBotDelaySize = 256;
    static constexpr uint32_t kBotDelayMask = 255u;

    double       fs_              = 48000.0;
    double       energyAttAlpha_  = 0.035;
    double       energyRelAlpha_  = 0.0025;
    double       wireDcPole_      = 0.9967;
    double       declickPole_     = 0.9958;
    double       chokePole_       = 0.9989;
    uint32_t     initialSeed_     = 0x13579BDFu;
    uint32_t     rngState_        = 0x13579BDFu;
    bool         active_          = false;
    bool         choking_         = false;
    double       chokeEnv_        = 1.0;
    double       wireDcXL_        = 0.0;
    double       wireDcYL_        = 0.0;
    double       wireDcXR_        = 0.0;
    double       wireDcYR_        = 0.0;
    double       lastOutL_        = 0.0;
    double       lastOutR_        = 0.0;
    double       declickL_        = 0.0;
    double       declickR_        = 0.0;
    int          midiNote_        = 60;
    PercGeometry geometry_        = PercGeometry::MarimbaBar;
    double       baseFreq_        = 261.625565;
    double       strikeVel_       = 0.0;

    int    contactSamples_  = 0;
    int    contactLength_   = 1;
    double contactAmp_      = 0.0;
    double contactExp_      = 2.2;
    double contactClickAmp_ = 0.0;

    double motorPhase_      = 0.0;
    double smoothEnergy_    = 0.0;
    double totalEnergy_     = 0.0;
    double pitchGlideCents_ = 0.0;
    double glideRatio_      = 1.0;

    double tubeGain1_ = 0.8;
    double tubeGain2_ = 0.25;
    SimpleSvf tube_{};
    SimpleSvf tube2_{};

    std::array<Mode, kNumModes>       modes_{};
    std::array<SnareWire, kNumWires>  wires_{};
    std::array<double, kBotDelaySize> botDelay_{};
    int                               botDelayIdx_ = 0;
};

} // namespace physix_perc
