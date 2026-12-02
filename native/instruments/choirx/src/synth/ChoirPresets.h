#pragma once

#include "synth/ChoirParams.h"

#include <array>

namespace choirx
{

struct FactoryPreset
{
    const char* number;
    const char* name;
    const char* category;
    SynthParams params;
};

inline const std::array<FactoryPreset, 16>& getFactoryPresets() noexcept
{
    static const std::array<FactoryPreset, 16> kPresets {{
        // 01 Cathedral SATB Aah — lush sacred film choir
        {
            "01", "Cathedral SATB Aah", "SACRED",
            SynthParams {
                VoiceSection::AutoSATB, 2,
                0.50f, 0.95f, 0.14f, VowelModSource::Dynamics, 0.22f,
                0.00f, 0.36f, 0.64f, 0.24f, 0.00f,
                0.56f, 0.82f, 0.44f, 5.40f, 0.38f,
                0.36f, 0.70f, 0.90f, 1.15f, false, 0.08f,
                SpaceMode::Cathedral, 0.78f, 0.40f, 0.06f, 0.46f,
                0.76f, 0.82f
            }
        },
        // 02 Nordic Ethereal Ooh — cool luminous pure vowel pad
        {
            "02", "Nordic Ethereal Ooh", "ETHEREAL",
            SynthParams {
                VoiceSection::AutoSATB, 2,
                0.04f, 0.06f, 0.08f, VowelModSource::Lfo, 0.16f,
                0.05f, 0.62f, 0.36f, 0.38f, 0.04f,
                0.52f, 0.86f, 0.28f, 5.10f, 0.55f,
                0.65f, 0.85f, 0.92f, 1.85f, false, 0.10f,
                SpaceMode::Cathedral, 0.86f, 0.36f, 0.22f, 0.56f,
                0.66f, 0.84f
            }
        },
        // 03 Epic Trailer Fortissimo — massive symphonic brass-rivaling choir
        {
            "03", "Epic Trailer Fortissimo", "EPIC",
            SynthParams {
                VoiceSection::AutoSATB, 3,
                0.52f, 0.98f, 0.18f, VowelModSource::Dynamics, 0.30f,
                -0.04f, 0.16f, 0.94f, 0.14f, 0.00f,
                0.68f, 0.92f, 0.52f, 5.75f, 0.24f,
                0.14f, 0.45f, 0.94f, 0.95f, false, 0.06f,
                SpaceMode::ScoringStage, 0.76f, 0.28f, 0.04f, 0.40f,
                0.95f, 0.80f
            }
        },
        // 04 Vowel Swell (Oo->Ah) — dynamic morphing film pad
        {
            "04", "Vowel Swell (Oo->Ah)", "MORPH",
            SynthParams {
                VoiceSection::AutoSATB, 2,
                0.06f, 0.10f, 0.88f, VowelModSource::ModAndEnv, 0.24f,
                0.00f, 0.44f, 0.68f, 0.28f, 0.00f,
                0.58f, 0.85f, 0.46f, 5.45f, 0.42f,
                0.85f, 0.95f, 0.90f, 1.45f, false, 0.09f,
                SpaceMode::Cathedral, 0.80f, 0.42f, 0.10f, 0.48f,
                0.78f, 0.82f
            }
        },
        // 05 Solo Soprano Lament — expressive legato soloist with delayed vibrato
        {
            "05", "Solo Soprano Lament", "SOLO",
            SynthParams {
                VoiceSection::Soprano, 0,
                0.48f, 0.90f, 0.12f, VowelModSource::Envelope, 0.20f,
                0.04f, 0.34f, 0.72f, 0.26f, 0.00f,
                0.18f, 0.32f, 0.62f, 5.65f, 0.42f,
                0.16f, 0.55f, 0.92f, 0.72f, true, 0.11f,
                SpaceMode::Cathedral, 0.74f, 0.38f, 0.08f, 0.44f,
                0.82f, 0.86f
            }
        },
        // 06 Angelic Boys Choir — pure radiant treble ensemble
        {
            "06", "Angelic Boys Choir", "SACRED",
            SynthParams {
                VoiceSection::Boys, 2,
                0.20f, 0.74f, 0.10f, VowelModSource::Dynamics, 0.18f,
                0.06f, 0.56f, 0.48f, 0.30f, 0.00f,
                0.42f, 0.74f, 0.18f, 5.20f, 0.58f,
                0.32f, 0.60f, 0.90f, 1.25f, false, 0.07f,
                SpaceMode::Cathedral, 0.82f, 0.34f, 0.18f, 0.50f,
                0.74f, 0.84f
            }
        },
        // 07 Dark Gregorian Basses — resonant monastic low fifths
        {
            "07", "Dark Gregorian Basses", "SACRED",
            SynthParams {
                VoiceSection::Bass, 2,
                0.10f, 0.88f, 0.12f, VowelModSource::Dynamics, 0.15f,
                -0.14f, 0.28f, 0.78f, 0.18f, 0.00f,
                0.60f, 0.76f, 0.34f, 4.95f, 0.44f,
                0.28f, 0.60f, 0.92f, 1.10f, false, 0.08f,
                SpaceMode::Cathedral, 0.82f, 0.56f, 0.00f, 0.48f,
                0.84f, 0.84f
            }
        },
        // 08 Gothic Whisper Cluster — eerie horror/thriller choral whisper
        {
            "08", "Gothic Whisper Cluster", "HORROR",
            SynthParams {
                VoiceSection::AutoSATB, 3,
                0.78f, 0.34f, 0.48f, VowelModSource::Lfo, 0.34f,
                0.08f, 0.75f, 0.76f, 0.92f, 0.94f,
                0.86f, 0.98f, 0.35f, 5.90f, 0.15f,
                0.58f, 0.90f, 0.90f, 1.75f, false, 0.12f,
                SpaceMode::Abyss, 0.84f, 0.22f, 0.06f, 0.56f,
                0.86f, 0.92f
            }
        },
        // 09 Sacred Hum (Mmm) — intimate closed-mouth warm nasal hum
        {
            "09", "Sacred Hum (Mmm)", "INTIMATE",
            SynthParams {
                VoiceSection::AutoSATB, 2,
                0.50f, 0.02f, 0.06f, VowelModSource::Dynamics, 0.15f,
                -0.03f, 0.68f, 0.42f, 0.22f, 0.00f,
                0.48f, 0.70f, 0.26f, 5.15f, 0.48f,
                0.45f, 0.75f, 0.92f, 1.20f, false, 0.08f,
                SpaceMode::ScoringStage, 0.68f, 0.58f, 0.00f, 0.38f,
                0.72f, 0.90f
            }
        },
        // 10 Dune Desert Chant — dramatic modal solo/unison chant with nasal edge
        {
            "10", "Dune Desert Chant", "FANTASY",
            SynthParams {
                VoiceSection::Tenor, 1,
                0.64f, 0.94f, 0.24f, VowelModSource::Envelope, 0.32f,
                -0.08f, 0.18f, 0.88f, 0.32f, 0.05f,
                0.36f, 0.62f, 0.58f, 6.05f, 0.26f,
                0.18f, 0.55f, 0.88f, 1.15f, true, 0.16f,
                SpaceMode::Abyss, 0.84f, 0.44f, 0.08f, 0.50f,
                0.86f, 0.84f
            }
        },
        // 11 Sci-Fi Celestial Shimmer — angelic wide choir with octave cathedral shimmer
        {
            "11", "Sci-Fi Celestial Shimmer", "SCI-FI",
            SynthParams {
                VoiceSection::AutoSATB, 3,
                0.24f, 0.36f, 0.42f, VowelModSource::Lfo, 0.18f,
                0.10f, 0.54f, 0.58f, 0.42f, 0.08f,
                0.64f, 0.96f, 0.36f, 5.30f, 0.45f,
                0.72f, 0.95f, 0.92f, 2.40f, false, 0.10f,
                SpaceMode::Abyss, 0.92f, 0.24f, 0.78f, 0.64f,
                0.78f, 0.80f
            }
        },
        // 12 Intimate Chamber Ensemble — close studio 2-singer chamber choir
        {
            "12", "Intimate Chamber Ensemble", "INTIMATE",
            SynthParams {
                VoiceSection::AutoSATB, 1,
                0.38f, 0.84f, 0.10f, VowelModSource::Dynamics, 0.20f,
                0.00f, 0.48f, 0.54f, 0.34f, 0.00f,
                0.36f, 0.64f, 0.36f, 5.25f, 0.38f,
                0.22f, 0.55f, 0.88f, 0.68f, false, 0.07f,
                SpaceMode::Chamber, 0.54f, 0.48f, 0.00f, 0.28f,
                0.70f, 0.86f
            }
        },
        // 13 Horror Ligeti Cluster — haunting micro-detuned eerie dissonant choir
        {
            "13", "Horror Ligeti Cluster", "HORROR",
            SynthParams {
                VoiceSection::AutoSATB, 3,
                0.86f, 0.18f, 0.55f, VowelModSource::Lfo, 0.26f,
                0.14f, 0.42f, 0.74f, 0.52f, 0.28f,
                0.96f, 0.96f, 0.64f, 6.20f, 0.20f,
                0.95f, 1.10f, 0.92f, 2.20f, false, 0.15f,
                SpaceMode::Abyss, 0.90f, 0.30f, 0.26f, 0.60f,
                0.80f, 0.80f
            }
        },
        // 14 Celtic Solo Alto — warm husky storytelling solo alto
        {
            "14", "Celtic Solo Alto", "SOLO",
            SynthParams {
                VoiceSection::Alto, 0,
                0.28f, 0.86f, 0.15f, VowelModSource::Envelope, 0.20f,
                -0.02f, 0.46f, 0.62f, 0.42f, 0.02f,
                0.16f, 0.28f, 0.52f, 5.35f, 0.48f,
                0.14f, 0.50f, 0.90f, 0.65f, true, 0.10f,
                SpaceMode::ScoringStage, 0.70f, 0.44f, 0.04f, 0.38f,
                0.76f, 0.88f
            }
        },
        // 15 Cathedral Requiem Tutti — thunderous full 8x symphonic choir
        {
            "15", "Cathedral Requiem Tutti", "EPIC",
            SynthParams {
                VoiceSection::AutoSATB, 3,
                0.46f, 0.96f, 0.22f, VowelModSource::Dynamics, 0.25f,
                -0.02f, 0.22f, 0.92f, 0.18f, 0.00f,
                0.72f, 0.94f, 0.50f, 5.60f, 0.26f,
                0.20f, 0.55f, 0.94f, 1.35f, false, 0.07f,
                SpaceMode::Cathedral, 0.86f, 0.32f, 0.12f, 0.50f,
                0.94f, 0.78f
            }
        },
        // 16 Breath of Mist Pad — half-whispered ambient film atmosphere
        {
            "16", "Breath of Mist Pad", "ETHEREAL",
            SynthParams {
                VoiceSection::AutoSATB, 3,
                0.16f, 0.28f, 0.52f, VowelModSource::Lfo, 0.14f,
                0.04f, 0.72f, 0.46f, 0.78f, 0.56f,
                0.74f, 0.95f, 0.28f, 4.90f, 0.60f,
                1.10f, 1.20f, 0.92f, 2.60f, false, 0.12f,
                SpaceMode::Abyss, 0.92f, 0.34f, 0.48f, 0.64f,
                0.74f, 0.86f
            }
        }
    }};

    return kPresets;
}

} // namespace choirx
