#pragma once

#include "DspUtils.h"
#include "../synth/ImpactTypes.h"

#include <array>
#include <cmath>

namespace impactx::dsp
{

// 12-Mode Inharmonic Metallic Resonator Bank with Föppl-von Kármán Nonlinear Shimmer Cascade
class MetalImpactVoice
{
public:
    enum class Mode
    {
        AnvilSlam,
        ScrapyardPipe,
        GongSwell,
        BowedMetal
    };

    static constexpr int kNumModes = 12;

    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        bowEnvCoeff_ = 1.0f - std::exp(-1.0f / (0.00946f * sr_));
        bloomEnvCoeff_ = 1.0f - std::exp(-1.0f / (0.0260f * sr_));
        lowEnergyCoeff_ = 1.0f - std::exp(-1.0f / (0.00694f * sr_));
        thudFreqDecay_ = std::exp(-1.0f / (0.0347f * sr_));
        quickFadeCoeff_ = std::exp(-6.907755f / (0.015f * sr_));
        dcL_.prepare(sr_, 22.0f);
        dcR_.prepare(sr_, 22.0f);
        reset();
    }

    void reset() noexcept
    {
        active_ = false;
        releasing_ = false;
        quickReleasing_ = false;
        quickFade_ = 1.0f;
        sampleCounter_ = 0;
        for (auto& m : modes_)
        {
            m.env = 0.0f;
            m.bloomEnv = 0.0f;
            m.phase = 0.0f;
        }
        shimmerBp_.reset();
        strikeBp_.reset();
        bowFilter_.reset();
        tapeSatL_.reset();
        tapeSatR_.reset();
        dcL_.reset();
        dcR_.reset();
        lowEnergySmooth_ = 0.0f;
        cascadeBloom_ = 0.0f;
        strikeEnv_ = 0.0f;
        thudEnv_ = 0.0f;
        thudPhase_ = 0.0f;
        bowEnv_ = 0.0f;
        bowLfoPhase_ = 0.0f;
    }

    bool isActive() const noexcept { return active_; }

    void release() noexcept
    {
        releasing_ = true;
    }

    void quickRelease() noexcept
    {
        if (active_)
        {
            releasing_ = true;
            quickReleasing_ = true;
        }
    }

    void trigger(Mode mode, float velocity, const PadParams& params, uint32_t seed, float pitchMultiplier = 1.0f) noexcept
    {
        rng_.seed(seed ^ 0x5C4B2A91u);
        mode_ = mode;
        params_ = params;
        velocity_ = clampf(velocity, 0.05f, 1.0f);
        active_ = true;
        releasing_ = false;
        quickReleasing_ = false;
        quickFade_ = 1.0f;
        sampleCounter_ = 0;
        tapeSatL_.reset();
        tapeSatR_.reset();

        const float tuneRatio = semitonesToRatio(params.tuneSemitones) * pitchMultiplier;
        const float decayScale = 0.35f + params.decay * 1.65f;
        const float spread = clampf(params.flamSpread, 0.0f, 1.0f);
        const float drive = clampf(params.drive, 0.0f, 1.0f);

        std::array<float, kNumModes> ratios{};
        std::array<float, kNumModes> initAmps{};
        std::array<float, kNumModes> decayMults{};
        float baseFreq = 240.0f;
        float baseDecaySec = 1.6f;

        cascadeStrength_ = 0.25f;
        cascadeRate_ = 1.0f / (0.18f * sr_);
        shimmerGain_ = 0.30f;
        bowMode_ = false;

        switch (mode)
        {
            case Mode::AnvilSlam:
                baseFreq = 310.0f;
                baseDecaySec = 1.45f;
                ratios = { 1.00f, 1.47f, 2.09f, 2.56f, 3.18f, 3.89f, 4.61f, 5.42f, 6.37f, 7.29f, 8.64f, 10.12f };
                initAmps = { 0.85f, 0.92f, 0.78f, 0.88f, 0.72f, 0.68f, 0.60f, 0.54f, 0.45f, 0.40f, 0.34f, 0.28f };
                decayMults = { 0.75f, 0.85f, 1.00f, 0.92f, 0.88f, 0.82f, 0.70f, 0.64f, 0.56f, 0.48f, 0.40f, 0.34f };
                cascadeStrength_ = 0.32f + 0.40f * drive;
                cascadeRate_ = 1.0f / (0.09f * sr_);
                shimmerGain_ = 0.38f;
                break;

            case Mode::ScrapyardPipe:
                baseFreq = (params.character == VoiceCharacter::Alternate) ? 430.0f : 185.0f;
                baseDecaySec = 1.15f;
                ratios = { 1.00f, 1.32f, 1.88f, 2.74f, 3.41f, 4.19f, 5.05f, 5.91f, 6.83f, 7.92f, 9.15f, 11.04f };
                initAmps = { 0.95f, 0.82f, 0.76f, 0.72f, 0.62f, 0.55f, 0.48f, 0.44f, 0.38f, 0.34f, 0.28f, 0.22f };
                decayMults = { 0.95f, 0.88f, 0.82f, 0.76f, 0.68f, 0.62f, 0.55f, 0.48f, 0.42f, 0.36f, 0.30f, 0.25f };
                cascadeStrength_ = 0.38f + 0.45f * drive;
                cascadeRate_ = 1.0f / (0.11f * sr_);
                shimmerGain_ = 0.42f;
                break;

            case Mode::GongSwell:
                baseFreq = 78.0f;
                baseDecaySec = 3.80f;
                // Dense Tam-Tam beating cluster with Föppl-von Kármán shimmer bloom
                ratios = { 1.00f, 1.03f, 1.54f, 1.61f, 2.27f, 2.38f, 3.31f, 3.49f, 4.78f, 5.14f, 6.92f, 8.85f };
                initAmps = { 1.00f, 0.92f, 0.72f, 0.68f, 0.45f, 0.42f, 0.22f, 0.20f, 0.14f, 0.12f, 0.08f, 0.06f };
                decayMults = { 1.00f, 0.96f, 0.92f, 0.90f, 0.88f, 0.85f, 0.95f, 0.92f, 0.88f, 0.84f, 0.78f, 0.72f };
                cascadeStrength_ = 0.95f + 0.65f * drive;
                cascadeRate_ = 1.0f / (0.42f * sr_);
                shimmerGain_ = 0.95f;
                break;

            case Mode::BowedMetal:
                baseFreq = 196.0f;
                baseDecaySec = 2.65f;
                bowMode_ = true;
                ratios = { 1.00f, 1.51f, 2.17f, 2.94f, 3.63f, 4.48f, 5.33f, 6.29f, 7.41f, 8.52f, 9.77f, 11.45f };
                initAmps = { 0.45f, 0.58f, 0.72f, 0.84f, 0.78f, 0.70f, 0.65f, 0.56f, 0.48f, 0.42f, 0.34f, 0.28f };
                decayMults = { 0.92f, 0.96f, 1.00f, 0.98f, 0.94f, 0.90f, 0.85f, 0.80f, 0.74f, 0.68f, 0.60f, 0.52f };
                cascadeStrength_ = 0.55f + 0.45f * drive;
                cascadeRate_ = 1.0f / (0.30f * sr_);
                shimmerGain_ = 0.50f;
                break;
        }

        const float f0 = clampf(baseFreq * tuneRatio, 32.0f, sr_ * 0.20f);
        baseFreq_ = f0;

        for (int m = 0; m < kNumModes; ++m)
        {
            const float microDetune = 1.0f + rng_.nextBipolar() * (0.008f + 0.025f * spread);
            modes_[m].freq = f0 * ratios[m] * microDetune;
            modes_[m].phase = rng_.nextUniform() * kTwoPi;
            modes_[m].baseAmp = initAmps[m] * (0.65f + 0.55f * velocity_);
            modes_[m].env = bowMode_ ? 0.02f : modes_[m].baseAmp;
            modes_[m].bloomEnv = 0.0f;
            const float tau = std::max(0.05f, baseDecaySec * decayScale * decayMults[m]);
            modes_[m].decay = std::exp(-1.0f / (tau * sr_));

            // Stereo modal panning spread for lush 3D metallic shimmer
            const float modePos = (static_cast<float>(m) / static_cast<float>(kNumModes - 1)) * 2.0f - 1.0f;
            const float altSign = (m & 1) ? 1.0f : -1.0f;
            const float pan = clampf(params.pan + altSign * (0.20f + 0.65f * spread) * (0.4f + 0.6f * std::fabs(modePos)), -0.95f, 0.95f);
            constantPowerPan(pan, modes_[m].panL, modes_[m].panR);
        }

        // Crisp metallic strike transient + low-end industrial body thud
        strikeEnv_ = bowMode_ ? 0.0f : (0.55f + 1.05f * params.punch) * velocity_;
        strikeDecay_ = std::exp(-1.0f / ((mode == Mode::GongSwell ? 0.032f : 0.011f) * sr_));
        strikeBp_.reset();
        strikeBp_.setParams(sr_, mode == Mode::GongSwell ? 1200.0f : 3800.0f, 1.35f);

        thudPhase_ = 0.0f;
        thudFreq_ = (mode == Mode::AnvilSlam || mode == Mode::ScrapyardPipe) ? 95.0f : 62.0f;
        thudEnv_ = bowMode_ ? 0.0f : (0.35f + 0.65f * params.punch) * velocity_;
        thudDecay_ = std::exp(-1.0f / (0.048f * sr_));

        // Shimmer cascade filter (band-limited bright metallic shimmer noise)
        shimmerBp_.reset();
        shimmerBp_.setParams(sr_, clampf(f0 * 9.5f, 1800.0f, 8200.0f), 0.9f);
        lowEnergySmooth_ = 0.0f;
        cascadeBloom_ = 0.0f;

        // Bowed metal stick-slip envelope & eerie pitch LFO
        bowEnv_ = 0.0f;
        bowAttackRate_ = 1.0f / ((0.18f + 0.55f * (1.0f - params.punch)) * sr_);
        bowReleaseDecay_ = std::exp(-1.0f / ((0.45f + 1.4f * params.decay) * sr_));
        bowHoldSamples_ = static_cast<int>((0.55f + 1.85f * params.decay) * sr_);
        bowLfoPhase_ = rng_.nextUniform() * kTwoPi;
        bowFilter_.reset();
        bowFilter_.setParams(sr_, clampf(f0 * 4.2f, 700.0f, 5200.0f), 2.2f);
    }

    void processSample(float& outL, float& outR) noexcept
    {
        if (!active_)
        {
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        ++sampleCounter_;
        const float drive = params_.drive;

        float lowModeSum = 0.0f;
        float sumL = 0.0f;
        float sumR = 0.0f;
        float maxAmp = 0.0f;

        // Bowed metal friction excitation & slow eerie vibrato
        float bowPitchMod = 1.0f;
        float bowScrape = 0.0f;
        if (bowMode_)
        {
            if (!releasing_ && sampleCounter_ < bowHoldSamples_)
                bowEnv_ = std::min(1.0f, bowEnv_ + bowAttackRate_);
            else
                bowEnv_ = flushDenormal(bowEnv_ * bowReleaseDecay_);

            bowLfoPhase_ += kTwoPi * (1.6f + 2.4f * params_.flamSpread) / sr_;
            if (bowLfoPhase_ >= kTwoPi)
                bowLfoPhase_ -= kTwoPi;

            // Slow haunting dissonant pitch bend / vibrato
            bowPitchMod = 1.0f + 0.018f * std::sin(bowLfoPhase_) + 0.008f * std::sin(bowLfoPhase_ * 2.71f);
            const float rawFriction = rng_.nextBipolar() * (0.28f + 0.45f * drive);
            bowScrape = bowFilter_.process(rawFriction, SvfFilter::Type::BandPass) * bowEnv_;
        }

        // Process 12 inharmonic modes
        for (int m = 0; m < kNumModes; ++m)
        {
            auto& mode = modes_[m];
            const float freq = mode.freq * bowPitchMod;
            if (freq >= sr_ * 0.45f)
                continue;

            if (bowMode_)
            {
                // Bow excites high-Q partials gradually, peaking on mid-upper metallic harmonics
                const float target = mode.baseAmp * bowEnv_ * (0.55f + 0.45f * std::sin(bowLfoPhase_ * (0.5f + 0.13f * m) + static_cast<float>(m)));
                mode.env = flushDenormal(mode.env + (target - mode.env) * bowEnvCoeff_);
            }
            else
            {
                mode.env = flushDenormal(mode.env * mode.decay);
            }

            // Föppl-von Kármán energy cascade transfers low-mode bending energy into upper shimmer modes (m >= 5)
            float totalModeAmp = mode.env;
            if (m >= 5)
            {
                const float cascadeTarget = cascadeBloom_ * (0.14f + 0.08f * static_cast<float>(m - 5)) * cascadeStrength_;
                mode.bloomEnv += (cascadeTarget - mode.bloomEnv) * bloomEnvCoeff_;
                mode.bloomEnv = flushDenormal(mode.bloomEnv * mode.decay);
                totalModeAmp += mode.bloomEnv;
            }

            if (totalModeAmp > 1.0e-5f)
            {
                // Subtle nonlinear FM shimmer when low modes vibrate strongly (authentic gong shimmer!)
                const float fmShift = (m >= 4) ? (1.0f + 0.006f * lowEnergySmooth_ * cascadeStrength_) : 1.0f;
                mode.phase += kTwoPi * (freq * fmShift) / sr_;
                if (mode.phase >= kTwoPi)
                    mode.phase -= kTwoPi;

                const float sig = std::sin(mode.phase) * totalModeAmp;
                if (m < 4)
                    lowModeSum += sig;

                sumL += sig * mode.panL;
                sumR += sig * mode.panR;
                if (totalModeAmp > maxAmp)
                    maxAmp = totalModeAmp;
            }
        }

        // Update Föppl-von Kármán nonlinear energy cascade from low modes (cubic/quadratic plate stretching)
        const float lowInstant = std::fabs(lowModeSum);
        lowEnergySmooth_ = flushDenormal(lowEnergySmooth_ + lowEnergyCoeff_ * (lowInstant - lowEnergySmooth_));
        const float nonlinearDrive = clampf(lowEnergySmooth_ * lowEnergySmooth_ * 1.65f, 0.0f, 1.5f);
        cascadeBloom_ = flushDenormal(cascadeBloom_ + cascadeRate_ * (nonlinearDrive - cascadeBloom_));

        // Band-limited shimmer noise texture modulated by the nonlinear cascade bloom (gives real Tam-Tam sizzle!)
        const float shimmerNoise = shimmerBp_.process(rng_.nextBipolar(), SvfFilter::Type::BandPass);
        const float shimmerSig = shimmerNoise * cascadeBloom_ * shimmerGain_ * (0.28f + 0.42f * velocity_);
        const float shimmerWideL = shimmerSig * 0.85f;
        const float shimmerWideR = -shimmerSig * 0.85f; // decorrelated stereo shimmer

        // Crisp metallic strike transient + heavy low-end impact thud
        float strikeL = 0.0f, strikeR = 0.0f;
        if (strikeEnv_ > 1.0e-5f)
        {
            const float n = rng_.nextBipolar();
            const float clank = strikeBp_.process(n, SvfFilter::Type::BandPass) * strikeEnv_;
            strikeEnv_ = flushDenormal(strikeEnv_ * strikeDecay_);

            float panL = 0.707f, panR = 0.707f;
            constantPowerPan(params_.pan, panL, panR);
            strikeL = clank * panL;
            strikeR = clank * panR;
        }

        float thud = 0.0f;
        if (thudEnv_ > 1.0e-5f)
        {
            thudPhase_ += kTwoPi * thudFreq_ / sr_;
            if (thudPhase_ >= kTwoPi)
                thudPhase_ -= kTwoPi;
            thud = std::sin(thudPhase_) * thudEnv_ * 0.55f;
            thudEnv_ = flushDenormal(thudEnv_ * thudDecay_);
            thudFreq_ = std::max(38.0f, thudFreq_ * thudFreqDecay_);
        }

        float mixL = sumL * 0.17f + shimmerWideL * 0.55f + strikeL * 0.42f + thud * 0.55f + bowScrape * 0.36f;
        float mixR = sumR * 0.17f + shimmerWideR * 0.55f + strikeR * 0.42f + thud * 0.55f - bowScrape * 0.32f;

        if (drive > 0.02f)
        {
            mixL = tapeSatL_.process(mixL, drive * 0.70f);
            mixR = tapeSatR_.process(mixR, drive * 0.70f);
        }

        if (quickReleasing_)
        {
            quickFade_ = flushDenormal(quickFade_ * quickFadeCoeff_);
            if (quickFade_ < 1.0e-4f)
                active_ = false;
        }

        outL = dcL_.process(mixL * quickFade_);
        outR = dcR_.process(mixR * quickFade_);

        if (maxAmp < 2.0e-4f && strikeEnv_ < 1.0e-4f && thudEnv_ < 1.0e-4f && cascadeBloom_ < 2.0e-4f && (!bowMode_ || bowEnv_ < 2.0e-4f))
            active_ = false;
    }

private:
    struct MetallicMode
    {
        float freq = 200.0f;
        float phase = 0.0f;
        float baseAmp = 0.5f;
        float env = 0.0f;
        float bloomEnv = 0.0f;
        float decay = 0.9995f;
        float panL = 0.707f;
        float panR = 0.707f;
    };

    float sr_ = 48000.0f;
    float bowEnvCoeff_ = 0.0022f;
    float bloomEnvCoeff_ = 0.0008f;
    float lowEnergyCoeff_ = 0.003f;
    float thudFreqDecay_ = 0.9994f;
    float quickFadeCoeff_ = 0.99f;
    float quickFade_ = 1.0f;
    bool active_ = false;
    bool releasing_ = false;
    bool quickReleasing_ = false;
    bool bowMode_ = false;
    int sampleCounter_ = 0;
    Mode mode_ = Mode::AnvilSlam;
    PadParams params_{};
    float velocity_ = 1.0f;
    float baseFreq_ = 200.0f;

    std::array<MetallicMode, kNumModes> modes_{};
    FastRng rng_{};

    float cascadeStrength_ = 0.5f;
    float cascadeRate_ = 0.0001f;
    float shimmerGain_ = 0.4f;
    float lowEnergySmooth_ = 0.0f;
    float cascadeBloom_ = 0.0f;
    SvfFilter shimmerBp_;

    float strikeEnv_ = 0.0f;
    float strikeDecay_ = 0.99f;
    SvfFilter strikeBp_;

    float thudPhase_ = 0.0f;
    float thudFreq_ = 90.0f;
    float thudEnv_ = 0.0f;
    float thudDecay_ = 0.99f;

    float bowEnv_ = 0.0f;
    float bowAttackRate_ = 0.0001f;
    float bowReleaseDecay_ = 0.9999f;
    int bowHoldSamples_ = 48000;
    float bowLfoPhase_ = 0.0f;
    SvfFilter bowFilter_;

    AdaaTapeSaturator tapeSatL_;
    AdaaTapeSaturator tapeSatR_;
    DcBlocker dcL_;
    DcBlocker dcR_;
};

} // namespace impactx::dsp
