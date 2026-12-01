#pragma once

#include "DspUtils.h"
#include "RhodesParameters.h"

#include <array>
#include <cmath>
#include <cstdint>

namespace rhodex::dsp {

// ==============================================================================
// Physical-Modeling Fender Rhodes Voice
// Models:
//   1. Nonlinear Hertzian neoprene hammer tip contact pulse (velocity & register dependent)
//   2. 5-mode asymmetric tuning-fork (cantilever steel tine + coupled twisted tonebar)
//      - Mode 0: Primary fundamental (tine + tonebar symmetric mode, long sustain)
//      - Mode 1: Coupled tonebar companion (slight organic beating + 2-stage decay)
//      - Mode 2: Tine 2nd bending mode (~6.0-6.4x f1, iconic Rhodes "bell")
//      - Mode 3: Tine 3rd bending mode (~15.5-17.0x f1, glassy metallic chime)
//      - Mode 4: Tonebar woody transverse mode (~2.76-2.98x f1, warm attack body)
//   3. Dynamic large-amplitude attack pitch bloom (cantilever stiffness / grommet compliance)
//   4. 4x oversampled Faraday magnetic pickup nonlinearity: V = -d/dt [1 / (d^2 + (y + y0)^2)]
//      Produces true organic Rhodes bark, 2nd/3rd/4th/5th harmonics, & bell-fundamental IM!
//   5. Mechanical keybed knock, hammer-on-tine thump & green felt damper release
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
    };

    static ModelProfile getModelProfile(RhodesModel m) noexcept {
        switch (m) {
            case RhodesModel::MkI73:
                return { 0.95f, 0.85f, 1.15f, 1.12f, -0.05f, 1.00f, 4400.0f, 0.92f, 0.96f, 1.10f };
            case RhodesModel::Suitcase75:
                return { 1.02f, 0.92f, 1.00f, 1.02f,  0.00f, 1.12f, 5200.0f, 0.86f, 1.00f, 1.15f };
            case RhodesModel::MkII80:
                return { 1.18f, 1.15f, 0.85f, 0.96f,  0.06f, 0.96f, 6600.0f, 0.82f, 1.12f, 0.98f };
            case RhodesModel::DynoMyPiano:
                return { 1.48f, 1.55f, 0.65f, 0.92f,  0.14f, 1.15f, 9800.0f, 0.78f, 1.22f, 0.92f };
            case RhodesModel::StudioFat:
                return { 0.82f, 0.70f, 1.25f, 1.08f, -0.02f, 1.20f, 4100.0f, 0.95f, 0.88f, 1.28f };
        }
        return { 1.0f, 1.0f, 1.0f, 1.0f, 0.0f, 1.0f, 5200.0f, 0.86f, 1.0f, 1.0f };
    }

    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        osSr = sr * 4.0;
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
        hammerSample = 0;
        hammerLength = 0;
        hammerNorm = 0.0f;
        bellHammerSample = 0;
        bellHammerLength = 0;
        bellHammerNorm = 0.0f;

        pitchEnv = 0.0;
        pitchEnvDecay = 0.999;
        pitchBloomDepth = 0.0;

        knockSamplesLeft = 0;
        damperSamplesLeft = 0;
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

        // Apply velocity curve
        float vCurve = clampf(rawVelocity, 0.01f, 1.0f);
        float curveExp = lerpf(0.68f, 1.55f, params.velocityCurve);
        velocity = std::pow(vCurve, curveExp);

        // Register 0..1 across classic 73-key Rhodes (E1=28 to E7=100)
        reg = clampf((static_cast<float>(note) - 28.0f) / 72.0f, 0.0f, 1.0f);

        // Deterministic per-key micro-imperfections (vintage Rhodes character)
        const float ageAmt = params.age;
        keyPitchDetuneCents = keyHash(note, 11) * (2.2f * ageAmt);
        keyVoicingOffset    = keyHash(note, 23) * (0.055f * ageAmt);
        keyBellRatioOffset  = keyHash(note, 37) * (0.055f * ageAmt);
        keyDecayVar         = 1.0f + keyHash(note, 53) * (0.08f * ageAmt);
        keyBeatHz           = (0.20f + 0.32f * (0.5f + 0.5f * keyHash(note, 71))) * (0.45f + 0.85f * ageAmt);

        // Authentic Railsback-style gentle stretch tuning
        float stretchCents = 0.0f;
        if (note < 48) {
            float t = (48.0f - static_cast<float>(note)) / 24.0f;
            stretchCents = -4.5f * t * t * (0.35f + 0.65f * ageAmt);
        } else if (note > 72) {
            float t = (static_cast<float>(note) - 72.0f) / 28.0f;
            stretchCents = +6.5f * t * t * (0.35f + 0.65f * ageAmt);
        }

        baseFreq = static_cast<double>(midiToFreq(static_cast<float>(note) + (keyPitchDetuneCents + stretchCents) / 100.0f));

        // Keyboard stereo panning (subtle bass-left to treble-right)
        float pan = (reg * 2.0f - 1.0f) * (0.68f * params.stereoWidth);
        float panAngle = (pan + 1.0f) * 0.25f * static_cast<float>(kPi);
        panL = std::cos(panAngle);
        panR = std::sin(panAngle);

        // Configure mode frequencies (asymmetric tuning-fork ratios)
        // Mode 0: Primary fundamental (tine + tonebar coupled)
        // Mode 1: Tonebar companion (slight organic beating & 2-stage decay)
        // Mode 2: Tine 2nd bending mode (Rhodes Bell ~6.0-6.4x)
        // Mode 3: Tine 3rd bending mode (Metallic Chime ~15.5-17.0x)
        // Mode 4: Tonebar woody transverse mode (~2.76-2.98x)
        const double bellRatio  = static_cast<double>(lerpf(6.34f, 5.92f, reg) + keyBellRatioOffset);
        const double chimeRatio = static_cast<double>(lerpf(16.65f, 15.10f, reg) + keyBellRatioOffset * 2.1f);
        const double woodyRatio = static_cast<double>(lerpf(2.96f, 2.78f, reg));

        modeFreq[0] = baseFreq;
        modeFreq[1] = baseFreq + static_cast<double>(keyBeatHz);
        modeFreq[2] = baseFreq * bellRatio;
        modeFreq[3] = baseFreq * chimeRatio;
        modeFreq[4] = baseFreq * woodyRatio;

        // Sustain decay times (T60 in seconds) per mode & register
        const float decayKnob = lerpf(0.45f, 1.75f, params.decay) * profile.decayScale * keyDecayVar;
        const float fundT60   = lerpf(15.5f, 2.1f, std::pow(reg, 0.78f)) * decayKnob;
        const float compT60   = fundT60 * 0.36f; // Faster companion -> authentic 2-stage Rhodes decay!
        const float bellT60   = lerpf(1.85f, 0.28f, std::pow(reg, 0.72f)) * lerpf(0.75f, 1.35f, params.decay);
        const float chimeT60  = lerpf(0.24f, 0.048f, reg);
        const float woodyT60  = lerpf(0.48f, 0.10f, reg);

        const std::array<double, kNumModes> t60s = {
            fundT60, compT60, bellT60, chimeT60, woodyT60
        };

        // Felt damper release times when key is lifted
        const float relKnob = lerpf(0.45f, 2.2f, params.release);
        const std::array<double, kNumModes> dampT60s = {
            lerpf(0.115f, 0.045f, reg) * relKnob,
            lerpf(0.085f, 0.035f, reg) * relKnob,
            lerpf(0.032f, 0.015f, reg) * relKnob,
            0.014 * relKnob,
            0.028 * relKnob
        };

        for (int k = 0; k < kNumModes; ++k) {
            // 60 dB decay = exp(-6.907755 / (T60 * sr))
            sustainRadius[k] = std::exp(-6.907755278982137 / std::max(0.01 * sr, t60s[k] * sr));
            damperRadius[k]  = std::exp(-6.907755278982137 / std::max(0.004 * sr, dampT60s[k] * sr));
            modeActive[k]    = (modeFreq[k] < 0.43 * sr);
        }

        // Physical excursion scaling across register:
        // Bass tines swing physically further -> luscious warm bass bark;
        // High tines are stiffer -> crystalline bell without harsh fuzz.
        const float regExcursion = std::pow(261.63f / static_cast<float>(baseFreq), 0.26f);
        const float clampedExcursion = clampf(regExcursion, 0.48f, 1.58f);

        // Velocity-dependent amplitude for each mode
        const float vFund  = std::pow(velocity, 1.06f) * clampedExcursion;
        const float vBell  = std::pow(velocity, 1.38f) * lerpf(0.22f, 1.75f, params.bell) * profile.bellGain;
        const float vChime = std::pow(velocity, 1.75f) * lerpf(0.15f, 1.85f, params.bell) * profile.chimeGain;
        const float vWoody = std::pow(velocity, 1.22f) * profile.woodyGain;

        // Smooth Nyquist fade for upper modes so high notes never alias
        auto nyquistFade = [this](double f) noexcept -> float {
            double ratio = f / sr;
            if (ratio >= 0.43) return 0.0f;
            if (ratio <= 0.34) return 1.0f;
            return static_cast<float>((0.43 - ratio) / 0.09);
        };

        // Displacement amplitudes of each mode at the tine tip:
        // Faraday d/dt multiplies mode k by (f_k / f_1) relative to fundamental!
        // Calibrated to real Fender Rhodes acoustics:
        //   - Bell (f2 ~6.2x): ~-26 dB at pp, ~-17 dB at mf, ~-11 dB at ff (richer in upper mid/treble & Dyno)
        //   - Chime (f3 ~16.5x): crisp glassy attack transient (~-26..-18 dB in first 60ms)
        //   - Woody tonebar (f4 ~2.85x): warm hollow body in the attack (~-22..-15 dB)
        const float effHardness = clampf(params.hammerHardness * profile.hammerScale, 0.05f, 1.0f);
        const float hardnessBright = lerpf(0.55f, 1.55f, effHardness);
        const float bellScaleByReg  = lerpf(0.024f, 0.068f, std::pow(reg, 0.80f)) * hardnessBright;
        const float chimeScaleByReg = lerpf(0.0055f, 0.0165f, std::pow(reg, 0.75f)) * hardnessBright;
        const float woodyScaleByReg = lerpf(0.036f, 0.018f, reg);

        // Fundamental split between main tine-tonebar mode (72%) and beating companion (28%)
        const float mainAmp = 0.76f * vFund;
        const float compAmp = 0.30f * vFund;

        modeGain[0] = mainAmp;
        modeGain[1] = compAmp;
        modeGain[2] = bellScaleByReg  * vBell  * nyquistFade(modeFreq[2]);
        modeGain[3] = chimeScaleByReg * vChime * nyquistFade(modeFreq[3]);
        modeGain[4] = woodyScaleByReg * vWoody * nyquistFade(modeFreq[4]);

        // Neoprene hammer contact duration (Hertzian stiffening on hard strikes!)
        // Main body pulse excites fundamental & woody tonebar with authentic soft rubber warmth;
        // Shorter crisp impact edge excites tine bending bell & chime without crushing them!
        const float baseContactMs = lerpf(3.2f, 0.80f, std::pow(reg, 0.75f));
        const float contactMs = clampf(
            baseContactMs * (1.10f - 0.62f * std::pow(velocity, 0.62f)) * (1.32f - 0.68f * effHardness),
            0.22f, 4.4f
        );
        hammerLength = std::max(4, static_cast<int>(std::round(contactMs * 0.001 * sr)));
        hammerSample = 0;

        // Crisp steel-tine flexural impact pulse for bell/chime modes (short smooth raised-cosine)
        const float bellContactMs = clampf(
            lerpf(0.55f, 0.14f, std::pow(reg, 0.65f)) * (1.15f - 0.55f * velocity) * (1.28f - 0.60f * effHardness),
            0.10f, 0.75f
        );
        bellHammerLength = std::max(3, static_cast<int>(std::round(bellContactMs * 0.001 * sr)));
        bellHammerSample = 0;

        // Precompute exact pulse normalizations so sum(F[n]) == 1.0 (sample-rate independent!)
        double sumF = 0.0;
        for (int i = 0; i < hammerLength; ++i) {
            double x = (static_cast<double>(i) + 0.5) / static_cast<double>(hammerLength);
            double s = std::sin(kPi * x);
            double f = s * s * (1.0 + 0.32 * std::cos(kPi * x));
            sumF += f;
        }
        hammerNorm = static_cast<float>(1.0 / std::max(1e-9, sumF));

        double sumBellF = 0.0;
        for (int i = 0; i < bellHammerLength; ++i) {
            double x = (static_cast<double>(i) + 0.5) / static_cast<double>(bellHammerLength);
            double s = std::sin(kPi * x);
            sumBellF += s * s;
        }
        bellHammerNorm = static_cast<float>(1.0 / std::max(1e-9, sumBellF));

        // Dynamic attack pitch bloom (large cantilever deflection -> brief upward pitch shift)
        pitchBloomDepth = (0.0022 + 0.0055 * static_cast<double>(velocity * velocity))
                        * static_cast<double>(lerpf(1.25f, 0.35f, reg));
        pitchEnv = 1.0;
        pitchEnvDecay = std::exp(-1.0 / (lerpf(0.068f, 0.025f, reg) * sr));

        // Mechanical hammer/keybed knock burst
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
            pickupOs.reset();
            dcBlocker.reset();
            coilFilter.reset();
            warmBodyFilter.reset();
            fluxInitialized = false;
        }

        // Per-voice pickup coil RLC voicing & warm low-mid body shelf
        coilFilter.setLowpass(sr, static_cast<double>(profile.coilCutoffHz), static_cast<double>(profile.coilQ));
        warmBodyFilter.setLowShelf(sr, 260.0, 0.72, static_cast<double>((profile.warmthBoost - 1.0f) * 14.0f));

        // Frequency compensation for Faraday d/dt so E1..E7 have fat, balanced loudness
        // Raw d/dt grows as f1^1.0 while excursion shrinks as f1^-0.26 -> compensate by f1^-0.64
        // (keeps E1..C3 deeply muscular while C5..C7 sparkle clearly without dropping off!)
        faradayFreqComp = static_cast<float>(std::pow(261.63 / baseFreq, 0.64));
        faradayFreqComp = clampf(faradayFreqComp, 0.28f, 3.35f);

        // Precompute initial mode rotations
        updateModeRotations(1.0);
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
        stealing = true;
    }

    bool isActive() const noexcept { return active; }
    bool isKeyDown() const noexcept { return keyDown; }
    bool isSustained() const noexcept { return sustained; }
    bool isStealing() const noexcept { return stealing; }
    int  getMidiNote() const noexcept { return midiNote; }
    uint64_t getOrder() const noexcept { return order; }
    float getEnergy() const noexcept { return rmsEnergy; }

    // Render one stereo sample into (outL, outR), returning raw mono harp pickup signal
    void processSample(const RhodesParams& params, float pitchBendRatio, float& outL, float& outR) noexcept {
        if (!active) return;

        ++ageSamples;
        const auto profile = getModelProfile(params.model);

        // 1. Neoprene hammer contact force pulses (body pulse + crisp flexural bell pulse)
        double forceBody = 0.0;
        if (hammerSample < hammerLength) {
            double x = (static_cast<double>(hammerSample) + 0.5) / static_cast<double>(hammerLength);
            double s = std::sin(kPi * x);
            forceBody = s * s * (1.0 + 0.32 * std::cos(kPi * x)) * static_cast<double>(hammerNorm);
            ++hammerSample;
        }
        double forceBell = 0.0;
        if (bellHammerSample < bellHammerLength) {
            double x = (static_cast<double>(bellHammerSample) + 0.5) / static_cast<double>(bellHammerLength);
            double s = std::sin(kPi * x);
            forceBell = s * s * static_cast<double>(bellHammerNorm);
            ++bellHammerSample;
        }

        // 2. Dynamic pitch bloom + pitch bend
        double freqMult = static_cast<double>(pitchBendRatio);
        if (pitchEnv > 1e-5) {
            freqMult *= (1.0 + pitchBloomDepth * pitchEnv);
            pitchEnv *= pitchEnvDecay;
            updateModeRotations(freqMult);
        } else if (std::abs(freqMult - lastFreqMult) > 1e-6) {
            updateModeRotations(freqMult);
        }

        // 3. Step all 5 physical bending/tonebar modes
        const bool isDamping = (!keyDown && !sustained);
        double tipDisp = 0.0;
        double modalEnergy = 0.0;

        for (int k = 0; k < kNumModes; ++k) {
            if (!modeActive[k]) continue;
            const double r = isDamping ? damperRadius[k] : sustainRadius[k];
            const double uk = u[k];
            const double vk = v[k];
            const double fIn = (k == 2 || k == 3) ? forceBell : forceBody;
            const double nu = r * (rotCos[k] * uk - rotSin[k] * vk);
            const double nv = r * (rotSin[k] * uk + rotCos[k] * vk) + static_cast<double>(modeGain[k]) * fIn;
            u[k] = nu;
            v[k] = nv;
            tipDisp += nu;
            modalEnergy += nu * nu + nv * nv;
        }

        // 4. 4x Oversampled Magnetic Pickup Nonlinearity (Faraday's Law: V = -dPhi/dt)
        // Magnetic flux: Phi(y) = 1 / (d^2 + (y + y0)^2)
        // Inflection point (purest fundamental) is at y0 = d / sqrt(3) ~= 0.5774 * d.
        // Refined physical geometry: produces warm, woody, musical Rhodes bark on ff
        // WITHOUT harsh wave-folding or buzzy over-saturation!
        const double barkAmt = clampd(static_cast<double>(params.bark * profile.barkScale), 0.0, 1.15);
        const double targetD = lerpf(1.85f, 0.98f, clampf(static_cast<float>(barkAmt), 0.0f, 1.0f));
        const double voicingParam = clampd(static_cast<double>(params.voicing + profile.voicingBias + keyVoicingOffset), 0.04, 0.96);
        const double targetY0 = targetD * (0.28 + 0.62 * voicingParam);

        if (!fluxInitialized) {
            smoothD = targetD;
            smoothY0 = targetY0;
        } else {
            smoothD  += 0.002 * (targetD - smoothD);
            smoothY0 += 0.002 * (targetY0 - smoothY0);
        }

        const double d = smoothD;
        const double d2 = d * d;
        const double y0 = smoothY0;

        // Analytical small-signal slope at y=0 for consistent loudness as user turns Voicing/Bark knobs:
        // |Phi'(0)| = 2*y0 / (d^2 + y0^2)^2
        const double denom0 = d2 + y0 * y0;
        const double slope0 = (2.0 * y0) / (denom0 * denom0);
        const double normSlope = std::max(0.28 / (d2 * d), slope0);
        // Clean polyphonic gain staging: single note sits around -15..-11 dBFS so 6-10 note
        // sustained jazz chords stay crystal-clean with massive headroom!
        const double pickupScale = (osSr / (kTwoPi * 261.63)) * (1.0 / normSlope) * static_cast<double>(faradayFreqComp) * 0.25;

        if (!fluxInitialized) {
            double uInit = tipDisp + y0;
            prevFlux = 1.0 / (d2 + uInit * uInit);
            fluxInitialized = true;
        }

        float pickupSignal = pickupOs.process(static_cast<float>(tipDisp), [this, d2, y0, pickupScale](double yOs) noexcept {
            // Soft mechanical guard against extreme multi-restrike excursion
            double ySafe = std::tanh(yOs * 0.42) / 0.42;
            double uPos = ySafe + y0;
            double flux = 1.0 / (d2 + uPos * uPos);
            double emf = -(flux - prevFlux) * pickupScale;
            prevFlux = flux;
            return emf;
        });

        // 5. Pickup coil RLC inductive voicing + warm low-mid body + DC blocker
        pickupSignal = coilFilter.process(pickupSignal);
        pickupSignal = warmBodyFilter.process(pickupSignal);
        pickupSignal = dcBlocker.process(pickupSignal);

        // 6. Mechanical hammer knock & felt damper noise (organic tactile realism!)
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

        // Smooth voice-steal fadeout (zero clicks!)
        if (stealing) {
            stealFade -= static_cast<float>(1.0 / (0.008 * sr));
            if (stealFade <= 0.0f) {
                stealFade = 0.0f;
                active = false;
                return;
            }
            voiceSample *= stealFade;
        }

        // Track voice energy for clean auto-deactivation and smart voice stealing
        rmsEnergy = 0.996f * rmsEnergy + 0.004f * (voiceSample * voiceSample);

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
            // Felt thump scales gently with remaining tine energy + baseline mechanical touch
            damperBurstGain = (0.032f + 0.14f * std::sqrt(clampf(rmsEnergy, 0.0f, 0.25f)));
        }
    }

    void updateModeRotations(double freqMult) noexcept {
        lastFreqMult = freqMult;
        for (int k = 0; k < kNumModes; ++k) {
            if (!modeActive[k]) continue;
            double f = modeFreq[k] * freqMult;
            if (f >= 0.45 * sr) {
                f = 0.45 * sr;
            }
            double w = kTwoPi * f / sr;
            rotCos[k] = std::cos(w);
            rotSin[k] = std::sin(w);
        }
    }

    double sr = 44100.0;
    double osSr = 176400.0;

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

    std::array<double, kNumModes> modeFreq{};
    std::array<double, kNumModes> rotCos{};
    std::array<double, kNumModes> rotSin{};
    std::array<double, kNumModes> sustainRadius{};
    std::array<double, kNumModes> damperRadius{};
    std::array<float,  kNumModes> modeGain{};
    std::array<bool,   kNumModes> modeActive{};
    std::array<double, kNumModes> u{};
    std::array<double, kNumModes> v{};

    int hammerSample = 0;
    int hammerLength = 0;
    float hammerNorm = 0.0f;
    int bellHammerSample = 0;
    int bellHammerLength = 0;
    float bellHammerNorm = 0.0f;

    double pitchEnv = 0.0;
    double pitchEnvDecay = 0.999;
    double pitchBloomDepth = 0.0;

    float faradayFreqComp = 1.0f;
    double prevFlux = 0.0;
    double smoothD = 1.0;
    double smoothY0 = 0.52;
    bool fluxInitialized = false;
    Oversampler4x pickupOs;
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
