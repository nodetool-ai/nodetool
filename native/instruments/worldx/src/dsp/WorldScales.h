#pragma once

#include "DspMath.h"
#include <array>
#include <cmath>
#include <string>

namespace worldx::dsp
{

enum class ScaleType : int
{
    Equal12TET = 0,
    HijazPhrygianDom,
    BayatiQuarterTone,
    Hirajoshi,
    InSen,
    Bhairav,
    DorianDesert,
    Count
};

struct ScaleDefinition
{
    const char* name;
    const char* shortName;
    const char* region;
    // For each of the 12 semitone offsets from root (0..11):
    // quantizeOffsetCents gives the target pitch in cents relative to root (0..1200)
    // isScaleDegree marks whether this pitch class belongs natively to the scale
    // isMicrotonal marks whether this pitch class deviates from 12-TET by > 10 cents
    std::array<float, 12> targetCents;
    std::array<bool, 12> isScaleDegree;
    std::array<bool, 12> isMicrotonal;
    // Characteristic sympathetic drone intervals in cents relative to root
    std::array<float, 6> sympatheticCents;
};

inline const ScaleDefinition& getScaleDefinition(ScaleType type) noexcept
{
    static const std::array<ScaleDefinition, static_cast<size_t>(ScaleType::Count)> kScales = {{
        // 0: 12-TET Chromatic / Standard
        {
            "12-TET (Concert)",
            "12-TET",
            "Universal",
            {0.f, 100.f, 200.f, 300.f, 400.f, 500.f, 600.f, 700.f, 800.f, 900.f, 1000.f, 1100.f},
            {true, true, true, true, true, true, true, true, true, true, true, true},
            {false, false, false, false, false, false, false, false, false, false, false, false},
            {0.f, 700.f, 1200.f, 1400.f, 1900.f, 2400.f}
        },
        // 1: Hijaz / Phrygian Dominant (1, b2, 3, 4, 5, b6, b7)
        {
            "Hijaz (Phrygian Dom)",
            "HIJAZ",
            "Middle East / Dune",
            {0.f, 100.f, 100.f, 400.f, 400.f, 500.f, 700.f, 700.f, 800.f, 800.f, 1000.f, 1000.f},
            {true, true, false, false, true, true, false, true, true, false, true, false},
            {false, false, false, false, false, false, false, false, false, false, false, false},
            {0.f, 700.f, 1200.f, 1300.f, 1600.f, 1900.f}
        },
        // 2: Bayati (Arabic Quarter-Tone Maqam: 1, d2 (-50c = 150c), b3, 4, 5, b6, b7)
        // Semitone 2 (major 2nd) is lowered by a quarter tone (-50 cents -> 150 cents)!
        // Semitone 9 (major 6th) is also neutral (-50 cents -> 850 cents) in ascending Bayati.
        {
            "Bayati (Quarter-Tone)",
            "BAYATI",
            "Arabic Maqam",
            {0.f, 150.f, 150.f, 300.f, 300.f, 500.f, 500.f, 700.f, 800.f, 850.f, 1000.f, 1000.f},
            {true, false, true, true, false, true, false, true, true, true, true, false},
            {false, true, true, false, false, false, false, false, false, true, false, false},
            {0.f, 500.f, 700.f, 1200.f, 1350.f, 1900.f}
        },
        // 3: Hirajoshi (Japanese Pentatonic: 1, 2, b3, 5, b6)
        {
            "Hirajoshi (Japanese)",
            "HIRAJOSHI",
            "Japan / Koto",
            {0.f, 200.f, 200.f, 300.f, 300.f, 700.f, 700.f, 700.f, 800.f, 800.f, 1200.f, 1200.f},
            {true, false, true, true, false, false, false, true, true, false, false, false},
            {false, false, false, false, false, false, false, false, false, false, false, false},
            {0.f, 200.f, 700.f, 800.f, 1200.f, 1900.f}
        },
        // 4: In-Sen (Japanese Shakuhachi: 1, b2, 4, 5, b7)
        {
            "In-Sen (Shakuhachi)",
            "IN-SEN",
            "Japan / Samurai",
            {0.f, 100.f, 100.f, 500.f, 500.f, 500.f, 700.f, 700.f, 700.f, 1000.f, 1000.f, 1200.f},
            {true, true, false, false, false, true, false, true, false, false, true, false},
            {false, false, false, false, false, false, false, false, false, false, false, false},
            {0.f, 500.f, 700.f, 1200.f, 1300.f, 1900.f}
        },
        // 5: Bhairav (Hindustani Morning Raga: 1, b2 (flat komal re ~90c), 3, 4, 5, b6 (~790c), 7)
        {
            "Bhairav (Raga)",
            "BHAIRAV",
            "India / Sitar",
            {0.f, 92.f, 92.f, 400.f, 400.f, 500.f, 500.f, 700.f, 792.f, 792.f, 1100.f, 1100.f},
            {true, true, false, false, true, true, false, true, true, false, false, true},
            {false, true, false, false, false, false, false, false, true, false, false, false},
            {0.f, 700.f, 1200.f, 1292.f, 1600.f, 1900.f}
        },
        // 6: Dorian Desert (Armenian / Gladiator Duduk: 1, 2, b3, 4, 5, 6, b7)
        {
            "Dorian Desert",
            "DORIAN",
            "Armenia / Epic",
            {0.f, 0.f, 200.f, 300.f, 300.f, 500.f, 500.f, 700.f, 700.f, 900.f, 1000.f, 1000.f},
            {true, false, true, true, false, true, false, true, false, true, true, false},
            {false, false, false, false, false, false, false, false, false, false, false, false},
            {0.f, 700.f, 1200.f, 1400.f, 1500.f, 1900.f}
        }
    }};

    const int idx = std::clamp(static_cast<int>(type), 0, static_cast<int>(ScaleType::Count) - 1);
    return kScales[static_cast<size_t>(idx)];
}

// Compute exact frequency in Hz for a MIDI note given active scale and root pitch class (0=C..11=B)
inline float midiToWorldFreq(int midiNote, ScaleType scale, int rootPitchClass, float pitchBendSemitones = 0.0f) noexcept
{
    rootPitchClass = ((rootPitchClass % 12) + 12) % 12;
    if (scale == ScaleType::Equal12TET)
    {
        const float semi = static_cast<float>(midiNote) + pitchBendSemitones;
        return 440.0f * std::pow(2.0f, (semi - 69.0f) / 12.0f);
    }

    const auto& def = getScaleDefinition(scale);
    const int rel = midiNote - rootPitchClass;
    const int octave = static_cast<int>(std::floor(static_cast<float>(rel) / 12.0f));
    const int degree = ((rel % 12) + 12) % 12;

    const float centsFromRoot = static_cast<float>(octave * 1200) + def.targetCents[static_cast<size_t>(degree)];
    const float midiEquiv = static_cast<float>(rootPitchClass) + centsFromRoot / 100.0f + pitchBendSemitones;
    return 440.0f * std::pow(2.0f, (midiEquiv - 69.0f) / 12.0f);
}

inline bool isNoteInScale(int midiNote, ScaleType scale, int rootPitchClass) noexcept
{
    rootPitchClass = ((rootPitchClass % 12) + 12) % 12;
    const int degree = (((midiNote - rootPitchClass) % 12) + 12) % 12;
    return getScaleDefinition(scale).isScaleDegree[static_cast<size_t>(degree)];
}

inline bool isNoteMicrotonal(int midiNote, ScaleType scale, int rootPitchClass) noexcept
{
    rootPitchClass = ((rootPitchClass % 12) + 12) % 12;
    const int degree = (((midiNote - rootPitchClass) % 12) + 12) % 12;
    return getScaleDefinition(scale).isMicrotonal[static_cast<size_t>(degree)];
}

// Pure-DSP Physical Tanpura / Desert Drone Engine
// 4 continuously re-plucked curved-bridge (jawari) drone strings tuned to Root & Fifth
// producing a hypnotic, warm acoustic bed underneath solo world lines.
class TanpuraDrone
{
public:
    void prepare(float sr)
    {
        sampleRate = std::max(8000.0f, sr);
        for (int i = 0; i < 4; ++i)
        {
            strings[i].prepare(static_cast<int>(sampleRate / 35.0f) + 32);
            lp[i].setCutoff(2600.0f, sampleRate);
            dc[i].setSampleRate(sampleRate);
            pluckPhase[i] = static_cast<float>(i) * 0.25f;
        }

        // Warm resonant gourd / desert cavity body
        bodyL.configure({{
            ModalBody<3>::ModeSpec{155.0f, 4.5f, 0.55f},
            ModalBody<3>::ModeSpec{340.0f, 6.0f, 0.45f},
            ModalBody<3>::ModeSpec{780.0f, 8.0f, 0.28f}
        }}, sampleRate);
        bodyR.configure({{
            ModalBody<3>::ModeSpec{162.0f, 4.5f, 0.55f},
            ModalBody<3>::ModeSpec{355.0f, 6.0f, 0.45f},
            ModalBody<3>::ModeSpec{810.0f, 8.0f, 0.28f}
        }}, sampleRate);
        noise.seed(0x7A491234u);
        reset();
    }

    void reset() noexcept
    {
        for (int i = 0; i < 4; ++i)
        {
            strings[i].clear();
            lp[i].reset();
            dc[i].reset();
            pluckPhase[i] = static_cast<float>(i) * 0.25f;
            excBurst[i] = 0;
        }
        bodyL.reset();
        bodyR.reset();
        levelSmooth.reset(0.0f);
        levelSmooth.setCutoff(6.0f, sampleRate);
        noise.reset();
        shimmerPhase = 0.0f;
        lastRootClass = -1;
        lastJawari = -1.0f;
    }

    void process(float& outL, float& outR, float droneLevel, int rootPitchClass, float jawariAmount) noexcept
    {
        const float targetLvl = clampf(droneLevel, 0.0f, 1.0f);
        const float lvl = levelSmooth.process(targetLvl);

        if (lvl < 0.0005f)
        {
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        // Base drone root in octave 2 (hoisted pow/exp when root & jawari unchanged!)
        const int normRoot = ((rootPitchClass % 12) + 12) % 12;
        if (normRoot != lastRootClass)
        {
            lastRootClass = normRoot;
            const int rootMidi = 36 + normRoot;
            cachedRootHz = 440.0f * std::pow(2.0f, (static_cast<float>(rootMidi) - 69.0f) / 12.0f);
        }
        if (std::abs(jawariAmount - lastJawari) > 1.0e-4f)
        {
            lastJawari = jawariAmount;
            const float cut = 1600.0f + 2200.0f * jawariAmount;
            for (int i = 0; i < 4; ++i)
                lp[i].setCutoff(cut, sampleRate);
        }

        const float fRoot = cachedRootHz;

        // Classic Tanpura tuning: Pa (5th), Sa (Oct), Sa (Oct, slightly detuned), Low Sa (Root)
        const float freqs[4] = {
            fRoot * 1.498307f,      // Fifth (Pa)
            fRoot * 2.0f,           // Upper Sa
            fRoot * 2.0025f,        // Shimmering doubled Sa (+2 cents)
            fRoot                   // Deep Root (Kharaj Sa)
        };

        // Cycle through slow rhythmic finger plucks (~0.24 Hz cycle)
        const float cycleRate = 0.23f / sampleRate;
        shimmerPhase += 0.17f / sampleRate;
        if (shimmerPhase >= 1.0f) shimmerPhase -= 1.0f;

        float sumL = 0.0f;
        float sumR = 0.0f;
        const float pans[4] = {0.32f, 0.68f, 0.42f, 0.58f};

        for (int i = 0; i < 4; ++i)
        {
            pluckPhase[i] += cycleRate;
            if (pluckPhase[i] >= 1.0f)
            {
                pluckPhase[i] -= 1.0f;
                excBurst[i] = static_cast<int>(sampleRate * 0.0045f);
            }

            const float period = sampleRate / std::max(40.0f, freqs[i]);
            const float delaySamples = std::max(4.0f, period - lp[i].phaseDelaySamples());

            float y = strings[i].read(delaySamples);

            // Curved bridge (jawari) unilateral buzz nonlinearity
            const float buzzThresh = 0.14f - 0.09f * jawariAmount;
            if (y < -buzzThresh)
            {
                const float pen = (-buzzThresh - y);
                y += pen * (0.35f + 0.45f * jawariAmount) * fastTanh(pen * 4.5f);
            }

            float exc = 0.0f;
            if (excBurst[i] > 0)
            {
                const float env = static_cast<float>(excBurst[i]) / (sampleRate * 0.0045f);
                exc = (noise.nextPink() * 0.65f + 0.35f * std::sin(env * kPi)) * 0.24f * env;
                --excBurst[i];
            }

            // Gentle continuous desert harmonic sustain feed so drone never drops to silence
            const float sustainDrive = 0.00045f * std::sin(kTwoPi * (freqs[i] * shimmerPhase * 0.01f + static_cast<float>(i) * 0.25f));
            const float fb = 0.9987f;
            const float nextSample = dc[i].process(lp[i].process(y * fb + exc + sustainDrive));
            strings[i].push(fastTanh(nextSample * 1.15f));

            sumL += nextSample * (1.0f - pans[i]);
            sumR += nextSample * pans[i];
        }

        // Blend direct string buzz with warm gourd cavity modes
        const float resonantL = bodyL.process(sumL) * 0.55f + sumL * 0.45f;
        const float resonantR = bodyR.process(sumR) * 0.55f + sumR * 0.45f;

        outL = resonantL * lvl * 0.62f;
        outR = resonantR * lvl * 0.62f;
    }

private:
    float sampleRate = 48000.0f;
    std::array<DelayLine, 4> strings;
    std::array<OnePole, 4> lp;
    std::array<DcBlocker, 4> dc;
    std::array<float, 4> pluckPhase{};
    std::array<int, 4> excBurst{};
    ModalBody<3> bodyL, bodyR;
    OnePole levelSmooth;
    NoiseGen noise;
    float shimmerPhase = 0.0f;
    int lastRootClass = -1;
    float cachedRootHz = 73.42f;
    float lastJawari = -1.0f;
};

} // namespace worldx::dsp
