#pragma once

#include "DspUtils.h"
#include "../synth/ImpactTypes.h"

#include <array>
#include <cmath>
#include <vector>

namespace impactx::dsp
{

// 8x8 Householder FDN Scoring Stage / Hangar Reverb
class ScoringStageReverb
{
public:
    static constexpr int kNumLines = 8;

    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);

        // Allocate generous buffers up to 192 kHz (max pre-delay 80 ms, max FDN line 180 ms)
        const size_t maxPre = static_cast<size_t>(sr_ * 0.09f) + 16;
        preDelayL_.assign(maxPre, 0.0f);
        preDelayR_.assign(maxPre, 0.0f);
        preWrite_ = 0;

        const size_t maxLine = static_cast<size_t>(sr_ * 0.19f) + 32;
        for (int i = 0; i < kNumLines; ++i)
        {
            lines_[i].assign(maxLine, 0.0f);
            writeIdx_[i] = 0;
            dampState_[i] = 0.0f;
            modPhase_[i] = static_cast<float>(i) * (kTwoPi / static_cast<float>(kNumLines));
        }

        lowWarmthL_.reset();
        lowWarmthR_.reset();
        lowWarmthL_.setParams(sr_, 165.0f, 1.2f, 0.75f);
        lowWarmthR_.setParams(sr_, 165.0f, 1.2f, 0.75f);

        dcL_.prepare(sr_, 42.0f);
        dcR_.prepare(sr_, 42.0f);

        setSpace(StageSpace::ScoringStage, 0.55f);
    }

    void reset() noexcept
    {
        std::fill(preDelayL_.begin(), preDelayL_.end(), 0.0f);
        std::fill(preDelayR_.begin(), preDelayR_.end(), 0.0f);
        for (int i = 0; i < kNumLines; ++i)
        {
            std::fill(lines_[i].begin(), lines_[i].end(), 0.0f);
            dampState_[i] = 0.0f;
        }
        lowWarmthL_.reset();
        lowWarmthR_.reset();
        dcL_.reset();
        dcR_.reset();
    }

    void setSpace(StageSpace space, float sizeParam) noexcept
    {
        // Base mutually-prime delay lengths in ms
        static constexpr std::array<float, kNumLines> kBaseMs = {
            29.3f, 34.7f, 41.9f, 47.3f, 53.9f, 61.7f, 70.1f, 79.7f
        };

        float spaceScale = 1.0f;
        float rt60Base = 1.8f;
        float preDelayMs = 16.0f;
        float dampHz = 5200.0f;

        switch (space)
        {
            case StageSpace::Studio:
                spaceScale = 0.58f;
                rt60Base = 0.85f;
                preDelayMs = 6.0f;
                dampHz = 6800.0f;
                break;
            case StageSpace::ScoringStage:
                spaceScale = 0.96f;
                rt60Base = 2.05f;
                preDelayMs = 18.0f;
                dampHz = 4800.0f;
                break;
            case StageSpace::Cathedral:
                spaceScale = 1.28f;
                rt60Base = 3.65f;
                preDelayMs = 30.0f;
                dampHz = 3600.0f;
                break;
            case StageSpace::Colosseum:
                spaceScale = 1.62f;
                rt60Base = 5.10f;
                preDelayMs = 44.0f;
                dampHz = 3100.0f;
                break;
        }

        const float sz = 0.55f + clampf(sizeParam, 0.0f, 1.0f) * 0.78f;
        const float rt60 = clampf(rt60Base * (0.52f + clampf(sizeParam, 0.0f, 1.0f) * 0.95f), 0.35f, 8.5f);
        preDelaySamples_ = std::min(static_cast<int>(preDelayL_.size()) - 2,
                                    std::max(1, static_cast<int>(preDelayMs * 0.001f * sr_)));
        dampCoeff_ = 1.0f - std::exp(-kTwoPi * dampHz / sr_);

        const int maxDelay = static_cast<int>(lines_[0].size()) - 8;
        for (int i = 0; i < kNumLines; ++i)
        {
            const float delaySec = (kBaseMs[i] * spaceScale * sz) * 0.001f;
            delaySamples_[i] = clampf(delaySec * sr_, 32.0f, static_cast<float>(maxDelay));
            // Per-line exact RT60 feedback gain: g = 10^(-3 * delaySec / rt60)
            feedbackGain_[i] = clampf(std::pow(10.0f, -3.0f * delaySec / rt60), 0.15f, 0.972f);
        }
    }

    void processSample(float inL, float inR, float& wetL, float& wetR) noexcept
    {
        if (preDelayL_.empty())
        {
            wetL = 0.0f;
            wetR = 0.0f;
            return;
        }

        // Pre-delay keeps initial drum/anvil transients crisp before the hall blooms
        const int preSize = static_cast<int>(preDelayL_.size());
        preDelayL_[preWrite_] = inL;
        preDelayR_[preWrite_] = inR;
        int preRead = preWrite_ - preDelaySamples_;
        if (preRead < 0)
            preRead += preSize;
        const float pdL = preDelayL_[preRead];
        const float pdR = preDelayR_[preRead];
        if (++preWrite_ >= preSize)
            preWrite_ = 0;

        // Read from 8 modulated delay lines
        std::array<float, kNumLines> x{};
        const int lineSize = static_cast<int>(lines_[0].size());
        float sum = 0.0f;

        for (int i = 0; i < kNumLines; ++i)
        {
            // Gentle slow LFO modulation on odd lines to eliminate metallic standing-wave ringing
            float modOffset = 0.0f;
            if (i & 1)
            {
                modPhase_[i] += kTwoPi * (0.27f + 0.09f * static_cast<float>(i)) / sr_;
                if (modPhase_[i] >= kTwoPi)
                    modPhase_[i] -= kTwoPi;
                modOffset = std::sin(modPhase_[i]) * 2.2f;
            }

            float readPos = static_cast<float>(writeIdx_[i]) - (delaySamples_[i] + modOffset);
            while (readPos < 0.0f)
                readPos += static_cast<float>(lineSize);
            while (readPos >= static_cast<float>(lineSize))
                readPos -= static_cast<float>(lineSize);

            const int idx0 = static_cast<int>(readPos);
            const int idx1 = (idx0 + 1 < lineSize) ? (idx0 + 1) : 0;
            const float frac = readPos - static_cast<float>(idx0);
            const float raw = lerpf(lines_[i][idx0], lines_[i][idx1], frac);

            // One-pole HF damping inside feedback loop
            dampState_[i] = flushDenormal(dampState_[i] + dampCoeff_ * (raw - dampState_[i]));
            x[i] = dampState_[i];
            sum += x[i];
        }

        // Orthogonal 8x8 Householder reflection matrix: H*x = x - (2/N) * sum(x)
        const float householderTerm = 0.25f * sum;

        // Inject stereo send cleanly into alternating lines with polarity decorrelation
        static constexpr std::array<float, kNumLines> kInSign = { 1.0f, -1.0f, 1.0f, -1.0f, -1.0f, 1.0f, -1.0f, 1.0f };
        for (int i = 0; i < kNumLines; ++i)
        {
            const float fb = (x[i] - householderTerm) * feedbackGain_[i];
            const float inj = ((i & 1) == 0 ? pdL : pdR) * 0.28f * kInSign[i];
            lines_[i][writeIdx_[i]] = flushDenormal(fb + inj);
            if (++writeIdx_[i] >= lineSize)
                writeIdx_[i] = 0;
        }

        // Tap stereo scoring-stage output with cinematic low-mid warmth
        const float tapL = (x[0] + x[2] - x[4] + x[6]) * 0.34f;
        const float tapR = (x[1] - x[3] + x[5] + x[7]) * 0.34f;

        wetL = dcL_.process(lowWarmthL_.process(tapL));
        wetR = dcR_.process(lowWarmthR_.process(tapR));
    }

private:
    float sr_ = 48000.0f;
    std::vector<float> preDelayL_;
    std::vector<float> preDelayR_;
    int preWrite_ = 0;
    int preDelaySamples_ = 512;

    std::array<std::vector<float>, kNumLines> lines_;
    std::array<int, kNumLines> writeIdx_{};
    std::array<float, kNumLines> delaySamples_{};
    std::array<float, kNumLines> feedbackGain_{};
    std::array<float, kNumLines> dampState_{};
    std::array<float, kNumLines> modPhase_{};
    float dampCoeff_ = 0.35f;

    LowShelfFilter lowWarmthL_;
    LowShelfFilter lowWarmthR_;
    DcBlocker dcL_;
    DcBlocker dcR_;
};

// Master Punch Bus: Sub Weight + Transient Shaper + Parallel Slam Comp + Tape/Transformer Punch + True-Peak Brickwall Limiter
class MasterSlamBus
{
public:
    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        subShelfL_.reset();
        subShelfR_.reset();
        subMonoLp_.setCutoff(sr_, 82.0f);

        // Envelope coefficients
        fastAtk_ = 1.0f - std::exp(-1.0f / (0.0015f * sr_));
        fastRel_ = 1.0f - std::exp(-1.0f / (0.025f * sr_));
        slowAtk_ = 1.0f - std::exp(-1.0f / (0.028f * sr_));
        slowRel_ = 1.0f - std::exp(-1.0f / (0.140f * sr_));

        compAtk_ = 1.0f - std::exp(-1.0f / (0.004f * sr_));
        compRel_ = 1.0f - std::exp(-1.0f / (0.110f * sr_));

        limAtk_ = 1.0f - std::exp(-1.0f / (0.0012f * sr_));
        limRel_ = 1.0f - std::exp(-1.0f / (0.095f * sr_));

        // 2.5 ms lookahead buffer for smooth, click-free true-peak limiting
        lookaheadSamples_ = std::max(16, static_cast<int>(0.0025f * sr_));
        lookaheadL_.assign(static_cast<size_t>(lookaheadSamples_), 0.0f);
        lookaheadR_.assign(static_cast<size_t>(lookaheadSamples_), 0.0f);
        lookaheadPeak_.assign(static_cast<size_t>(lookaheadSamples_), 0.0f);
        lookaheadIdx_ = 0;

        reset();
        updateSubWeight(0.45f);
    }

    void reset() noexcept
    {
        subShelfL_.reset();
        subShelfR_.reset();
        subMonoLp_.reset();
        fastEnv_ = 0.0f;
        slowEnv_ = 0.0f;
        compEnv_ = 0.0f;
        limGain_ = 1.0f;
        lastGainReductionDb_ = 0.0f;
        std::fill(lookaheadL_.begin(), lookaheadL_.end(), 0.0f);
        std::fill(lookaheadR_.begin(), lookaheadR_.end(), 0.0f);
        std::fill(lookaheadPeak_.begin(), lookaheadPeak_.end(), 0.0f);
        lookaheadIdx_ = 0;
    }

    void updateSubWeight(float subWeight) noexcept
    {
        if (std::fabs(subWeight - cachedSubWeight_) > 0.002f)
        {
            cachedSubWeight_ = subWeight;
            // Tasteful cinematic sub weight (+0..+3.8 dB at 50 Hz) without muddying or clipping
            const float gainDb = clampf(subWeight, 0.0f, 1.0f) * 3.8f;
            subShelfL_.setParams(sr_, 50.0f, gainDb, 0.72f);
            subShelfR_.setParams(sr_, 50.0f, gainDb, 0.72f);
        }
    }

    float getLimiterGainReductionDb() const noexcept { return lastGainReductionDb_; }

    void processSample(float& ioL, float& ioR, const MasterParams& params) noexcept
    {
        updateSubWeight(params.subWeight);

        // 1. Sub Weight low-shelf boost + low-end mono tightening (< 82 Hz)
        float l = subShelfL_.process(ioL);
        float r = subShelfR_.process(ioR);

        const float mid = 0.5f * (l + r);
        const float side = 0.5f * (l - r);
        const float lowSide = subMonoLp_.process(side);
        const float cleanSide = side - lowSide * 0.78f; // tighten sub stereo mud
        l = mid + cleanSide;
        r = mid - cleanSide;

        // 2. Clean Transient Shaper (subtle attack crispness without overloading peaks)
        const float peakAbs = std::max(std::fabs(l), std::fabs(r));
        fastEnv_ = flushDenormal(fastEnv_ + ((peakAbs > fastEnv_) ? fastAtk_ : fastRel_) * (peakAbs - fastEnv_));
        slowEnv_ = flushDenormal(slowEnv_ + ((peakAbs > slowEnv_) ? slowAtk_ : slowRel_) * (peakAbs - slowEnv_));
        const float transientDelta = std::max(0.0f, fastEnv_ - slowEnv_);
        const float transientBoost = 1.0f + clampf(transientDelta * 0.85f * params.slamComp, 0.0f, 0.24f);
        l *= transientBoost;
        r *= transientBoost;

        // 3. Musical Parallel Slam Compressor (4:1 punchy NY-style bus glue with clean headroom)
        const float compInput = std::max(std::fabs(l), std::fabs(r));
        compEnv_ = flushDenormal(compEnv_ + ((compInput > compEnv_) ? compAtk_ : compRel_) * (compInput - compEnv_));
        const float thresh = 0.34f;
        float compGain = 1.0f;
        if (compEnv_ > thresh)
        {
            const float overDb = gainToDb(compEnv_ / thresh);
            const float reducedDb = overDb * (1.0f - 1.0f / 4.0f);
            compGain = dbToGain(-reducedDb);
        }
        const float slamMix = clampf(params.slamComp, 0.0f, 1.0f);
        const float makeup = 1.0f + slamMix * 0.42f;
        const float compL = l * compGain * makeup;
        const float compR = r * compGain * makeup;
        l = lerpf(l, compL, slamMix * 0.55f);
        r = lerpf(r, compR, slamMix * 0.55f);

        // 4. Subtle Transformer Glue (clean analog cohesion, zero harsh clipping)
        const float xformerAmt = 0.06f + 0.22f * slamMix;
        l = transformerPunch(l, xformerAmt);
        r = transformerPunch(r, xformerAmt);

        // 5. Master Output Trim (0.85 = ~0 dB unity, range -36 dB .. +4 dB)
        const float outGain = (params.outputGain <= 0.001f)
                                  ? 0.0f
                                  : dbToGain(-36.0f + 40.0f * clampf(params.outputGain, 0.0f, 1.0f));
        l *= outGain;
        r *= outGain;

        // 6. Sliding-Window Lookahead True-Peak Limiter (ceiling -1.0 dBFS = 0.891f)
        // Guarantees the peak gain reduction is held across the ENTIRE lookahead window,
        // completely preventing lookahead release-before-peak hard-clipping buzz!
        constexpr float kCeiling = 0.891f;
        const size_t bufSize = lookaheadL_.size();
        const float delL = lookaheadL_[lookaheadIdx_];
        const float delR = lookaheadR_[lookaheadIdx_];
        lookaheadL_[lookaheadIdx_] = l;
        lookaheadR_[lookaheadIdx_] = r;
        lookaheadPeak_[lookaheadIdx_] = std::max(std::fabs(l), std::fabs(r));
        lookaheadIdx_ = (lookaheadIdx_ + 1) % bufSize;

        float windowMax = 0.0f;
        for (size_t i = 0; i < bufSize; ++i)
            if (lookaheadPeak_[i] > windowMax)
                windowMax = lookaheadPeak_[i];

        const float targetLimGain = (windowMax > kCeiling) ? (kCeiling / windowMax) : 1.0f;
        if (targetLimGain < limGain_)
        {
            // Smooth lookahead attack + immediate safety floor for exiting sample
            limGain_ = flushDenormal(limGain_ + limAtk_ * (targetLimGain - limGain_));
            const float delPeak = std::max(std::fabs(delL), std::fabs(delR));
            if (delPeak * limGain_ > kCeiling)
                limGain_ = kCeiling / delPeak;
        }
        else
        {
            limGain_ = flushDenormal(limGain_ + limRel_ * (targetLimGain - limGain_));
        }

        lastGainReductionDb_ = (limGain_ < 0.999f) ? -gainToDb(limGain_) : 0.0f;

        // Gentle soft-safety ceiling (practically transparent because limiter stays <= 0.891)
        const float outL = delL * limGain_;
        const float outR = delR * limGain_;
        ioL = (std::fabs(outL) > 0.92f) ? (0.92f * std::tanh(outL / 0.92f)) : outL;
        ioR = (std::fabs(outR) > 0.92f) ? (0.92f * std::tanh(outR / 0.92f)) : outR;
    }

private:
    float sr_ = 48000.0f;
    float cachedSubWeight_ = -1.0f;
    LowShelfFilter subShelfL_;
    LowShelfFilter subShelfR_;
    OnePoleLP subMonoLp_;

    float fastAtk_ = 0.1f, fastRel_ = 0.01f;
    float slowAtk_ = 0.01f, slowRel_ = 0.002f;
    float fastEnv_ = 0.0f, slowEnv_ = 0.0f;

    float compAtk_ = 0.05f, compRel_ = 0.002f;
    float compEnv_ = 0.0f;

    float limAtk_ = 0.02f;
    float limRel_ = 0.001f;
    float limGain_ = 1.0f;
    float lastGainReductionDb_ = 0.0f;

    int lookaheadSamples_ = 120;
    std::vector<float> lookaheadL_;
    std::vector<float> lookaheadR_;
    std::vector<float> lookaheadPeak_;
    size_t lookaheadIdx_ = 0;
};

} // namespace impactx::dsp
