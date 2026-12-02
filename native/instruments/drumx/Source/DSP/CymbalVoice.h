#pragma once

#include "DrumVoice.h"
#include <array>

namespace drumx {

// Physical B20 Bronze Cymbal & Hi-Hat Engine
// Silky, clean, airy bronze percussion — zero harsh FM clipping or buzz!
// Uses momentum-normalized 18-mode Mindlin/Chladni bronze plate resonators +
// clean sinusoidal phase-modulated metallic overtone cluster + stereo Gaussian bronze air shimmer.
class CymbalVoice final : public DrumVoice {
public:
    enum class Mode { ClosedHat, OpenHat, RideCrash };

    explicit CymbalVoice(Mode m = Mode::ClosedHat) : mode(m) {}

    void setMode(Mode m) noexcept { mode = m; }

    void prepare(float sampleRate) override {
        DrumVoice::prepare(sampleRate);
        for (auto& m : plateModes) m.reset();
        for (auto& ap : washAllpassL) ap.reset();
        for (auto& ap : washAllpassR) ap.reset();
        plateHpL.reset();
        plateHpR.reset();
        shimmerHp.reset();
        shimmerBp.reset();
        airShelf.reset();
        stickBp.reset();
        bodyNotch.reset();
    }

    void reset() override {
        DrumVoice::reset();
        for (auto& m : plateModes) m.reset();
        for (auto& p : fmPhase) p = 0.0f;
        shimmerEnv = 0.0f;
        washBloomEnv = 0.0f;
        stickEnv = 0.0f;
        choking = false;
        chokeGain = 1.0f;
    }

    void choke(float chokeSpeed = 1.0f) override {
        if (!active) return;
        choking = true;
        float chokeMs = 20.0f / std::max(chokeSpeed, 0.25f);
        chokeDecay = std::exp(-6.907755f / (chokeMs * 0.001f * sr));
    }

    void trigger(float velocity, const VoiceParams& p) override {
        active = true;
        choking = false;
        chokeGain = 1.0f;
        vel = clampf(velocity, 0.05f, 1.0f);

        float pitchJitter = 1.0f + rng.nextBipolar() * 0.012f;
        float tuneRatio = semitonesToRatio(p.tune) * pitchJitter;

        float basePlateHz = 780.0f;
        float decaySec = 0.08f;

        if (mode == Mode::ClosedHat) {
            basePlateHz = 980.0f * tuneRatio;
            decaySec = lerpf(0.028f, 0.135f, p.decay);
        } else if (mode == Mode::OpenHat) {
            basePlateHz = 880.0f * tuneRatio;
            decaySec = lerpf(0.24f, 1.30f, p.decay);
        } else {
            basePlateHz = 540.0f * tuneRatio;
            decaySec = lerpf(0.55f, 2.75f, p.decay);
        }

        static constexpr float kBronzeRatios[kNumModes] = {
            1.000f, 1.483f, 2.091f, 2.574f, 3.162f, 3.847f,
            4.419f, 5.182f, 5.934f, 6.817f, 7.643f, 8.591f,
            9.712f, 10.89f, 12.14f, 13.68f, 15.27f, 17.42f
        };

        float edgeWash = (mode == Mode::RideCrash) ? p.body : (0.55f + 0.45f * p.body);

        for (size_t i = 0; i < kNumModes; ++i) {
            float fi = static_cast<float>(i);
            float f = basePlateHz * kBronzeRatios[i];
            if (f > sr * 0.45f) f = sr * 0.45f - 180.0f * static_cast<float>(i % 5);
            float mDecay = decaySec / std::pow(1.0f + 0.10f * fi, 0.72f);

            float radWeight = (i < 3 && mode != Mode::RideCrash) ? 0.22f : (0.35f + 0.025f * fi);
            float bellBoost = (mode == Mode::RideCrash && (i == 2 || i == 4 || i == 6 || i == 9))
                                ? (1.0f + 1.35f * p.snap * (1.0f - 0.50f * edgeWash))
                                : 1.0f;
            float w = radWeight * bellBoost * (0.42f + 0.58f * vel) * 0.24f;
            plateModes[i].setFreqAndDecay(f, mDecay, sr, w);
        }

        // Clean high-frequency bronze partial cluster
        static constexpr float kFmBase[6] = { 1420.0f, 2012.0f, 2641.0f, 3318.0f, 4129.0f, 5284.0f };
        float fmScale = (mode == Mode::RideCrash) ? 0.85f : 1.15f;
        for (size_t i = 0; i < 6; ++i) {
            fmFreq[i] = clampf(kFmBase[i] * fmScale * tuneRatio * (1.0f + 0.05f * p.body), 450.0f, sr * 0.44f);
            fmPhase[i] = rng.nextUnipolar();
        }

        stickExciter.trigger(vel, (mode == Mode::RideCrash) ? 0.45f : 0.34f, sr, 2.2f);
        stickEnv = vel;
        stickDecayCoeff = std::exp(-1.0f / (0.0040f * sr));
        stickBp.setParams(SvfFilter::Type::BandPass,
                          clampf(lerpf(5200.0f, 10400.0f, p.tone) * std::sqrt(tuneRatio), 3200.0f, 14500.0f),
                          1.4f, sr);

        shimmerEnv = vel;
        shimmerDecayCoeff = std::exp(-6.907755f / (decaySec * sr));

        washBloomEnv = 0.0f;
        float bloomRiseMs = (mode == Mode::ClosedHat) ? 0.8f : lerpf(5.0f, 24.0f, p.pitchEnv);
        washBloomInc = 1.0f / std::max(1.0f, bloomRiseMs * 0.001f * sr);
        washDecayCoeff = std::exp(-6.907755f / (decaySec * 1.15f * sr));
        washTailEnv = vel;

        float plateHpHz = (mode == Mode::RideCrash) ? lerpf(650.0f, 1700.0f, p.tone)
                                                    : lerpf(2600.0f, 5200.0f, p.tone);
        plateHpL.setParams(SvfFilter::Type::HighPass, plateHpHz, 0.72f, sr);
        plateHpR.setParams(SvfFilter::Type::HighPass, plateHpHz, 0.72f, sr);

        float hpCut = (mode == Mode::RideCrash) ? lerpf(2200.0f, 4400.0f, p.tone)
                                                : lerpf(4400.0f, 7800.0f, p.tone);
        shimmerHp.setParams(SvfFilter::Type::HighPass, hpCut, 0.74f, sr);
        shimmerBp.setParams(SvfFilter::Type::BandPass,
                            clampf(lerpf(6400.0f, 11800.0f, p.tone), 3600.0f, 15000.0f),
                            0.65f, sr);
        airShelf.setParams(SvfFilter::Type::HighShelf, 7200.0f, 0.707f, sr, lerpf(0.5f, 5.5f, p.tone));
        bodyNotch.setParams(SvfFilter::Type::Peak, 2300.0f, 1.3f, sr, -3.0f);

        static constexpr float apCoeffsL[4] = { 0.62f, -0.55f, 0.68f, -0.47f };
        static constexpr float apCoeffsR[4] = { 0.57f, -0.64f, 0.51f, -0.66f };
        for (size_t i = 0; i < 4; ++i) {
            washAllpassL[i].setCoeff(apCoeffsL[i]);
            washAllpassR[i].setCoeff(apCoeffsR[i]);
        }
    }

    void processSample(const VoiceParams& p, float& outL, float& outR) override {
        if (!active) {
            outL = outR = 0.0f;
            return;
        }

        if (choking) {
            chokeGain *= chokeDecay;
            if (chokeGain < 1.0e-4f) {
                active = false;
                outL = outR = 0.0f;
                return;
            }
        }

        float stickImpulse = 0.0f, stickPeak = 0.0f;
        stickExciter.process(stickImpulse, stickPeak);
        float nL = rng.nextGaussian();
        float nR = rng.nextGaussian();

        // 1. Clean wood/nylon stick tip ping
        float stickPing = stickBp.process(stickPeak * 0.72f + nL * stickEnv * 0.25f)
                        * (0.25f + 0.78f * p.snap);
        stickEnv *= stickDecayCoeff;

        // 2. Cleanly excited 18-mode B20 bronze plate resonators
        float plateSumL = 0.0f;
        float plateSumR = 0.0f;
        for (size_t i = 0; i < kNumModes; ++i) {
            float mOut = plateModes[i].process(stickImpulse * 0.75f);
            if (i & 1u) {
                plateSumL += mOut * 0.60f;
                plateSumR += mOut * 0.40f;
            } else {
                plateSumL += mOut * 0.40f;
                plateSumR += mOut * 0.60f;
            }
        }
        plateSumL = plateHpL.process(plateSumL);
        plateSumR = plateHpR.process(plateSumR);

        // 3. Clean sinusoidal phase-modulated bronze shimmer (glassy, zero digital clipping!)
        float pmIndex = (0.35f + 0.85f * p.body) * (0.4f + 0.6f * shimmerEnv);
        float osc[6];
        for (size_t i = 0; i < 6; ++i) {
            fmPhase[i] += fmFreq[i] / sr;
            if (fmPhase[i] >= 1.0f) fmPhase[i] -= 1.0f;
            osc[i] = std::sin(kTwoPi * fmPhase[i]);
        }
        float metalCore = 0.0f;
        for (size_t i = 0; i < 6; ++i) {
            float mod = osc[(i + 1) % 6] * pmIndex + osc[(i + 2) % 6] * (pmIndex * 0.45f);
            metalCore += std::sin(kTwoPi * fmPhase[i] + mod);
        }
        metalCore *= (1.0f / 6.0f);

        // 4. Silky bronze air wash bloom
        washBloomEnv = std::min(1.0f, washBloomEnv + washBloomInc);
        float bloomShape = (mode == Mode::ClosedHat) ? 1.0f : (0.35f + 0.65f * washBloomEnv);
        float washFactor = (mode == Mode::RideCrash) ? (0.32f + 0.72f * p.body) : (0.52f + 0.55f * p.pitchEnv);

        float sizzleL = (metalCore * 0.42f + nL * (0.48f + 0.30f * p.pitchEnv)) * washTailEnv * bloomShape;
        float sizzleR = (metalCore * 0.42f + nR * (0.48f + 0.30f * p.pitchEnv)) * washTailEnv * bloomShape;

        for (size_t i = 0; i < 4; ++i) {
            sizzleL = washAllpassL[i].process(sizzleL);
            sizzleR = washAllpassR[i].process(sizzleR);
        }

        float monoWash = 0.5f * (sizzleL + sizzleR);
        float sideWash = 0.5f * (sizzleL - sizzleR);
        float shapedWash = shimmerHp.process(monoWash) * 0.85f + shimmerBp.process(monoWash) * 0.68f;
        shapedWash = airShelf.process(bodyNotch.process(shapedWash));

        float plateGain = (mode == Mode::RideCrash) ? (0.52f + 0.35f * (1.0f - p.body * 0.35f)) : (0.32f + 0.25f * p.body);
        float finalL = (plateSumL * plateGain + (shapedWash + sideWash * 0.35f) * washFactor + stickPing * 0.45f) * chokeGain;
        float finalR = (plateSumR * plateGain + (shapedWash - sideWash * 0.35f) * washFactor + stickPing * 0.45f) * chokeGain;

        shimmerEnv *= shimmerDecayCoeff;
        washTailEnv *= washDecayCoeff;

        applyChannelStrip(finalL, finalR, p, outL, outR);

        if (washTailEnv < 1.0e-4f && shimmerEnv < 1.0e-4f && plateModes[0].energy() < 1.0e-7f) {
            active = false;
        }
    }

private:
    static constexpr size_t kNumModes = 18;
    Mode mode = Mode::ClosedHat;

    std::array<ModalResonator, kNumModes> plateModes;
    std::array<float, 6> fmPhase{};
    std::array<float, 6> fmFreq{};
    std::array<Allpass1, 4> washAllpassL;
    std::array<Allpass1, 4> washAllpassR;

    HertzianExciter stickExciter;
    SvfFilter plateHpL, plateHpR;
    SvfFilter shimmerHp, shimmerBp, airShelf, stickBp, bodyNotch;

    float vel = 1.0f;
    float shimmerEnv = 0.0f;
    float shimmerDecayCoeff = 0.999f;
    float washTailEnv = 0.0f;
    float washDecayCoeff = 0.999f;
    float washBloomEnv = 0.0f;
    float washBloomInc = 0.01f;
    float stickEnv = 0.0f;
    float stickDecayCoeff = 0.99f;

    bool choking = false;
    float chokeGain = 1.0f;
    float chokeDecay = 0.995f;
};

} // namespace drumx
