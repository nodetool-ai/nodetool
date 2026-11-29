#pragma once

#include "DspUtils.h"
#include <array>

namespace drumx {

// Physical 2D Circular Membrane Modal Synthesizer
// Models Bessel-function eigenmodes J_m(alpha_mn * r / R), strike-position weights,
// air-loading & stiffness dispersion, coupled bottom-head beating, and nonlinear
// tension pitch modulation (membrane stretching on high-amplitude impacts).
template <int NumModes = 12>
class MembraneSynth {
public:
    // Bessel function zeros normalized to alpha_01 = 2.4048255577
    // Tuple: { ratio, azimuthal order m, radial zero alpha_mn }
    struct ModeSpec {
        float ratio;
        int m;
        float alpha;
        float dampingFactor; // Higher modes damp faster in real mylar drumheads
    };

    static constexpr ModeSpec kCircularModes[12] = {
        { 1.0000f, 0, 2.4048f, 1.00f }, // (0,1) Fundamental
        { 1.5933f, 1, 3.8317f, 1.22f }, // (1,1) Primary overtone (gives acoustic drum character)
        { 2.1355f, 2, 5.1356f, 1.48f }, // (2,1)
        { 2.2954f, 0, 5.5201f, 1.55f }, // (0,2) Strong at center strike
        { 2.6531f, 3, 6.3802f, 1.80f }, // (3,1)
        { 2.9173f, 1, 7.0156f, 2.05f }, // (1,2)
        { 3.1555f, 4, 7.5883f, 2.30f }, // (4,1)
        { 3.5001f, 2, 8.4172f, 2.65f }, // (2,2)
        { 3.5985f, 0, 8.6537f, 2.85f }, // (0,3)
        { 3.6474f, 5, 8.7715f, 3.10f }, // (5,1)
        { 4.0589f, 3, 9.7610f, 3.50f }, // (3,2)
        { 4.2309f, 1, 10.1735f, 3.90f } // (1,3)
    };

    void prepare(float sampleRate) noexcept {
        sr = std::max(sampleRate, 8000.0f);
        reset();
    }

    void reset() noexcept {
        for (int i = 0; i < NumModes; ++i) {
            modes[i].reset();
            baseFreqs[i] = 100.0f;
            modeWeights[i] = 0.0f;
        }
        for (auto& mode : coupledModes) { mode.reset(); }
        tensionEnv = 0.0f;
        tensionDecay = 0.999f;
        pitchModDepth = 0.0f;
        controlCounter = 0;
        coupledAmount = 0.0f;
    }

    // Approximate Bessel J_m(x) accurate enough for strike-position modal weighting
    static float besselJ(int m, float x) noexcept {
        // Series / asymptotic approximation: 8-term power series is exact for x <= 10.5
        float halfX = 0.5f * x;
        float term = 1.0f;
        for (int k = 1; k <= m; ++k) term *= halfX / static_cast<float>(k);
        float sum = term;
        float x2 = -halfX * halfX;
        for (int k = 1; k <= 14; ++k) {
            term *= x2 / static_cast<float>(k * (k + m));
            sum += term;
            if (std::fabs(term) < 1.0e-5f) break;
        }
        return sum;
    }

    // Configure membrane for a strike
    // strikePos: 0.0 = dead center, 1.0 = near rim
    // stiffness: 0.0 .. 0.15 (stretches higher partials)
    // tensionBend: semitones/ratio of instantaneous impact pitch lift (0 .. 1.5)
    void trigger(float fundamentalHz,
                 float decaySec,
                 float strikePos,
                 float velocity,
                 float stiffness,
                 float tensionBend,
                 float tensionDecayMs,
                 float resonantHeadCoupling,
                 float shellAirLoading = 0.04f) noexcept {
        float r = clampf(strikePos, 0.05f, 0.92f);
        coupledAmount = clampf(resonantHeadCoupling, 0.0f, 1.0f);
        pitchModDepth = std::max(0.0f, tensionBend) * (0.35f + 0.65f * velocity);
        tensionEnv = 1.0f;
        tensionDecay = std::exp(-1.0f / std::max(1.0f, tensionDecayMs * 0.001f * sr));
        controlCounter = 0;

        // Compute normalization so modal bank peak stays cleanly scaled regardless of NumModes
        float weightSum = 0.0f;
        for (int i = 0; i < NumModes; ++i) {
            const auto& spec = kCircularModes[i];
            float ratio = spec.ratio;
            if (i > 0) {
                ratio *= (1.0f + shellAirLoading * (1.0f / spec.ratio));
                ratio *= std::sqrt(1.0f + stiffness * ratio * ratio);
            }

            float f = clampf(fundamentalHz * ratio, 22.0f, sr * 0.44f);
            baseFreqs[static_cast<size_t>(i)] = f;

            float jVal = besselJ(spec.m, spec.alpha * r);
            float velBright = (i == 0) ? 1.0f : std::pow(clampf(velocity, 0.15f, 1.0f), 0.18f * static_cast<float>(std::min(i, 6)));
            float baseScale = (i == 0) ? 1.25f : (1.0f / std::pow(spec.ratio, 0.72f));
            float w = jVal * baseScale * velBright;
            modeWeights[static_cast<size_t>(i)] = w;
            weightSum += std::fabs(w);
        }

        float norm = 1.0f / std::max(1.25f, weightSum * 0.52f);
        for (int i = 0; i < NumModes; ++i) {
            const auto& spec = kCircularModes[i];
            size_t ui = static_cast<size_t>(i);
            float f = baseFreqs[ui];
            float w = modeWeights[ui] * norm;
            modeWeights[ui] = w;

            float modeDecay = decaySec / std::pow(spec.dampingFactor, 1.12f);
            modes[ui].setFreqAndDecay(f * (1.0f + pitchModDepth), modeDecay, sr, w);

            if (i < 4 && coupledAmount > 0.01f) {
                float detune = (i == 0) ? 1.026f : (1.0f + 0.018f * (i % 2 == 0 ? 1.0f : -1.0f));
                coupledModes[ui].setFreqAndDecay(f * detune * (1.0f + pitchModDepth * 0.7f),
                                                 modeDecay * 1.15f, sr, w * coupledAmount * 0.36f);
            }
        }
    }

    // Drive the membrane with exciter force (Hertzian pulse + stick noise)
    inline float process(float exciterForce, float& fundamentalEnergyOut) noexcept {
        // Update nonlinear tension pitch bend every 8 samples (fast, smooth, ultra-low CPU)
        if (pitchModDepth > 0.0005f && tensionEnv > 0.0002f) {
            if ((controlCounter & 7) == 0) {
                // Combine impact pitch drop with instantaneous fundamental amplitude tension
                float ampStretch = std::min(0.18f, std::sqrt(modes[0].energy()) * 0.06f);
                float bendFactor = 1.0f + pitchModDepth * tensionEnv + ampStretch;
                for (int i = 0; i < NumModes; ++i) {
                    modes[i].updateFrequencyFast(baseFreqs[i] * bendFactor, sr);
                    if (i < 4 && coupledAmount > 0.01f) {
                        float detune = (i == 0) ? 1.028f : (1.0f + 0.019f * (i % 2 == 0 ? 1.0f : -1.0f));
                        coupledModes[i].updateFrequencyFast(baseFreqs[i] * detune * (1.0f + pitchModDepth * tensionEnv * 0.7f), sr);
                    }
                }
            }
            tensionEnv *= tensionDecay;
            ++controlCounter;
        }

        float sum = 0.0f;
        for (int i = 0; i < NumModes; ++i) {
            sum += modes[i].process(exciterForce);
        }
        if (coupledAmount > 0.01f) {
            for (int i = 0; i < 4; ++i) {
                sum += coupledModes[i].process(exciterForce * 0.65f);
            }
        }
        fundamentalEnergyOut = modes[0].energy() + 0.5f * modes[1].energy();
        return sum;
    }

    inline float totalEnergy() const noexcept {
        return modes[0].energy() + modes[1].energy() + modes[2].energy() + modes[3].energy();
    }

private:
    float sr = 44100.0f;
    std::array<ModalResonator, NumModes> modes;
    std::array<ModalResonator, 4> coupledModes;
    std::array<float, NumModes> baseFreqs{};
    std::array<float, NumModes> modeWeights{};
    float tensionEnv = 0.0f;
    float tensionDecay = 0.999f;
    float pitchModDepth = 0.0f;
    float coupledAmount = 0.0f;
    int controlCounter = 0;
};

} // namespace drumx
