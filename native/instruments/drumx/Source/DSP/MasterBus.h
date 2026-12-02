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

        // True 1.5ms Lookahead Transparent Mastering Peak Limiter
        lookaheadSamples = std::clamp(static_cast<int>(0.0015f * sr), 8, kMaxLookahead - 1);
        limAttCoeff = std::exp(-1.0f / std::max(1.0f, static_cast<float>(lookaheadSamples) * 0.35f));
        limRelCoeff = std::exp(-1.0f / (0.075f * sr));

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

    void reset() noexcept {
        fastEnv = slowEnv = 0.0f;
        compEnv = 0.0f;
        limGain = 1.0f;
        lookaheadBufL.fill(0.0f);
        lookaheadBufR.fill(0.0f);
        lookaheadPos = 0;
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
        if (std::fabs(p.subWeight - lastSubWeight) > 0.002f) {
            lastSubWeight = p.subWeight;
            float bumpDb = p.subWeight * 4.2f;
            headBumpL.setParams(SvfFilter::Type::LowShelf, 62.0f, 0.80f, sr, bumpDb);
            headBumpR.setParams(SvfFilter::Type::LowShelf, 62.0f, 0.80f, sr, bumpDb);
        }
        if (std::fabs(p.tapeDrive - lastTapeDrive) > 0.002f) {
            lastTapeDrive = p.tapeDrive;
            float airDb = lerpf(0.0f, 2.0f, p.tapeDrive);
            airShelfL.setParams(SvfFilter::Type::HighShelf, 10000.0f, 0.707f, sr, airDb);
            airShelfR.setParams(SvfFilter::Type::HighShelf, 10000.0f, 0.707f, sr, airDb);
        }

        // 1. Clean Transient Punch Shaper
        if (p.punch > 0.005f) {
            float absPeak = std::max(std::fabs(L), std::fabs(R));
            fastEnv = (absPeak > fastEnv) ? (absPeak + fastAttCoeff * (fastEnv - absPeak))
                                          : (absPeak + fastRelCoeff * (fastEnv - absPeak));
            slowEnv = (absPeak > slowEnv) ? (absPeak + slowAttCoeff * (slowEnv - absPeak))
                                          : (absPeak + slowRelCoeff * (slowEnv - absPeak));
            float transient = std::max(0.0f, fastEnv - slowEnv);
            float boost = 1.0f + std::min(0.65f, transient * 1.65f * p.punch);
            L *= boost;
            R *= boost;
        }

        // 2. Subtle Tape Head-Bump & Console Air
        L = airShelfL.process(headBumpL.process(L));
        R = airShelfR.process(headBumpR.process(R));

        // 3. SSL-style VCA Bus Glue Compressor (85 Hz Sidechain HPF + Parallel NY Blend)
        float dryL = L, dryR = R;
        if (p.glueComp > 0.005f) {
            float scL = scHpL.process(L);
            float scR = scHpR.process(R);
            float detector = std::max(std::fabs(scL), std::fabs(scR));

            if (detector > compEnv)
                compEnv = detector + compAttCoeff * (compEnv - detector);
            else
                compEnv = detector + compRelCoeff * (compEnv - detector);
            compEnv = flushDenormal(compEnv);

            float envDb = gainToDb(compEnv);
            float threshDb = lerpf(-3.0f, -20.0f, p.glueComp);
            float ratio = lerpf(2.0f, 4.5f, p.glueComp);
            float kneeDb = 6.0f;

            float overDb = envDb - threshDb;
            float grDb = 0.0f;
            if (overDb > 0.5f * kneeDb) {
                grDb = overDb * (1.0f - 1.0f / ratio);
            } else if (overDb > -0.5f * kneeDb) {
                float x = overDb + 0.5f * kneeDb;
                grDb = (1.0f - 1.0f / ratio) * (x * x) / (2.0f * kneeDb);
            }

            float compGain = dbToGain(-grDb);
            float makeup = dbToGain(p.glueComp * 2.4f);
            float wetL = L * compGain * makeup;
            float wetR = R * compGain * makeup;

            L = lerpf(dryL, wetL, p.compMix);
            R = lerpf(dryR, wetR, p.compMix);

            float curGr = gainReductionDb.load(std::memory_order_relaxed);
            gainReductionDb.store(lerpf(curGr, grDb * p.compMix, 0.08f), std::memory_order_relaxed);
        } else {
            gainReductionDb.store(0.0f, std::memory_order_relaxed);
        }

        // 4. Clean Musical Tape Warmth
        if (p.tapeDrive > 0.005f) {
            L = satL.process(L, p.tapeDrive * 0.75f);
            R = satR.process(R, p.tapeDrive * 0.75f);
        }

        // 5. Master output trim + True 1.5ms Lookahead Mastering Limiter (100% transparent, zero clip!)
        L *= p.outputGain;
        R *= p.outputGain;

        constexpr float kCeiling = 0.92f;
        float futurePeak = std::max(std::fabs(L), std::fabs(R));
        float targetGain = (futurePeak > kCeiling) ? (kCeiling / futurePeak) : 1.0f;
        if (targetGain < limGain) {
            limGain = targetGain + limAttCoeff * (limGain - targetGain);
        } else {
            limGain = targetGain + limRelCoeff * (limGain - targetGain);
        }

        // Delay audio by lookaheadSamples while gain envelope smoothly ramps ahead of the peak
        float delayedL = lookaheadBufL[static_cast<size_t>(lookaheadPos)];
        float delayedR = lookaheadBufR[static_cast<size_t>(lookaheadPos)];
        lookaheadBufL[static_cast<size_t>(lookaheadPos)] = L;
        lookaheadBufR[static_cast<size_t>(lookaheadPos)] = R;
        if (++lookaheadPos >= lookaheadSamples) lookaheadPos = 0;

        L = dcL.process(delayedL * limGain);
        R = dcR.process(delayedR * limGain);

        // Hard safety guard only above 0.985 (should almost never be touched thanks to lookahead)
        L = clampf(L, -0.985f, 0.985f);
        R = clampf(R, -0.985f, 0.985f);
    }

    float getGainReductionDb() const noexcept {
        return gainReductionDb.load(std::memory_order_relaxed);
    }

private:
    static constexpr int kMaxLookahead = 256;
    float sr = 44100.0f;
    float fastEnv = 0.0f, slowEnv = 0.0f;
    float fastAttCoeff = 0.9f, fastRelCoeff = 0.99f;
    float slowAttCoeff = 0.98f, slowRelCoeff = 0.999f;

    float compEnv = 0.0f;
    float compAttCoeff = 0.98f, compRelCoeff = 0.999f;
    float limGain = 1.0f, limAttCoeff = 0.9f, limRelCoeff = 0.999f;
    int lookaheadSamples = 64;
    int lookaheadPos = 0;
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
