#pragma once

#include "DspUtils.h"
#include "../synth/ImpactTypes.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

namespace impactx::dsp
{

// 8x8 Householder FDN Scoring Stage / Hangar Reverb
// Uses power-of-two bitmasked delay buffers, Cubic Hermite fractional interpolation,
// SR-invariant LFO modulation depth in ms, and per-sample delay/feedback smoothing.
class ScoringStageReverb
{
public:
    static constexpr int kNumLines = 8;

    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        paramSmoothCoeff_ = std::exp(-1.0f / (0.015f * sr_));
        // SR-invariant modulation depth: 0.0458 ms (~2.2 samples at 48 kHz)
        modDepthSamples_ = 0.00004583f * sr_;

        // Power-of-two pre-delay buffer (~90 ms max up to 192+ kHz)
        const uint32_t preNeeded = static_cast<uint32_t>(sr_ * 0.09f) + 16u;
        preSize_ = nextPowerOfTwo(preNeeded);
        preMask_ = preSize_ - 1u;
        preDelayL_.assign(preSize_, 0.0f);
        preDelayR_.assign(preSize_, 0.0f);

        // Power-of-two FDN delay lines (~200 ms max up to 192+ kHz)
        const uint32_t lineNeeded = static_cast<uint32_t>(sr_ * 0.21f) + 32u;
        lineSize_ = nextPowerOfTwo(lineNeeded);
        lineMask_ = lineSize_ - 1u;
        for (int i = 0; i < kNumLines; ++i)
            lines_[static_cast<size_t>(i)].assign(lineSize_, 0.0f);

        lowWarmthL_.setParams(sr_, 165.0f, 1.2f, 0.75f);
        lowWarmthR_.setParams(sr_, 165.0f, 1.2f, 0.75f);
        dcL_.prepare(sr_, 42.0f);
        dcR_.prepare(sr_, 42.0f);

        reset();
        setSpace(StageSpace::ScoringStage, 0.55f);
    }

    void reset() noexcept
    {
        std::fill(preDelayL_.begin(), preDelayL_.end(), 0.0f);
        std::fill(preDelayR_.begin(), preDelayR_.end(), 0.0f);
        preWrite_ = 0u;
        for (int i = 0; i < kNumLines; ++i)
        {
            const size_t ui = static_cast<size_t>(i);
            std::fill(lines_[ui].begin(), lines_[ui].end(), 0.0f);
            writeIdx_[ui] = 0u;
            dampState_[ui] = 0.0f;
            modPhase_[ui] = static_cast<float>(i) * (kTwoPi / static_cast<float>(kNumLines));
        }
        lowWarmthL_.reset();
        lowWarmthR_.reset();
        dcL_.reset();
        dcR_.reset();
        smoothInit_ = false;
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

        const float clampedSize = clampf(sizeParam, 0.0f, 1.0f);
        const float sz = 0.55f + clampedSize * 0.78f;
        const float rt60 = clampf(rt60Base * (0.52f + clampedSize * 0.95f), 0.35f, 8.5f);

        const float maxPreDelay = static_cast<float>(preSize_ > 8u ? preSize_ - 4u : 4u);
        targetPreDelaySamples_ = clampf(preDelayMs * 0.001f * sr_, 2.0f, maxPreDelay);
        targetDampCoeff_ = clampf(1.0f - std::exp(-kTwoPi * std::min(dampHz, sr_ * 0.45f) / sr_), 0.005f, 0.99f);

        const float maxDelay = static_cast<float>(lineSize_ > 16u ? lineSize_ - 8u : 16u);
        for (int i = 0; i < kNumLines; ++i)
        {
            const size_t ui = static_cast<size_t>(i);
            const float delaySec = (kBaseMs[ui] * spaceScale * sz) * 0.001f;
            targetDelaySamples_[ui] = clampf(delaySec * sr_, 16.0f, maxDelay);
            // Per-line exact RT60 feedback gain: g = 10^(-3 * delaySec / rt60)
            targetFeedbackGain_[ui] = clampf(std::pow(10.0f, -3.0f * delaySec / rt60), 0.15f, 0.972f);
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

        if (!smoothInit_)
        {
            smPreDelaySamples_ = targetPreDelaySamples_;
            smDampCoeff_ = targetDampCoeff_;
            smDelaySamples_ = targetDelaySamples_;
            smFeedbackGain_ = targetFeedbackGain_;
            smoothInit_ = true;
        }
        else
        {
            const float oneMinus = 1.0f - paramSmoothCoeff_;
            smPreDelaySamples_ += oneMinus * (targetPreDelaySamples_ - smPreDelaySamples_);
            smDampCoeff_ += oneMinus * (targetDampCoeff_ - smDampCoeff_);
            for (int i = 0; i < kNumLines; ++i)
            {
                const size_t ui = static_cast<size_t>(i);
                smDelaySamples_[ui] += oneMinus * (targetDelaySamples_[ui] - smDelaySamples_[ui]);
                smFeedbackGain_[ui] += oneMinus * (targetFeedbackGain_[ui] - smFeedbackGain_[ui]);
            }
        }

        // Pre-delay (Cubic Hermite + power-of-two bitmask)
        preDelayL_[preWrite_] = inL;
        preDelayR_[preWrite_] = inR;
        const float pdL = readHermite(preDelayL_.data(), preMask_, preWrite_, smPreDelaySamples_);
        const float pdR = readHermite(preDelayR_.data(), preMask_, preWrite_, smPreDelaySamples_);
        preWrite_ = (preWrite_ + 1u) & preMask_;

        // Read from 8 modulated delay lines (Cubic Hermite + bitmask + SR-invariant mod depth)
        std::array<float, kNumLines> x{};
        float sum = 0.0f;
        const float maxD = static_cast<float>(lineSize_ - 4u);

        for (int i = 0; i < kNumLines; ++i)
        {
            const size_t ui = static_cast<size_t>(i);
            float modOffset = 0.0f;
            if (i & 1)
            {
                modPhase_[ui] += kTwoPi * (0.27f + 0.09f * static_cast<float>(i)) / sr_;
                if (modPhase_[ui] >= kTwoPi)
                    modPhase_[ui] -= kTwoPi;
                modOffset = std::sin(modPhase_[ui]) * modDepthSamples_;
            }

            const float delay = clampf(smDelaySamples_[ui] + modOffset, 4.0f, maxD);
            const float raw = readHermite(lines_[ui].data(), lineMask_, writeIdx_[ui], delay);

            // One-pole HF damping inside feedback loop
            dampState_[ui] = flushDenormal(dampState_[ui] + smDampCoeff_ * (raw - dampState_[ui]));
            x[ui] = dampState_[ui];
            sum += x[ui];
        }

        // Orthogonal 8x8 Householder reflection matrix: H*x = x - (2/N) * sum(x)
        const float householderTerm = 0.25f * sum;

        static constexpr std::array<float, kNumLines> kInSign = { 1.0f, -1.0f, 1.0f, -1.0f, -1.0f, 1.0f, -1.0f, 1.0f };
        for (int i = 0; i < kNumLines; ++i)
        {
            const size_t ui = static_cast<size_t>(i);
            const float fb = (x[ui] - householderTerm) * smFeedbackGain_[ui];
            const float inj = ((i & 1) == 0 ? pdL : pdR) * 0.28f * kInSign[ui];
            lines_[ui][writeIdx_[ui]] = flushDenormal(fb + inj);
            writeIdx_[ui] = (writeIdx_[ui] + 1u) & lineMask_;
        }

        const float tapL = (x[0] + x[2] - x[4] + x[6]) * 0.34f;
        const float tapR = (x[1] - x[3] + x[5] + x[7]) * 0.34f;

        wetL = dcL_.process(lowWarmthL_.process(tapL));
        wetR = dcR_.process(lowWarmthR_.process(tapR));
    }

private:
    static inline uint32_t nextPowerOfTwo(uint32_t n) noexcept
    {
        uint32_t p = 64u;
        while (p < n && p < (1u << 20))
            p <<= 1u;
        return p;
    }

    static inline float readHermite(const float* buf, uint32_t mask, uint32_t wPos, float delaySamp) noexcept
    {
        const float rPos = static_cast<float>(wPos) - delaySamp;
        const int idx0 = static_cast<int>(std::floor(rPos));
        const float frac = rPos - static_cast<float>(idx0);
        const uint32_t i0 = static_cast<uint32_t>(idx0);
        const float xm1 = buf[(i0 - 1u) & mask];
        const float x0  = buf[i0 & mask];
        const float x1  = buf[(i0 + 1u) & mask];
        const float x2  = buf[(i0 + 2u) & mask];
        const float c0 = x0;
        const float c1 = 0.5f * (x1 - xm1);
        const float c2 = xm1 - 2.5f * x0 + 2.0f * x1 - 0.5f * x2;
        const float c3 = 0.5f * (x2 - xm1) + 1.5f * (x0 - x1);
        return ((c3 * frac + c2) * frac + c1) * frac + c0;
    }

    float sr_ = 48000.0f;
    float paramSmoothCoeff_ = 0.998f;
    float modDepthSamples_ = 2.2f;
    bool smoothInit_ = false;

    uint32_t preSize_ = 4096u;
    uint32_t preMask_ = 4095u;
    uint32_t preWrite_ = 0u;
    float targetPreDelaySamples_ = 512.0f;
    float smPreDelaySamples_ = 512.0f;
    std::vector<float> preDelayL_;
    std::vector<float> preDelayR_;

    uint32_t lineSize_ = 16384u;
    uint32_t lineMask_ = 16383u;
    std::array<std::vector<float>, kNumLines> lines_;
    std::array<uint32_t, kNumLines> writeIdx_{};
    std::array<float, kNumLines> targetDelaySamples_{};
    std::array<float, kNumLines> smDelaySamples_{};
    std::array<float, kNumLines> targetFeedbackGain_{};
    std::array<float, kNumLines> smFeedbackGain_{};
    std::array<float, kNumLines> dampState_{};
    std::array<float, kNumLines> modPhase_{};
    float targetDampCoeff_ = 0.35f;
    float smDampCoeff_ = 0.35f;

    LowShelfFilter lowWarmthL_;
    LowShelfFilter lowWarmthR_;
    DcBlocker dcL_;
    DcBlocker dcR_;
};

// Master Punch Bus:
// Cytomic ZDF-SVF Sub Weight + Transient Shaper + 85 Hz SC-HPF dB-domain C1 Soft-Knee Parallel Slam Comp +
// ADAA1 Transformer Punch + Immediate SR-invariant DC Blocker + O(1) Monotonic-Deque 2.5 ms Lookahead Limiter
class MasterSlamBus
{
public:
    static constexpr int kMaxLookahead = 1024; // Supports 2.5 ms up to 384 kHz (480 samples @ 192 kHz)

    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        subMonoLp_.setCutoff(sr_, 82.0f);

        scHpL_.setParams(sr_, 85.0f, 0.707f);
        scHpR_.setParams(sr_, 85.0f, 0.707f);
        xformerDcL_.prepare(sr_, 16.0f);
        xformerDcR_.prepare(sr_, 16.0f);
        outDcL_.prepare(sr_, 8.0f);
        outDcR_.prepare(sr_, 8.0f);

        // Per-sample parameter smoother (10 ms)
        paramSmoothCoeff_ = std::exp(-1.0f / (0.010f * sr_));

        // Transient envelope coefficients
        fastAtk_ = 1.0f - std::exp(-1.0f / (0.0015f * sr_));
        fastRel_ = 1.0f - std::exp(-1.0f / (0.025f * sr_));
        slowAtk_ = 1.0f - std::exp(-1.0f / (0.028f * sr_));
        slowRel_ = 1.0f - std::exp(-1.0f / (0.140f * sr_));

        // dB-domain compressor smoothing coefficients
        compAttCoeff_ = std::exp(-1.0f / (0.004f * sr_));
        compRelCoeff_ = std::exp(-1.0f / (0.110f * sr_));

        // True 2.5 ms lookahead peak limiter (O(1) monotonic deque, dB-domain smoothing)
        lookaheadSamples_ = std::clamp(static_cast<int>(std::lround(0.0025f * sr_)), 16, kMaxLookahead - 1);
        limAttCoeff_ = std::exp(-1.0f / std::max(1.0f, static_cast<float>(lookaheadSamples_) * 0.30f));
        limRelCoeff_ = std::exp(-1.0f / (0.095f * sr_));

        cachedSubWeight_ = -1.0f;
        reset();
        updateSubWeight(0.45f);
    }

    int getLatencySamples() const noexcept { return lookaheadSamples_; }

    void reset() noexcept
    {
        subShelfL_.reset();
        subShelfR_.reset();
        subMonoLp_.reset();
        scHpL_.reset();
        scHpR_.reset();
        xformerL_.reset();
        xformerR_.reset();
        xformerDcL_.reset();
        xformerDcR_.reset();
        outDcL_.reset();
        outDcR_.reset();

        fastEnv_ = 0.0f;
        slowEnv_ = 0.0f;
        compGrDb_ = 0.0f;
        limGainDb_ = 0.0f;
        lastGainReductionDb_ = 0.0f;
        smoothInit_ = false;
        cachedSubWeight_ = -1.0f;

        lookaheadL_.fill(0.0f);
        lookaheadR_.fill(0.0f);
        lookaheadPos_ = 0;
        sampleIndex_ = 0;
        dequeHead_ = 0;
        dequeTail_ = 0;
    }

    void updateSubWeight(float subWeight) noexcept
    {
        if (std::fabs(subWeight - cachedSubWeight_) > 0.0005f)
        {
            cachedSubWeight_ = subWeight;
            const float gainDb = clampf(subWeight, 0.0f, 1.0f) * 3.8f;
            subShelfL_.setParams(sr_, 50.0f, gainDb, 0.72f);
            subShelfR_.setParams(sr_, 50.0f, gainDb, 0.72f);
        }
    }

    float getLimiterGainReductionDb() const noexcept { return lastGainReductionDb_; }

    void processSample(float& ioL, float& ioR, const MasterParams& params) noexcept
    {
        if (!smoothInit_)
        {
            smSubWeight_ = clampf(params.subWeight, 0.0f, 1.0f);
            smSlamComp_ = clampf(params.slamComp, 0.0f, 1.0f);
            smOutputGain_ = clampf(params.outputGain, 0.0f, 1.0f);
            smoothInit_ = true;
        }
        else
        {
            const float oneMinus = 1.0f - paramSmoothCoeff_;
            smSubWeight_  += oneMinus * (clampf(params.subWeight, 0.0f, 1.0f) - smSubWeight_);
            smSlamComp_   += oneMinus * (clampf(params.slamComp, 0.0f, 1.0f) - smSlamComp_);
            smOutputGain_ += oneMinus * (clampf(params.outputGain, 0.0f, 1.0f) - smOutputGain_);
        }

        updateSubWeight(smSubWeight_);

        // 1. Cytomic ZDF-SVF Sub Weight low-shelf boost + low-end mono tightening (< 82 Hz)
        float l = subShelfL_.process(ioL);
        float r = subShelfR_.process(ioR);

        const float mid = 0.5f * (l + r);
        const float side = 0.5f * (l - r);
        const float lowSide = subMonoLp_.process(side);
        const float cleanSide = side - lowSide * 0.78f;
        l = mid + cleanSide;
        r = mid - cleanSide;

        // 2. Clean Transient Shaper
        const float peakAbs = std::max(std::fabs(l), std::fabs(r));
        fastEnv_ = flushDenormal(fastEnv_ + ((peakAbs > fastEnv_) ? fastAtk_ : fastRel_) * (peakAbs - fastEnv_));
        slowEnv_ = flushDenormal(slowEnv_ + ((peakAbs > slowEnv_) ? slowAtk_ : slowRel_) * (peakAbs - slowEnv_));
        const float transientDelta = std::max(0.0f, fastEnv_ - slowEnv_);
        const float transientBoost = 1.0f + clampf(transientDelta * 0.85f * smSlamComp_, 0.0f, 0.24f);
        l *= transientBoost;
        r *= transientBoost;

        // 3. Musical Parallel Slam Compressor (85 Hz SC-HPF + dB-domain smoothing + 6 dB C1 quadratic soft knee)
        const float scL = scHpL_.process(l, SvfFilter::Type::HighPass);
        const float scR = scHpR_.process(r, SvfFilter::Type::HighPass);
        const float detector = std::max(std::fabs(scL), std::fabs(scR));
        const float inDb = gainToDb(detector);
        constexpr float kThreshDb = -9.4f; // ~0.34 linear
        constexpr float kRatio = 4.0f;
        constexpr float kKneeDb = 6.0f;

        const float overDb = inDb - kThreshDb;
        float targetGrDb = 0.0f;
        if (overDb > 0.5f * kKneeDb)
        {
            targetGrDb = overDb * (1.0f - 1.0f / kRatio);
        }
        else if (overDb > -0.5f * kKneeDb)
        {
            const float x = overDb + 0.5f * kKneeDb;
            targetGrDb = (1.0f - 1.0f / kRatio) * (x * x) / (2.0f * kKneeDb);
        }
        const float cc = (targetGrDb > compGrDb_) ? compAttCoeff_ : compRelCoeff_;
        compGrDb_ = flushDenormal(targetGrDb + cc * (compGrDb_ - targetGrDb));

        const float compGain = (compGrDb_ > 1.0e-4f) ? dbToGain(-compGrDb_) : 1.0f;
        const float makeup = 1.0f + smSlamComp_ * 0.42f;
        const float compL = l * compGain * makeup;
        const float compR = r * compGain * makeup;
        l = lerpf(l, compL, smSlamComp_ * 0.55f);
        r = lerpf(r, compR, smSlamComp_ * 0.55f);

        // 4. ADAA1 Asymmetric Transformer Glue + Immediate SR-invariant DC Blocker
        const float xformerAmt = 0.06f + 0.22f * smSlamComp_;
        l = xformerDcL_.process(xformerL_.process(l, xformerAmt));
        r = xformerDcR_.process(xformerR_.process(r, xformerAmt));

        // 5. Master Output Trim (aligned with UI: -36 dB .. +6 dB, 0.857 = 0 dB unity)
        const float outGain = (smOutputGain_ <= 0.001f)
                                  ? 0.0f
                                  : dbToGain(-36.0f + 42.0f * smOutputGain_);
        l *= outGain;
        r *= outGain;

        // 6. O(1) Monotonic-Deque Sliding-Window 2.5 ms Lookahead Peak Limiter (dB-domain smoothing)
        constexpr float kCeiling = 0.891f; // -1.0 dBFS
        const float inPeak = std::max(std::fabs(l), std::fabs(r));

        const uint64_t expireIdx = (sampleIndex_ >= static_cast<uint64_t>(lookaheadSamples_))
                                       ? (sampleIndex_ - static_cast<uint64_t>(lookaheadSamples_))
                                       : 0u;
        while (dequeHead_ != dequeTail_ && dequeBuf_[dequeHead_].idx <= expireIdx && sampleIndex_ >= static_cast<uint64_t>(lookaheadSamples_))
        {
            dequeHead_ = (dequeHead_ + 1u) & kDequeMask;
        }
        while (dequeHead_ != dequeTail_)
        {
            const uint32_t back = (dequeTail_ - 1u) & kDequeMask;
            if (dequeBuf_[back].val <= inPeak)
                dequeTail_ = back;
            else
                break;
        }
        dequeBuf_[dequeTail_] = { sampleIndex_, inPeak };
        dequeTail_ = (dequeTail_ + 1u) & kDequeMask;
        const float windowMax = dequeBuf_[dequeHead_].val;
        ++sampleIndex_;

        const float delL = lookaheadL_[static_cast<size_t>(lookaheadPos_)];
        const float delR = lookaheadR_[static_cast<size_t>(lookaheadPos_)];
        lookaheadL_[static_cast<size_t>(lookaheadPos_)] = l;
        lookaheadR_[static_cast<size_t>(lookaheadPos_)] = r;
        if (++lookaheadPos_ >= lookaheadSamples_)
            lookaheadPos_ = 0;

        float targetLimDb = (windowMax > kCeiling) ? gainToDb(kCeiling / windowMax) : 0.0f;
        const float lc = (targetLimDb < limGainDb_) ? limAttCoeff_ : limRelCoeff_;
        limGainDb_ = flushDenormal(targetLimDb + lc * (limGainDb_ - targetLimDb));

        // Ensure exiting delayed sample never overshoots ceiling
        const float delPeak = std::max(std::fabs(delL), std::fabs(delR));
        if (delPeak > kCeiling)
        {
            const float neededDb = gainToDb(kCeiling / delPeak);
            if (limGainDb_ > neededDb)
                limGainDb_ = neededDb;
        }

        const float limGain = (limGainDb_ < -1.0e-4f) ? dbToGain(limGainDb_) : 1.0f;
        lastGainReductionDb_ = std::max(0.0f, -limGainDb_);

        // Remove any residual sub-8Hz DC from limiter gain-modulation + C1-smooth safety ceiling (< 0.95)
        auto safeCeilingC1 = [](float x) noexcept -> float
        {
            constexpr float kKnee = 0.895f;
            constexpr float kHead = 0.055f; // asymptote at 0.950f
            const float ax = std::fabs(x);
            if (ax <= kKnee)
                return x;
            const float shaped = kKnee + kHead * std::tanh((ax - kKnee) / kHead);
            return (x >= 0.0f) ? shaped : -shaped;
        };
        ioL = safeCeilingC1(outDcL_.process(delL * limGain));
        ioR = safeCeilingC1(outDcR_.process(delR * limGain));
    }

private:
    static constexpr uint32_t kDequeCap = 1024u;
    static constexpr uint32_t kDequeMask = kDequeCap - 1u;

    struct PeakEntry
    {
        uint64_t idx = 0;
        float val = 0.0f;
    };

    float sr_ = 48000.0f;
    float paramSmoothCoeff_ = 0.997f;
    bool smoothInit_ = false;
    float smSubWeight_ = 0.45f;
    float smSlamComp_ = 0.40f;
    float smOutputGain_ = 0.84f;
    float cachedSubWeight_ = -1.0f;

    LowShelfFilter subShelfL_;
    LowShelfFilter subShelfR_;
    OnePoleLP subMonoLp_;
    SvfFilter scHpL_;
    SvfFilter scHpR_;
    AdaaTransformerPunch xformerL_;
    AdaaTransformerPunch xformerR_;
    DcBlocker xformerDcL_;
    DcBlocker xformerDcR_;
    DcBlocker outDcL_;
    DcBlocker outDcR_;

    float fastAtk_ = 0.1f, fastRel_ = 0.01f;
    float slowAtk_ = 0.01f, slowRel_ = 0.002f;
    float fastEnv_ = 0.0f, slowEnv_ = 0.0f;

    float compAttCoeff_ = 0.99f, compRelCoeff_ = 0.999f;
    float compGrDb_ = 0.0f;

    float limAttCoeff_ = 0.92f, limRelCoeff_ = 0.999f;
    float limGainDb_ = 0.0f;
    float lastGainReductionDb_ = 0.0f;

    int lookaheadSamples_ = 120;
    int lookaheadPos_ = 0;
    uint64_t sampleIndex_ = 0;
    uint32_t dequeHead_ = 0;
    uint32_t dequeTail_ = 0;
    std::array<PeakEntry, kDequeCap> dequeBuf_{};
    std::array<float, kMaxLookahead> lookaheadL_{};
    std::array<float, kMaxLookahead> lookaheadR_{};
};

} // namespace impactx::dsp
