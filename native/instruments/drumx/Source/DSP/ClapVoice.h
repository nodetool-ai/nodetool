#pragma once

#include "DrumVoice.h"
#include <array>

namespace drumx {

// Physical Multi-Hand Acoustic Clap Engine
// Clean, crisp, punchy 5-hand micro-flammed palm-cavity acoustics (zero harsh clipping).
class ClapVoice final : public DrumVoice {
public:
    static constexpr size_t kNumHands = 5;

    void prepare(float sampleRate) override {
        DrumVoice::prepare(sampleRate);
        for (auto& h : hands) {
            h.cavityBp.reset();
            h.skinBp.reset();
        }
        tailBp.reset();
        tailHp.reset();
        roomLowPass.reset();
    }

    void reset() override {
        DrumVoice::reset();
        for (auto& h : hands) {
            h.env = 0.0f;
            h.delaySamples = 0;
        }
        tailEnv = 0.0f;
        sampleCounter = 0;
    }

    void trigger(float velocity, const VoiceParams& p) override {
        active = true;
        vel = clampf(velocity, 0.05f, 1.0f);
        sampleCounter = 0;

        float tuneRatio = semitonesToRatio(p.tune * 0.7f);
        float spreadMs = lerpf(4.5f, 22.0f, p.snap);

        static constexpr float baseOffsets[kNumHands] = { 0.0f, 0.34f, 0.67f, 0.96f, 1.18f };
        static constexpr float basePans[kNumHands]    = { -0.42f, 0.36f, -0.18f, 0.48f, 0.0f };
        static constexpr float palmRatios[kNumHands]  = { 0.88f, 1.08f, 0.96f, 1.15f, 1.00f };

        for (size_t i = 0; i < kNumHands; ++i) {
            float jitterMs = (i == 0) ? 0.0f : rng.nextBipolar() * (spreadMs * 0.14f);
            float offsetMs = std::max(0.0f, baseOffsets[i] * spreadMs + jitterMs);
            hands[i].delaySamples = static_cast<int>(offsetMs * 0.001f * sr);
            hands[i].triggered = false;
            hands[i].env = 0.0f;
            hands[i].gain = (i == kNumHands - 1) ? 0.92f : (0.55f + 0.20f * rng.nextUnipolar());
            hands[i].pan = basePans[i] * (0.35f + 0.55f * p.snap);

            float palmMs = lerpf(7.5f, 16.0f, p.body);
            hands[i].decayCoeff = std::exp(-1.0f / (palmMs * 0.001f * sr));

            float cavityHz = clampf(lerpf(880.0f, 1420.0f, p.tone) * palmRatios[i] * tuneRatio, 450.0f, 3200.0f);
            float skinHz   = clampf(lerpf(2200.0f, 5200.0f, p.tone) * palmRatios[i] * tuneRatio, 1200.0f, 9500.0f);
            hands[i].cavityBp.setParams(SvfFilter::Type::BandPass, cavityHz, lerpf(1.6f, 3.0f, p.body), sr);
            hands[i].skinBp.setParams(SvfFilter::Type::BandPass, skinHz, 1.15f, sr);
        }

        tailDelaySamples = hands[kNumHands - 2].delaySamples;
        tailEnv = 0.0f;
        float tailSec = lerpf(0.09f, 0.46f, p.decay);
        tailDecayCoeff = std::exp(-6.907755f / (tailSec * sr));

        float tailCenter = clampf(lerpf(1200.0f, 2500.0f, p.tone) * tuneRatio, 600.0f, 5500.0f);
        tailBp.setParams(SvfFilter::Type::BandPass, tailCenter, 0.85f, sr);
        tailHp.setParams(SvfFilter::Type::HighPass, 380.0f, 0.707f, sr);
        roomLowPass.setParams(SvfFilter::Type::LowPass, lerpf(3600.0f, 9800.0f, p.tone), 0.707f, sr);
    }

    void processSample(const VoiceParams& p, float& outL, float& outR) override {
        if (!active) {
            outL = outR = 0.0f;
            return;
        }

        float sumL = 0.0f;
        float sumR = 0.0f;
        bool anyHandActive = false;

        for (size_t i = 0; i < kNumHands; ++i) {
            auto& h = hands[i];
            if (!h.triggered) {
                anyHandActive = true;
                if (sampleCounter >= h.delaySamples) {
                    h.triggered = true;
                    h.env = vel * h.gain;
                }
            }
            if (h.env > 1.0e-4f) {
                anyHandActive = true;
                float n = rng.nextGaussian();
                float cav = h.cavityBp.process(n * h.env) * (1.25f + 1.45f * p.body);
                float skin = h.skinBp.process(n * h.env) * (0.85f + 1.10f * p.tone);
                float sig = cav + skin;

                float panL = 0.5f * (1.0f - h.pan);
                float panR = 0.5f * (1.0f + h.pan);
                sumL += sig * panL * 1.45f;
                sumR += sig * panR * 1.45f;

                h.env *= h.decayCoeff;
            }
        }

        if (sampleCounter == tailDelaySamples) {
            tailEnv = vel * (0.68f + 0.52f * p.pitchEnv);
        }

        if (tailEnv > 1.0e-4f) {
            float nL = rng.nextGaussian();
            float nR = rng.nextGaussian();
            float tCore = tailBp.process(0.5f * (nL + nR) * tailEnv);
            float tAirL = roomLowPass.process(tailHp.process(nL * tailEnv));
            float tAirR = tailHp.process(nR * tailEnv);

            float slapAmt = 0.55f + 0.75f * p.pitchEnv;
            sumL += (tCore * 0.95f + tAirL * 0.35f) * slapAmt;
            sumR += (tCore * 0.95f + tAirR * 0.35f) * slapAmt;

            tailEnv *= tailDecayCoeff;
        }

        ++sampleCounter;

        applyChannelStrip(sumL, sumR, p, outL, outR);

        if (!anyHandActive && tailEnv < 1.0e-4f) {
            active = false;
        }
    }

private:
    struct HandClap {
        int delaySamples = 0;
        bool triggered = false;
        float env = 0.0f;
        float decayCoeff = 0.99f;
        float gain = 1.0f;
        float pan = 0.0f;
        SvfFilter cavityBp;
        SvfFilter skinBp;
    };

    std::array<HandClap, kNumHands> hands;
    SvfFilter tailBp, tailHp, roomLowPass;

    float vel = 1.0f;
    int sampleCounter = 0;
    int tailDelaySamples = 0;
    float tailEnv = 0.0f;
    float tailDecayCoeff = 0.999f;
};

} // namespace drumx
