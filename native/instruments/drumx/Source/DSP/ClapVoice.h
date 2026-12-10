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
        tailHpL.reset();
        tailHpR.reset();
        roomLowPassL.reset();
        roomLowPassR.reset();
    }

    void reset() override {
        DrumVoice::reset();
        for (auto& h : hands) {
            h.env = 0.0f;
            h.delaySamples = 0;
            h.triggered = false;
            h.cavityBp.reset();
            h.skinBp.reset();
        }
        tailBp.reset();
        tailHpL.reset();
        tailHpR.reset();
        roomLowPassL.reset();
        roomLowPassR.reset();
        tailEnv = 0.0f;
        sampleCounter = 0;
        tailDelaySamples = 0;
    }

    void trigger(float velocity, const VoiceParams& p) override {
        active = true;
        float baseVel = clampf(velocity, 0.05f, 1.0f);
        vel = clampf(baseVel * (1.0f + rng.nextGaussian() * 0.032f), 0.05f, 1.05f);
        sampleCounter = 0;

        float pitchJitter = 1.0f + rng.nextBipolar() * 0.025f;
        float cupAngle = rng.nextBipolar(); // palm cupping & angle variation
        float tuneRatio = semitonesToRatio(p.tune * 0.7f) * pitchJitter;
        // Harder claps snap slightly tighter across the hands
        float spreadMs = lerpf(4.5f, 22.0f, p.snap) * lerpf(1.16f, 0.88f, vel) * (1.0f + rng.nextBipolar() * 0.10f);

        static constexpr float baseOffsets[kNumHands] = { 0.0f, 0.34f, 0.67f, 0.96f, 1.18f };
        static constexpr float basePans[kNumHands]    = { -0.42f, 0.36f, -0.18f, 0.48f, 0.0f };
        static constexpr float palmRatios[kNumHands]  = { 0.88f, 1.08f, 0.96f, 1.15f, 1.00f };

        float velTone = clampf(p.tone * (0.55f + 0.55f * vel) + 0.08f * cupAngle, 0.05f, 1.0f);
        skinVelScale = 0.55f + 0.60f * vel;

        for (size_t i = 0; i < kNumHands; ++i) {
            float jitterMs = (i == 0) ? 0.0f : rng.nextBipolar() * (spreadMs * 0.18f);
            float offsetMs = std::max(0.0f, baseOffsets[i] * spreadMs + jitterMs);
            hands[i].delaySamples = static_cast<int>(offsetMs * 0.001f * sr);
            hands[i].triggered = false;
            hands[i].env = 0.0f;
            hands[i].gain = (i == kNumHands - 1) ? (0.88f + 0.08f * rng.nextUnipolar()) : (0.52f + 0.24f * rng.nextUnipolar());
            hands[i].pan = clampf(basePans[i] * (0.35f + 0.55f * p.snap) + rng.nextBipolar() * 0.08f, -0.85f, 0.85f);

            float palmMs = lerpf(7.5f, 16.0f, p.body) * lerpf(1.18f, 0.86f, vel) * (1.0f + rng.nextBipolar() * 0.12f);
            hands[i].decayCoeff = std::exp(-1.0f / (palmMs * 0.001f * sr));

            float handPitch = palmRatios[i] * (1.0f + rng.nextBipolar() * 0.045f);
            float cavityHz = clampf(lerpf(820.0f, 1440.0f, velTone) * handPitch * tuneRatio, 450.0f, 3200.0f);
            float skinHz   = clampf(lerpf(1800.0f, 5400.0f, velTone) * handPitch * tuneRatio, 1000.0f, 9500.0f);
            hands[i].cavityBp.setParams(SvfFilter::Type::BandPass, cavityHz, lerpf(1.6f, 3.0f, p.body) * (1.0f + 0.15f * cupAngle), sr);
            hands[i].skinBp.setParams(SvfFilter::Type::BandPass, skinHz, 1.15f, sr);
        }

        tailDelaySamples = hands[kNumHands - 2].delaySamples;
        tailEnv = 0.0f;
        float tailSec = lerpf(0.09f, 0.46f, p.decay) * (1.0f + rng.nextBipolar() * 0.06f);
        tailDecayCoeff = std::exp(-6.907755f / (tailSec * sr));

        float tailCenter = clampf(lerpf(1050.0f, 2600.0f, velTone) * tuneRatio, 600.0f, 5500.0f);
        tailBp.setParams(SvfFilter::Type::BandPass, tailCenter, 0.85f, sr);
        tailHpL.setParams(SvfFilter::Type::HighPass, 380.0f, 0.707f, sr);
        tailHpR.setParams(SvfFilter::Type::HighPass, 380.0f, 0.707f, sr);
        const float roomLpHz = lerpf(2400.0f, 10200.0f, velTone);
        roomLowPassL.setParams(SvfFilter::Type::LowPass, roomLpHz, 0.707f, sr);
        roomLowPassR.setParams(SvfFilter::Type::LowPass, roomLpHz, 0.707f, sr);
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
                float n = rng.nextGaussian() * noiseSrScale;
                float cav = h.cavityBp.process(n * h.env) * (1.25f + 1.45f * p.body);
                float skin = h.skinBp.process(n * h.env) * (0.85f + 1.10f * p.tone) * skinVelScale;
                float sig = cav + skin;

                float panL = 0.5f * (1.0f - h.pan);
                float panR = 0.5f * (1.0f + h.pan);
                sumL += sig * panL * 1.45f;
                sumR += sig * panR * 1.45f;

                h.env = flushDenormal(h.env * h.decayCoeff);
            }
        }

        if (sampleCounter == tailDelaySamples) {
            tailEnv = vel * (0.68f + 0.52f * p.pitchEnv);
        }

        if (tailEnv > 1.0e-4f) {
            float nL = rng.nextGaussian() * noiseSrScale;
            float nR = rng.nextGaussian() * noiseSrScale;
            float tCore = tailBp.process(0.5f * (nL + nR) * tailEnv);
            float tAirL = roomLowPassL.process(tailHpL.process(nL * tailEnv));
            float tAirR = roomLowPassR.process(tailHpR.process(nR * tailEnv));

            float slapAmt = 0.55f + 0.75f * p.pitchEnv;
            sumL += (tCore * 0.95f + tAirL * 0.35f) * slapAmt;
            sumR += (tCore * 0.95f + tAirR * 0.35f) * slapAmt;

            tailEnv = flushDenormal(tailEnv * tailDecayCoeff);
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
    SvfFilter tailBp, tailHpL, tailHpR, roomLowPassL, roomLowPassR;

    float vel = 1.0f;
    float skinVelScale = 1.0f;
    int sampleCounter = 0;
    int tailDelaySamples = 0;
    float tailEnv = 0.0f;
    float tailDecayCoeff = 0.999f;
};

} // namespace drumx
