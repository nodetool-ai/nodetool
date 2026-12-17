#pragma once

#include "DspUtils.h"
#include "RhodesParameters.h"

#include <array>
#include <cmath>
#include <cstdint>

namespace rhodex::dsp {

// ==============================================================================
// Physical-Modeling Fender Rhodes Voice
// Features SR-invariant pickup/RMS smoothing, hoisted mode rotations,
// portable denormal flushing, and click-free raised-cosine voice-steal fadeout.
// ==============================================================================
class RhodesVoice {
public:
    static constexpr int kNumModes = 5;

    struct ModelProfile {
        float bellGain;
        float chimeGain;
        float woodyGain;
        float barkScale;
        float voicingBias;
        float decayScale;
        float coilCutoffHz;
        float coilQ;
        float hammerScale;
        float warmthBoost;
        float couplingScale;
        float detuneScale;
        float grommetScale;
    };

    static ModelProfile getModelProfile(RhodesModel m) noexcept {
        switch (m) {
            case RhodesModel::MkI73:
                return { 0.95f, 0.85f, 1.15f, 1.12f, -0.05f, 1.00f, 4400.0f, 0.92f, 0.96f, 1.10f, 1.00f, 1.10f, 1.08f };
            case RhodesModel::Suitcase75:
                return { 1.02f, 0.92f, 1.00f, 1.02f,  0.00f, 1.12f, 5200.0f, 0.86f, 1.00f, 1.15f, 1.08f, 1.00f, 0.95f };
            case RhodesModel::MkII80:
                return { 1.18f, 1.15f, 0.85f, 0.96f,  0.06f, 0.96f, 6600.0f, 0.82f, 1.12f, 0.98f, 0.92f, 0.85f, 1.05f };
            case RhodesModel::DynoMyPiano:
                return { 1.48f, 1.55f, 0.65f, 0.92f,  0.14f, 1.15f, 9800.0f, 0.78f, 1.22f, 0.92f, 1.12f, 0.72f, 0.85f };
            case RhodesModel::StudioFat:
                return { 0.82f, 0.70f, 1.25f, 1.08f, -0.02f, 1.20f, 4100.0f, 0.95f, 0.88f, 1.28f, 1.15f, 1.12f, 0.90f };
        }
        return { 1.0f, 1.0f, 1.0f, 1.0f, 0.0f, 1.0f, 5200.0f, 0.86f, 1.0f, 1.0f, 1.0f, 1.0f, 1.0f };
    }

    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        osSr = sr * 4.0;
        // Exact SR-invariant smoothing coefficients (matching 44.1 kHz baseline across 44.1..192 kHz!)
        pickupSmoothAlpha = 1.0 - std::exp(-1.0 / (0.0113 * sr));
        tineEnergyAlpha   = 1.0 - std::exp(-1.0 / (0.0040 * sr));
        rmsAlpha          = static_cast<float>(1.0 - std::exp(-1.0 / (0.00565 * sr)));
        stealStep         = static_cast<float>(1.0 / std::max(8.0, 0.008 * sr));
        // Sub-stepping rate >= 192 kHz during brief ~0.3-4 ms Hunt-Crossley hammer contact
        // gives exact 48k / 96k / 192k invariance (4, 2, 1 substeps respectively -> 192 kHz exact).
        hammerSubSteps    = std::max(1, static_cast<int>(std::ceil(192000.0 / sr)));
        dtSub             = 1.0 / (sr * static_cast<double>(hammerSubSteps));
        dcBlocker.prepare(sr, 12.0);
        reset();
    }

    void reset() noexcept {
        active = false;
        keyDown = false;
        sustained = false;
        midiNote = -1;
        ageSamples = 0;
        stealFade = 1.0f;
        stealing = false;

        u.fill(0.0);
        v.fill(0.0);
        uLat = 0.0;
        vLat = 0.0;
        hammerActive = false;
        hammerHadContact = false;
        hammerY = 0.0;
        hammerV = 0.0;
        hammerSubStepsLeft = 0;

        smoothTineEnergy = 0.0;
        pitchBloomCoeff = 0.0;

        knockSamplesLeft = 0;
        damperSamplesLeft = 0;
        damperBlend = 0.0;
        damperRampStep = 0.001;
        knockFilter.reset();
        knockClickFilter.reset();
        damperFilter.reset();
        coilFilter.reset();
        warmBodyFilter.reset();
        pickupOs.reset();
        dcBlocker.reset();
        prevFlux = 0.0;
        fluxInitialized = false;
        rmsEnergy = 0.0f;
    }

    void noteOn(int note, float rawVelocity, const RhodesParams& params, uint64_t birthOrder) noexcept {
        const auto profile = getModelProfile(params.model);
        const bool isRestrike = (active && midiNote == note && !stealing);

        midiNote = note;
        order = birthOrder;
        active = true;
        keyDown = true;
        sustained = false;
        stealing = false;
        stealFade = 1.0f;
        ageSamples = 0;

        float vCurve = clampf(rawVelocity, 0.01f, 1.0f);
        float curveExp = lerpf(0.68f, 1.55f, params.velocityCurve);
        velocity = std::pow(vCurve, curveExp);

        reg = clampf((static_cast<float>(note) - 28.0f) / 72.0f, 0.0f, 1.0f);

        const float ageAmt = params.age;
        keyPitchDetuneCents = keyHash(note, 11) * (2.2f * ageAmt);
        keyVoicingOffset    = keyHash(note, 23) * (0.055f * ageAmt);
        keyBellRatioOffset  = keyHash(note, 37) * (0.055f * ageAmt);
        keyDecayVar         = 1.0f + keyHash(note, 53) * (0.08f * ageAmt);
        keyBeatHz           = (0.20f + 0.32f * (0.5f + 0.5f * keyHash(note, 71))) * (0.45f + 0.85f * ageAmt);

        float stretchCents = 0.0f;
        if (note < 48) {
            float t = (48.0f - static_cast<float>(note)) / 24.0f;
            stretchCents = -4.5f * t * t * (0.35f + 0.65f * ageAmt);
        } else if (note > 72) {
            float t = (static_cast<float>(note) - 72.0f) / 28.0f;
            stretchCents = +6.5f * t * t * (0.35f + 0.65f * ageAmt);
        }

        baseFreq = static_cast<double>(midiToFreq(static_cast<float>(note) + (keyPitchDetuneCents + stretchCents) / 100.0f));

        float pan = (reg * 2.0f - 1.0f) * (0.68f * params.stereoWidth);
        float panAngle = (pan + 1.0f) * 0.25f * static_cast<float>(kPi);
        panL = std::cos(panAngle);
        panR = std::sin(panAngle);

        const double bellRatio  = static_cast<double>(lerpf(6.34f, 5.92f, reg) + keyBellRatioOffset);
        const double chimeRatio = static_cast<double>(lerpf(16.65f, 15.10f, reg) + keyBellRatioOffset * 2.1f);
        // Mode 4 is the tonebar's 2nd bending mode (inharmonic woody partial, well off 3*f0)
        const double woodyRatio = static_cast<double>(lerpf(2.58f, 2.38f, reg) + keyHash(note, 89) * (0.045f * ageAmt));

        // Coupled tine (mode 0) + tonebar (mode 1) asymmetric tuning-fork parameters
        const float decayKnob = lerpf(0.45f, 1.75f, params.decay) * profile.decayScale * keyDecayVar;
        const double tineIntT60 = static_cast<double>(lerpf(21.0f, 3.2f, std::pow(reg, 0.80f)) * decayKnob);
        const double barIntT60  = static_cast<double>(lerpf(26.0f, 4.1f, std::pow(reg, 0.82f)) * decayKnob);
        const double gammaInt0  = 6.907755278982137 / std::max(0.05, tineIntT60);
        const double gammaInt1  = 6.907755278982137 / std::max(0.05, barIntT60);

        // Compliant rubber grommet mount damping (damps symmetric rocking mode fast, leaves antisymmetric fork singing!)
        const double grommetRate = static_cast<double>(lerpf(4.4f, 8.2f, std::pow(reg, 0.72f)) * profile.grommetScale)
                                 * (1.0 + 0.08 * static_cast<double>(keyHash(note, 61) * ageAmt));
        // Mass-weighted grommet coupling ratio (beta ~ 0.86..0.94 sets fast ~0.3s drop vs singing-sustain knee)
        const double beta = static_cast<double>(lerpf(0.92f, 0.84f, reg));
        const double invNorm = 1.0 / std::sqrt(1.0 + beta * beta);
        grommetV0 = invNorm;
        grommetV1 = beta * invNorm;
        grommetAlpha = 1.0 - std::exp(-grommetRate * (1.0 + beta * beta) / sr);

        // Elastic coupling rate (rad/s) and tine-tonebar detuning (Hz), tuned per register, model, and key age
        const double kappa = static_cast<double>(lerpf(1.35f, 2.35f, reg) * profile.couplingScale)
                           * (1.0 + 0.14 * static_cast<double>(keyHash(note, 79) * ageAmt));
        const double detuneHz = static_cast<double>(lerpf(0.28f, 0.52f, reg) * profile.detuneScale)
                              * (0.65 + 0.75 * static_cast<double>(ageAmt * (0.5f + 0.5f * keyHash(note, 71))));
        const double theta = kappa / sr;
        coupleCos = std::cos(theta);
        coupleSin = std::sin(theta);

        // Center tine & tonebar frequencies so the sustaining slow normal mode sits dead-on baseFreq
        const double dOmega = kPi * detuneHz;
        const double aRe = -gammaInt0 - grommetRate;
        const double aIm = -dOmega;
        const double dRe = -gammaInt1 - grommetRate * beta * beta;
        const double dIm = +dOmega;
        const double bRe = -grommetRate * beta;
        const double bIm = kappa;
        const double hRe = 0.5 * (aRe - dRe);
        const double hIm = 0.5 * (aIm - dIm);
        const double discRe = (hRe * hRe - hIm * hIm) + (bRe * bRe - bIm * bIm);
        const double discIm = 2.0 * (hRe * hIm + bRe * bIm);
        const double discMag = std::hypot(discRe, discIm);
        const double sIm = (discIm >= 0.0 ? 1.0 : -1.0) * std::sqrt(std::max(0.0, 0.5 * (discMag - discRe)));
        // Slow eigenvalue has larger real part: 0.5*(a+d) + (sRe + i*sIm), where sRe is not needed here
        const double slowFreqShiftHz = sIm / kTwoPi;
        const double centerFreq = std::max(15.0, baseFreq - slowFreqShiftHz);

        modeFreq[0] = std::max(15.0, centerFreq - 0.5 * detuneHz);
        modeFreq[1] = std::max(15.0, centerFreq + 0.5 * detuneHz);
        modeFreq[2] = baseFreq * bellRatio;
        modeFreq[3] = baseFreq * chimeRatio;
        modeFreq[4] = baseFreq * woodyRatio;

        const float bellT60   = lerpf(1.85f, 0.28f, std::pow(reg, 0.72f)) * lerpf(0.75f, 1.35f, params.decay);
        const float chimeT60  = lerpf(0.24f, 0.048f, reg);
        const float woodyT60  = lerpf(0.42f, 0.095f, reg);

        const std::array<double, kNumModes> t60s = {
            tineIntT60, barIntT60, bellT60, chimeT60, woodyT60
        };

        const float relKnob = lerpf(0.45f, 2.2f, params.release);
        // Felt damper presses directly on the tine (modes 0, 2, 3 & lateral);
        // the tonebar (mode 1 fundamental, mode 4 woody 2nd) is untouched by felt and retains
        // a short residual ring that couples subtly back into the damped tine.
        const std::array<double, kNumModes> dampT60s = {
            lerpf(0.095f, 0.036f, reg) * relKnob,
            lerpf(0.620f, 0.240f, reg) * relKnob,
            lerpf(0.028f, 0.013f, reg) * relKnob,
            0.012 * relKnob,
            lerpf(0.140f, 0.055f, reg) * relKnob
        };
        // Smooth 10-20 ms felt contact engagement ramp (heavier bass tines engage slightly slower)
        const double dampContactMs = clampd(static_cast<double>(lerpf(18.0f, 11.0f, reg) * lerpf(0.80f, 1.15f, params.release)), 10.0, 20.0);
        damperRampStep = 1.0 / std::max(1.0, dampContactMs * 0.001 * sr);
        damperBlend = 0.0;

        for (int k = 0; k < kNumModes; ++k) {
            sustainRadius[k] = std::exp(-6.907755278982137 / std::max(0.01 * sr, t60s[k] * sr));
            damperRadius[k]  = std::exp(-6.907755278982137 / std::max(0.004 * sr, dampT60s[k] * sr));
            subSustainRadius[k] = std::exp(-6.907755278982137 * dtSub / std::max(0.01, t60s[k]));
            modeActive[k]    = (modeFreq[k] < 0.43 * sr);
            // Hoist static base angular frequency & rotation matrix once per noteOn!
            const double fClamped = std::min(modeFreq[k], 0.45 * sr);
            const double w0 = kTwoPi * fClamped / sr;
            modeOmegaRad[k] = kTwoPi * fClamped;
            baseOmega[k] = w0;
            baseCos[k]   = std::cos(w0);
            baseSin[k]   = std::sin(w0);
            rotCos[k]    = baseCos[k];
            rotSin[k]    = baseSin[k];

            const double wSub = modeOmegaRad[k] * dtSub;
            subBaseOmega[k] = wSub;
            subBaseCos[k]   = std::cos(wSub);
            subBaseSin[k]   = std::sin(wSub);
            subRotCos[k]    = subBaseCos[k];
            subRotSin[k]    = subBaseSin[k];
        }
        subGrommetAlpha = 1.0 - std::exp(-grommetRate * (1.0 + beta * beta) * dtSub);
        const double thetaSub = kappa * dtSub;
        subCoupleCos = std::cos(thetaSub);
        subCoupleSin = std::sin(thetaSub);

        // Orthogonal lateral tine polarization (z-axis) for 2D elliptical tine-tip orbit:
        // slightly detuned from vertical fundamental due to tine mount / spring-clip asymmetry.
        const double latDetuneHz = static_cast<double>(lerpf(0.22f, 0.58f, reg))
                                 * (0.75 + 0.55 * static_cast<double>(ageAmt * (0.5f + 0.5f * keyHash(note, 97))));
        latFreq = std::min(baseFreq + latDetuneHz, 0.45 * sr);
        const double wLat = kTwoPi * latFreq / sr;
        latBaseOmega = wLat;
        latBaseCos = std::cos(wLat);
        latBaseSin = std::sin(wLat);
        latRotCos = latBaseCos;
        latRotSin = latBaseSin;
        const double wLatSub = kTwoPi * latFreq * dtSub;
        latSubBaseOmega = wLatSub;
        latSubBaseCos = std::cos(wLatSub);
        latSubBaseSin = std::sin(wLatSub);
        latSubRotCos = latSubBaseCos;
        latSubRotSin = latSubBaseSin;

        const double latT60 = static_cast<double>(lerpf(14.5f, 2.6f, std::pow(reg, 0.80f)) * decayKnob);
        latSustainRadius = std::exp(-6.907755278982137 / std::max(0.01 * sr, latT60 * sr));
        latSubSustainRadius = std::exp(-6.907755278982137 * dtSub / std::max(0.01, latT60));
        latDamperRadius = std::exp(-6.907755278982137 / std::max(0.004 * sr, dampT60s[0] * 1.15 * sr));
        lastFreqMult = 1.0;

        const float regExcursion = std::pow(261.63f / static_cast<float>(baseFreq), 0.26f);
        const float clampedExcursion = clampf(regExcursion, 0.48f, 1.58f);

        auto nyquistFade = [this](double f) noexcept -> float {
            double ratio = f / sr;
            if (ratio >= 0.43) return 0.0f;
            if (ratio <= 0.34) return 1.0f;
            return static_cast<float>((0.43 - ratio) / 0.09);
        };

        // Clamped-free Euler-Bernoulli cantilever mode shapes phi_k(x_s), normalized so |phi_k(1)| = 1
        // Strike position x_s along tine: ~0.16 (bass, near base) to ~0.24 (treble)
        const double xs = static_cast<double>(lerpf(0.16f, 0.24f, reg));
        modePhi[0] = cantileverPhi(1.87510407, xs);
        modePhi[1] = 0.0; // Tonebar fundamental is not struck directly by the hammer
        modePhi[2] = cantileverPhi(4.69409113, xs);
        modePhi[3] = cantileverPhi(7.85475744, xs);
        modePhi[4] = 0.0;

        // Effective modal masses of the cantilever steel tine (longer/heavier in bass)
        const double mTine = std::pow(261.63 / std::max(27.5, baseFreq), 0.55);
        modalMass[0] = mTine;
        modalMass[1] = mTine;
        modalMass[2] = mTine * 1.15;
        modalMass[3] = mTine * 1.55;
        modalMass[4] = mTine;

        // Modal impulse sensitivity: dv_k / dt = (phi_k / (m_k * omega_k)) * F
        modeForceGain[0] = modeActive[0] ? (modePhi[0] / (modalMass[0] * std::max(1.0, modeOmegaRad[0]))) : 0.0;
        modeForceGain[1] = 0.0;
        modeForceGain[2] = modeActive[2] ? (modePhi[2] / (modalMass[2] * std::max(1.0, modeOmegaRad[2]))) : 0.0;
        modeForceGain[3] = modeActive[3] ? (modePhi[3] / (modalMass[3] * std::max(1.0, modeOmegaRad[3]))) : 0.0;
        // Tonebar 2nd (woody) mode excited via mounting-block reaction shear proportional to F
        const double woodyShearScale = static_cast<double>(lerpf(0.036f, 0.018f, reg) * profile.woodyGain * nyquistFade(modeFreq[4]));
        modeForceGain[4] = modeActive[4] ? (woodyShearScale * modeForceGain[0] * 0.85) : 0.0;

        // Slight off-axis hammer excitation into lateral polarization (elliptical orbit with quadrature phase)
        const double latAmpRatio = 0.16 + 0.05 * static_cast<double>(keyHash(note, 103) * ageAmt);
        const double latPhase = 0.68 + 0.25 * static_cast<double>(keyHash(note, 107) * ageAmt);
        latForceGainU = modeForceGain[0] * latAmpRatio * std::sin(latPhase);
        latForceGainV = modeForceGain[0] * latAmpRatio * std::cos(latPhase);

        // Readout weights at the tine tip (fundamental = 1.0; bell/chime reflect pickup tip coupling & user bell control)
        modeReadout[0] = 1.0;
        modeReadout[1] = 0.0; // Pickup reads only the tine, never the tonebar fundamental
        modeReadout[2] = static_cast<double>(0.155f * lerpf(0.22f, 1.75f, params.bell) * profile.bellGain * nyquistFade(modeFreq[2]));
        modeReadout[3] = static_cast<double>(0.55f  * lerpf(0.15f, 1.85f, params.bell) * profile.chimeGain * nyquistFade(modeFreq[3]));
        modeReadout[4] = 1.0;

        // Physical Hunt-Crossley nonlinear neoprene hammer: F = k * delta^p * (1 + c * delta_dot)
        // Hammer mass scales with register and effective MIDI velocity; stiffness comes from hammerHardness & model hammerScale.
        const float effHardness = clampf(params.hammerHardness * profile.hammerScale, 0.05f, 1.0f);
        hammerMass = mTine * static_cast<double>(lerpf(0.52f, 0.38f, reg) * (0.92f + 0.16f * velocity));

        constexpr double kScaleVel = 0.785;
        const double invPhi0Mass = 1.0 / (std::max(1e-4, std::abs(modePhi[0])) * (hammerMass / modalMass[0]));
        const double velFactor = std::pow(static_cast<double>(velocity), 1.06);
        const double vH0   = velFactor * static_cast<double>(clampedExcursion) * modeOmegaRad[0] * kScaleVel * invPhi0Mass;
        const double vHRef = std::pow(0.7, 1.06) * static_cast<double>(clampedExcursion) * modeOmegaRad[0] * kScaleVel * invPhi0Mass;

        // Graded Rhodes neoprene tip durometer (softer bass -> harder wood-core treble); independent of velocity
        // so harder/faster strikes physically compress further into the nonlinear spring and shorten contact time!
        const double tauBase = clampd(0.205 / std::max(27.5, baseFreq), 0.00018, 0.0032);
        const double tauRef  = tauBase * static_cast<double>(1.42f - 0.84f * effHardness);
        const double dRef    = std::max(1e-7, vHRef * tauRef * 0.42);
        hammerK = 0.5 * (kHammerExp + 1.0) * hammerMass * (vHRef * vHRef) / std::pow(dRef, kHammerExp + 1.0);
        hammerC = 0.22 / std::max(1e-6, vHRef);

        // Duffing geometric stiffening coefficient: df/f = pitchBloomCoeff * E_tine
        // Scales smoothly with register (longer bass tines experience larger geometric tension stiffening)
        pitchBloomCoeff = 0.0026 * static_cast<double>(lerpf(1.22f, 0.42f, reg));

        knockNoise.seed(static_cast<uint32_t>(note * 2654435761u ^ static_cast<uint32_t>(birthOrder * 40503u)));
        knockSamplesLeft = static_cast<int>(0.018 * sr);
        knockTotalSamples = std::max(1, knockSamplesLeft);
        knockFilter.setBandpass(sr, lerpf(165.0, 520.0, reg), 2.2);
        knockClickFilter.setBandpass(sr, lerpf(1450.0, 3200.0, reg), 1.8);
        if (!isRestrike) {
            knockFilter.reset();
            knockClickFilter.reset();
            damperFilter.reset();
            u.fill(0.0);
            v.fill(0.0);
            uLat = 0.0;
            vLat = 0.0;
            smoothTineEnergy = 0.0;
            pickupOs.reset();
            dcBlocker.reset();
            coilFilter.reset();
            warmBodyFilter.reset();
            fluxInitialized = false;
        }

        // Launch hammer just at the tine's current strike-point clearance (so restrikes collide
        // physically with the ringing tine's actual displacement and velocity without teleporting inside it!)
        double curYs = 0.0;
        if (isRestrike) {
            if (modeActive[0]) curYs += modePhi[0] * (-u[0]);
            if (modeActive[2]) curYs += modePhi[2] * (-u[2]);
            if (modeActive[3]) curYs += modePhi[3] * (-u[3]);
        }
        hammerY = std::min(0.0, curYs);
        hammerV = vH0;
        hammerActive = true;
        hammerHadContact = false;
        hammerSubStepsLeft = static_cast<int>(std::ceil(0.020 / dtSub));

        coilFilter.setLowpass(sr, static_cast<double>(profile.coilCutoffHz), static_cast<double>(profile.coilQ));
        warmBodyFilter.setLowShelf(sr, 260.0, 0.72, static_cast<double>((profile.warmthBoost - 1.0f) * 14.0f));

        faradayFreqComp = static_cast<float>(std::pow(261.63 / baseFreq, 0.64));
        faradayFreqComp = clampf(faradayFreqComp, 0.28f, 3.35f);
    }

    void noteOff(bool sustainPedalDown, const RhodesParams& params) noexcept {
        keyDown = false;
        if (sustainPedalDown) {
            sustained = true;
        } else {
            triggerDamper(params);
        }
    }

    void releaseSustain(const RhodesParams& params) noexcept {
        if (sustained && !keyDown) {
            sustained = false;
            triggerDamper(params);
        }
    }

    void startSteal() noexcept {
        if (!active) return;
        stealing = true;
        keyDown = false;
        sustained = false;
        stealFade = 1.0f;
    }

    bool isActive() const noexcept { return active; }
    bool isKeyDown() const noexcept { return keyDown; }
    bool isSustained() const noexcept { return sustained; }
    bool isStealing() const noexcept { return stealing; }
    int  getMidiNote() const noexcept { return midiNote; }
    uint64_t getOrder() const noexcept { return order; }
    float getEnergy() const noexcept { return rmsEnergy; }

    void processSample(const RhodesParams& params, float pitchBendRatio, float& outL, float& outR) noexcept {
        if (!active) return;

        ++ageSamples;
        const auto profile = getModelProfile(params.model);

        // 1. Amplitude-dependent pitch bloom from live tine energy (Duffing geometric stiffening) + pitch bend
        const double instTineEnergy = u[0] * u[0] + v[0] * v[0] + uLat * uLat + vLat * vLat;
        smoothTineEnergy = flushDenormalD(smoothTineEnergy + tineEnergyAlpha * (instTineEnergy - smoothTineEnergy));
        const double bloomShift = std::min(0.015, pitchBloomCoeff * smoothTineEnergy);
        const double freqMult = static_cast<double>(pitchBendRatio) * (1.0 + bloomShift);
        if (std::abs(freqMult - lastFreqMult) > 2.0e-6) {
            updateModeRotationsFast(freqMult);
        }

        // 2. Step coupled tine + tonebar + upper modes + lateral polarization (sub-stepped at >=192 kHz during hammer contact)
        const bool isDamping = (!keyDown && !sustained);
        if (isDamping) {
            damperBlend = std::min(1.0, damperBlend + damperRampStep);
        } else if (damperBlend > 0.0) {
            damperBlend = std::max(0.0, damperBlend - damperRampStep * 2.0);
        }
        // Smooth cubic S-curve felt contact engagement (0 = open sustain, 1 = full felt damper)
        const double dampSmooth = damperBlend * damperBlend * (3.0 - 2.0 * damperBlend);
        double tipDispY = 0.0;
        double tipDispZ = 0.0;
        double modalEnergy = 0.0;

        if (hammerActive) {
            for (int sub = 0; sub < hammerSubSteps; ++sub) {
                double F = 0.0;
                if (hammerSubStepsLeft > 0) {
                    double yS = 0.0;
                    double vS = 0.0;
                    if (modeActive[0]) { yS += modePhi[0] * (-u[0]); vS += modePhi[0] * (modeOmegaRad[0] * v[0]); }
                    if (modeActive[2]) { yS += modePhi[2] * (-u[2]); vS += modePhi[2] * (modeOmegaRad[2] * v[2]); }
                    if (modeActive[3]) { yS += modePhi[3] * (-u[3]); vS += modePhi[3] * (modeOmegaRad[3] * v[3]); }

                    const double delta = hammerY - yS;
                    if (delta > 0.0) {
                        const double ddelta = hammerV - vS;
                        const double dampTerm = clampd(1.0 + hammerC * ddelta, 0.0, 3.0);
                        F = hammerK * std::pow(delta, kHammerExp) * dampTerm;
                        hammerHadContact = true;
                    }
                    hammerV -= (F / hammerMass) * dtSub;
                    hammerY += hammerV * dtSub;
                    --hammerSubStepsLeft;
                    if ((hammerHadContact && delta <= 0.0 && hammerV < 0.0) || hammerSubStepsLeft <= 0) {
                        hammerSubStepsLeft = 0;
                    }
                }

                // Substep modes 0 & 1 (coupled tine + tonebar)
                if (modeActive[0]) {
                    const double r0 = subSustainRadius[0];
                    const double r1 = subSustainRadius[1];
                    double u0 = r0 * (subRotCos[0] * u[0] - subRotSin[0] * v[0]);
                    double v0 = r0 * (subRotSin[0] * u[0] + subRotCos[0] * v[0]) + (modeForceGain[0] * F) * dtSub;
                    double u1 = r1 * (subRotCos[1] * u[1] - subRotSin[1] * v[1]);
                    double v1 = r1 * (subRotSin[1] * u[1] + subRotCos[1] * v[1]);

                    const double pu = grommetV0 * u0 + grommetV1 * u1;
                    const double pv = grommetV0 * v0 + grommetV1 * v1;
                    u0 -= subGrommetAlpha * grommetV0 * pu;
                    v0 -= subGrommetAlpha * grommetV0 * pv;
                    u1 -= subGrommetAlpha * grommetV1 * pu;
                    v1 -= subGrommetAlpha * grommetV1 * pv;

                    u[0] = flushDenormalD(subCoupleCos * u0 - subCoupleSin * v1);
                    v[0] = flushDenormalD(subCoupleCos * v0 + subCoupleSin * u1);
                    u[1] = flushDenormalD(subCoupleCos * u1 - subCoupleSin * v0);
                    v[1] = flushDenormalD(subCoupleCos * v1 + subCoupleSin * u0);

                    // Lateral polarization (elliptical orbit)
                    const double uz = latSubSustainRadius * (latSubRotCos * uLat - latSubRotSin * vLat) + (latForceGainU * F) * dtSub;
                    const double vz = latSubSustainRadius * (latSubRotSin * uLat + latSubRotCos * vLat) + (latForceGainV * F) * dtSub;
                    uLat = flushDenormalD(uz);
                    vLat = flushDenormalD(vz);
                }
                // Substep modes 2, 3 (tine bell/chime) and 4 (tonebar woody 2nd mode)
                for (int k = 2; k < kNumModes; ++k) {
                    if (!modeActive[k]) continue;
                    const double r = subSustainRadius[k];
                    const double uk = u[k];
                    const double vk = v[k];
                    u[k] = flushDenormalD(r * (subRotCos[k] * uk - subRotSin[k] * vk));
                    v[k] = flushDenormalD(r * (subRotSin[k] * uk + subRotCos[k] * vk) + (modeForceGain[k] * F) * dtSub);
                }
            }
            if (hammerSubStepsLeft <= 0) {
                hammerActive = false;
            }
            if (modeActive[0]) {
                tipDispY += u[0] * modeReadout[0];
                tipDispZ = uLat;
                modalEnergy += u[0] * u[0] + v[0] * v[0] + u[1] * u[1] + v[1] * v[1] + uLat * uLat + vLat * vLat;
            }
            for (int k = 2; k < kNumModes; ++k) {
                if (!modeActive[k]) continue;
                tipDispY += u[k] * modeReadout[k];
                modalEnergy += u[k] * u[k] + v[k] * v[k];
            }
        } else {
            // Fast 1-step-per-sample free vibration after hammer rebound
            if (modeActive[0]) {
                const double r0 = sustainRadius[0] + dampSmooth * (damperRadius[0] - sustainRadius[0]);
                const double r1 = sustainRadius[1] + dampSmooth * (damperRadius[1] - sustainRadius[1]);
                double u0 = r0 * (rotCos[0] * u[0] - rotSin[0] * v[0]);
                double v0 = r0 * (rotSin[0] * u[0] + rotCos[0] * v[0]);
                double u1 = r1 * (rotCos[1] * u[1] - rotSin[1] * v[1]);
                double v1 = r1 * (rotSin[1] * u[1] + rotCos[1] * v[1]);

                const double pu = grommetV0 * u0 + grommetV1 * u1;
                const double pv = grommetV0 * v0 + grommetV1 * v1;
                u0 -= grommetAlpha * grommetV0 * pu;
                v0 -= grommetAlpha * grommetV0 * pv;
                u1 -= grommetAlpha * grommetV1 * pu;
                v1 -= grommetAlpha * grommetV1 * pv;

                const double nu0 = flushDenormalD(coupleCos * u0 - coupleSin * v1);
                const double nv0 = flushDenormalD(coupleCos * v0 + coupleSin * u1);
                const double nu1 = flushDenormalD(coupleCos * u1 - coupleSin * v0);
                const double nv1 = flushDenormalD(coupleCos * v1 + coupleSin * u0);

                u[0] = nu0; v[0] = nv0;
                u[1] = nu1; v[1] = nv1;

                // Step lateral polarization (elliptical orbit precession)
                const double rz = latSustainRadius + dampSmooth * (latDamperRadius - latSustainRadius);
                const double nuz = flushDenormalD(rz * (latRotCos * uLat - latRotSin * vLat));
                const double nvz = flushDenormalD(rz * (latRotSin * uLat + latRotCos * vLat));
                uLat = nuz; vLat = nvz;

                // Pickup reads ONLY the tine (u[0], uLat), never the tonebar fundamental (u[1]) directly
                tipDispY += nu0 * modeReadout[0];
                tipDispZ = nuz;
                modalEnergy += nu0 * nu0 + nv0 * nv0 + nu1 * nu1 + nv1 * nv1 + nuz * nuz + nvz * nvz;
            }

            for (int k = 2; k < kNumModes; ++k) {
                if (!modeActive[k]) continue;
                const double r = sustainRadius[k] + dampSmooth * (damperRadius[k] - sustainRadius[k]);
                const double uk = u[k];
                const double vk = v[k];
                const double nu = flushDenormalD(r * (rotCos[k] * uk - rotSin[k] * vk));
                const double nv = flushDenormalD(r * (rotSin[k] * uk + rotCos[k] * vk));
                u[k] = nu;
                v[k] = nv;
                tipDispY += nu * modeReadout[k];
                modalEnergy += nu * nu + nv * nv;
            }
        }

        // 4. 4x Oversampled 2D Magnetized Pole-Piece Pickup Field (NO tanh clamp!)
        //    Flux Phi(y, z) = (d^2 + (y + y0)^2 + (z + z0)^2)^(-3/2), EMF = -dPhi/dt.
        //    `bark` controls axial pole distance d; `voicing` controls vertical tip offset y0
        //    (centered -> hollow H2-heavy; default -> H2-dominant Rhodes bark; high offset -> cleaner fundamental & odd harmonics).
        const double barkAmt = clampd(static_cast<double>(params.bark * profile.barkScale), 0.0, 1.05);
        const double targetD = 3.75 - 1.85 * clampd(barkAmt, 0.0, 1.0);
        const double voicingParam = clampd(static_cast<double>(params.voicing + profile.voicingBias + keyVoicingOffset), 0.02, 0.98);
        const double targetY0 = targetD * (0.04 + 0.51 * std::pow(voicingParam, 1.08));

        if (!fluxInitialized) {
            smoothD = targetD;
            smoothY0 = targetY0;
        } else {
            smoothD  += pickupSmoothAlpha * (targetD - smoothD);
            smoothY0 += pickupSmoothAlpha * (targetY0 - smoothY0);
        }

        const double d = smoothD;
        const double d2 = d * d;
        const double y0 = smoothY0;
        const double z0 = d * 0.03;

        // Reference slope normalization at dipole peak slope (y = 0.5*d) with gentle floor so centered voicing stays genuinely hollow
        const double r2Peak = d2 * 1.25;
        const double peakSlope = (3.0 * 0.5 * d) / (r2Peak * r2Peak * std::sqrt(r2Peak));
        const double r2Zero = d2 + y0 * y0 + z0 * z0;
        const double slope0 = (3.0 * y0) / (r2Zero * r2Zero * std::sqrt(r2Zero));
        const double normSlope = std::max(0.55 * peakSlope, slope0);
        const double pickupScale = (osSr / (kTwoPi * 261.63)) * (1.0 / normSlope) * static_cast<double>(faradayFreqComp) * 0.215;

        if (!fluxInitialized) {
            const double dy0 = tipDispY + y0;
            const double dz0 = tipDispZ + z0;
            const double r2 = d2 + dy0 * dy0 + dz0 * dz0;
            prevFlux = 1.0 / (r2 * std::sqrt(r2));
            fluxInitialized = true;
        }

        float pickupSignal = pickupOs.process(tipDispY, tipDispZ, [this, d2, y0, z0, pickupScale](double yOs, double zOs) noexcept {
            const double dy = yOs + y0;
            const double dz = zOs + z0;
            const double r2 = d2 + dy * dy + dz * dz;
            const double flux = 1.0 / (r2 * std::sqrt(r2));
            const double emf = -(flux - prevFlux) * pickupScale;
            prevFlux = flux;
            return emf;
        });

        // 5. Pickup coil RLC inductive voicing + warm low-mid body + DC blocker
        pickupSignal = coilFilter.process(pickupSignal);
        pickupSignal = warmBodyFilter.process(pickupSignal);
        pickupSignal = dcBlocker.process(pickupSignal);

        // 6. Mechanical hammer knock & felt damper noise
        float mech = 0.0f;
        if (knockSamplesLeft > 0) {
            float env = static_cast<float>(knockSamplesLeft) / static_cast<float>(knockTotalSamples);
            env = env * env;
            float n = knockNoise.next() * env;
            float woodyThump = knockFilter.process(n) * 0.20f;
            float tipClick   = knockClickFilter.process(n) * 0.075f * (0.3f + 0.7f * params.hammerHardness);
            mech += (woodyThump + tipClick) * (0.28f + 0.72f * velocity);
            --knockSamplesLeft;
        }
        if (damperSamplesLeft > 0) {
            float env = static_cast<float>(damperSamplesLeft) / static_cast<float>(damperTotalSamples);
            float n = knockNoise.next() * env * env;
            mech += damperFilter.process(n) * damperBurstGain;
            --damperSamplesLeft;
        }

        float voiceSample = pickupSignal + mech * (params.mechNoise * 0.52f);

        // Smooth 8 ms raised-cosine voice-steal fadeout (zero clicks!)
        if (stealing) {
            const float env = 0.5f - 0.5f * std::cos(static_cast<float>(kPi) * stealFade);
            voiceSample *= env;
            stealFade -= stealStep;
            if (stealFade <= 0.0f) {
                stealFade = 0.0f;
                active = false;
                stealing = false;
                return;
            }
        }

        // Exact SR-invariant voice energy tracker (consistent decay at 48 kHz vs 192 kHz!)
        rmsEnergy = flushDenormal(rmsEnergy + rmsAlpha * (voiceSample * voiceSample - rmsEnergy));

        if (ageSamples > static_cast<uint64_t>(0.08 * sr) && modalEnergy < 1e-11 && rmsEnergy < 1e-11f
            && knockSamplesLeft == 0 && damperSamplesLeft == 0) {
            active = false;
            return;
        }

        outL += voiceSample * panL;
        outR += voiceSample * panR;
    }

private:
    void triggerDamper(const RhodesParams& params) noexcept {
        if (params.mechNoise > 0.01f && active) {
            damperSamplesLeft = static_cast<int>(0.026 * sr);
            damperTotalSamples = std::max(1, damperSamplesLeft);
            damperFilter.setBandpass(sr, lerpf(135.0, 290.0, reg), 1.9);
            damperBurstGain = (0.032f + 0.14f * std::sqrt(clampf(rmsEnergy, 0.0f, 0.25f)));
        }
    }

    static double cantileverPhi(double beta, double x) noexcept {
        const double sig = (std::cosh(beta) + std::cos(beta)) / (std::sinh(beta) + std::sin(beta));
        auto shape = [beta, sig](double xi) noexcept {
            return 0.5 * ((std::cosh(beta * xi) - std::cos(beta * xi))
                        - sig * (std::sinh(beta * xi) - std::sin(beta * xi)));
        };
        return shape(x) / shape(1.0);
    }

    void updateModeRotationsFast(double freqMult) noexcept {
        lastFreqMult = freqMult;
        const double delta = freqMult - 1.0;
        if (std::abs(delta) < 1e-7) {
            rotCos = baseCos;
            rotSin = baseSin;
            latRotCos = latBaseCos;
            latRotSin = latBaseSin;
            if (hammerActive) {
                subRotCos = subBaseCos;
                subRotSin = subBaseSin;
                latSubRotCos = latSubBaseCos;
                latSubRotSin = latSubBaseSin;
            }
            return;
        }
        // Fast trig-free small-angle perturbation for pitch bloom (|delta| <= 0.015 -> |dw| < 0.04 rad)
        if (std::abs(delta) <= 0.02) {
            for (int k = 0; k < kNumModes; ++k) {
                if (!modeActive[k]) continue;
                const double dw = baseOmega[k] * delta;
                const double dw2 = dw * dw;
                const double dc = 1.0 - 0.5 * dw2 + (dw2 * dw2) * (1.0 / 24.0);
                const double ds = dw - (dw * dw2) * (1.0 / 6.0);
                rotCos[k] = baseCos[k] * dc - baseSin[k] * ds;
                rotSin[k] = baseSin[k] * dc + baseCos[k] * ds;
                if (hammerActive) {
                    const double sdw = subBaseOmega[k] * delta;
                    const double sdw2 = sdw * sdw;
                    const double sdc = 1.0 - 0.5 * sdw2 + (sdw2 * sdw2) * (1.0 / 24.0);
                    const double sds = sdw - (sdw * sdw2) * (1.0 / 6.0);
                    subRotCos[k] = subBaseCos[k] * sdc - subBaseSin[k] * sds;
                    subRotSin[k] = subBaseSin[k] * sdc + subBaseCos[k] * sds;
                }
            }
            {
                const double dw = latBaseOmega * delta;
                const double dw2 = dw * dw;
                const double dc = 1.0 - 0.5 * dw2 + (dw2 * dw2) * (1.0 / 24.0);
                const double ds = dw - (dw * dw2) * (1.0 / 6.0);
                latRotCos = latBaseCos * dc - latBaseSin * ds;
                latRotSin = latBaseSin * dc + latBaseCos * ds;
                if (hammerActive) {
                    const double sdw = latSubBaseOmega * delta;
                    const double sdw2 = sdw * sdw;
                    const double sdc = 1.0 - 0.5 * sdw2 + (sdw2 * sdw2) * (1.0 / 24.0);
                    const double sds = sdw - (sdw * sdw2) * (1.0 / 6.0);
                    latSubRotCos = latSubBaseCos * sdc - latSubBaseSin * sds;
                    latSubRotSin = latSubBaseSin * sdc + latSubBaseCos * sds;
                }
            }
            return;
        }
        // Exact fallback for large pitch bend (> ~35 cents)
        for (int k = 0; k < kNumModes; ++k) {
            if (!modeActive[k]) continue;
            double f = std::min(modeFreq[k] * freqMult, 0.45 * sr);
            double w = kTwoPi * f / sr;
            rotCos[k] = std::cos(w);
            rotSin[k] = std::sin(w);
            if (hammerActive) {
                double ws = kTwoPi * f * dtSub;
                subRotCos[k] = std::cos(ws);
                subRotSin[k] = std::sin(ws);
            }
        }
        {
            double f = std::min(latFreq * freqMult, 0.45 * sr);
            double w = kTwoPi * f / sr;
            latRotCos = std::cos(w);
            latRotSin = std::sin(w);
            if (hammerActive) {
                double ws = kTwoPi * f * dtSub;
                latSubRotCos = std::cos(ws);
                latSubRotSin = std::sin(ws);
            }
        }
    }

    double sr = 44100.0;
    double osSr = 176400.0;
    double pickupSmoothAlpha = 0.002;
    double tineEnergyAlpha = 0.005;
    float rmsAlpha = 0.004f;
    float stealStep = 0.0028f;

    bool active = false;
    bool keyDown = false;
    bool sustained = false;
    bool stealing = false;
    int midiNote = -1;
    uint64_t order = 0;
    uint64_t ageSamples = 0;

    float velocity = 0.8f;
    float reg = 0.5f;
    float panL = 0.707f;
    float panR = 0.707f;
    float stealFade = 1.0f;
    float rmsEnergy = 0.0f;

    float keyPitchDetuneCents = 0.0f;
    float keyVoicingOffset = 0.0f;
    float keyBellRatioOffset = 0.0f;
    float keyDecayVar = 1.0f;
    float keyBeatHz = 0.3f;

    double baseFreq = 261.63;
    double lastFreqMult = 1.0;

    static constexpr double kHammerExp = 2.65;

    double grommetV0 = 0.70710678;
    double grommetV1 = 0.70710678;
    double grommetAlpha = 0.0;
    double subGrommetAlpha = 0.0;
    double coupleCos = 1.0;
    double coupleSin = 0.0;
    double subCoupleCos = 1.0;
    double subCoupleSin = 0.0;

    std::array<double, kNumModes> modeFreq{};
    std::array<double, kNumModes> modeOmegaRad{};
    std::array<double, kNumModes> baseOmega{};
    std::array<double, kNumModes> baseCos{};
    std::array<double, kNumModes> baseSin{};
    std::array<double, kNumModes> rotCos{};
    std::array<double, kNumModes> rotSin{};
    std::array<double, kNumModes> subBaseOmega{};
    std::array<double, kNumModes> subBaseCos{};
    std::array<double, kNumModes> subBaseSin{};
    std::array<double, kNumModes> subRotCos{};
    std::array<double, kNumModes> subRotSin{};
    std::array<double, kNumModes> sustainRadius{};
    std::array<double, kNumModes> subSustainRadius{};
    std::array<double, kNumModes> damperRadius{};
    std::array<double, kNumModes> modePhi{};
    std::array<double, kNumModes> modalMass{};
    std::array<double, kNumModes> modeForceGain{};
    std::array<double, kNumModes> modeReadout{};
    std::array<bool,   kNumModes> modeActive{};
    std::array<double, kNumModes> u{};
    std::array<double, kNumModes> v{};

    // Orthogonal lateral tine polarization (2D elliptical orbit)
    double latFreq = 262.0;
    double latBaseOmega = 0.0;
    double latBaseCos = 1.0, latBaseSin = 0.0;
    double latRotCos = 1.0, latRotSin = 0.0;
    double latSubBaseOmega = 0.0;
    double latSubBaseCos = 1.0, latSubBaseSin = 0.0;
    double latSubRotCos = 1.0, latSubRotSin = 0.0;
    double latSustainRadius = 0.9999;
    double latSubSustainRadius = 0.9999;
    double latDamperRadius = 0.99;
    double latForceGainU = 0.0;
    double latForceGainV = 0.0;
    double uLat = 0.0;
    double vLat = 0.0;

    int hammerSubSteps = 4;
    double dtSub = 1.0 / 192000.0;
    bool hammerActive = false;
    bool hammerHadContact = false;
    int hammerSubStepsLeft = 0;
    double hammerY = 0.0;
    double hammerV = 0.0;
    double hammerMass = 1.0;
    double hammerK = 1.0;
    double hammerC = 0.0;

    double smoothTineEnergy = 0.0;
    double pitchBloomCoeff = 0.0;

    double damperBlend = 0.0;
    double damperRampStep = 0.001;

    float faradayFreqComp = 1.0f;
    double prevFlux = 0.0;
    double smoothD = 1.0;
    double smoothY0 = 0.52;
    bool fluxInitialized = false;
    Oversampler4x2D pickupOs;
    Biquad coilFilter;
    Biquad warmBodyFilter;
    DcBlocker dcBlocker;

    FastNoise knockNoise;
    int knockSamplesLeft = 0;
    int knockTotalSamples = 1;
    int damperSamplesLeft = 0;
    int damperTotalSamples = 1;
    float damperBurstGain = 0.0f;
    Biquad knockFilter;
    Biquad knockClickFilter;
    Biquad damperFilter;
};

} // namespace rhodex::dsp
