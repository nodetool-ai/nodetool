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
        // Physical ~12 kHz control rate for nonlinear tension updates (SR-invariant!)
        ctrlInterval = std::max(1, static_cast<int>(std::lround(sr / 12000.0f)));
        reset();
    }

    void reset() noexcept {
        for (int i = 0; i < NumModes; ++i) {
            modes[i].reset();
            baseFreqs[i] = 100.0f;
            modeWeights[i] = 0.0f;
        }
        for (auto& cm : coupledModes) {
            cm.reset();
        }
        tensionK = 0.0f;
        energySmooth = 0.0f;
        controlCounter = 0;
        coupledAmount = 0.0f;
        fundamentalRadiationBoost = 1.0f;
    }

    // Approximate Bessel J_m(x) accurate enough for strike-position modal weighting
    static float besselJ(int m, float x) noexcept {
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
    // nonlinearTensionK: physical Berger-membrane tension stiffness k in f = f0 * sqrt(1 + k * E)
    //                    (larger k -> deeper velocity-dependent pitch glide on loud hits!)
    void trigger(float fundamentalHz,
                 float decaySec,
                 float strikePos,
                 float velocity,
                 float stiffness,
                 float nonlinearTensionK,
                 float /*legacyDecayMs*/,
                 float resonantHeadCoupling,
                 float shellAirLoading = 0.04f,
                 FastRandom* rng = nullptr,
                 float strikeAngle = 0.0f,
                 float phaseSpread = 0.35f,
                 float monopoleBoost = 1.0f) noexcept {
        float r = clampf(strikePos, 0.05f, 0.92f);
        coupledAmount = clampf(resonantHeadCoupling, 0.0f, 1.0f);
        tensionK = std::max(0.0f, nonlinearTensionK);
        fundamentalRadiationBoost = std::max(0.5f, monopoleBoost);
        energySmooth = 0.0f;
        controlCounter = 0;
        energyCoeff = std::exp(-1.0f / (0.0005f * sr));

        // Compute normalization so modal bank peak stays cleanly scaled regardless of NumModes
        float weightSum = 0.0f;
        for (int i = 0; i < NumModes; ++i) {
            const auto& spec = kCircularModes[i];
            float ratio = spec.ratio;
            if (i > 0) {
                ratio *= (1.0f + shellAirLoading * (1.0f / spec.ratio));
                ratio *= std::sqrt(1.0f + stiffness * ratio * ratio);
            }

            // Tiny per-mode tension anisotropy variation from local head stress
            float modeDetune = (rng && i > 0) ? (1.0f + rng->nextBipolar() * 0.0045f) : 1.0f;
            float f = clampf(fundamentalHz * ratio * modeDetune, 22.0f, sr * 0.44f);
            baseFreqs[static_cast<size_t>(i)] = f;

            float jVal = besselJ(spec.m, spec.alpha * r);
            // Azimuthal strike angle modulates non-axisymmetric modes (m > 0) via cos(m * theta)
            float azMod = (spec.m == 0) ? 1.0f : (0.72f + 0.28f * std::cos(static_cast<float>(spec.m) * strikeAngle));
            // Stronger velocity-to-brightness spectral tilt (higher modes scale steeper with velocity)
            float velBright = (i == 0) ? 1.0f : std::pow(clampf(velocity, 0.12f, 1.0f), 0.28f * static_cast<float>(std::min(i, 7)));
            float baseScale = (i == 0) ? (1.25f * fundamentalRadiationBoost) : (1.0f / std::pow(spec.ratio, 0.72f));
            float w = jVal * azMod * baseScale * velBright;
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
            // Mode phase variation: small on fundamental so punch stays coherent, wider on overtones
            float phaseRad = 0.0f;
            if (rng) {
                float spread = (i == 0) ? (0.10f * phaseSpread) : (phaseSpread * (0.45f + 0.55f * std::min(1.0f, static_cast<float>(i) / 4.0f)));
                phaseRad = rng->nextBipolar() * spread;
            }
            // Start at resting fundamental; instantaneous energy E immediately lifts f = f0*sqrt(1 + k*E)!
            modes[ui].setFreqAndDecay(f, modeDecay, sr, w, phaseRad);

            if (i < 4 && coupledAmount > 0.01f) {
                float detune = (i == 0) ? 1.026f : (1.0f + 0.018f * (i % 2 == 0 ? 1.0f : -1.0f));
                float cPhase = rng ? (rng->nextBipolar() * 0.25f * phaseSpread) : 0.0f;
                coupledModes[ui].setFreqAndDecay(f * detune, modeDecay * 1.15f, sr, w * coupledAmount * 0.36f, cPhase);
            }
        }
    }

    // Read current axisymmetric (0,1) fundamental displacement & velocity for air-cavity coupling
    inline float getFundamentalDisp() const noexcept { return modes[0].im; }
    inline float getFundamentalVel()  const noexcept { return modes[0].re; }
    inline float getFundamentalEnergy() const noexcept { return modes[0].energy(); }
    inline float getBaseFreq(int idx) const noexcept { return baseFreqs[static_cast<size_t>(idx)]; }

    // Inject bidirectional cavity-air / sympathetic force directly into mode i velocity state
    inline void injectModeForce(int idx, float forceImpulse) noexcept {
        modes[static_cast<size_t>(idx)].re += forceImpulse;
    }

    // Drive the membrane with exciter force (Hunt-Crossley / Hertzian impulse)
    inline float process(float exciterForce, float& fundamentalEnergyOut) noexcept {
        // Compute total instantaneous membrane energy E (modes[i].energy() = re^2 + im^2 = exact Hilbert envelope^2)
        float instE = modes[0].energy()
                    + 0.45f * modes[1].energy()
                    + 0.30f * modes[2].energy()
                    + 0.25f * modes[3].energy();
        energySmooth = flushDenormal(energySmooth * energyCoeff + (1.0f - energyCoeff) * instE);

        // Amplitude-dependent tension pitch rise: f_i = f_{0,i} * sqrt(1 + k * E)
        // Updated at fixed ~12 kHz control rate (SR-invariant & ultra-low CPU!)
        if (tensionK > 0.001f) {
            if (controlCounter == 0) {
                float clampedE = std::min(energySmooth, 6.0f);
                float stretchFactor = std::sqrt(1.0f + tensionK * clampedE);
                stretchFactor = std::min(stretchFactor, 4.2f);
                for (int i = 0; i < NumModes; ++i) {
                    // Fundamental & lower modes stretch strongest; higher bending modes also lift smoothly
                    float modeStretch = (i == 0) ? stretchFactor : (1.0f + (stretchFactor - 1.0f) * (1.0f / (1.0f + 0.12f * static_cast<float>(i))));
                    modes[i].updateFrequencyFast(baseFreqs[i] * modeStretch, sr);
                    if (i < 4 && coupledAmount > 0.01f) {
                        float detune = (i == 0) ? 1.028f : (1.0f + 0.019f * (i % 2 == 0 ? 1.0f : -1.0f));
                        coupledModes[i].updateFrequencyFast(baseFreqs[i] * detune * (1.0f + (modeStretch - 1.0f) * 0.65f), sr);
                    }
                }
            }
            if (++controlCounter >= ctrlInterval) controlCounter = 0;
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
    float tensionK = 0.0f;
    float energySmooth = 0.0f;
    float energyCoeff = 0.96f;
    float coupledAmount = 0.0f;
    float fundamentalRadiationBoost = 1.0f;
    int ctrlInterval = 4;
    int controlCounter = 0;
};

} // namespace drumx
