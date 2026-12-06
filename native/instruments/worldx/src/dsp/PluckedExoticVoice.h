#pragma once

#include "DspMath.h"
#include "WorldScales.h"
#include <array>
#include <cmath>

namespace worldx::dsp
{

// 5. KOTO & SITAR — Dual Plucked Exotic Physical Model
// - Koto mode (jawari < 0.45): 13-string silk/nylon plucked waveguide with subtle
//   oshide pitch-bend attack inflection & Paulownia hollow wooden bridge/body modes.
// - Sitar mode (jawari >= 0.45): Plucked metallic string interacting with a
//   parabolic curved bridge (jawari unilateral buzz collision nonlinearity!) +
//   resonant sympathetic drone strings (taraf) tuned to the active world scale!
class PluckedExoticVoice
{
public:
    struct Params
    {
        float expression = 0.80f;  // Pluck dynamics / sustain
        float exciter = 0.65f;     // Mizrab wire plectrum / Tsukekoto nail bite
        float bodyRes = 0.72f;     // Paulownia body (Koto) / Tumba gourd (Sitar)
        float jawari = 0.75f;      // 0..0.45 = Koto silk/wood -> 0.45..1.0 = Sitar curved-bridge jawari buzz!
        float sympathetic = 0.65f; // Sitar taraf sympathetic string resonance
        float vibratoDepth = 0.30f;
        float vibratoRate = 4.8f;
        ScaleType scale = ScaleType::Bhairav;
        int rootPitchClass = 2;    // D
    };

    void prepare(float sr)
    {
        sampleRate = std::max(8000.0f, sr);
        const int maxLen = static_cast<int>(sampleRate / 45.0f) + 64;
        mainString.prepare(maxLen);
        stringLp.setCutoff(4200.0f, sampleRate);
        stringDc.setSampleRate(sampleRate);
        outDc.setSampleRate(sampleRate);
        env.setSampleRate(sampleRate);

        // 6 sympathetic taraf drone strings
        for (int i = 0; i < 6; ++i)
        {
            tarafStrings[i].prepare(maxLen);
            tarafLp[i].setCutoff(4800.0f, sampleRate);
            tarafDc[i].setSampleRate(sampleRate);
        }

        // Paulownia hollow body modes (Koto)
        kotoBody.configure({
            ModalBody<4>::ModeSpec{255.0f, 5.5f, 0.62f},
            ModalBody<4>::ModeSpec{585.0f, 6.5f, 0.82f},
            ModalBody<4>::ModeSpec{1220.0f, 7.0f, 0.58f},
            ModalBody<4>::ModeSpec{2420.0f, 6.2f, 0.35f}
        }, sampleRate);

        // Sitar tumba gourd + metallic bridge shimmer modes
        sitarBody.configure({
            ModalBody<4>::ModeSpec{195.0f, 4.8f, 0.52f},
            ModalBody<4>::ModeSpec{510.0f, 5.5f, 0.65f},
            ModalBody<4>::ModeSpec{1950.0f, 5.0f, 0.78f},
            ModalBody<4>::ModeSpec{3650.0f, 4.2f, 0.85f}
        }, sampleRate);

        buzzHp.setHighpass(1650.0f, 0.75f, sampleRate);
        pluckLp.setLowpass(4800.0f, 0.707f, sampleRate);
        // Sample-rate-invariant ~2.25s exponential decay (matches 0.99994^n at 48 kHz)
        energyDecayCoeff = std::exp(-1.0f / (0.347f * sampleRate));
        oshideDecay = std::exp(-1.0f / (0.030f * sampleRate));
        meendDecay = std::exp(-1.0f / (0.045f * sampleRate));
        noise.seed(0x517A4999u);
        reset();
    }

    void reset() noexcept
    {
        mainString.clear();
        stringLp.reset();
        stringDc.reset();
        outDc.reset();
        for (int i = 0; i < 6; ++i)
        {
            tarafStrings[i].clear();
            tarafLp[i].reset();
            tarafDc[i].reset();
        }
        kotoBody.reset();
        sitarBody.reset();
        buzzHp.reset();
        pluckLp.reset();
        env.reset();
        noise.reset();
        active = false;
        baseFreq = 293.66f;
        pluckSamplesLeft = 0;
        oshideEnv = 0.0f;
        meendEnv = 0.0f;
        vibPhase = 0.0f;
        foldPrev = 0.0;
        lastOut = 0.0f;
        lastJawariMeter = 0.0f;
        energyDecay = 0.0f;
        cachedTarafScale = ScaleType::Count;
        cachedTarafRoot = -1;
    }

    void noteOn(float freqHz, float velocity, bool /*legato*/, const Params& p) noexcept
    {
        baseFreq = clampf(freqHz, 70.0f, 2400.0f);
        vel = clampf(velocity, 0.15f, 1.0f);

        mainString.clear();
        stringLp.reset();
        stringDc.reset();

        const bool sitarMode = (p.jawari >= 0.42f);
        const float burstSec = sitarMode ? (0.0022f - 0.0008f * p.exciter)
                                         : (0.0038f - 0.0014f * p.exciter);
        pluckSamplesLeft = std::max(14, static_cast<int>(sampleRate * burstSec));
        pluckTotalLen = static_cast<float>(pluckSamplesLeft);

        const float pluckCut = sitarMode ? (4200.0f + 5200.0f * p.exciter)
                                         : (2200.0f + 3200.0f * p.exciter);
        pluckLp.setLowpass(pluckCut, 0.707f, sampleRate);

        // Koto: subtle upward tension attack settling cleanly (oshide); Sitar: meend scoop
        oshideEnv = sitarMode ? 0.0f : (0.18f + 0.15f * vel);
        meendEnv = sitarMode ? (0.14f * p.vibratoDepth) : 0.0f;

        env.setADSR(0.001f, sitarMode ? 3.4f : 2.6f, 0.0f, 0.42f);
        env.noteOn(false);
        energyDecay = 1.0f;
        active = true;
    }

    void setTargetFrequency(float freqHz) noexcept
    {
        baseFreq = clampf(freqHz, 70.0f, 2400.0f);
    }

    void noteOff() noexcept
    {
        env.noteOff();
    }

    bool isActive() const noexcept { return active; }
    float getJawariMeter() const noexcept { return lastJawariMeter; }

    float process(const Params& p) noexcept
    {
        if (!active)
            return 0.0f;

        const float ampEnv = env.process();
        energyDecay = flushDenormal(energyDecay * energyDecayCoeff);
        if ((!env.isActive() && std::abs(lastOut) < 1.0e-4f) || energyDecay < 0.0015f)
        {
            active = false;
            lastJawariMeter = 0.0f;
            return 0.0f;
        }

        // Smooth morph: 0 = pure Koto, 1 = full Sitar with curved-bridge jawari
        const float sitarAmt = clampf((p.jawari - 0.25f) / 0.55f, 0.0f, 1.0f);
        const float jawariDrive = clampf(p.jawari, 0.0f, 1.0f);

        // Decaying pitch inflections (fast ~55ms settle so steady pitch is dead-on exact)
        oshideEnv = flushDenormal(oshideEnv * oshideDecay);
        meendEnv = flushDenormal(meendEnv * meendDecay);

        vibPhase += clampf(p.vibratoRate, 2.0f, 8.0f) / sampleRate;
        if (vibPhase >= 1.0f) vibPhase -= 1.0f;
        const float vibCents = std::sin(vibPhase * kTwoPi) * 18.0f * p.vibratoDepth;
        const float pitchShiftCents = oshideEnv * 22.0f - meendEnv * 26.0f + vibCents;

        const float instFreq = clampf(baseFreq * std::pow(2.0f, pitchShiftCents / 1200.0f), 65.0f, 2800.0f);

        // String waveguide lowpass (bright metallic steel for Sitar, warmer silk/nylon for Koto)
        const float lpCut = (2600.0f + 2200.0f * p.exciter) * (1.0f - sitarAmt)
                          + (6800.0f + 5200.0f * p.exciter) * sitarAmt;
        stringLp.setCutoff(lpCut, sampleRate);
        const float dSamples = std::max(3.0f, (sampleRate / instFreq) - stringLp.phaseDelayAt(instFreq, sampleRate));

        float exc = 0.0f;
        if (pluckSamplesLeft > 0)
        {
            const float t = static_cast<float>(pluckSamplesLeft) / pluckTotalLen;
            const float win = std::sin(t * kPi);
            const float raw = noise.next() * (0.55f + 0.35f * sitarAmt) + noise.nextPink() * (0.45f - 0.25f * sitarAmt);
            exc = pluckLp.process(raw) * win * (0.52f + 0.55f * vel) * (0.72f + 0.38f * p.expression);
            --pluckSamplesLeft;
        }

        const float delayed = mainString.read(dSamples);
        const float periodSec = 1.0f / instFreq;
        const float t60 = (2.0f + 1.4f * p.expression) + 1.4f * sitarAmt;
        const float dampRelease = env.isActive() ? 1.0f : 0.9955f;
        const float loopFb = clampf(std::pow(0.001f, periodSec / t60) * dampRelease, 0.960f, 0.9985f);

        float nextLoop = stringDc.process(stringLp.process(delayed) * loopFb + exc);

        // === PARABOLIC CURVED BRIDGE (JAWARI) UNILATERAL BUZZ COLLISION NONLINEARITY ===
        // When string displacement impacts the flat parabolic jawari bridge surface,
        // unilateral contact flattens one polarity and injects bright metallic grazing harmonics!
        float jawariBuzz = 0.0f;
        if (sitarAmt > 0.01f)
        {
            const float contactThresh = 0.14f - 0.105f * jawariDrive;
            float contact = 0.0f;
            if (nextLoop < -contactThresh)
            {
                const float penetration = (-contactThresh - nextLoop);
                // Unilateral parabolic repulsion + metallic graze wavefolder
                contact = penetration * (0.48f + 0.65f * jawariDrive) * fastTanh(penetration * 6.0f);
                // Subtle feedback injection keeps pitch stable while blooming rich overtones!
                nextLoop += contact * (0.16f * sitarAmt);
            }
            // Dedicated bridge-grazing harmonic buzz output with exact ADAA1 anti-aliased sine fold
            // F1(u) = -cos(u) for f(u) = sin(u)
            const double foldIn = static_cast<double>(clampf(nextLoop * (4.5f + 6.5f * jawariDrive), -4.0f, 4.0f));
            const double df = foldIn - foldPrev;
            double foldSin = 0.0;
            if (std::abs(df) > 1.0e-6)
                foldSin = (-std::cos(foldIn) + std::cos(foldPrev)) / df;
            else
                foldSin = std::sin(0.5 * (foldIn + foldPrev));
            foldPrev = foldIn;
            const float folded = static_cast<float>(foldSin) - nextLoop * 2.2f;
            jawariBuzz = buzzHp.process(contact * 1.45f + folded * 0.24f * sitarAmt) * sitarAmt * (0.55f + 0.75f * jawariDrive);
        }

        mainString.push(fastTanh(nextLoop * 1.12f));

        // === SYMPATHETIC DRONE STRINGS (TARAF) ===
        // Excited sympathetically by the bridge vibration & tuned to the active world scale!
        float tarafSum = 0.0f;
        const float tarafAmt = clampf(p.sympathetic, 0.0f, 1.0f) * (0.15f + 0.85f * sitarAmt);
        if (tarafAmt > 0.01f)
        {
            if (p.scale != cachedTarafScale || p.rootPitchClass != cachedTarafRoot)
            {
                cachedTarafScale = p.scale;
                cachedTarafRoot = p.rootPitchClass;
                const auto& scaleDef = getScaleDefinition(p.scale);
                const int rootMidi = 48 + (((p.rootPitchClass % 12) + 12) % 12);
                const float rootHz = 440.0f * std::pow(2.0f, (static_cast<float>(rootMidi) - 69.0f) / 12.0f);
                for (int i = 0; i < 6; ++i)
                {
                    const float fSym = clampf(rootHz * std::pow(2.0f, scaleDef.sympatheticCents[static_cast<size_t>(i)] / 1200.0f),
                                              110.0f, 1800.0f);
                    cachedTarafDelays[static_cast<size_t>(i)] = std::max(3.0f, (sampleRate / fSym) - tarafLp[static_cast<size_t>(i)].phaseDelayAt(fSym, sampleRate));
                }
            }

            const float bridgeCoupling = (nextLoop + jawariBuzz * 0.4f) * 0.022f;
            for (int i = 0; i < 6; ++i)
            {
                const float ySym = tarafStrings[static_cast<size_t>(i)].read(cachedTarafDelays[static_cast<size_t>(i)]);
                const float fbSym = 0.9968f;
                const float nSym = tarafDc[static_cast<size_t>(i)].process(tarafLp[static_cast<size_t>(i)].process(ySym) * fbSym + bridgeCoupling);
                tarafStrings[static_cast<size_t>(i)].push(fastTanh(nSym));
                tarafSum += nSym * 0.24f;
            }
        }

        const float kotoRes = kotoBody.process(nextLoop) * (1.0f - sitarAmt);
        const float sitarRes = sitarBody.process(nextLoop + jawariBuzz * 0.7f) * sitarAmt;
        const float bodyMix = (kotoRes + sitarRes) * (0.45f + 0.75f * p.bodyRes);

        const float combined = (nextLoop * 0.48f + bodyMix * 0.68f + jawariBuzz * 0.85f + tarafSum * tarafAmt * 0.95f)
                             * (0.35f + 0.65f * ampEnv);

        lastOut = outDc.process(softClip(combined * 1.25f)) * 0.84f;
        lastJawariMeter = clampf(std::abs(jawariBuzz) * 3.8f + std::abs(tarafSum) * 2.0f, 0.0f, 1.0f);
        return lastOut;
    }

private:
    float sampleRate = 48000.0f;
    DelayLine mainString;
    OnePole stringLp;
    DcBlocker stringDc, outDc;

    std::array<DelayLine, 6> tarafStrings;
    std::array<OnePole, 6> tarafLp;
    std::array<DcBlocker, 6> tarafDc;

    ModalBody<4> kotoBody, sitarBody;
    Biquad buzzHp, pluckLp;
    Envelope env;
    NoiseGen noise;

    bool active = false;
    float baseFreq = 293.66f;
    float vel = 0.8f;
    int pluckSamplesLeft = 0;
    float pluckTotalLen = 100.0f;
    float oshideEnv = 0.0f;
    float meendEnv = 0.0f;
    float vibPhase = 0.0f;
    float lastOut = 0.0f;
    float lastJawariMeter = 0.0f;
    float energyDecay = 0.0f;
    float energyDecayCoeff = 0.99994f;
    float oshideDecay = 0.9993f;
    float meendDecay = 0.9995f;
    double foldPrev = 0.0;
    ScaleType cachedTarafScale = ScaleType::Count;
    int cachedTarafRoot = -1;
    std::array<float, 6> cachedTarafDelays{100.0f, 100.0f, 100.0f, 100.0f, 100.0f, 100.0f};
};

} // namespace worldx::dsp
