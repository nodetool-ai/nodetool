#pragma once

#include "DspUtils.h"
#include "../synth/ImpactTypes.h"

#include <array>
#include <cmath>

namespace impactx::dsp
{

// 1. 808 / Seismic Sub Drop: ultra-clean pitch-sweeping sub-sine (80 Hz -> 26 Hz) + controlled odd-harmonic sub-saturation
class SubDropVoice
{
public:
    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        quickFadeCoeff_ = std::exp(-6.907755f / (0.015f * sr_));
        dcL_.prepare(sr_, 12.0f);
        dcR_.prepare(sr_, 12.0f);
        reset();
    }

    void reset() noexcept
    {
        active_ = false;
        quickReleasing_ = false;
        quickFade_ = 1.0f;
        sampleIndex_ = 0;
        phase_ = 0.0f;
        clickEnv_ = 0.0f;
        clickFilter_.reset();
        subSat_.reset();
        dcL_.reset();
        dcR_.reset();
    }

    void quickRelease() noexcept
    {
        if (active_) quickReleasing_ = true;
    }

    bool isActive() const noexcept { return active_; }

    void trigger(float velocity, const PadParams& params, float pitchMultiplier = 1.0f) noexcept
    {
        params_ = params;
        velocity_ = clampf(velocity, 0.05f, 1.0f);
        active_ = true;
        quickReleasing_ = false;
        quickFade_ = 1.0f;
        subSat_.reset();

        const float tuneRatio = semitonesToRatio(params.tuneSemitones) * pitchMultiplier;
        startFreq_ = clampf(82.0f * tuneRatio, 36.0f, 340.0f);
        endFreq_ = clampf(26.0f * tuneRatio, 19.0f, 180.0f);
        if (endFreq_ >= startFreq_ * 0.85f)
            endFreq_ = startFreq_ * 0.40f;

        totalSamples_ = static_cast<int>((0.85f + params.decay * 2.55f) * sr_);
        sweepTauSamples_ = (0.28f + params.decay * 0.72f) * sr_;
        sampleIndex_ = 0;

        phase_ = 0.0f;
        clickEnv_ = (0.25f + 0.85f * params.punch) * velocity_;
        clickDecay_ = std::exp(-1.0f / (0.009f * sr_));
        clickFilter_.reset();
        clickFilter_.setParams(sr_, 220.0f + 600.0f * params.punch, 1.2f);
        rng_.seed(0x80855B11u);
    }

    void processSample(float& outL, float& outR) noexcept
    {
        if (!active_)
        {
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        const float t = static_cast<float>(sampleIndex_);
        const float progress = t / static_cast<float>(std::max(1, totalSamples_));
        if (progress >= 1.0f)
        {
            active_ = false;
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        // Smooth exponential downward pitch sweep: 80 Hz -> 26 Hz
        const float sweepExp = std::exp(-t / std::max(1.0f, sweepTauSamples_));
        const float freq = endFreq_ + (startFreq_ - endFreq_) * sweepExp;

        phase_ += kTwoPi * freq / sr_;
        if (phase_ >= kTwoPi)
            phase_ -= kTwoPi;

        // Clean attack ramp (2.5 ms) + smooth tail fade
        const float attack = clampf(t / (0.0025f * sr_), 0.0f, 1.0f);
        const float release = (progress < 0.72f)
                                  ? 1.0f
                                  : std::cos((progress - 0.72f) / 0.28f * (0.5f * kPi));
        const float ampEnv = attack * release * release * velocity_;

        const float pureSub = std::sin(phase_) * ampEnv;

        // Controlled odd-harmonic ADAA1 sub-saturation (clean sine at drive=0, warm presence as drive rises)
        const float drive = params_.drive;
        const float oddDrive = 1.0f + drive * 1.8f;
        const float satSub = (drive > 0.01f) ? (subSat_.process(pureSub * oddDrive) / std::tanh(oddDrive)) : pureSub;
        const float harmonicsOnly = (satSub - pureSub);

        // Chest-thump attack transient
        float punchSig = 0.0f;
        if (clickEnv_ > 1.0e-5f)
        {
            punchSig = clickFilter_.process(rng_.nextBipolar() * clickEnv_, SvfFilter::Type::LowPass);
            clickEnv_ = flushDenormal(clickEnv_ * clickDecay_);
        }

        // Keep fundamental strictly mono-centered; optionally spread odd harmonics gently
        const float stereoWidth = params_.flamSpread * 0.35f;
        const float monoCore = pureSub * 0.62f + punchSig * 0.28f;
        const float harmMix = harmonicsOnly * (0.25f + 0.45f * drive);

        float panL = 0.707f, panR = 0.707f;
        constantPowerPan(params_.pan * 0.35f, panL, panR);

        if (quickReleasing_)
        {
            quickFade_ = flushDenormal(quickFade_ * quickFadeCoeff_);
            if (quickFade_ < 1.0e-4f)
                active_ = false;
        }

        outL = dcL_.process((monoCore + harmMix * (1.0f + stereoWidth)) * panL * quickFade_);
        outR = dcR_.process((monoCore + harmMix * (1.0f - stereoWidth)) * panR * quickFade_);
        ++sampleIndex_;
    }

private:
    float sr_ = 48000.0f;
    bool active_ = false;
    bool quickReleasing_ = false;
    float quickFade_ = 1.0f;
    float quickFadeCoeff_ = 0.99f;
    PadParams params_{};
    float velocity_ = 1.0f;
    float startFreq_ = 80.0f;
    float endFreq_ = 26.0f;
    int totalSamples_ = 48000;
    float sweepTauSamples_ = 24000.0f;
    int sampleIndex_ = 0;
    float phase_ = 0.0f;

    float clickEnv_ = 0.0f;
    float clickDecay_ = 0.99f;
    SvfFilter clickFilter_;
    AdaaTanh subSat_;
    FastRng rng_{};
    DcBlocker dcL_;
    DcBlocker dcR_;
};

// 2. Zimmer-Style Hybrid Braaam: detuned low brass/saw stack + nonlinear formant growl + sub-octave lock + stereo bell bloom
class BraaamVoice
{
public:
    static constexpr int kNumOscs = 5;

    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        dcL_.prepare(sr_, 16.0f);
        dcR_.prepare(sr_, 16.0f);
        reset();
    }

    void reset() noexcept
    {
        active_ = false;
        releasing_ = false;
        sampleIndex_ = 0;
        subPhase_ = 0.0f;
        fifthPhase_ = 0.0f;
        ampEnv_ = 0.0f;
        bloomEnv_ = 0.0f;
        spitEnv_ = 0.0f;
        spitBp_.reset();
        brassLpL_.reset();
        brassLpR_.reset();
        formant1L_.reset();
        formant1R_.reset();
        formant2L_.reset();
        formant2R_.reset();
        preSatL_.reset();
        preSatR_.reset();
        tapeSatL_.reset();
        tapeSatR_.reset();
        dcL_.reset();
        dcR_.reset();
    }

    bool isActive() const noexcept { return active_; }
    int midiNote() const noexcept { return midiNote_; }

    void release() noexcept { releasing_ = true; }

    void trigger(float velocity, const PadParams& params, int midiNote, float fundamentalHz, uint32_t seed) noexcept
    {
        rng_.seed(seed ^ 0xB8AAA111u);
        params_ = params;
        velocity_ = clampf(velocity, 0.05f, 1.0f);
        midiNote_ = midiNote;
        active_ = true;
        releasing_ = false;
        sampleIndex_ = 0;

        const float tuneRatio = semitonesToRatio(params.tuneSemitones);
        baseFreq_ = clampf(fundamentalHz * tuneRatio, 26.0f, 880.0f);

        const float spread = clampf(params.flamSpread, 0.0f, 1.0f);
        const std::array<float, kNumOscs> detuneCents = { -16.0f, -7.5f, 0.0f, 7.5f, 16.0f };
        const std::array<float, kNumOscs> pans = { -0.82f, -0.42f, 0.0f, 0.42f, 0.82f };

        for (int i = 0; i < kNumOscs; ++i)
        {
            const float detuneScale = 0.25f + 1.15f * spread;
            oscFreq_[i] = baseFreq_ * std::pow(2.0f, (detuneCents[i] * detuneScale) / 1200.0f);
            oscPhase_[i] = rng_.nextUniform();
            constantPowerPan(clampf(params.pan + pans[i] * (0.35f + 0.65f * spread), -0.95f, 0.95f), oscPanL_[i], oscPanR_[i]);
        }

        subPhase_ = 0.0f;
        fifthPhase_ = 0.0f;
        ampEnv_ = 0.0f;
        bloomEnv_ = 0.0f;

        // Crisp cinematic brass attack (faster with higher punch) + massive sustain/release tail
        attackRate_ = 1.0f / ((0.018f + 0.14f * (1.0f - params.punch)) * sr_);
        holdSamples_ = static_cast<int>((0.55f + 2.20f * params.decay) * sr_);
        releaseDecay_ = std::exp(-1.0f / ((0.35f + 1.45f * params.decay) * sr_));
        bloomRate_ = 1.0f / ((0.22f + 0.55f * params.decay) * sr_);

        // Brass attack spit / orchestral horn transient
        spitEnv_ = (0.25f + 0.65f * params.punch) * velocity_;
        spitDecay_ = std::exp(-1.0f / (0.045f * sr_));

        formant1L_.reset();
        formant1R_.reset();
        formant2L_.reset();
        formant2R_.reset();
        brassLpL_.reset();
        brassLpR_.reset();
        spitBp_.reset();
        preSatL_.reset();
        preSatR_.reset();
        tapeSatL_.reset();
        tapeSatR_.reset();
        spitBp_.setParams(sr_, clampf(baseFreq_ * 6.0f, 450.0f, 2400.0f), 1.4f);
    }

    void processSample(float& outL, float& outR) noexcept
    {
        if (!active_)
        {
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        ++sampleIndex_;

        if (!releasing_ && sampleIndex_ < holdSamples_)
            ampEnv_ = std::min(1.0f, ampEnv_ + attackRate_);
        else
            ampEnv_ = flushDenormal(ampEnv_ * releaseDecay_);

        bloomEnv_ = std::min(1.0f, bloomEnv_ + bloomRate_);

        // Subtle brass pitch lip-swell on initial attack (authentic low horn/trombone blast)
        const float attackBend = 1.0f - 0.018f * std::exp(-static_cast<float>(sampleIndex_) / (0.032f * sr_));

        float stackL = 0.0f;
        float stackR = 0.0f;
        for (int i = 0; i < kNumOscs; ++i)
        {
            const float f = oscFreq_[i] * attackBend;
            const float dt = f / sr_;
            oscPhase_[i] += dt;
            if (oscPhase_[i] >= 1.0f)
                oscPhase_[i] -= 1.0f;

            // Alias-free PolyBLEP sawtooth blended with brassy pulse harmonic (exact falling edge at pw = 0.32)
            float saw = 2.0f * oscPhase_[i] - 1.0f - polyBlep(oscPhase_[i], dt);
            const float p2 = (oscPhase_[i] >= 0.32f) ? (oscPhase_[i] - 0.32f) : (oscPhase_[i] + 0.68f);
            float pulse = (oscPhase_[i] < 0.32f ? 1.0f : -1.0f) + polyBlep(oscPhase_[i], dt) - polyBlep(p2, dt);
            const float brassOsc = saw * 0.72f + pulse * 0.28f;

            stackL += brassOsc * oscPanL_[i];
            stackR += brassOsc * oscPanR_[i];
        }
        stackL *= (1.0f / static_cast<float>(kNumOscs));
        stackR *= (1.0f / static_cast<float>(kNumOscs));

        // Sub-octave lock (fundamental & sub-octave keep pitch tracking crystal clear!)
        const float subFreq = std::max(24.0f, baseFreq_ * 0.5f * attackBend);
        subPhase_ += kTwoPi * subFreq / sr_;
        if (subPhase_ >= kTwoPi)
            subPhase_ -= kTwoPi;
        const float subLock = std::sin(subPhase_) * 0.58f + std::sin(subPhase_ * 2.0f) * 0.36f;

        // Subtle upper brass fifth bell shimmer that blooms over sustain
        fifthPhase_ += kTwoPi * (baseFreq_ * 1.5f * attackBend) / sr_;
        if (fifthPhase_ >= kTwoPi)
            fifthPhase_ -= kTwoPi;
        const float bellBloom = std::sin(fifthPhase_) * 0.14f * bloomEnv_ * params_.flamSpread;

        // Nonlinear Formant Growl Filter (sweeps open with velocity & bloom)
        const float drive = params_.drive;
        const float cutoff = clampf(baseFreq_ * (2.6f + 6.5f * velocity_ * (0.45f + 0.55f * bloomEnv_) + 3.2f * drive),
                                    260.0f, 4800.0f);
        const float f1Hz = clampf(260.0f + baseFreq_ * 1.6f, 240.0f, 950.0f);
        const float f2Hz = clampf(720.0f + 980.0f * (0.35f + 0.65f * bloomEnv_), 680.0f, 2400.0f);

        // Update filter coefficients every 8 samples for super clean CPU efficiency
        if ((sampleIndex_ & 7) == 1)
        {
            brassLpL_.setParams(sr_, cutoff, 1.15f + 0.55f * drive);
            brassLpR_.setParams(sr_, cutoff * 1.03f, 1.15f + 0.55f * drive);
            formant1L_.setParams(sr_, f1Hz, 2.2f);
            formant1R_.setParams(sr_, f1Hz * 1.02f, 2.2f);
            formant2L_.setParams(sr_, f2Hz, 2.6f);
            formant2R_.setParams(sr_, f2Hz * 0.97f, 2.6f);
        }

        // Pre-filter ADAA1 brass saturation for authentic orchestral brass rasp without fuzz/aliasing
        const float preDrive = 1.0f + drive * 1.15f;
        const float satL = preSatL_.process(stackL * preDrive) / preDrive;
        const float satR = preSatR_.process(stackR * preDrive) / preDrive;

        const float lpL = brassLpL_.process(satL, SvfFilter::Type::LowPass);
        const float lpR = brassLpR_.process(satR, SvfFilter::Type::LowPass);

        const float growlL = formant1L_.process(satL, SvfFilter::Type::BandPass) * 0.42f
                           + formant2L_.process(satL, SvfFilter::Type::BandPass) * (0.24f + 0.25f * bloomEnv_);
        const float growlR = formant1R_.process(satR, SvfFilter::Type::BandPass) * 0.42f
                           + formant2R_.process(satR, SvfFilter::Type::BandPass) * (0.24f + 0.25f * bloomEnv_);

        // Orchestral attack spit
        float spit = 0.0f;
        if (spitEnv_ > 1.0e-5f)
        {
            spit = spitBp_.process(rng_.nextBipolar() * spitEnv_, SvfFilter::Type::BandPass) * 0.28f;
            spitEnv_ = flushDenormal(spitEnv_ * spitDecay_);
        }

        float mixL = (lpL * 0.62f + growlL * 0.36f + subLock * 0.42f + bellBloom + spit) * ampEnv_ * velocity_;
        float mixR = (lpR * 0.62f + growlR * 0.36f + subLock * 0.42f - bellBloom + spit) * ampEnv_ * velocity_;

        mixL = tapeSatL_.process(mixL, 0.12f + drive * 0.38f);
        mixR = tapeSatR_.process(mixR, 0.12f + drive * 0.38f);

        outL = dcL_.process(mixL);
        outR = dcR_.process(mixR);

        if (ampEnv_ < 2.0e-4f && (releasing_ || sampleIndex_ >= holdSamples_))
            active_ = false;
    }

private:
    float sr_ = 48000.0f;
    bool active_ = false;
    bool releasing_ = false;
    int midiNote_ = 45;
    int sampleIndex_ = 0;
    PadParams params_{};
    float velocity_ = 1.0f;
    float baseFreq_ = 65.4f;

    std::array<float, kNumOscs> oscFreq_{};
    std::array<float, kNumOscs> oscPhase_{};
    std::array<float, kNumOscs> oscPanL_{};
    std::array<float, kNumOscs> oscPanR_{};

    float subPhase_ = 0.0f;
    float fifthPhase_ = 0.0f;
    float ampEnv_ = 0.0f;
    float bloomEnv_ = 0.0f;
    float attackRate_ = 0.001f;
    int holdSamples_ = 48000;
    float releaseDecay_ = 0.9999f;
    float bloomRate_ = 0.0001f;

    float spitEnv_ = 0.0f;
    float spitDecay_ = 0.99f;
    SvfFilter spitBp_;

    SvfFilter brassLpL_, brassLpR_;
    SvfFilter formant1L_, formant1R_;
    SvfFilter formant2L_, formant2R_;
    AdaaTanh preSatL_, preSatR_;
    AdaaTapeSaturator tapeSatL_, tapeSatR_;
    FastRng rng_{};
    DcBlocker dcL_;
    DcBlocker dcR_;
};

// 3. Cinematic Riser / Reverse Boom: controllable 1..4s exponential pitch-swept noise + harmonic tension swarm + optional impact boom
class RiserVoice
{
public:
    static constexpr int kSwarmOscs = 4;

    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        boomFreqDecay_ = std::exp(-1.0f / (0.0833f * sr_));
        boomEnvDecay_ = std::exp(-1.0f / (0.24f * sr_));
        quickFadeCoeff_ = std::exp(-6.907755f / (0.015f * sr_));
        dcL_.prepare(sr_, 20.0f);
        dcR_.prepare(sr_, 20.0f);
        reset();
    }

    void reset() noexcept
    {
        active_ = false;
        quickReleasing_ = false;
        quickFade_ = 1.0f;
        sampleIndex_ = 0;
        boomPhase_ = 0.0f;
        boomEnv_ = 0.0f;
        boomTriggered_ = false;
        svfL_.reset();
        svfR_.reset();
        tapeSatL_.reset();
        tapeSatR_.reset();
        dcL_.reset();
        dcR_.reset();
    }

    void quickRelease() noexcept
    {
        if (active_) quickReleasing_ = true;
    }

    bool isActive() const noexcept { return active_; }

    void trigger(float velocity, const PadParams& params, float bpm, uint32_t seed) noexcept
    {
        rng_.seed(seed ^ 0x415E800Au);
        params_ = params;
        velocity_ = clampf(velocity, 0.05f, 1.0f);
        active_ = true;
        quickReleasing_ = false;
        quickFade_ = 1.0f;
        tapeSatL_.reset();
        tapeSatR_.reset();

        // Controllable duration 1.0s .. 4.0s (or tempo-quantized feel when character == Alternate)
        float durationSec = 1.0f + clampf(params.decay, 0.0f, 1.0f) * 3.0f;
        if (params.character == VoiceCharacter::Alternate && bpm >= 60.0f)
        {
            const float beatSec = 60.0f / bpm;
            const float beats = (params.decay < 0.33f) ? 4.0f : (params.decay < 0.67f ? 8.0f : 12.0f);
            durationSec = clampf(beatSec * beats, 1.0f, 4.0f);
        }

        riserSamples_ = static_cast<int>(durationSec * sr_);
        boomTailSamples_ = (params.punch > 0.20f) ? static_cast<int>(0.85f * sr_) : static_cast<int>(0.04f * sr_);
        sampleIndex_ = 0;

        const float tuneRatio = semitonesToRatio(params.tuneSemitones);
        startCutoff_ = clampf(140.0f * tuneRatio, 75.0f, 600.0f);
        endCutoff_ = clampf(8200.0f * tuneRatio, 2600.0f, 13500.0f);

        const std::array<float, kSwarmOscs> ratios = { 1.00f, 1.018f, 1.498f, 2.012f };
        for (int i = 0; i < kSwarmOscs; ++i)
        {
            swarmStartFreq_[i] = clampf(68.0f * tuneRatio * ratios[i], 40.0f, 420.0f);
            swarmPhase_[i] = rng_.nextUniform();
        }

        boomPhase_ = 0.0f;
        boomFreq_ = 95.0f * tuneRatio;
        boomEnv_ = 0.0f;
        boomTriggered_ = false;

        svfL_.reset();
        svfR_.reset();
        svfL_.setParams(sr_, startCutoff_, 2.8f);
        svfR_.setParams(sr_, startCutoff_ * 1.05f, 2.8f);
    }

    void processSample(float& outL, float& outR) noexcept
    {
        if (!active_)
        {
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        float mixL = 0.0f;
        float mixR = 0.0f;

        if (sampleIndex_ < riserSamples_)
        {
            const float u = static_cast<float>(sampleIndex_) / static_cast<float>(std::max(1, riserSamples_));
            // Accelerating exponential tension curve (u^2.2)
            const float env = (0.06f + 0.94f * std::pow(u, 2.2f)) * velocity_;
            const float cutoff = startCutoff_ * std::pow(endCutoff_ / startCutoff_, std::pow(u, 1.35f));

            if ((sampleIndex_ & 7) == 0)
            {
                const float q = 2.2f + 4.2f * u + 1.5f * params_.drive;
                svfL_.setParams(sr_, cutoff, q);
                svfR_.setParams(sr_, std::min(sr_ * 0.44f, cutoff * (1.0f + 0.08f * params_.flamSpread)), q);
            }

            // Swept filtered turbulence noise (single-step SVF BP+HP extraction)
            const float nL = rng_.nextBipolar();
            const float nR = rng_.nextBipolar();
            float bpL = 0.0f, hpL = 0.0f, bpR = 0.0f, hpR = 0.0f;
            svfL_.processBandAndHigh(nL, bpL, hpL);
            svfR_.processBandAndHigh(nR, bpR, hpR);
            const float noiseL = bpL * 0.55f + hpL * (0.14f * u);
            const float noiseR = bpR * 0.55f + hpR * (0.14f * u);

            // Harmonic tension swarm sweeping upward across 2.5 octaves
            const float pitchSweep = std::pow(2.0f, 2.6f * std::pow(u, 1.45f));
            float swarmL = 0.0f;
            float swarmR = 0.0f;
            for (int i = 0; i < kSwarmOscs; ++i)
            {
                const float f = std::min(sr_ * 0.42f, swarmStartFreq_[i] * pitchSweep);
                const float dt = f / sr_;
                swarmPhase_[i] += dt;
                if (swarmPhase_[i] >= 1.0f)
                    swarmPhase_[i] -= 1.0f;

                const float osc = 2.0f * swarmPhase_[i] - 1.0f - polyBlep(swarmPhase_[i], dt);
                const float p = ((i & 1) ? 1.0f : -1.0f) * (0.25f + 0.70f * u * params_.flamSpread);
                float gL = 0.707f, gR = 0.707f;
                constantPowerPan(clampf(params_.pan + p, -0.95f, 0.95f), gL, gR);
                swarmL += osc * gL;
                swarmR += osc * gR;
            }
            swarmL *= (0.24f * (0.35f + 0.65f * u));
            swarmR *= (0.24f * (0.35f + 0.65f * u));

            // Micro-fade right before climax if no boom impact, for razor-sharp trailer cut-to-silence!
            float climaxGate = 1.0f;
            if (params_.punch <= 0.20f && u > 0.985f)
                climaxGate = (1.0f - u) / 0.015f;

            mixL = (noiseL * 0.58f + swarmL * 0.72f) * env * climaxGate;
            mixR = (noiseR * 0.58f + swarmR * 0.72f) * env * climaxGate;
        }
        else
        {
            // Optional reverse-boom culmination impact transient!
            if (!boomTriggered_ && params_.punch > 0.20f)
            {
                boomTriggered_ = true;
                boomEnv_ = (0.35f + 0.45f * params_.punch) * velocity_;
            }

            if (boomTriggered_ && boomEnv_ > 1.0e-4f)
            {
                boomPhase_ += kTwoPi * boomFreq_ / sr_;
                if (boomPhase_ >= kTwoPi)
                    boomPhase_ -= kTwoPi;
                boomFreq_ = std::max(32.0f, boomFreq_ * boomFreqDecay_);
                const float sub = std::sin(boomPhase_) * boomEnv_;
                const float crack = rng_.nextBipolar() * boomEnv_ * boomEnv_ * 0.30f;
                boomEnv_ = flushDenormal(boomEnv_ * boomEnvDecay_);
                mixL = sub + crack;
                mixR = sub - crack * 0.85f;
            }

            if (sampleIndex_ >= riserSamples_ + boomTailSamples_)
                active_ = false;
        }

        if (params_.drive > 0.02f)
        {
            mixL = tapeSatL_.process(mixL, params_.drive * 0.65f);
            mixR = tapeSatR_.process(mixR, params_.drive * 0.65f);
        }

        if (quickReleasing_)
        {
            quickFade_ = flushDenormal(quickFade_ * quickFadeCoeff_);
            if (quickFade_ < 1.0e-4f)
                active_ = false;
        }

        outL = dcL_.process(mixL * quickFade_);
        outR = dcR_.process(mixR * quickFade_);
        ++sampleIndex_;
    }

private:
    float sr_ = 48000.0f;
    bool active_ = false;
    bool quickReleasing_ = false;
    float quickFade_ = 1.0f;
    float quickFadeCoeff_ = 0.99f;
    float boomFreqDecay_ = 0.99975f;
    float boomEnvDecay_ = 0.9999f;
    PadParams params_{};
    float velocity_ = 1.0f;
    int riserSamples_ = 96000;
    int boomTailSamples_ = 24000;
    int sampleIndex_ = 0;

    float startCutoff_ = 140.0f;
    float endCutoff_ = 8000.0f;
    std::array<float, kSwarmOscs> swarmStartFreq_{};
    std::array<float, kSwarmOscs> swarmPhase_{};

    float boomPhase_ = 0.0f;
    float boomFreq_ = 90.0f;
    float boomEnv_ = 0.0f;
    bool boomTriggered_ = false;

    SvfFilter svfL_, svfR_;
    AdaaTapeSaturator tapeSatL_, tapeSatR_;
    FastRng rng_{};
    DcBlocker dcL_;
    DcBlocker dcR_;
};

// 4. Whoosh / Pass-By: dual-filter Doppler stereo panner with swirling sub/mid turbulence + optional pass-by hit
class WhooshVoice
{
public:
    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        hitFreqDecay_ = std::exp(-1.0f / (0.0347f * sr_));
        hitEnvDecay_ = std::exp(-1.0f / (0.11f * sr_));
        quickFadeCoeff_ = std::exp(-6.907755f / (0.015f * sr_));
        dcL_.prepare(sr_, 18.0f);
        dcR_.prepare(sr_, 18.0f);
        reset();
    }

    void reset() noexcept
    {
        active_ = false;
        quickReleasing_ = false;
        quickFade_ = 1.0f;
        sampleIndex_ = 0;
        windPhase_ = 0.0f;
        hitPhase_ = 0.0f;
        hitEnv_ = 0.0f;
        hitTriggered_ = false;
        bpFilter_.reset();
        lpFilter_.reset();
        tapeSat_.reset();
        dcL_.reset();
        dcR_.reset();
    }

    void quickRelease() noexcept
    {
        if (active_) quickReleasing_ = true;
    }

    bool isActive() const noexcept { return active_; }

    void trigger(float velocity, const PadParams& params, uint32_t seed) noexcept
    {
        rng_.seed(seed ^ 0x77005411u);
        params_ = params;
        velocity_ = clampf(velocity, 0.05f, 1.0f);
        active_ = true;
        quickReleasing_ = false;
        quickFade_ = 1.0f;
        sampleIndex_ = 0;
        tapeSat_.reset();

        const float durationSec = 0.45f + clampf(params.decay, 0.0f, 1.0f) * 1.95f;
        totalSamples_ = static_cast<int>(durationSec * sr_);
        direction_ = (seed & 1u) ? 1.0f : -1.0f; // Alternate L->R and R->L cinematic pass-bys!

        const float tuneRatio = semitonesToRatio(params.tuneSemitones);
        peakFreq_ = clampf(1450.0f * tuneRatio, 450.0f, 6400.0f);
        windPhase_ = 0.0f;
        hitPhase_ = 0.0f;
        hitEnv_ = 0.0f;
        hitTriggered_ = false;

        bpFilter_.reset();
        lpFilter_.reset();
        bpFilter_.setParams(sr_, peakFreq_ * 0.35f, 1.8f);
        lpFilter_.setParams(sr_, 320.0f, 0.9f);
    }

    void processSample(float& outL, float& outR) noexcept
    {
        if (!active_)
        {
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        const float u = static_cast<float>(sampleIndex_) / static_cast<float>(std::max(1, totalSamples_));
        if (u >= 1.0f)
        {
            active_ = false;
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        // Smooth bell-shaped pass-by proximity curve centered at u = 0.48
        const float dist = (u - 0.48f) * 4.2f;
        const float proximity = 1.0f / (1.0f + dist * dist);
        const float envFade = std::sin(u * kPi);
        const float amp = proximity * (0.35f + 0.65f * envFade) * velocity_;

        // Doppler shift: higher frequency approaching, dipping rapidly after passing center!
        const float doppler = 1.0f - 0.36f * std::tanh(dist * 1.35f);
        const float bpFreq = clampf(peakFreq_ * (0.28f + 0.92f * proximity) * doppler, 120.0f, sr_ * 0.42f);
        const float lpFreq = clampf(180.0f + 560.0f * proximity * doppler, 65.0f, 2400.0f);

        if ((sampleIndex_ & 7) == 0)
        {
            bpFilter_.setParams(sr_, bpFreq, 1.6f + 1.4f * params_.drive);
            lpFilter_.setParams(sr_, lpFreq, 1.1f);
        }

        // Swirling air turbulence + low Doppler sub-wind tone
        const float noise = rng_.nextBipolar();
        const float midAir = bpFilter_.process(noise, SvfFilter::Type::BandPass);
        const float subAir = lpFilter_.process(noise, SvfFilter::Type::LowPass);

        const float windFreq = clampf(78.0f * doppler * (0.75f + 0.5f * proximity), 32.0f, 400.0f);
        windPhase_ += kTwoPi * windFreq / sr_;
        if (windPhase_ >= kTwoPi)
            windPhase_ -= kTwoPi;
        const float subWind = std::sin(windPhase_) * 0.48f * proximity;

        // Optional central pass-by slam hit right at u = 0.48
        float hitSig = 0.0f;
        if (!hitTriggered_ && u >= 0.48f && params_.punch > 0.25f)
        {
            hitTriggered_ = true;
            hitEnv_ = (params_.punch - 0.20f) * 1.15f * velocity_;
            hitFreq_ = 115.0f * semitonesToRatio(params_.tuneSemitones);
        }
        if (hitEnv_ > 1.0e-5f)
        {
            hitPhase_ += kTwoPi * hitFreq_ / sr_;
            if (hitPhase_ >= kTwoPi)
                hitPhase_ -= kTwoPi;
            hitFreq_ = std::max(38.0f, hitFreq_ * hitFreqDecay_);
            hitSig = (std::sin(hitPhase_) * 0.85f + noise * 0.35f) * hitEnv_;
            hitEnv_ = flushDenormal(hitEnv_ * hitEnvDecay_);
        }

        // Sweeping stereo Doppler panner (-spread -> +spread or reverse)
        const float sweepPan = clampf(params_.pan + direction_ * std::tanh(dist * 0.95f) * (0.35f + 0.62f * params_.flamSpread),
                                      -0.96f, 0.96f);
        float panL = 0.707f, panR = 0.707f;
        constantPowerPan(sweepPan, panL, panR);

        float core = (midAir * 0.46f + subAir * 0.42f + subWind * 0.68f) * amp;
        if (params_.drive > 0.02f)
            core = tapeSat_.process(core, params_.drive * 0.65f);

        if (quickReleasing_)
        {
            quickFade_ = flushDenormal(quickFade_ * quickFadeCoeff_);
            if (quickFade_ < 1.0e-4f)
                active_ = false;
        }

        outL = dcL_.process((core * panL + hitSig * 0.45f) * quickFade_);
        outR = dcR_.process((core * panR + hitSig * 0.45f) * quickFade_);
        ++sampleIndex_;
    }

private:
    float sr_ = 48000.0f;
    bool active_ = false;
    bool quickReleasing_ = false;
    float quickFade_ = 1.0f;
    float quickFadeCoeff_ = 0.99f;
    float hitFreqDecay_ = 0.9994f;
    float hitEnvDecay_ = 0.9998f;
    PadParams params_{};
    float velocity_ = 1.0f;
    int totalSamples_ = 48000;
    int sampleIndex_ = 0;
    float direction_ = 1.0f;
    float peakFreq_ = 1400.0f;

    float windPhase_ = 0.0f;
    float hitPhase_ = 0.0f;
    float hitFreq_ = 110.0f;
    float hitEnv_ = 0.0f;
    bool hitTriggered_ = false;

    SvfFilter bpFilter_;
    SvfFilter lpFilter_;
    AdaaTapeSaturator tapeSat_;
    FastRng rng_{};
    DcBlocker dcL_;
    DcBlocker dcR_;
};

} // namespace impactx::dsp
