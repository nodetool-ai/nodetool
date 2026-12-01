#pragma once
#include <array>
#include <cmath>
#include <algorithm>

namespace strata::dsp
{
    enum class ScaleType : int
    {
        Free = 0,
        OctavesAndFifths = 1,
        MinorPentatonic = 2,
        Dorian = 3,
        NaturalMinor = 4,
        Lydian = 5,
        Major = 6,
        HarmonicMinor = 7,
        Chromatic = 8
    };

    /** Quantizes a semitone offset to the nearest interval in a cinematic musical scale. */
    inline float quantizePitchOffset(float semitones, ScaleType scale) noexcept
    {
        if (scale == ScaleType::Free)
            return semitones;

        if (scale == ScaleType::Chromatic)
            return std::round(semitones);

        // Allowed pitch classes within an octave (0..11)
        const int* notes = nullptr;
        int count = 0;

        static constexpr int kOctFifth[]   = { 0, 7 };
        static constexpr int kMinPent[]    = { 0, 3, 5, 7, 10 };
        static constexpr int kDorian[]     = { 0, 2, 3, 5, 7, 9, 10 };
        static constexpr int kNatMinor[]   = { 0, 2, 3, 5, 7, 8, 10 };
        static constexpr int kLydian[]     = { 0, 2, 4, 6, 7, 9, 11 };
        static constexpr int kMajor[]      = { 0, 2, 4, 5, 7, 9, 11 };
        static constexpr int kHarmMinor[]  = { 0, 2, 3, 5, 7, 8, 11 };

        switch (scale)
        {
            case ScaleType::Free:             return semitones;
            case ScaleType::Chromatic:        return std::round(semitones);
            case ScaleType::OctavesAndFifths: notes = kOctFifth;  count = 2; break;
            case ScaleType::MinorPentatonic:  notes = kMinPent;   count = 5; break;
            case ScaleType::Dorian:           notes = kDorian;    count = 7; break;
            case ScaleType::NaturalMinor:     notes = kNatMinor;  count = 7; break;
            case ScaleType::Lydian:           notes = kLydian;    count = 7; break;
            case ScaleType::Major:            notes = kMajor;     count = 7; break;
            case ScaleType::HarmonicMinor:    notes = kHarmMinor; count = 7; break;
        }

        const int octave = static_cast<int>(std::floor(semitones / 12.0f));
        const float rem = semitones - static_cast<float>(octave) * 12.0f;

        float bestNote = static_cast<float>(octave * 12 + notes[0]);
        float bestDist = std::abs(semitones - bestNote);

        for (int octOffset = -1; octOffset <= 1; ++octOffset)
        {
            for (int i = 0; i < count; ++i)
            {
                const float candidate = static_cast<float>((octave + octOffset) * 12 + notes[i]);
                const float d = std::abs(semitones - candidate);
                if (d < bestDist)
                {
                    bestDist = d;
                    bestNote = candidate;
                }
            }
        }
        (void) rem;
        return bestNote;
    }
}
