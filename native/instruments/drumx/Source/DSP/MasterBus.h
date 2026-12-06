#pragma once

#include "DspUtils.h"
#include <atomic>

namespace drumx {

// Clean Studio Master Drum Bus ("Punch, Glue & Warmth")
// Carefully gain-staged with generous headroom and zero unwanted clipping!
class MasterBus {
public:
    struct Params {
        float punch = 0.28f;      // Transient attack enhancer (0..1)
        float glueComp = 0.30f;   // Bus compressor amount (0..1)
        float compMix = 0.65f;    // Parallel NY compression blend (0..1)
        float tapeDrive = 0.14f;  // Analog tape & transformer warmth (0..1)
        float subWeight = 0.30f;  // Low-end 62Hz chest warmth (0..1)
        float outputGain = 0.88f; // Master output trim (0..1.4)
    };

    void prepare(float sampleRate) noexcept {
        sr = std::max(sampleRate, 8000.0f);

        fastAttCoeff = std::exp(-1.0f / (0.0008f * sr));
        fastRelCoeff = std::exp(-1.0f / (0.018f * sr));
        slowAttCoeff = std::exp(-1.0f / (0.018f * sr));
        slowRelCoeff = std::exp(-1.0f / (0.085f * sr));

        compAttCoeff = std::exp(-1.0f / (0.010f * sr));
        compRelCoeff = std::exp(-1.0f / (0.120f * sr));

        // True 1.5ms Lookahead Transparent Mastering Peak Limiter (supports up to 192 kHz = 288 samples)
        lookaheadSamples = std::clamp(static_cast<int>(std::lround(0.0015f * sr)), 8, kMaxLookahead - 1);
        limAttCoeff = std::exp(-1.0f / std::max(1.0f, static_cast<float>(lookaheadSamples) * 0.35f));
        limRelCoeff = std::exp(-1.0f / (0.075f * sr));
        paramSmoothCoeff = std::exp(-1.0f / (0.010f * sr));
        grMeterCoeff = std::exp(-1.0f / (0.025f * sr));

        scHpL.setParams(SvfFilter::Type::HighPass, 85.0f, 0.707f, sr);
        scHpR.setParams(SvfFilter::Type::HighPass, 85.0f, 0.707f, sr);

        satL.setSampleRate(sr);
        satR.setSampleRate(sr);
        dcL.setSampleRate(sr);
        dcR.setSampleRate(sr);

        lastSubWeight = -1.0f;
        lastTapeDrive = -1.0f;
        reset();
    }

    int getLatencySamples() const noexcept { return lookaheadSamples; }

    void reset() noexcept {
        fastEnv = slowEnv = 0.0f;
        compGrDb = 0.0f;
        limGainDb = 0.0f;
        grMeterDb = 0.0f;
        lookaheadBufL.fill(0.0f);
        lookaheadBufR.fill(0.0f);
        lookaheadPos = 0;
        sampleIndex = 0;
        dequeHead = 0;
        dequeTail = 0;
        smoothInit = false;
        scHpL.reset();
        scHpR.reset();
        headBumpL.reset();
        headBumpR.reset();
        airShelfL.reset();
        airShelfR.reset();
        satL.reset();
        satR.reset();
        dcL.reset();
        dcR.reset();
        gainReductionDb.store(0.0f, std::memory_order_relaxed);
    }

    inline void processSample(float& L, float& R, const Params& p) noexcept {
        if (!smoothInit) {
            smPunch = p.punch;
            smGlueComp = p.glueComp;
            smCompMix = p.compMix;
            smTapeDrive = p.tapeDrive;
            smSubWeight = p.subWeight;
            smOutputGain = p.outputGain;
            smoothInit = true;
        } else {
            const float oneMinus = 1.0f - paramSmoothCoeff;
            smPunch      += oneMinus * (p.punch      - smPunch);
            smGlueComp   += oneMinus * (p.glueComp   - smGlueComp);
            smCompMix    += oneMinus * (p.compMix    - smCompMix);
            smTapeDrive  += oneMinus * (p.tapeDrive  - smTapeDrive);
            smSubWeight  += oneMinus * (p.subWeight  - smSubWeight);
            smOutputGain += oneMinus * (p.outputGain - smOutputGain);
        }

        if (std::fabs(smSubWeight - lastSubWeight) > 0.0005f) {
            lastSubWeight = smSubWeight;
            float bumpDb = smSubWeight * 4.2f;
            headBumpL.setParams(SvfFilter::Type::LowShelf, 62.0f, 0.80f, sr, bumpDb);
            headBumpR.setParams(SvfFilter::Type::LowShelf, 62.0f, 0.80f, sr, bumpDb);
        }
        if (std::fabs(smTapeDrive - lastTapeDrive) > 0.0005f) {
            lastTapeDrive = smTapeDrive;
            float airDb = lerpf(0.0f, 2.0f, smTapeDrive);
            airShelfL.setParams(SvfFilter::Type::HighShelf, 10000.0f, 0.707f, sr, airDb);
            airShelfR.setParams(SvfFilter::Type::HighShelf, 10000.0f, 0.707f, sr, airDb);
        }

        // 1. Clean Transient Punch Shaper
        if (smPunch > 0.001f) {
            float absPeak = std::max(std::fabs(L), std::fabs(R));
            fastEnv = flushDenormal((absPeak > fastEnv) ? (absPeak + fastAttCoeff * (fastEnv - absPeak))
                                                        : (absPeak + fastRelCoeff * (fastEnv - absPeak)));
            slowEnv = flushDenormal((absPeak > slowEnv) ? (absPeak + slowAttCoeff * (slowEnv - absPeak))
                                                        : (absPeak + slowRelCoeff * (slowEnv - absPeak)));
            float transient = std::max(0.0f, fastEnv - slowEnv);
            float boost = 1.0f + std::min(0.65f, transient * 1.65f * smPunch);
            L *= boost;
            R *= boost;
        }

        // 2. Subtle Tape Head-Bump & Console Air
        L = airShelfL.process(headBumpL.process(L));
        R = airShelfR.process(headBumpR.process(R));

        // 3. SSL-style VCA Bus Glue Compressor (85 Hz Sidechain HPF + dB-domain smoothing + C1 soft knee)
        float dryL = L, dryR = R;
        if (smGlueComp > 0.001f) {
            float scL = scHpL.process(L);
            float scR = scHpR.process(R);
            float detector = std::max(std::fabs(scL), std::fabs(scR));

            float inDb = gainToDb(detector);
            float threshDb = lerpf(-3.0f, -20.0f, smGlueComp);
            float ratio = lerpf(2.0f, 4.5f, smGlueComp);
            constexpr float kneeDb = 6.0f;

            float overDb = inDb - threshDb;
            float targetGrDb = 0.0f;
            if (overDb > 0.5f * kneeDb) {
                targetGrDb = overDb * (1.0f - 1.0f / ratio);
            } else if (overDb > -0.5f * kneeDb) {
                float x = overDb + 0.5f * kneeDb;
                targetGrDb = (1.0f - 1.0f / ratio) * (x * x) / (2.0f * kneeDb);
            }

            const float c = (targetGrDb > compGrDb) ? compAttCoeff : compRelCoeff;
            compGrDb = flushDenormal(targetGrDb + c * (compGrDb - targetGrDb));

            float compGain = dbToGain(-compGrDb);
            float makeup = dbToGain(smGlueComp * 2.4f);
            float wetL = L * compGain * makeup;
            float wetR = R * compGain * makeup;

            L = lerpf(dryL, wetL, smCompMix);
            R = lerpf(dryR, wetR, smCompMix);

            grMeterDb = flushDenormal(grMeterCoeff * grMeterDb + (1.0f - grMeterCoeff) * (compGrDb * smCompMix));
            gainReductionDb.store(grMeterDb, std::memory_order_relaxed);
        } else {
            compGrDb = flushDenormal(compGrDb * compRelCoeff);
            grMeterDb = flushDenormal(grMeterDb * grMeterCoeff);
            gainReductionDb.store(grMeterDb, std::memory_order_relaxed);
        }

        // 4. Clean Musical Tape Warmth (ADAA1 anti-aliased)
        if (smTapeDrive > 0.001f) {
            L = satL.process(L, smTapeDrive * 0.75f);
            R = satR.process(R, smTapeDrive * 0.75f);
        }

        // 5. Master output trim + True 1.5ms Lookahead Mastering Limiter (O(1) sliding-window peak hold, dB smoothing)
        L *= smOutputGain;
        R *= smOutputGain;

        constexpr float kCeiling = 0.92f;
        const float inPeak = std::max(std::fabs(L), std::fabs(R));

        // O(1) monotonic deque max over the lookahead window [sampleIndex - lookaheadSamples + 1, sampleIndex]
        const uint64_t expireIdx = (sampleIndex >= static_cast<uint64_t>(lookaheadSamples))
                                       ? (sampleIndex - static_cast<uint64_t>(lookaheadSamples))
                                       : 0;
        while (dequeHead != dequeTail && dequeBuf[dequeHead].idx <= expireIdx && sampleIndex >= static_cast<uint64_t>(lookaheadSamples)) {
            dequeHead = (dequeHead + 1u) & kDequeMask;
        }
        while (dequeHead != dequeTail) {
            const uint32_t back = (dequeTail - 1u) & kDequeMask;
            if (dequeBuf[back].val <= inPeak)
                dequeTail = back;
            else
                break;
        }
        dequeBuf[dequeTail] = { sampleIndex, inPeak };
        dequeTail = (dequeTail + 1u) & kDequeMask;
        const float windowPeak = dequeBuf[dequeHead].val;
        ++sampleIndex;

        const float targetLimDb = (windowPeak > kCeiling) ? gainToDb(kCeiling / windowPeak) : 0.0f;
        const float lc = (targetLimDb < limGainDb) ? limAttCoeff : limRelCoeff;
        limGainDb = flushDenormal(targetLimDb + lc * (limGainDb - targetLimDb));
        const float limGain = (limGainDb < -1.0e-4f) ? dbToGain(limGainDb) : 1.0f;

        // Delay audio by lookaheadSamples while gain envelope smoothly ramps ahead of the peak
        float delayedL = lookaheadBufL[static_cast<size_t>(lookaheadPos)];
        float delayedR = lookaheadBufR[static_cast<size_t>(lookaheadPos)];
        lookaheadBufL[static_cast<size_t>(lookaheadPos)] = L;
        lookaheadBufR[static_cast<size_t>(lookaheadPos)] = R;
        if (++lookaheadPos >= lookaheadSamples) lookaheadPos = 0;

        L = dcL.process(delayedL * limGain);
        R = dcR.process(delayedR * limGain);
    }

    float getGainReductionDb() const noexcept {
        return gainReductionDb.load(std::memory_order_relaxed);
    }

private:
    static constexpr int kMaxLookahead = 512;
    static constexpr uint32_t kDequeCap = 1024;
    static constexpr uint32_t kDequeMask = kDequeCap - 1u;

    struct PeakEntry {
        uint64_t idx = 0;
        float val = 0.0f;
    };

    float sr = 44100.0f;
    float fastEnv = 0.0f, slowEnv = 0.0f;
    float fastAttCoeff = 0.9f, fastRelCoeff = 0.99f;
    float slowAttCoeff = 0.98f, slowRelCoeff = 0.999f;

    float compGrDb = 0.0f;
    float compAttCoeff = 0.98f, compRelCoeff = 0.999f;
    float limGainDb = 0.0f, limAttCoeff = 0.9f, limRelCoeff = 0.999f;
    float paramSmoothCoeff = 0.995f, grMeterCoeff = 0.999f, grMeterDb = 0.0f;
    bool smoothInit = false;
    float smPunch = 0.28f, smGlueComp = 0.30f, smCompMix = 0.65f;
    float smTapeDrive = 0.14f, smSubWeight = 0.30f, smOutputGain = 0.88f;

    int lookaheadSamples = 72;
    int lookaheadPos = 0;
    uint64_t sampleIndex = 0;
    uint32_t dequeHead = 0;
    uint32_t dequeTail = 0;
    std::array<PeakEntry, kDequeCap> dequeBuf{};
    std::array<float, kMaxLookahead> lookaheadBufL{};
    std::array<float, kMaxLookahead> lookaheadBufR{};

    float lastSubWeight = -1.0f;
    float lastTapeDrive = -1.0f;

    SvfFilter scHpL, scHpR;
    SvfFilter headBumpL, headBumpR;
    SvfFilter airShelfL, airShelfR;
    AnalogSaturator satL, satR;
    DcBlocker dcL, dcR;

    std::atomic<float> gainReductionDb{ 0.0f };
};

} // namespace drumx
