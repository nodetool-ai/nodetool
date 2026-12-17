#pragma once

#include "DspSafety.h"
#include "PianoHammer.h"
#include "PianoParameters.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace physix
{

// Fractional delay line supporting 4th-order Lagrange FIR (fdelay4)
// and 1st-order Thiran Allpass IIR interpolation (Section III of the treatise).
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
        apState_  = 0.0;
        prevIn_   = 0.0;
    }

    void push(double x) noexcept
    {
        buf_[static_cast<size_t>(writePos_)] = x;
        writePos_ = (writePos_ + 1) & mask_;
    }

    double read(double delaySamples, WaveguideInterp mode) noexcept
    {
        const double maxDelay = static_cast<double>(mask_ - 6);
        const double d = std::clamp(delaySamples, 2.0, maxDelay);

        if (mode == WaveguideInterp::ThiranAP)
        {
            int intDelay = static_cast<int>(std::floor(d - 0.5));
            if (intDelay < 1) intDelay = 1;
            const double frac = std::clamp(d - static_cast<double>(intDelay), 0.05, 1.95);
            const double eta  = (1.0 - frac) / (1.0 + frac);
            const double x    = tap(intDelay);
            const double y    = eta * (x - apState_) + prevIn_;
            prevIn_  = x;
            apState_ = physix_rt::flushDenormal(y);
            return apState_;
        }
        else
        {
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

            const double c0 = (f1 * f2 * f3 * f4) / 24.0;
            const double c1 = -(f0 * f2 * f3 * f4) / 6.0;
            const double c2 = (f0 * f1 * f3 * f4) / 4.0;
            const double c3 = -(f0 * f1 * f2 * f4) / 6.0;
            const double c4 = (f0 * f1 * f2 * f3) / 24.0;

            return c0 * y0 + c1 * y1 + c2 * y2 + c3 * y3 + c4 * y4;
        }
    }

private:
    double tap(int delayInt) const noexcept
    {
        const int idx = (writePos_ - 1 - delayInt) & mask_;
        return buf_[static_cast<size_t>(idx)];
    }

    std::vector<double> buf_;
    int    mask_     = 0;
    int    writePos_ = 0;
    double apState_  = 0.0;
    double prevIn_   = 0.0;
};

// Cascade of 1st-order allpass sections approximating Euler-Bernoulli steel-wire dispersion
class DispersionAllpassCascade
{
public:
    static constexpr int kNumSections = 8;

    void reset()
    {
        xPrev_.fill(0.0);
        yPrev_.fill(0.0);
    }

    double configure(double B, double f0, double fs)
    {
        // Strong metallic high-tension steel music-wire inharmonicity across all registers,
        // bounded against the string's sample period minus the 10-sample minimum waveguide loop
        // (4 delay legs >= 2.0 samples each + 2 unit delays) so extreme treble notes (C8 @ 44.1/48k)
        // never exhaust the waveguide loop delay and collapse flat in pitch!
        const double bNorm  = std::pow(std::max(0.0, B), 0.32);
        double scaled = std::clamp(bNorm * (1.30 + 0.50 * (f0 / 261.63)), 0.0, 0.62);
        const double periodSamples = fs / std::max(20.0, f0);
        const double maxDispBudget = std::max(0.0, 0.45 * (periodSamples - 10.5));
        const double omega0        = kTwoPi * std::max(20.0, f0) / fs;

        auto phaseDelayAtF0 = [&](double a) noexcept -> double
        {
            if (omega0 < 1.0e-5)
                return (1.0 - a) / std::max(0.1, 1.0 + a);
            const double cw = std::cos(omega0);
            const double sw = std::sin(omega0);
            double phi = std::atan2(-sw, a + cw) - std::atan2(-a * sw, 1.0 + a * cw);
            if (phi > 0.0)
                phi -= kTwoPi;
            return -phi / omega0;
        };

        a_ = -scaled;
        double singleDelay = phaseDelayAtF0(a_);
        activeSections_ = kNumSections;
        while (activeSections_ > 0 && static_cast<double>(activeSections_) * singleDelay > maxDispBudget)
        {
            --activeSections_;
        }
        if (activeSections_ == 0 && maxDispBudget >= 1.05)
        {
            const double maxScaled = std::clamp((maxDispBudget - 1.0) / (maxDispBudget + 1.0), 0.0, scaled);
            a_ = -maxScaled;
            singleDelay = phaseDelayAtF0(a_);
            activeSections_ = (singleDelay <= maxDispBudget) ? 1 : 0;
        }
        return static_cast<double>(activeSections_) * singleDelay;
    }

    double process(double x) noexcept
    {
        double s = x;
        for (size_t i = 0; i < static_cast<size_t>(activeSections_); ++i)
        {
            const double y = a_ * s + xPrev_[i] - a_ * yPrev_[i];
            xPrev_[i] = s;
            yPrev_[i] = (std::abs(y) < 1.0e-24) ? 0.0 : y;
            s = yPrev_[i];
        }
        return s;
    }

private:
    double a_ = 0.0;
    int activeSections_ = kNumSections;
    std::array<double, kNumSections> xPrev_{};
    std::array<double, kNumSections> yPrev_{};
};

// Paradigm I: Bidirectional Digital Waveguide Piano String
// Features:
//  - Up to 3 coupled unison strings (1 in deep bass, 2 in tenor, 3 in mid/treble)
//  - Weinreich two-stage decay (prompt vertical coupling vs singing aftersound)
//  - Finite felt-width smoothing on hammer velocity injection (eliminates harsh plastic buzz)
//  - Warm bridge impedance coupling filter + smooth 6 ms felt damper engagement
class WaveguideString
{
public:
    static constexpr int kMaxUnison = 3;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        k_  = 1.0 / fs_;
        damperAlpha_ = physix_rt::expSmoothAlpha(0.006, fs_);
        dcPole_      = physix_rt::dcPoleFromCutoff(23.0, fs_);
        uStrikeLeak_ = physix_rt::expDecayPole(0.04166, fs_);
        energyPole_  = physix_rt::expDecayPole(0.00416, fs_);
        const int maxDelay = static_cast<int>(fs_ / 20.0) + 64;
        for (auto& s : strings_)
        {
            s.leftToHammer.prepare(maxDelay);
            s.hammerToLeft.prepare(maxDelay);
            s.hammerToBridge.prepare(maxDelay);
            s.bridgeToHammer.prepare(maxDelay);
        }
        reset();
    }

    void reset()
    {
        for (auto& s : strings_)
        {
            s.leftToHammer.reset();
            s.hammerToLeft.reset();
            s.hammerToBridge.reset();
            s.bridgeToHammer.reset();
            s.dispersion.reset();
            s.lpState = 0.0;
            s.uStrike = 0.0;
        }
        feltLpState_     = 0.0;
        bridgeLp1_       = 0.0;
        bridgeLp2_       = 0.0;
        radShelfLp_      = 0.0;
        dcX_             = 0.0;
        dcY_             = 0.0;
        lastBridgeForce_ = 0.0;
        energyEstimate_  = 0.0;
        damperEngaged_   = false;
        damperEnv_       = 0.0;
        attackEnv_       = 0.0;
    }

    void noteOn(const NotePhysicalSpec& spec, const PianoParams& params, double velocity01 = 0.75)
    {
        spec_          = spec;
        lastVelocity_  = std::clamp(velocity01, 0.05, 1.0);
        damperEngaged_ = false;
        damperEnv_     = 0.0;
        reset();
        updateCoefficients(params);
    }

    void setVelocityHint(double velocity01) noexcept
    {
        lastVelocity_ = std::clamp(velocity01, 0.05, 1.0);
        updateFeltFilter();
    }

    void setDamper(bool engaged, const PianoParams& params)
    {
        damperEngaged_ = engaged;
        (void)params;
    }

    void updateCoefficients(const NotePhysicalSpec& spec, const PianoParams& params)
    {
        spec_ = spec;
        updateCoefficients(params);
    }

    void updateCoefficients(const PianoParams& params)
    {
        interpMode_ = params.wgInterp;

        // Authentic grand piano stringing: 1 wound bass string, 2 tenor strings, 3 mid/treble unison strings
        if (spec_.midiNote < 34)
            unisonCount_ = 1;
        else if (spec_.midiNote < 46)
            unisonCount_ = 2;
        else
            unisonCount_ = 3;

        Z0_ = std::max(0.05, std::sqrt(spec_.tension * spec_.mu));
        // Realistic grand piano bridge impedance for natural multi-second sustain
        Zb_ = Z0_ * 1800.0;

        const double detuneCents = params.unisonDetuneCents;
        const double keyNorm     = std::clamp((static_cast<double>(spec_.midiNote) - 21.0) / 87.0, 0.0, 1.0);
        // Give wound bass strings a longer decay and less upper-partial emphasis.
        const double bassBlend = std::clamp((60.0 - spec_.midiNote) / 15.0, 0.0, 1.0);
        const double bassWeight = bassBlend * bassBlend * (3.0 - 2.0 * bassBlend);
        radiationHighGain_ = 2.15 - 1.65 * bassWeight;

        // Subtle register-dependent strike offset (avoids dead -60 dB comb zero at H8 = 1/8)
        const double xh = std::clamp(params.strikePosition * (1.08 - 0.22 * keyNorm), 0.055, 0.48);

        // Detune offsets in cents: symmetric around f0 with slight piano-tuner asymmetry
        const std::array<double, 3> centsOffsets = (unisonCount_ == 3)
            ? std::array<double, 3>{ -0.62 * detuneCents, 0.08 * detuneCents, +0.58 * detuneCents }
            : (unisonCount_ == 2
                   ? std::array<double, 3>{ -0.5 * detuneCents, +0.5 * detuneCents, 0.0 }
                   : std::array<double, 3>{ 0.0, 0.0, 0.0 });

        // Weinreich two-stage piano decay calibrated to Yamaha C5 envelope
        const std::array<double, 3> decayMult = { 0.80, 2.35, 0.94 };

        for (size_t i = 0; i < static_cast<size_t>(kMaxUnison); ++i)
        {
            auto& s = strings_[i];
            const double f = spec_.f0 * std::pow(2.0, centsOffsets[i] / 1200.0);

            const double dispDelay = s.dispersion.configure(spec_.B, f, fs_);

            const double periodSec = 1.0 / std::max(20.0, f);
            const double openSigma = spec_.sigma0 * (1.0 - 0.22 * bassWeight) * (unisonCount_ > 1 ? decayMult[i] : 1.0);
            s.openLoopGain   = std::clamp(std::exp(-openSigma * periodSec), 0.55, 0.99992);
            s.dampedLoopGain = std::clamp(std::exp(-(spec_.sigma0 + 42.0) * periodSec), 0.45, 0.999);

            // Ultra-bright steel-wire upper partial retention (metallic ring across 1..10 kHz)
            const double baseVisco = (spec_.sigma1 / std::max(1.0e-4, spec_.length * spec_.length)) * 8.0;
            s.openLpCoeff   = std::clamp(baseVisco + 0.001 + 0.006 * (1.0 - keyNorm) * (1.0 - keyNorm), 0.001, 0.08);
            s.dampedLpCoeff = std::clamp(s.openLpCoeff + 0.32, 0.08, 0.64);

            const double lpDelay   = s.openLpCoeff / (1.0 - s.openLpCoeff);
            const double totalLoop = std::max(8.0, fs_ / f - dispDelay - lpDelay - 2.0);

            double halfLeft  = std::max(2.0, 0.5 * totalLoop * xh);
            double halfRight = std::max(2.0, 0.5 * totalLoop - halfLeft);

            s.dLeft  = halfLeft;
            s.dRight = halfRight;
        }

        updateFeltFilter();

        // Crisp metallic wire brilliance shelf (+9 dB above 900 Hz) + open 16 kHz ceiling
        const double bridgeCutoff = 16000.0 + 2500.0 * keyNorm;
        bridgeLpAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(bridgeCutoff, 0.46 * fs_) / fs_);
        radShelfAlpha_ = 1.0 - std::exp(-kTwoPi * 900.0 / fs_);

        // Snappy steel-string attack build-up (~3.5 ms bass -> ~0.6 ms treble)
        const double attackSec = 0.0035 * std::pow(1.0 - 0.85 * keyNorm, 1.3);
        attackAlpha_ = 1.0 - std::exp(-1.0 / std::max(1.0, attackSec * fs_));
    }

    double step(PianoHammer& hammer, double sympatheticVel = 0.0)
    {
        // Smooth felt damper engagement (~6 ms ramp, precomputed in prepare())
        const double damperTarget = damperEngaged_ ? 1.0 : 0.0;
        damperEnv_ += damperAlpha_ * (damperTarget - damperEnv_);

        const size_t nStrings = static_cast<size_t>(unisonCount_);

        // 1. Read incoming traveling waves at hammer strike point
        double uFreeAvg = 0.0;
        for (size_t i = 0; i < nStrings; ++i)
        {
            auto& s = strings_[i];
            s.vInLeft  = s.leftToHammer.read(s.dLeft, interpMode_);
            s.vInRight = s.bridgeToHammer.read(s.dRight, interpMode_);
            const double vFree = s.vInLeft + s.vInRight;
            s.uFree = s.uStrike * uStrikeLeak_ + k_ * vFree;
            uFreeAvg += s.uFree;
        }
        uFreeAvg /= static_cast<double>(unisonCount_);

        // 2. Implicit Hunt-Crossley nonlinear hammer contact
        const double complianceAs = k_ / (2.0 * static_cast<double>(unisonCount_) * Z0_);
        const double hammerForce  = hammer.step(uFreeAvg, complianceAs);

        // Finite felt-width smoothing: spreads the raw point impulse over realistic felt contact width
        // (softer velocity = lower cutoff = mellower felt tone; fortissimo = brighter!)
        feltLpState_ = physix_rt::flushDenormal(feltLpState_ + feltLpAlpha_ * (hammerForce - feltLpState_));
        const double dvHammer = feltLpState_ / (2.0 * static_cast<double>(unisonCount_) * Z0_);

        // 3. Scatter at strike point and propagate
        double vBridgeIncomingSum = 0.0;
        for (size_t i = 0; i < nStrings; ++i)
        {
            auto& s = strings_[i];
            const double vOutLeft  = s.vInRight + dvHammer;
            const double vOutRight = s.vInLeft + dvHammer;

            s.uStrike = physix_rt::flushDenormal(s.uFree + k_ * dvHammer);

            s.hammerToLeft.push(vOutLeft);
            const double vAtAgraffe = s.hammerToLeft.read(s.dLeft, interpMode_);
            s.leftToHammer.push(-vAtAgraffe);

            s.hammerToBridge.push(vOutRight);
            s.vAtBridgeIn = s.hammerToBridge.read(s.dRight, interpMode_);
            vBridgeIncomingSum += s.vAtBridgeIn;
        }

        // 4. Passive Kelly-Lochbaum coupled bridge junction
        const double vBridge = (2.0 * Z0_ * vBridgeIncomingSum)
                               / (Zb_ + 2.0 * static_cast<double>(unisonCount_) * Z0_)
                               + sympatheticVel;

        // 5. Reflect through smooth reflection + dispersion filters
        double energy = 0.0;
        for (size_t i = 0; i < nStrings; ++i)
        {
            auto& s = strings_[i];
            const double vReflRaw = vBridge - s.vAtBridgeIn;

            const double lpCoeff  = s.openLpCoeff + damperEnv_ * (s.dampedLpCoeff - s.openLpCoeff);
            const double loopGain = s.openLoopGain + damperEnv_ * (s.dampedLoopGain - s.openLoopGain);

            s.lpState = physix_rt::flushDenormal((1.0 - lpCoeff) * vReflRaw + lpCoeff * s.lpState);
            const double vLossy = loopGain * s.lpState;
            const double vDisp  = s.dispersion.process(vLossy);

            s.bridgeToHammer.push(vDisp);
            energy += vDisp * vDisp;
        }

        // 6. Crisp bridge coupling + acoustic soundboard radiation shelf (boosts 400..4000 Hz over <360 Hz)
        const double rawForce = (Zb_ * vBridge) * 0.030;
        const double hp = physix_rt::flushDenormal(rawForce - dcX_ + dcPole_ * dcY_);
        dcX_ = rawForce;
        dcY_ = hp;

        radShelfLp_ = physix_rt::flushDenormal(radShelfLp_ + radShelfAlpha_ * (hp - radShelfLp_));
        const double radiated = radShelfLp_ * 0.62 + (hp - radShelfLp_) * radiationHighGain_;

        bridgeLp1_ = physix_rt::flushDenormal(bridgeLp1_ + bridgeLpAlpha_ * (radiated - bridgeLp1_));
        attackEnv_ += attackAlpha_ * (1.0 - attackEnv_);
        lastBridgeForce_ = bridgeLp1_ * attackEnv_;
        energyEstimate_  = physix_rt::flushDenormal(energyPole_ * energyEstimate_ + (1.0 - energyPole_) * energy);

        return lastBridgeForce_;
    }

    // Step string with a direct external/commuted excitation force (Commuted Waveguide Synthesis)
    double stepWithForce(double externalForce, double sympatheticVel = 0.0)
    {
        const double damperTarget = damperEngaged_ ? 1.0 : 0.0;
        damperEnv_ += damperAlpha_ * (damperTarget - damperEnv_);

        const size_t nStrings = static_cast<size_t>(unisonCount_);
        for (size_t i = 0; i < nStrings; ++i)
        {
            auto& s = strings_[i];
            s.vInLeft  = s.leftToHammer.read(s.dLeft, interpMode_);
            s.vInRight = s.bridgeToHammer.read(s.dRight, interpMode_);
        }

        const double dvInject = externalForce / (2.0 * static_cast<double>(unisonCount_) * Z0_);

        double vBridgeIncomingSum = 0.0;
        for (size_t i = 0; i < nStrings; ++i)
        {
            auto& s = strings_[i];
            const double vOutLeft  = s.vInRight + dvInject;
            const double vOutRight = s.vInLeft + dvInject;

            s.hammerToLeft.push(vOutLeft);
            const double vAtAgraffe = s.hammerToLeft.read(s.dLeft, interpMode_);
            s.leftToHammer.push(-vAtAgraffe);

            s.hammerToBridge.push(vOutRight);
            s.vAtBridgeIn = s.hammerToBridge.read(s.dRight, interpMode_);
            vBridgeIncomingSum += s.vAtBridgeIn;
        }

        const double vBridge = (2.0 * Z0_ * vBridgeIncomingSum)
                               / (Zb_ + 2.0 * static_cast<double>(unisonCount_) * Z0_)
                               + sympatheticVel;

        double energy = 0.0;
        for (size_t i = 0; i < nStrings; ++i)
        {
            auto& s = strings_[i];
            const double vReflRaw = vBridge - s.vAtBridgeIn;

            const double lpCoeff  = s.openLpCoeff + damperEnv_ * (s.dampedLpCoeff - s.openLpCoeff);
            const double loopGain = s.openLoopGain + damperEnv_ * (s.dampedLoopGain - s.openLoopGain);

            s.lpState = physix_rt::flushDenormal((1.0 - lpCoeff) * vReflRaw + lpCoeff * s.lpState);
            const double vLossy = loopGain * s.lpState;
            const double vDisp  = s.dispersion.process(vLossy);

            s.bridgeToHammer.push(vDisp);
            energy += vDisp * vDisp;
        }

        const double rawForce = (Zb_ * vBridge) * 0.032;
        const double hp = physix_rt::flushDenormal(rawForce - dcX_ + dcPole_ * dcY_);
        dcX_ = rawForce;
        dcY_ = hp;

        bridgeLp1_ = physix_rt::flushDenormal(bridgeLp1_ + bridgeLpAlpha_ * (hp - bridgeLp1_));
        lastBridgeForce_ = bridgeLp1_;
        energyEstimate_  = physix_rt::flushDenormal(energyPole_ * energyEstimate_ + (1.0 - energyPole_) * energy);
        return lastBridgeForce_;
    }

    double getEnergyEstimate() const noexcept { return energyEstimate_; }
    double getLastOutput() const noexcept { return lastBridgeForce_; }

private:
    void updateFeltFilter()
    {
        // High-clarity metallic steel-wire hammer excitation across all registers
        const double keyNorm  = std::clamp((static_cast<double>(spec_.midiNote) - 21.0) / 87.0, 0.0, 1.0);
        const double regScale = 0.55 + 2.40 * std::pow(keyNorm, 1.1);
        const double fc       = (3200.0 + 13500.0 * std::pow(lastVelocity_, 1.15)) * regScale;
        feltLpAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(fc, 0.46 * fs_) / fs_);
    }

    struct SingleString
    {
        FractionalDelayLine      leftToHammer;
        FractionalDelayLine      hammerToLeft;
        FractionalDelayLine      hammerToBridge;
        FractionalDelayLine      bridgeToHammer;
        DispersionAllpassCascade dispersion;

        double dLeft          = 10.0;
        double dRight         = 40.0;
        double openLoopGain   = 0.995;
        double dampedLoopGain = 0.85;
        double openLpCoeff    = 0.05;
        double dampedLpCoeff  = 0.30;
        double lpState        = 0.0;
        double uStrike        = 0.0;
        double uFree          = 0.0;
        double vInLeft        = 0.0;
        double vInRight       = 0.0;
        double vAtBridgeIn    = 0.0;
    };

    double fs_ = 48000.0;
    double k_  = 1.0 / 48000.0;
    NotePhysicalSpec spec_{};
    WaveguideInterp  interpMode_   = WaveguideInterp::Lagrange4;
    int              unisonCount_  = 3;
    double           lastVelocity_ = 0.75;
    double           Z0_           = 2.0;
    double           Zb_           = 3600.0;
    bool             damperEngaged_   = false;
    double           damperEnv_       = 0.0;
    double           damperAlpha_     = 0.00346;
    double           dcPole_          = 0.997;
    double           uStrikeLeak_     = 0.9995;
    double           energyPole_      = 0.995;
    double           feltLpAlpha_     = 0.35;
    double           feltLpState_     = 0.0;
    double           bridgeLpAlpha_   = 0.45;
    double           bridgeLp1_       = 0.0;
    double           bridgeLp2_       = 0.0;
    double           radShelfAlpha_   = 0.05;
    double           radiationHighGain_ = 2.15;
    double           radShelfLp_      = 0.0;
    double           attackAlpha_     = 0.01;
    double           attackEnv_       = 1.0;
    double           dcX_             = 0.0;
    double           dcY_             = 0.0;
    double           lastBridgeForce_ = 0.0;
    double           energyEstimate_  = 0.0;

    std::array<SingleString, kMaxUnison> strings_{};
};

} // namespace physix
