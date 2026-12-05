#pragma once

#include "DspUtils.h"
#include "../synth/ImpactTypes.h"

#include <array>
#include <cmath>

namespace impactx::dsp
{

// Coupled Nonlinear Bessel-Mode Circular Membrane + Barrel Shell Cavity + Multi-Drummer Ensemble Flam
class TaikoVoice
{
public:
    enum class Mode
    {
        ODaiko,
        TaikoEnsemble,
        GranCassa,
        WarToms,
        RimStick
    };

    static constexpr int kNumModes = 6;
    static constexpr int kMaxDrummers = 6;

    // Circular membrane Bessel J_m(k*r) modal frequency ratios
    static constexpr std::array<float, kNumModes> kBesselRatios = {
        1.000f, 1.593f, 2.136f, 2.296f, 2.653f, 2.918f
    };

    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        quickFadeCoeff_ = std::exp(-6.907755f / (0.015f * sr_));
        dcL_.prepare(sr_, 16.0f);
        dcR_.prepare(sr_, 16.0f);
        reset();
    }

    void reset() noexcept
    {
        active_ = false;
        quickReleasing_ = false;
        quickFade_ = 1.0f;
        dcL_.reset();
        dcR_.reset();
        for (auto& d : drummers_)
        {
            d.active = false;
            d.started = false;
            d.shellFilter.reset();
            d.beaterFilter.reset();
            d.crackFilter.reset();
            d.memSat.reset();
            d.tapeSat.reset();
        }
    }

    void quickRelease() noexcept
    {
        if (active_) quickReleasing_ = true;
    }

    bool isActive() const noexcept { return active_; }

    void trigger(Mode mode, float velocity, const PadParams& params, uint32_t seed, float pitchMultiplier = 1.0f) noexcept
    {
        rng_.seed(seed ^ 0xA511E9B3u);
        mode_ = mode;
        params_ = params;
        velocity_ = clampf(velocity, 0.05f, 1.0f);
        active_ = true;
        quickReleasing_ = false;
        quickFade_ = 1.0f;

        const float tuneRatio = semitonesToRatio(params.tuneSemitones) * pitchMultiplier;
        float baseFreq = 52.0f;
        float pitchDropAmt = 0.55f;
        float pitchDropMs = 34.0f;
        float baseDecaySec = 1.15f;
        float shellFreqMult = 1.42f;
        float shellQ = 2.6f;
        float shellGain = 0.55f;
        float beaterLpHz = 620.0f;
        float crackBpHz = 2100.0f;
        float crackGain = 0.42f;
        std::array<float, kNumModes> modeAmps = { 1.00f, 0.48f, 0.28f, 0.22f, 0.14f, 0.10f };
        std::array<float, kNumModes> modeDecayScale = { 1.00f, 0.62f, 0.45f, 0.36f, 0.28f, 0.22f };

        switch (mode)
        {
            case Mode::ODaiko:
                baseFreq = 48.0f;
                pitchDropAmt = 0.72f;
                pitchDropMs = 46.0f;
                baseDecaySec = 1.65f;
                shellFreqMult = 1.38f;
                shellQ = 2.4f;
                shellGain = 0.65f;
                beaterLpHz = 420.0f;
                crackBpHz = 1450.0f;
                crackGain = 0.28f;
                modeAmps = { 1.00f, 0.42f, 0.22f, 0.16f, 0.09f, 0.06f };
                modeDecayScale = { 1.00f, 0.55f, 0.38f, 0.30f, 0.22f, 0.18f };
                break;

            case Mode::TaikoEnsemble:
                baseFreq = 86.0f;
                pitchDropAmt = 0.62f;
                pitchDropMs = 28.0f;
                baseDecaySec = 0.92f;
                shellFreqMult = 1.55f;
                shellQ = 3.1f;
                shellGain = 0.62f;
                beaterLpHz = 880.0f;
                crackBpHz = 2700.0f;
                crackGain = 0.58f;
                modeAmps = { 1.00f, 0.60f, 0.38f, 0.30f, 0.20f, 0.15f };
                modeDecayScale = { 1.00f, 0.68f, 0.52f, 0.42f, 0.32f, 0.26f };
                break;

            case Mode::GranCassa:
                baseFreq = 54.0f;
                pitchDropAmt = 0.42f;
                pitchDropMs = 52.0f;
                baseDecaySec = 1.95f;
                shellFreqMult = 1.28f;
                shellQ = 2.0f;
                shellGain = 0.50f;
                beaterLpHz = 340.0f;
                crackBpHz = 950.0f;
                crackGain = 0.22f;
                modeAmps = { 1.00f, 0.52f, 0.32f, 0.26f, 0.16f, 0.12f };
                modeDecayScale = { 1.00f, 0.72f, 0.54f, 0.44f, 0.34f, 0.28f };
                break;

            case Mode::WarToms:
                baseFreq = 112.0f;
                pitchDropAmt = 0.75f;
                pitchDropMs = 26.0f;
                baseDecaySec = 0.78f;
                shellFreqMult = 1.68f;
                shellQ = 3.4f;
                shellGain = 0.52f;
                beaterLpHz = 1100.0f;
                crackBpHz = 3200.0f;
                crackGain = 0.62f;
                modeAmps = { 1.00f, 0.56f, 0.36f, 0.26f, 0.18f, 0.12f };
                modeDecayScale = { 1.00f, 0.65f, 0.46f, 0.36f, 0.28f, 0.22f };
                break;

            case Mode::RimStick:
                baseFreq = 390.0f;
                pitchDropAmt = 0.18f;
                pitchDropMs = 8.0f;
                baseDecaySec = 0.18f;
                shellFreqMult = 2.15f;
                shellQ = 5.5f;
                shellGain = 0.78f;
                beaterLpHz = 2600.0f;
                crackBpHz = 4400.0f;
                crackGain = 0.95f;
                // Hardwood bachi & rim modes (stiffer bar-like upper partials)
                modeAmps = { 0.85f, 0.92f, 0.76f, 0.65f, 0.52f, 0.44f };
                modeDecayScale = { 1.00f, 0.84f, 0.66f, 0.54f, 0.42f, 0.35f };
                break;
        }

        const float decayScale = 0.32f + params.decay * 1.45f;
        const float flam = clampf(params.flamSpread, 0.0f, 1.0f);

        // Determine number of staggered drummers (1 when flam is near 0, 2..6 as flam increases)
        int numDrummers = 1;
        if (flam > 0.04f)
            numDrummers = std::min(kMaxDrummers, 2 + static_cast<int>(std::round(flam * 4.0f)));
        if (mode == Mode::TaikoEnsemble && numDrummers < 3 && flam > 0.02f)
            numDrummers = 3;

        // Normalize gain smoothly across ensemble size with clean polyphonic summing headroom
        const float ensembleNorm = 1.0f / std::pow(static_cast<float>(numDrummers), 0.72f);

        for (int i = 0; i < kMaxDrummers; ++i)
        {
            auto& d = drummers_[i];
            if (i >= numDrummers)
            {
                d.active = false;
                continue;
            }

            d.active = true;
            d.started = false;

            // Stagger timing 0..18 ms across drummers (drummer 0 is always immediate)
            float delayMs = 0.0f;
            if (i > 0)
            {
                const float maxFlamMs = 18.0f * flam;
                const float slot = (static_cast<float>(i) + 0.35f * rng_.nextUniform()) / static_cast<float>(numDrummers);
                delayMs = clampf(slot * maxFlamMs, 0.8f, 18.5f);
            }
            d.delaySamples = static_cast<int>(delayMs * 0.001f * sr_);

            // Slight natural pitch & velocity variance per drummer
            const float detunePct = (i == 0) ? 0.0f : (rng_.nextBipolar() * (0.018f + 0.045f * flam));
            const float drummerVel = velocity_ * (i == 0 ? 1.0f : (0.76f + 0.28f * rng_.nextUniform()));
            d.gain = drummerVel * ensembleNorm;

            // Wide scoring-stage stereo panning across the ensemble
            float drummerPan = params.pan;
            if (numDrummers > 1)
            {
                const float spreadPos = (static_cast<float>(i) / static_cast<float>(numDrummers - 1)) * 2.0f - 1.0f;
                drummerPan = clampf(params.pan + spreadPos * (0.35f + 0.52f * flam), -0.95f, 0.95f);
            }
            constantPowerPan(drummerPan, d.panL, d.panR);

            // Pitch-drop tension nonlinearity scales strongly with strike velocity
            const float f0 = clampf(baseFreq * tuneRatio * (1.0f + detunePct), 22.0f, sr_ * 0.30f);
            d.baseFreq = f0;
            d.pitchDropEnv = pitchDropAmt * (0.45f + 0.75f * drummerVel);
            d.pitchDropDecay = std::exp(-1.0f / (std::max(3.0f, pitchDropMs) * 0.001f * sr_));

            // Membrane modes
            for (int m = 0; m < kNumModes; ++m)
            {
                const float modalJitter = (m == 0) ? 1.0f : (1.0f + rng_.nextBipolar() * 0.012f);
                const float stiffShift = (mode == Mode::RimStick) ? (1.0f + 0.14f * static_cast<float>(m)) : 1.0f;
                d.modeRatio[m] = kBesselRatios[m] * modalJitter * stiffShift;
                d.modePhase[m] = (m == 0) ? 0.0f : (rng_.nextUniform() * 0.35f * kTwoPi);
                // Higher velocities excite upper membrane modes more brightly
                const float velBrightness = (m == 0) ? 1.0f : (0.55f + 0.75f * drummerVel);
                d.modeEnv[m] = modeAmps[m] * velBrightness;
                const float modeTau = std::max(0.015f, baseDecaySec * decayScale * modeDecayScale[m]);
                d.modeDecay[m] = std::exp(-1.0f / (modeTau * sr_));
            }

            // Wooden barrel shell cavity resonator
            d.shellFilter.reset();
            d.shellFilter.setParams(sr_, clampf(f0 * shellFreqMult, 45.0f, 3800.0f), shellQ);
            d.shellGain = shellGain;

            // Beater thud + skin/bachi crack transient
            d.beaterEnv = 0.55f + 0.85f * params.punch;
            d.beaterDecay = std::exp(-1.0f / ((mode == Mode::RimStick ? 0.004f : 0.014f) * sr_));
            d.crackEnv = crackGain * (0.35f + 1.15f * params.punch) * (0.5f + 0.6f * drummerVel);
            d.crackDecay = std::exp(-1.0f / ((mode == Mode::RimStick ? 0.005f : 0.009f) * sr_));

            d.beaterFilter.reset();
            d.beaterFilter.setParams(sr_, beaterLpHz * (0.8f + 0.5f * drummerVel), 0.9f);
            d.crackFilter.reset();
            d.crackFilter.setParams(sr_, crackBpHz * (0.85f + 0.35f * drummerVel), 1.6f);
            d.memSat.reset();
            d.tapeSat.reset();
        }
    }

    void processSample(float& outL, float& outR) noexcept
    {
        if (!active_)
        {
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        float sumL = 0.0f;
        float sumR = 0.0f;
        bool anyAlive = false;
        const float drive = params_.drive;

        for (int i = 0; i < kMaxDrummers; ++i)
        {
            auto& d = drummers_[i];
            if (!d.active)
                continue;

            if (d.delaySamples > 0)
            {
                --d.delaySamples;
                anyAlive = true;
                continue;
            }
            d.started = true;

            const float pitchMult = 1.0f + d.pitchDropEnv;
            d.pitchDropEnv = flushDenormal(d.pitchDropEnv * d.pitchDropDecay);

            // Coupled Bessel membrane modal sum
            float membrane = 0.0f;
            float maxModeEnv = 0.0f;
            for (int m = 0; m < kNumModes; ++m)
            {
                const float env = d.modeEnv[m];
                if (env > 1.0e-5f)
                {
                    const float freq = d.baseFreq * d.modeRatio[m] * (m == 0 ? pitchMult : (1.0f + d.pitchDropEnv * 0.65f));
                    if (freq < sr_ * 0.45f)
                    {
                        d.modePhase[m] += kTwoPi * freq / sr_;
                        if (d.modePhase[m] >= kTwoPi)
                            d.modePhase[m] -= kTwoPi;
                        membrane += std::sin(d.modePhase[m]) * env;
                    }
                    d.modeEnv[m] = flushDenormal(env * d.modeDecay[m]);
                    if (env > maxModeEnv)
                        maxModeEnv = env;
                }
            }

            // Subtle membrane tension nonlinearity (ADAA1 anti-aliased warmth)
            const float nonlinearMembrane = membrane * 0.45f + 0.045f * (0.25f + drive) * d.memSat.process(membrane * 0.75f);

            // Wooden barrel shell cavity resonance excited by membrane + beater
            const float noise = rng_.nextBipolar();
            const float beaterImpulse = d.beaterFilter.process(noise * d.beaterEnv, SvfFilter::Type::LowPass);
            const float crackImpulse = d.crackFilter.process(noise * d.crackEnv, SvfFilter::Type::BandPass);
            d.beaterEnv = flushDenormal(d.beaterEnv * d.beaterDecay);
            d.crackEnv = flushDenormal(d.crackEnv * d.crackDecay);

            const float shellBody = d.shellFilter.process(nonlinearMembrane * 0.52f + beaterImpulse * 0.75f, SvfFilter::Type::BandPass);

            float drummerSig = (nonlinearMembrane * 0.85f + shellBody * d.shellGain * 0.55f + beaterImpulse * 0.36f + crackImpulse * 0.32f);
            if (drive > 0.02f)
                drummerSig = d.tapeSat.process(drummerSig, drive * 0.75f);

            drummerSig *= d.gain;
            sumL += drummerSig * d.panL;
            sumR += drummerSig * d.panR;

            if (maxModeEnv > 2.5e-4f || d.beaterEnv > 1.0e-4f || d.crackEnv > 1.0e-4f)
                anyAlive = true;
            else
                d.active = false;
        }

        if (quickReleasing_)
        {
            quickFade_ = flushDenormal(quickFade_ * quickFadeCoeff_);
            if (quickFade_ < 1.0e-4f)
                anyAlive = false;
        }

        active_ = anyAlive;
        outL = dcL_.process(sumL * quickFade_);
        outR = dcR_.process(sumR * quickFade_);
    }

private:
    struct Drummer
    {
        bool active = false;
        bool started = false;
        int delaySamples = 0;
        float gain = 1.0f;
        float panL = 0.707f;
        float panR = 0.707f;
        float baseFreq = 60.0f;
        float pitchDropEnv = 0.0f;
        float pitchDropDecay = 0.999f;

        std::array<float, kNumModes> modeRatio{};
        std::array<float, kNumModes> modePhase{};
        std::array<float, kNumModes> modeEnv{};
        std::array<float, kNumModes> modeDecay{};

        SvfFilter shellFilter;
        float shellGain = 0.5f;

        SvfFilter beaterFilter;
        SvfFilter crackFilter;
        AdaaTanh memSat;
        AdaaTapeSaturator tapeSat;
        float beaterEnv = 0.0f;
        float beaterDecay = 0.99f;
        float crackEnv = 0.0f;
        float crackDecay = 0.99f;
    };

    float sr_ = 48000.0f;
    bool active_ = false;
    bool quickReleasing_ = false;
    float quickFade_ = 1.0f;
    float quickFadeCoeff_ = 0.99f;
    Mode mode_ = Mode::ODaiko;
    PadParams params_{};
    float velocity_ = 1.0f;
    FastRng rng_{};
    std::array<Drummer, kMaxDrummers> drummers_{};
    DcBlocker dcL_;
    DcBlocker dcR_;
};

} // namespace impactx::dsp
