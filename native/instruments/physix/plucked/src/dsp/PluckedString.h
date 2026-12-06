#pragma once

#include "PluckedParams.h"
#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace physix_plucked
{

// 4th-order Lagrange fractional delay line (click-free under continuous Kirchhoff-Carrier pitch glide)
class PluckedDelayLine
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

    void reset() noexcept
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
        if (i0 < 0)
            i0 = 0;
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

// First-order dispersion allpass filter: H(z) = (a + z^-1) / (1 + a z^-1)
// With a in (-0.45, 0], high frequencies experience shorter phase delay (stiff string sharp partials).
class DispersionAllpass
{
public:
    void reset() noexcept
    {
        x1_ = 0.0;
        y1_ = 0.0;
    }

    double process(double x, double a) noexcept
    {
        const double y = physix_rt::flushDenormal(a * x + x1_ - a * y1_);
        x1_ = x;
        y1_ = y;
        return y;
    }

    static double phaseDelay(double a, double omega) noexcept
    {
        if (omega < 1.0e-6)
            return (1.0 - a) / std::max(0.1, 1.0 + a);
        const double cw = std::cos(omega);
        const double sw = std::sin(omega);
        const double phiNum = std::atan2(-sw, a + cw);
        const double phiDen = std::atan2(-a * sw, 1.0 + a * cw);
        double phi = phiNum - phiDen;
        if (phi > 0.0)
            phi -= kTwoPi;
        return -phi / omega;
    }

private:
    double x1_ = 0.0;
    double y1_ = 0.0;
};

// Bidirectional Dual-Polarization (Vertical + Horizontal) Plucked Digital Waveguide
// with:
//  - 4th-order Lagrange fractional delay lines
//  - Lumped Euler-Bernoulli dispersion allpass cascade (exact phase-delay compensated at f0)
//  - Smooth Kirchhoff-Carrier geometric tension modulation: c(t) = c0 * sqrt(1 + gamma * E(t))
//  - Passive energy-bounded Unilateral Fretboard Collision nonlinearity: F_fret = K_f [-(u + u_fret)]_+^2
//  - Realistic Plectrum / Finger / Quill pluck exciter with scrape transient
//  - Smooth Palm-Mute right-hand bridge damping
class PluckedString
{
public:
    void prepare(double sampleRate, uint32_t seed = 0x13579BDFu)
    {
        fs_          = std::max(8000.0, sampleRate);
        initialSeed_ = seed | 1u;
        rng_         = initialSeed_;

        pmAlpha_         = physix_rt::expSmoothAlpha(0.012, fs_);
        eAlphaAtt_       = physix_rt::expSmoothAlpha(0.0035, fs_);
        eAlphaRel_       = physix_rt::expSmoothAlpha(0.045, fs_);
        fretDecayRel_    = physix_rt::expSmoothAlpha(0.065, fs_);
        excDecayPole_    = physix_rt::expDecayPole(0.00025, fs_);
        fretSpringDecay_ = physix_rt::expDecayPole(0.000337, fs_);
        scrapeHpPole_    = physix_rt::dcPoleFromCutoff(2510.0, fs_);
        fretClickHpPole_ = physix_rt::dcPoleFromCutoff(2945.0, fs_);
        dcPole_          = physix_rt::dcPoleFromCutoff(12.2, fs_);
        energyPole_      = physix_rt::expDecayPole(0.00416, fs_);

        const int maxDelay = static_cast<int>(fs_ / 22.0) + 64;

        vNutToPluck_.prepare(maxDelay);
        vPluckToNut_.prepare(maxDelay);
        vPluckToBridge_.prepare(maxDelay);
        vBridgeToPluck_.prepare(maxDelay);

        hNutToPluck_.prepare(maxDelay);
        hPluckToNut_.prepare(maxDelay);
        hPluckToBridge_.prepare(maxDelay);
        hBridgeToPluck_.prepare(maxDelay);

        reset();
    }

    void reset() noexcept
    {
        clearState();
        rng_ = initialSeed_;
    }

    // Clears string state without re-seeding the scrape noise, so each pluck differs.
    void clearState() noexcept
    {
        vNutToPluck_.reset();
        vPluckToNut_.reset();
        vPluckToBridge_.reset();
        vBridgeToPluck_.reset();

        hNutToPluck_.reset();
        hPluckToNut_.reset();
        hPluckToBridge_.reset();
        hBridgeToPluck_.reset();

        vDisp1_.reset();
        vDisp2_.reset();
        hDisp1_.reset();
        hDisp2_.reset();

        vBridgeLp_         = 0.0;
        vNutLp_            = 0.0;
        hBridgeLp_         = 0.0;
        hNutLp_            = 0.0;
        excLp_             = 0.0;
        scrapeHpX_         = 0.0;
        scrapeHpY_         = 0.0;
        fretClickHpX_      = 0.0;
        fretClickHpY_      = 0.0;
        dcX_               = 0.0;
        dcY_               = 0.0;
        uDisp_             = 0.0;
        fretSpringEnergy_  = 0.0;
        slopeEnergySmooth_ = 0.0;
        lastSpeedRatio_    = 1.0;
        fretImpactSmooth_  = 0.0;
        palmMuteSmooth_    = 0.0;
        bridgeVelOut_      = 0.0;
        energy_            = 0.0;

        cachedFInstV_ = -1.0;
        cachedLpV_    = -1.0;
        cachedLpH_    = -1.0;
        cachedDispA_  = -10.0;
        cachedXp_     = -1.0;
        cachedT60_    = -1.0;

        pluckSamplesLeft_ = 0;
        pluckLenSamples_  = 1;
        scrapeSamplesLeft_ = 0;
        scrapeLenSamples_  = 1;
        noteHeld_          = false;
        sustainHeld_       = false;
    }

    void noteOn(int midiNote, double velocity01, const PluckedParams& params) noexcept
    {
        midiNote_    = midiNote;
        velocity_    = std::clamp(velocity01, 0.04, 1.0);
        baseF0_      = std::clamp(440.0 * std::pow(2.0, (static_cast<double>(midiNote) - 69.0) / 12.0), 24.0, 3800.0);
        noteHeld_    = true;

        // Clear residual vibration on fresh pluck so note attacks are crisp and pitch-accurate
        clearState();
        noteHeld_       = true;
        palmMuteSmooth_ = params.palmMute ? 1.0 : 0.0;

        // Configure instrument-specific string physics
        switch (params.instrument)
        {
            case PluckedInstrument::SteelGuitar:
                z0_             = 0.56;
                instDispScale_  = 0.24;
                instTensionGam_ = 0.36;
                instFretScale_  = 1.00;
                hDetuneCents_   = 0.95;
                vPolarWeight_   = 0.86;
                hPolarWeight_   = 0.50;
                baseT60Sec_     = 3.40;
                break;
            case PluckedInstrument::NylonClassical:
                z0_             = 0.42;
                instDispScale_  = 0.10;
                instTensionGam_ = 0.24;
                instFretScale_  = 0.88;
                hDetuneCents_   = 0.70;
                vPolarWeight_   = 0.80;
                hPolarWeight_   = 0.60;
                baseT60Sec_     = 2.60;
                break;
            case PluckedInstrument::ConcertHarp:
                z0_             = 0.48;
                instDispScale_  = 0.16;
                instTensionGam_ = 0.20;
                instFretScale_  = 0.25; // Harp has no fretboard unless cranked for special effect
                hDetuneCents_   = 1.25;
                vPolarWeight_   = 0.78;
                hPolarWeight_   = 0.62;
                baseT60Sec_     = 5.20;
                break;
            case PluckedInstrument::Harpsichord:
                z0_             = 0.38;
                instDispScale_  = 0.28;
                instTensionGam_ = 0.22;
                instFretScale_  = 0.30;
                hDetuneCents_   = 1.60;
                vPolarWeight_   = 0.90;
                hPolarWeight_   = 0.44;
                baseT60Sec_     = 2.40;
                break;
            case PluckedInstrument::SlapBass:
                z0_             = 1.05;
                instDispScale_  = 0.32;
                instTensionGam_ = 0.62;
                instFretScale_  = 1.55; // Pronounced slap-bass fretboard clank
                hDetuneCents_   = 0.65;
                vPolarWeight_   = 0.94;
                hPolarWeight_   = 0.34;
                baseT60Sec_     = 2.90;
                break;
        }

        // Plectrum / finger / quill release duration (0.45 ms hard pick/quill .. 3.5 ms soft finger)
        const double hardness = std::clamp(params.plectrumHardness, 0.0, 1.0);
        double relMs = 3.4 - 2.85 * std::pow(hardness, 0.85);
        if (params.instrument == PluckedInstrument::Harpsichord)
            relMs *= 0.65;
        else if (params.instrument == PluckedInstrument::NylonClassical)
            relMs *= 1.18;
        else if (params.instrument == PluckedInstrument::SlapBass)
            relMs *= 0.80;

        pluckLenSamples_  = std::max(8, static_cast<int>(std::round(relMs * 0.001 * fs_)));
        pluckSamplesLeft_ = pluckLenSamples_;

        const double scrapeMs = 1.1 + 1.4 * hardness;
        scrapeLenSamples_     = std::max(8, static_cast<int>(std::round(scrapeMs * 0.001 * fs_)));
        scrapeSamplesLeft_    = scrapeLenSamples_;

        // Precompute per-note invariants (hoisted out of sample loop)
        hDetuneRatio_ = std::pow(2.0, hDetuneCents_ / 1200.0);
        pitchDecay_   = std::clamp(std::pow(220.0 / std::max(45.0, baseF0_), 0.42), 0.32, 2.2);
        const double leakHz = std::clamp(0.30 * baseF0_, 6.0, 22.0);
        uLeak_        = std::exp(-kTwoPi * leakHz / fs_);
        fRefNorm_     = std::sqrt(baseF0_ * 110.0);

        const double excFc = std::clamp(
            baseF0_ * (2.2 + 16.0 * std::pow(hardness, 1.35) * (0.45 + 0.55 * velocity_)),
            260.0, std::min(13500.0, 0.42 * fs_));
        excAlpha_ = 1.0 - std::exp(-kTwoPi * excFc / fs_);

        // Velocity-scaled pluck amplitude normalized for pulse duration (SR-invariant: 1.875ms ref = 90 samples @ 48k)
        const double refSamples = 0.001875 * fs_;
        const double minSamples = std::max(4.0, 0.00025 * fs_);
        const double durNorm    = std::sqrt(refSamples / std::max(minSamples, static_cast<double>(pluckLenSamples_)));
        const double bassBoost  = (params.instrument == PluckedInstrument::SlapBass) ? 1.25 : 1.0;
        pluckAmp_ = 0.52 * bassBoost * std::pow(velocity_, 1.25) * durNorm;

        // Pre-charge slope energy slightly on hard plucks only once the wave launches
        slopeEnergySmooth_ = 0.0;
        lastSpeedRatio_    = 1.0;
        fretImpactSmooth_  = 0.0;
    }

    void noteOff() noexcept
    {
        noteHeld_ = false;
    }

    void setSustain(bool down) noexcept
    {
        sustainHeld_ = down;
    }

    double step(const PluckedParams& params, double sympatheticBridgeIn) noexcept
    {
        // Smooth palm mute engagement (~12 ms ramp, precomputed)
        const double pmTarget = params.palmMute ? 1.0 : 0.0;
        palmMuteSmooth_ = physix_rt::flushDenormal(palmMuteSmooth_ + pmAlpha_ * (pmTarget - palmMuteSmooth_));

        // 1. Kirchhoff-Carrier Nonlinear Tension Modulation:
        //    c(t) = c0 * sqrt(1 + gamma * E(t))
        const double tensionKnob = std::clamp(params.tensionMod, 0.0, 1.0);
        const double gamma       = instTensionGam_ * tensionKnob * 1.45;
        const double stretchTerm = std::clamp(gamma * slopeEnergySmooth_, 0.0, 0.28);
        const double speedRatio  = std::sqrt(1.0 + stretchTerm);
        lastSpeedRatio_          = speedRatio;

        const double fInstV = std::clamp(baseF0_ * speedRatio, 24.0, 0.36 * fs_);
        const double fInstH = std::clamp(fInstV * hDetuneRatio_, 24.0, 0.36 * fs_);

        // 2. Frequency-dependent loss & Euler-Bernoulli dispersion coefficients
        const double bright = std::clamp(params.stringBright, 0.08, 1.0);
        double lpBase = 0.04 + 0.34 * (1.0 - bright);
        if (params.instrument == PluckedInstrument::NylonClassical)
            lpBase += 0.14;
        else if (params.instrument == PluckedInstrument::Harpsichord)
            lpBase *= 0.58;
        else if (params.instrument == PluckedInstrument::ConcertHarp)
            lpBase += 0.05;

        // Palm mute heavily increases bridge lowpass damping
        const double lpV = std::clamp(lpBase + 0.34 * palmMuteSmooth_, 0.02, 0.72);
        const double lpH = std::clamp(lpBase * 0.72 + 0.30 * palmMuteSmooth_, 0.02, 0.68);
        constexpr double lpNut = 0.07;

        // Euler-Bernoulli allpass dispersion coefficient a in [-0.42, 0]
        const double pitchFactor = std::clamp((baseF0_ - 65.0) / 900.0, 0.0, 1.0);
        const double stiffKnob   = std::clamp(params.stiffness, 0.0, 1.0);
        const double dispA       = -std::clamp(instDispScale_ * stiffKnob * (0.45 + 0.85 * pitchFactor), 0.0, 0.40);

        // Compute loop gain from target T60 decay
        const double decayKnob = std::clamp(params.decayScale, 0.12, 1.0);
        double targetT60 = baseT60Sec_ * (0.25 + 1.15 * decayKnob) * pitchDecay_;

        // Palm mute drastically shortens T60 (hand heel absorbs energy at bridge!)
        if (palmMuteSmooth_ > 1.0e-4)
        {
            const double mutedT60 = 0.28 + 0.16 * decayKnob;
            targetT60 = targetT60 * (1.0 - palmMuteSmooth_) + mutedT60 * palmMuteSmooth_;
        }

        // Release damping when key is released (and sustain pedal is up)
        if (!noteHeld_ && !sustainHeld_)
        {
            switch (params.instrument)
            {
                case PluckedInstrument::Harpsichord:    targetT60 = std::min(targetT60, 0.075); break;
                case PluckedInstrument::SlapBass:       targetT60 = std::min(targetT60, 0.18);  break;
                case PluckedInstrument::SteelGuitar:    targetT60 = std::min(targetT60, 0.38);  break;
                case PluckedInstrument::NylonClassical: targetT60 = std::min(targetT60, 0.42);  break;
                case PluckedInstrument::ConcertHarp:    targetT60 *= 0.85;                      break;
            }
        }

        // Pluck position x_p (fraction from bridge)
        double xp = std::clamp(params.pluckPosition, 0.06, 0.48);
        if (params.instrument == PluckedInstrument::Harpsichord)
            xp = std::clamp(xp * 0.78, 0.06, 0.40);

        // Cache-gated phase-delay (sin/cos/atan2) & loop-gain (pow) computation:
        // Recomputes only when frequency, damping, dispersion, or pluck position changes!
        const bool delayDirty =
            std::abs(fInstV - cachedFInstV_) > 1.0e-4
            || std::abs(lpV - cachedLpV_) > 1.0e-5
            || std::abs(lpH - cachedLpH_) > 1.0e-5
            || std::abs(dispA - cachedDispA_) > 1.0e-5
            || std::abs(xp - cachedXp_) > 1.0e-5;
        const bool gainDirty = delayDirty || std::abs(targetT60 - cachedT60_) > 1.0e-4;

        if (delayDirty)
        {
            cachedFInstV_ = fInstV;
            cachedLpV_    = lpV;
            cachedLpH_    = lpH;
            cachedDispA_  = dispA;
            cachedXp_     = xp;

            const double omegaV  = kTwoPi * fInstV / fs_;
            const double omegaH  = kTwoPi * fInstH / fs_;
            const double tauLpV  = onePolePhaseDelay(lpV, omegaV);
            const double tauLpH  = onePolePhaseDelay(lpH, omegaH);
            const double tauNutV = onePolePhaseDelay(lpNut, omegaV);
            const double tauNutH = onePolePhaseDelay(lpNut, omegaH);
            const double tauApV  = 2.0 * DispersionAllpass::phaseDelay(dispA, omegaV);
            const double tauApH  = 2.0 * DispersionAllpass::phaseDelay(dispA, omegaH);

            const double totalDelayV = std::max(10.0, (fs_ / fInstV) - 2.0 - tauLpV - tauNutV - tauApV);
            cachedDBridgeV_ = std::max(2.2, 0.5 * totalDelayV * xp);
            cachedDNutV_    = std::max(2.2, 0.5 * totalDelayV - cachedDBridgeV_);

            const double totalDelayH = std::max(10.0, (fs_ / fInstH) - 2.0 - tauLpH - tauNutH - tauApH);
            cachedDBridgeH_ = std::max(2.2, 0.5 * totalDelayH * xp);
            cachedDNutH_    = std::max(2.2, 0.5 * totalDelayH - cachedDBridgeH_);
        }

        if (gainDirty)
        {
            cachedT60_    = targetT60;
            cachedGLoopV_ = std::clamp(std::pow(10.0, -3.0 / std::max(0.05, fInstV * targetT60 * 0.84)), 0.72, 0.9994);
            cachedGLoopH_ = std::clamp(std::pow(10.0, -3.0 / std::max(0.05, fInstH * targetT60 * 1.28)), 0.76, 0.9996);
        }

        const double dBridgeV = cachedDBridgeV_;
        const double dNutV    = cachedDNutV_;
        const double dBridgeH = cachedDBridgeH_;
        const double dNutH    = cachedDNutH_;
        const double gLoopV   = cachedGLoopV_;
        const double gLoopH   = cachedGLoopH_;

        // 3. Read incoming waves at pluck/fret interaction point
        const double vFromNut    = vNutToPluck_.read(dNutV);
        const double vFromBridge = vBridgeToPluck_.read(dBridgeV);
        const double hFromNut    = hNutToPluck_.read(dNutH);
        const double hFromBridge = hBridgeToPluck_.read(dBridgeH);

        const double vInSum = vFromNut + vFromBridge;

        // 4. Plectrum / Finger / Quill Exciter
        double dvPluckV = 0.0;
        double dvPluckH = 0.0;
        double scrapeTransient = 0.0;

        if (pluckSamplesLeft_ > 0)
        {
            const int idx    = pluckLenSamples_ - pluckSamplesLeft_;
            const double ph  = (static_cast<double>(idx) + 0.5) / static_cast<double>(pluckLenSamples_);
            // Smooth raised-cosine pluck release impulse (velocity jump on string release)
            const double rawPulse = 0.5 * (1.0 - std::cos(kTwoPi * ph));
            excLp_ = physix_rt::flushDenormal(excLp_ + excAlpha_ * (rawPulse - excLp_));

            const double shaped = excLp_ * pluckAmp_;
            dvPluckV = shaped * vPolarWeight_;
            dvPluckH = shaped * hPolarWeight_;
            --pluckSamplesLeft_;
        }
        else
        {
            excLp_ = physix_rt::flushDenormal(excLp_ * excDecayPole_);
        }

        if (scrapeSamplesLeft_ > 0)
        {
            const int idx   = scrapeLenSamples_ - scrapeSamplesLeft_;
            const double ph = static_cast<double>(idx) / static_cast<double>(scrapeLenSamples_);
            const double env = std::sin(kPi * ph);
            const double noise = nextWhiteNoise();
            // High-pass noise for tactile pick / quill scrape (SR-invariant pole)
            const double hp = physix_rt::flushDenormal(noise - scrapeHpX_ + scrapeHpPole_ * scrapeHpY_);
            scrapeHpX_ = noise;
            scrapeHpY_ = hp;
            const double hardness = std::clamp(params.plectrumHardness, 0.0, 1.0);
            double scrapeGain = (0.012 + 0.055 * hardness * hardness) * velocity_;
            if (params.instrument == PluckedInstrument::Harpsichord)
                scrapeGain *= 1.45;
            else if (params.instrument == PluckedInstrument::SlapBass)
                scrapeGain *= 1.35;
            scrapeTransient = hp * env * scrapeGain;
            dvPluckV += scrapeTransient * 0.35;
            --scrapeSamplesLeft_;
        }

        // 5. Passive Energy-Bounded Unilateral Fretboard Collision Nonlinearity
        //    F_fret = K_f * [-(u + u_fret)]_+^2 when u < -u_fret
        double dvFret = 0.0;
        double fretClick = 0.0;
        const double effectiveBuzz = std::clamp(params.fretBuzz, 0.0, 1.0)
                                   * instFretScale_
                                   * (1.0 - 0.72 * palmMuteSmooth_);

        // Track vertical string displacement u via leaky velocity integration (hoisted uLeak_ & fRefNorm_)
        const double uNorm = uDisp_ * (kTwoPi * fRefNorm_);

        if (effectiveBuzz > 0.005)
        {
            // Fret clearance threshold u_fret decreases as fretBuzz increases
            const double buzzClamped = std::clamp(effectiveBuzz, 0.0, 1.5);
            const double uFret = 0.032 + 0.34 * std::pow(std::max(0.0, 1.0 - 0.65 * buzzClamped), 1.6);
            const double pen   = -(uNorm + uFret);

            if (pen > 0.0)
            {
                const double kFret    = 14.0 + 95.0 * buzzClamped;
                const double fRaw     = kFret * pen * pen;
                const double dvWanted = fRaw / (2.0 * z0_);

                if (vInSum < 0.0)
                {
                    const double dvMax = -0.92 * vInSum;
                    dvFret = std::min(dvWanted, dvMax);
                    const double eAbsorbed = -2.0 * dvFret * (vInSum + dvFret);
                    fretSpringEnergy_ += 0.55 * std::max(0.0, eAbsorbed);
                }
                else if (fretSpringEnergy_ > 1.0e-12)
                {
                    const double disc  = vInSum * vInSum + 2.0 * fretSpringEnergy_;
                    const double dvMax = 0.5 * (-vInSum + std::sqrt(std::max(0.0, disc)));
                    dvFret = std::min(dvWanted, dvMax);
                    const double eUsed = 2.0 * dvFret * (vInSum + dvFret);
                    fretSpringEnergy_  = std::max(0.0, fretSpringEnergy_ - eUsed);
                }

                // Metallic fret contact click radiation (SR-invariant HP)
                const double hpF = physix_rt::flushDenormal(dvFret - fretClickHpX_ + fretClickHpPole_ * fretClickHpY_);
                fretClickHpX_ = dvFret;
                fretClickHpY_ = hpF;
                fretClick     = hpF * 0.42;
            }
            else
            {
                fretSpringEnergy_ = physix_rt::flushDenormal(fretSpringEnergy_ * fretSpringDecay_);
            }
        }
        else
        {
            fretSpringEnergy_ = 0.0;
        }

        // Update fret impact telemetry meter (fast attack, smooth visual decay)
        const double fretLevelInst = std::clamp(std::abs(dvFret) * 4.5, 0.0, 1.0);
        const double fretDecay     = (fretLevelInst > fretImpactSmooth_) ? 0.35 : fretDecayRel_;
        fretImpactSmooth_ = physix_rt::flushDenormal(fretImpactSmooth_ + fretDecay * (fretLevelInst - fretImpactSmooth_));

        // Total vertical junction velocity and leaky displacement update
        const double vJunction = vInSum + dvPluckV + dvFret;
        uDisp_ = physix_rt::flushDenormal(uLeak_ * uDisp_ + (vJunction / fs_));

        // 6. Scatter waves through Vertical polarization waveguide
        vPluckToNut_.push(vFromBridge + dvPluckV + dvFret);
        const double vAtNut = vPluckToNut_.read(dNutV);
        vNutLp_ = physix_rt::flushDenormal((1.0 - lpNut) * vAtNut + lpNut * vNutLp_);
        vNutToPluck_.push(-0.9985 * vNutLp_);

        vPluckToBridge_.push(vFromNut + dvPluckV + dvFret);
        const double vAtBridgeRaw = vPluckToBridge_.read(dBridgeV);
        vBridgeLp_ = physix_rt::flushDenormal((1.0 - lpV) * vAtBridgeRaw + lpV * vBridgeLp_);
        const double vDispersed = vDisp2_.process(vDisp1_.process(vBridgeLp_, dispA), dispA);

        // 7. Scatter waves through Horizontal polarization waveguide
        hPluckToNut_.push(hFromBridge + dvPluckH);
        const double hAtNut = hPluckToNut_.read(dNutH);
        hNutLp_ = physix_rt::flushDenormal((1.0 - lpNut) * hAtNut + lpNut * hNutLp_);
        hNutToPluck_.push(-0.9988 * hNutLp_);

        hPluckToBridge_.push(hFromNut + dvPluckH);
        const double hAtBridgeRaw = hPluckToBridge_.read(dBridgeH);
        hBridgeLp_ = physix_rt::flushDenormal((1.0 - lpH) * hAtBridgeRaw + lpH * hBridgeLp_);
        const double hDispersed = hDisp2_.process(hDisp1_.process(hBridgeLp_, dispA * 0.85), dispA * 0.85);

        // Subtle passive bridge cross-polarization coupling + sympathetic bridge feed
        constexpr double kPolCouple = 0.008;
        const double vRefl = -gLoopV * ((1.0 - kPolCouple) * vDispersed + kPolCouple * hDispersed)
                             + sympatheticBridgeIn;
        const double hRefl = -gLoopH * ((1.0 - kPolCouple) * hDispersed + kPolCouple * vDispersed)
                             + 0.45 * sympatheticBridgeIn;

        vBridgeToPluck_.push(vRefl);
        hBridgeToPluck_.push(hRefl);

        // 8. Update Kirchhoff-Carrier instantaneous slope energy E(t)
        const double vSlopeDiff = vFromNut - vFromBridge;
        const double hSlopeDiff = hFromNut - hFromBridge;
        const double instSlopeE = 0.5 * (vSlopeDiff * vSlopeDiff + hSlopeDiff * hSlopeDiff)
                                + 0.5 * (vFromNut * vFromNut + vFromBridge * vFromBridge);
        const double eAlpha = (instSlopeE > slopeEnergySmooth_) ? eAlphaAtt_ : eAlphaRel_;
        slopeEnergySmooth_ = physix_rt::flushDenormal(slopeEnergySmooth_ + eAlpha * (instSlopeE - slopeEnergySmooth_));

        // 9. Bridge force output (Vertical couples strongly to top plate, Horizontal softly)
        const double rawBridge = (vAtBridgeRaw * 0.78 + hAtBridgeRaw * 0.34) * (0.65 + 0.45 * z0_)
                               + scrapeTransient * 0.28 + fretClick * 0.55;

        // Gentle DC blocker (SR-invariant ~12.2 Hz)
        const double hp = physix_rt::flushDenormal(rawBridge - dcX_ + dcPole_ * dcY_);
        dcX_ = rawBridge;
        dcY_ = hp;

        bridgeVelOut_ = hp;
        energy_       = physix_rt::flushDenormal(energyPole_ * energy_ + (1.0 - energyPole_) * (hp * hp));
        return hp;
    }

    double getEnergy() const noexcept            { return energy_; }
    double getBridgeVelocity() const noexcept    { return bridgeVelOut_; }
    double getTensionGlideCents() const noexcept { return 1200.0 * std::log2(std::max(1.0e-6, lastSpeedRatio_)); }
    double getFretImpactLevel() const noexcept   { return fretImpactSmooth_; }
    bool   isHeld() const noexcept               { return noteHeld_; }

private:
    static double onePolePhaseDelay(double a, double omega) noexcept
    {
        if (omega < 1.0e-6)
            return a / std::max(0.05, 1.0 - a);
        return std::atan2(a * std::sin(omega), 1.0 - a * std::cos(omega)) / omega;
    }

    double nextWhiteNoise() noexcept
    {
        rng_ = rng_ * 1664525u + 1013904223u;
        return (static_cast<double>(rng_ & 0xFFFFu) / 32768.0) - 1.0;
    }

    double   fs_          = 48000.0;
    uint32_t initialSeed_ = 0x13579BDFu;
    uint32_t rng_         = 0x13579BDFu;
    int      midiNote_    = 64;
    double   baseF0_      = 329.63;
    double   velocity_    = 0.75;
    bool     noteHeld_    = false;
    bool     sustainHeld_ = false;

    // Precomputed SR-invariant poles/alphas
    double pmAlpha_         = 0.0017;
    double eAlphaAtt_       = 0.0059;
    double eAlphaRel_       = 0.00046;
    double fretDecayRel_    = 0.00032;
    double excDecayPole_    = 0.92;
    double fretSpringDecay_ = 0.94;
    double scrapeHpPole_    = 0.72;
    double fretClickHpPole_ = 0.68;
    double dcPole_          = 0.9984;
    double energyPole_      = 0.995;

    // Per-note hoisted invariants
    double hDetuneRatio_ = 1.00055;
    double pitchDecay_   = 1.0;
    double uLeak_        = 0.999;
    double fRefNorm_     = 190.0;
    double excAlpha_     = 0.4;
    double pluckAmp_     = 0.4;

    // Cached phase-delay & loop-gain variables
    double cachedFInstV_   = -1.0;
    double cachedLpV_      = -1.0;
    double cachedLpH_      = -1.0;
    double cachedDispA_    = -10.0;
    double cachedXp_       = -1.0;
    double cachedT60_      = -1.0;
    double cachedDBridgeV_ = 10.0;
    double cachedDNutV_    = 40.0;
    double cachedDBridgeH_ = 10.0;
    double cachedDNutH_    = 40.0;
    double cachedGLoopV_   = 0.995;
    double cachedGLoopH_   = 0.996;

    // Instrument-specific string properties
    double z0_             = 0.56;
    double instDispScale_  = 0.24;
    double instTensionGam_ = 0.36;
    double instFretScale_  = 1.00;
    double hDetuneCents_   = 0.95;
    double vPolarWeight_   = 0.86;
    double hPolarWeight_   = 0.50;
    double baseT60Sec_     = 3.40;

    // Dual-polarization bidirectional delay lines
    PluckedDelayLine vNutToPluck_, vPluckToNut_, vPluckToBridge_, vBridgeToPluck_;
    PluckedDelayLine hNutToPluck_, hPluckToNut_, hPluckToBridge_, hBridgeToPluck_;

    // Lumped Euler-Bernoulli dispersion allpass cascades
    DispersionAllpass vDisp1_, vDisp2_;
    DispersionAllpass hDisp1_, hDisp2_;

    // Filter & physical state variables
    double vBridgeLp_         = 0.0;
    double vNutLp_            = 0.0;
    double hBridgeLp_         = 0.0;
    double hNutLp_            = 0.0;
    double excLp_             = 0.0;
    double scrapeHpX_         = 0.0;
    double scrapeHpY_         = 0.0;
    double fretClickHpX_      = 0.0;
    double fretClickHpY_      = 0.0;
    double dcX_               = 0.0;
    double dcY_               = 0.0;
    double uDisp_             = 0.0;
    double fretSpringEnergy_  = 0.0;
    double slopeEnergySmooth_ = 0.0;
    double lastSpeedRatio_    = 1.0;
    double fretImpactSmooth_  = 0.0;
    double palmMuteSmooth_    = 0.0;
    double bridgeVelOut_      = 0.0;
    double energy_            = 0.0;

    int pluckSamplesLeft_  = 0;
    int pluckLenSamples_   = 1;
    int scrapeSamplesLeft_ = 0;
    int scrapeLenSamples_  = 1;
};

} // namespace physix_plucked
