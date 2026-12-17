#pragma once

#include "ElastoPlasticBow.h"
#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace physix_strings
{

constexpr double kBowTorsionProjection = 0.45;

inline double bowContactVelocity(double transverse, double torsional) noexcept
{
    return transverse + kBowTorsionProjection * torsional;
}

// 4th-order Lagrange fractional delay line (click-free under continuous vibrato & glissando)
class BowedDelayLine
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

// Individual orchestral player micro-variations (for always-on multi-player ensemble!)
struct PlayerProfile
{
    double detuneCents    = 0.0;   // Static micro-tuning offset (-8 .. +8 cents)
    double vibRateScale   = 1.0;   // Independent vibrato rate multiplier (0.88 .. 1.14)
    double vibStartPhase  = 0.0;   // Asynchronous vibrato starting phase
    double bowPosOffset   = 0.0;   // Individual bow-bridge distance offset
    double attackDelaySec = 0.0;   // Subtle human bow-onset stagger (0 .. 45 ms)
    double driftRateHz    = 0.25;  // Slow human intonation & bow pressure drift
    double pan            = 0.5;   // Stereo stage seating [0=Left .. 1=Right]
    uint32_t rngSeed      = 12345u;
};

// Research-Grade Dual-Polarization (Transversal + Torsional) Orchestral Bowed String
// Features:
//  - Separate transversal & torsional (5.2x speed) bidirectional fractional delay loops
//  - Dynamic Elasto-Plastic Rosin Friction + subtle band-limited horsehair breath noise
//  - Per-player micro-detune, slow human drift, asynchronous vibrato, and staggered bow onset
//  - Silky warm bridge lowpass removing harsh single-string buzz
class BowedWaveguideString
{
public:
    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        vibEnvAlpha_  = physix_rt::expSmoothAlpha(0.38, fs_);
        dcPole_       = physix_rt::dcPoleFromCutoff(30.6, fs_);
        rosinLpAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(1150.0, 0.43 * fs_) / fs_);
        energyPole_   = physix_rt::expDecayPole(0.00346, fs_);
        cachedAttackKey_  = -1.0;
        cachedReleaseSec_ = -1.0;
        cachedBright_     = -1.0;
        const int maxDelay = static_cast<int>(fs_ / 26.0) + 64;
        trNutToBow_.prepare(maxDelay);
        trBowToNut_.prepare(maxDelay);
        trBowToBridge_.prepare(maxDelay);
        trBridgeToBow_.prepare(maxDelay);

        torNutToBow_.prepare(maxDelay);
        torBowToNut_.prepare(maxDelay);
        torBowToBridge_.prepare(maxDelay);
        torBridgeToBow_.prepare(maxDelay);

        bow_.prepare(fs_);
        reset();
    }

    void reset()
    {
        trNutToBow_.reset();
        trBowToNut_.reset();
        trBowToBridge_.reset();
        trBridgeToBow_.reset();
        torNutToBow_.reset();
        torBowToNut_.reset();
        torBowToBridge_.reset();
        torBridgeToBow_.reset();
        bow_.reset();

        trBridgeLp_    = 0.0;
        trNutLp_       = 0.0;
        torBridgeLp_   = 0.0;
        silkLp_        = 0.0;
        rosinNoiseLp_  = 0.0;
        dcX_           = 0.0;
        dcY_           = 0.0;
        bowEnv_        = 0.0;
        vibPhase_      = 0.0;
        driftPhase_    = 0.0;
        vibEnv_        = 0.0;
        onsetWait_     = 0;
        pluckSamples_  = 0;
        energy_        = 0.0;
        rng_           = profile_.rngSeed | 1u;
    }

    void setPlayerProfile(const PlayerProfile& profile) noexcept
    {
        profile_ = profile;
        rng_     = profile.rngSeed | 1u;
    }

    void noteOn(int midiNote, double velocity01, const BowedParams& params)
    {
        midiNote_   = midiNote;
        velocity_   = std::clamp(velocity01, 0.05, 1.0);
        baseF0_     = 440.0 * std::pow(2.0, (static_cast<double>(midiNote) - 69.0) / 12.0);
        noteHeld_   = true;
        vibEnv_     = 0.0;
        vibPhase_   = profile_.vibStartPhase;
        driftPhase_ = profile_.vibStartPhase * 0.73;

        // Effective instrument register (for FullOrchestra, auto-select impedance by pitch!)
        StringInstrument effInst = params.instrument;
        if (effInst == StringInstrument::FullOrchestra)
        {
            if (midiNote < 38)      effInst = StringInstrument::Contrabass;
            else if (midiNote < 55) effInst = StringInstrument::Cello;
            else if (midiNote < 67) effInst = StringInstrument::Viola;
            else                    effInst = StringInstrument::Violin;
        }

        switch (effInst)
        {
            case StringInstrument::Violin:     zTr_ = 0.34; zTor_ = 0.90; break;
            case StringInstrument::Viola:      zTr_ = 0.46; zTor_ = 1.18; break;
            case StringInstrument::Cello:      zTr_ = 0.72; zTor_ = 1.85; break;
            case StringInstrument::Contrabass: zTr_ = 1.32; zTor_ = 3.10; break;
            default:                           zTr_ = 0.72; zTor_ = 1.85; break;
        }

        const double spread = std::clamp(params.ensembleSpread, 0.1, 1.0);
        onsetWait_ = static_cast<int>(profile_.attackDelaySec * spread * fs_);

        if (params.playMode == PlayMode::Pizzicato)
        {
            reset();
            onsetWait_    = static_cast<int>(profile_.attackDelaySec * 0.45 * spread * fs_);
            pluckSamples_ = std::max(8, static_cast<int>(0.0028 * fs_));
            pluckLen_     = pluckSamples_;
            bowEnv_       = 0.0;
        }
        else
        {
            bow_.reset();
        }
    }

    void noteOff() noexcept
    {
        noteHeld_ = false;
    }

    double step(const BowedParams& params) noexcept
    {
        const double spread = std::clamp(params.ensembleSpread, 0.1, 1.0);

        // Human bow onset stagger
        if (onsetWait_ > 0)
        {
            --onsetWait_;
            if (energy_ < 1.0e-10)
                return 0.0;
        }

        // 1. Expressive bow envelope (S-curve feel via smoothed target; cached exp alphas)
        const bool bowActive   = noteHeld_ && (onsetWait_ == 0) && (params.playMode == PlayMode::Arco);
        const double targetEnv = bowActive ? 1.0 : 0.0;
        double envAlpha = 0.0;
        if (targetEnv > bowEnv_)
        {
            const double attSec = std::max(0.02, params.attackSec * (0.85 + 0.30 * spread));
            if (std::abs(attSec - cachedAttackKey_) > 1.0e-6)
            {
                cachedAttackKey_ = attSec;
                attackAlpha_     = physix_rt::expSmoothAlpha(attSec, fs_);
            }
            envAlpha = attackAlpha_;
        }
        else
        {
            const double relSec = std::max(0.04, params.releaseSec);
            if (std::abs(relSec - cachedReleaseSec_) > 1.0e-6)
            {
                cachedReleaseSec_ = relSec;
                releaseAlpha_     = physix_rt::expSmoothAlpha(relSec, fs_);
            }
            envAlpha = releaseAlpha_;
        }
        bowEnv_ = physix_rt::flushDenormal(bowEnv_ + envAlpha * (targetEnv - bowEnv_));

        // 2. Asynchronous human vibrato + slow intonation/bow drift
        const double vibTarget = noteHeld_ ? 1.0 : 0.0;
        vibEnv_ = physix_rt::flushDenormal(vibEnv_ + vibEnvAlpha_ * (vibTarget - vibEnv_));
        vibPhase_   += kTwoPi * (params.vibratoRate * profile_.vibRateScale) / fs_;
        if (vibPhase_ > kTwoPi) vibPhase_ -= kTwoPi;
        driftPhase_ += kTwoPi * profile_.driftRateHz / fs_;
        if (driftPhase_ > kTwoPi) driftPhase_ -= kTwoPi;

        const double slowDriftCents = std::sin(driftPhase_) * 3.5 * spread;
        const double totalCents     = profile_.detuneCents * spread + slowDriftCents;
        const double vibSemi        = (params.vibratoDepth > 1.0e-6 && vibEnv_ > 1.0e-6)
                                          ? (std::sin(vibPhase_) * params.vibratoDepth * vibEnv_)
                                          : 0.0;
        const double f0 = std::clamp(baseF0_ * std::exp2((vibSemi + totalCents * 0.01) * (1.0 / 12.0)), 26.0, 3600.0);

        // 3. String loop damping & phase-delay compensation
        const double bright   = std::clamp(params.stringBright, 0.08, 1.0);
        const double lpA      = 0.06 + 0.28 * (1.0 - bright);
        const double lpDelay  = lpA / (1.0 - lpA);
        const double loopGain = noteHeld_ ? 0.9968 : 0.988;

        const double beta      = std::clamp(params.bowPosition + profile_.bowPosOffset * spread, 0.055, 0.34);
        const double totalTr   = std::max(10.0, fs_ / f0 - lpDelay - 2.0);
        const double dTrBridge = std::max(2.2, 0.5 * totalTr * beta);
        const double dTrNut    = std::max(2.2, 0.5 * totalTr - dTrBridge);

        const double totalTor   = std::max(9.0, totalTr / 5.2);
        const double dTorBridge = std::max(2.2, 0.5 * totalTor * beta);
        const double dTorNut    = std::max(2.2, 0.5 * totalTor - dTorBridge);

        // 4. Read incoming waves at bow point
        const double vTrFromNut     = trNutToBow_.read(dTrNut);
        const double vTrFromBridge  = trBridgeToBow_.read(dTrBridge);
        const double vTorFromNut    = torNutToBow_.read(dTorNut);
        const double vTorFromBridge = torBridgeToBow_.read(dTorBridge);

        const double vIncoming = bowContactVelocity(vTrFromNut + vTrFromBridge, vTorFromNut + vTorFromBridge);

        // Subtle horsehair/rosin breath noise (gives authentic organic bow air!)
        rng_ = rng_ * 1664525u + 1013904223u;
        const double white = (static_cast<double>(rng_ & 0xFFFFu) / 32768.0) - 1.0;
        rosinNoiseLp_ = physix_rt::flushDenormal(rosinNoiseLp_ + rosinLpAlpha_ * (white - rosinNoiseLp_));
        const double rosinBreath = rosinNoiseLp_ * 0.018 * bowEnv_ * (0.4 + 0.6 * params.bowVelocity);

        // 5. Excitation force (Elasto-Plastic Bow or Staggered Pizzicato)
        const double trResponse = 1.0 / (2.0 * zTr_);
        const double torResponse = kBowTorsionProjection / (2.0 * zTor_);
        double force = 0.0;
        if (params.playMode == PlayMode::Arco)
        {
            const double bowBreathMod = 1.0 + 0.06 * std::cos(driftPhase_ * 1.3);
            const double vBow = (params.bowVelocity * (0.35 + 0.85 * velocity_) * bowEnv_ * bowBreathMod) + rosinBreath;
            const double fBow = params.bowForce * (0.42 + 0.72 * velocity_) * (0.20 + 0.80 * bowEnv_) * zTr_ * 2.3;
            const double yEff = bowContactVelocity(trResponse, torResponse);
            force = bow_.solve(vIncoming, vBow, fBow, yEff, params.rosinGrip);
        }
        else if (onsetWait_ == 0 && pluckSamples_ > 0)
        {
            const double t = static_cast<double>(pluckLen_ - pluckSamples_) / static_cast<double>(pluckLen_);
            force = 1.55 * velocity_ * zTr_ * 0.5 * (1.0 - std::cos(kTwoPi * t));
            --pluckSamples_;
        }

        // 6. Scatter waves into transversal + torsional waveguides
        const double dvTr  = force * trResponse;
        const double dvTor = force * torResponse;

        trBowToNut_.push(vTrFromBridge + dvTr);
        const double vTrAtNut = trBowToNut_.read(dTrNut);
        trNutLp_ = physix_rt::flushDenormal(0.86 * vTrAtNut + 0.14 * trNutLp_);
        trNutToBow_.push(-0.996 * trNutLp_);

        trBowToBridge_.push(vTrFromNut + dvTr);
        const double vTrAtBridge = trBowToBridge_.read(dTrBridge);
        trBridgeLp_ = physix_rt::flushDenormal((1.0 - lpA) * vTrAtBridge + lpA * trBridgeLp_);
        trBridgeToBow_.push(-loopGain * trBridgeLp_);

        torBowToNut_.push(vTorFromBridge + dvTor);
        torNutToBow_.push(-0.88 * torBowToNut_.read(dTorNut));

        torBowToBridge_.push(vTorFromNut + dvTor);
        const double vTorAtBridge = torBowToBridge_.read(dTorBridge);
        torBridgeLp_ = physix_rt::flushDenormal(0.68 * vTorAtBridge + 0.32 * torBridgeLp_);
        torBridgeToBow_.push(-0.86 * torBridgeLp_);

        // Bridge output with silky wooden bridge smoothing (~5.2..9.5 kHz removes raw sawtooth buzz)
        const double rawOut = (vTrAtBridge * zTr_) * 0.62 + rosinBreath * 0.09;
        const double hp = physix_rt::flushDenormal(rawOut - dcX_ + dcPole_ * dcY_);
        dcX_ = rawOut;
        dcY_ = hp;

        if (std::abs(bright - cachedBright_) > 1.0e-6)
        {
            cachedBright_ = bright;
            const double silkFc = 4200.0 + 5200.0 * bright;
            silkAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(silkFc, 0.43 * fs_) / fs_);
        }
        silkLp_ = physix_rt::flushDenormal(silkLp_ + silkAlpha_ * (hp - silkLp_));

        energy_ = physix_rt::flushDenormal(energyPole_ * energy_ + (1.0 - energyPole_) * (silkLp_ * silkLp_));
        return silkLp_;
    }

    double getEnergy() const noexcept { return energy_; }
    bool   isHeld() const noexcept    { return noteHeld_; }
    double getBowEnv() const noexcept { return bowEnv_; }
    double getPan() const noexcept    { return profile_.pan; }
    const ElastoPlasticBow& getBow() const noexcept { return bow_; }

private:
    double fs_       = 48000.0;
    int    midiNote_ = 48;
    double baseF0_   = 130.81;
    double velocity_ = 0.7;
    bool   noteHeld_ = false;

    double zTr_  = 0.72;
    double zTor_ = 1.85;
    PlayerProfile profile_{};
    uint32_t rng_ = 12345u;

    BowedDelayLine trNutToBow_, trBowToNut_, trBowToBridge_, trBridgeToBow_;
    BowedDelayLine torNutToBow_, torBowToNut_, torBowToBridge_, torBridgeToBow_;
    ElastoPlasticBow bow_;

    double trBridgeLp_   = 0.0;
    double trNutLp_      = 0.0;
    double torBridgeLp_  = 0.0;
    double silkLp_       = 0.0;
    double rosinNoiseLp_ = 0.0;
    double dcPole_       = 0.996;
    double rosinLpAlpha_ = 0.14;
    double vibEnvAlpha_  = 0.000055;
    double energyPole_   = 0.994;
    double cachedAttackKey_  = -1.0;
    double attackAlpha_      = 0.0001;
    double cachedReleaseSec_ = -1.0;
    double releaseAlpha_     = 0.0001;
    double cachedBright_     = -1.0;
    double silkAlpha_        = 0.5;
    double dcX_          = 0.0;
    double dcY_          = 0.0;
    double bowEnv_       = 0.0;
    double vibPhase_     = 0.0;
    double driftPhase_   = 0.0;
    double vibEnv_       = 0.0;
    int    onsetWait_    = 0;
    int    pluckSamples_ = 0;
    int    pluckLen_     = 1;
    double energy_       = 0.0;
};

} // namespace physix_strings
