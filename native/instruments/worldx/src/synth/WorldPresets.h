#pragma once

#include "WorldParameters.h"
#include <array>

namespace worldx
{

struct WorldPreset
{
    const char* name;
    const char* category;
    SynthParams params;
};

constexpr int kNumFactoryPresets = 16;

inline const std::array<WorldPreset, kNumFactoryPresets>& getFactoryPresets() noexcept
{
    using I = InstrumentType;
    using S = dsp::ScaleType;
    using R = dsp::SpaceType;

    static const std::array<WorldPreset, kNumFactoryPresets> kPresets = {{
        // 01 Desert Duduk Lament (Gladiator / Dune epic solo)
        {
            "01 Desert Duduk Lament", "Desert Epic",
            { I::Duduk, S::DorianDesert, 2, R::Canyon,
              0.80f, 0.52f, 0.80f, 0.40f,
              0.52f, 4.5f, 0.09f, true,
              0.25f, 0.32f,
              0.52f, 0.76f, 0.20f, 0.42f, 0.34f, 0.0f }
        },
        // 02 Samurai Shakuhachi Wind (Shogun misty bamboo flute)
        {
            "02 Samurai Shakuhachi Wind", "East Asian",
            { I::Shakuhachi, S::InSen, 2, R::Temple,
              0.78f, 0.62f, 0.66f, 0.72f,
              0.38f, 4.9f, 0.06f, true,
              0.15f, 0.14f,
              0.48f, 0.70f, 0.24f, 0.36f, 0.32f, 0.0f }
        },
        // 03 Midnight Erhu Solo (Singing tragic spike fiddle)
        {
            "03 Midnight Erhu Solo", "East Asian",
            { I::Erhu, S::Equal12TET, 9, R::Temple,
              0.82f, 0.58f, 0.84f, 0.42f,
              0.62f, 5.4f, 0.12f, true,
              0.20f, 0.00f,
              0.44f, 0.66f, 0.14f, 0.32f, 0.24f, 0.0f }
        },
        // 04 Damascus Oud Solo (Warm double-course desert lute)
        {
            "04 Damascus Oud Solo", "Middle East",
            { I::Oud, S::HijazPhrygianDom, 2, R::Chamber,
              0.80f, 0.60f, 0.78f, 0.52f,
              0.18f, 4.8f, 0.01f, false,
              0.18f, 0.12f,
              0.34f, 0.52f, 0.15f, 0.28f, 0.22f, 0.5f }
        },
        // 05 Sherlock Cimbalom Tension (Hammered suspense dulcimer)
        {
            "05 Sherlock Cimbalom Tension", "Spy Thriller",
            { I::Cimbalom, S::Equal12TET, 2, R::Chamber,
              0.84f, 0.78f, 0.74f, 0.66f,
              0.10f, 5.0f, 0.00f, false,
              0.22f, 0.00f,
              0.32f, 0.48f, 0.22f, 0.25f, 0.36f, 0.5f }
        },
        // 06 Kyoto Koto Rain (Silk plucked Paulownia zither)
        {
            "06 Kyoto Koto Rain", "East Asian",
            { I::KotoSitar, S::Hirajoshi, 2, R::Temple,
              0.78f, 0.54f, 0.80f, 0.16f,
              0.22f, 4.4f, 0.00f, false,
              0.20f, 0.00f,
              0.46f, 0.64f, 0.26f, 0.35f, 0.34f, 0.5f }
        },
        // 07 Varanasi Sitar Jawari (Curved-bridge buzz + sympathetic taraf)
        {
            "07 Varanasi Sitar Jawari", "Hindustani",
            { I::KotoSitar, S::Bhairav, 2, R::Temple,
              0.84f, 0.74f, 0.74f, 0.86f,
              0.35f, 4.6f, 0.02f, false,
              0.82f, 0.34f,
              0.42f, 0.62f, 0.18f, 0.38f, 0.26f, 0.0f }
        },
        // 08 Dune Spice Chant Duduk (Vast canyon reed + heavy desert drone)
        {
            "08 Dune Spice Chant Duduk", "Desert Sci-Fi",
            { I::Duduk, S::HijazPhrygianDom, 2, R::Canyon,
              0.86f, 0.64f, 0.86f, 0.58f,
              0.58f, 4.1f, 0.14f, true,
              0.42f, 0.52f,
              0.66f, 0.86f, 0.32f, 0.52f, 0.48f, -0.5f }
        },
        // 09 Himalayan Bamboo Mist (Ethereal soft breathy flute)
        {
            "09 Himalayan Bamboo Mist", "Folk / Drama",
            { I::Shakuhachi, S::DorianDesert, 7, R::Canyon,
              0.68f, 0.48f, 0.72f, 0.80f,
              0.44f, 4.2f, 0.09f, true,
              0.25f, 0.28f,
              0.64f, 0.84f, 0.34f, 0.48f, 0.44f, 0.0f }
        },
        // 10 Silk Road Erhu & Drone (Emotional bowed lead over tanpura bed)
        {
            "10 Silk Road Erhu & Drone", "Historical Epic",
            { I::Erhu, S::DorianDesert, 2, R::Canyon,
              0.84f, 0.62f, 0.82f, 0.48f,
              0.66f, 5.2f, 0.15f, true,
              0.35f, 0.38f,
              0.54f, 0.76f, 0.24f, 0.44f, 0.36f, -0.5f }
        },
        // 11 Cairo Maqam Oud (Quarter-tone Arabic Bayati fretless lute)
        {
            "11 Cairo Maqam Oud", "Arabic Maqam",
            { I::Oud, S::BayatiQuarterTone, 2, R::Temple,
              0.82f, 0.68f, 0.82f, 0.64f,
              0.26f, 5.1f, 0.01f, false,
              0.25f, 0.24f,
              0.40f, 0.58f, 0.20f, 0.34f, 0.28f, 0.5f }
        },
        // 12 Hammered Santoor Shimmer (Persian / Kashmiri bright shimmering dulcimer)
        {
            "12 Hammered Santoor Shimmer", "Folk / World",
            { I::Cimbalom, S::HijazPhrygianDom, 2, R::Temple,
              0.88f, 0.62f, 0.78f, 0.84f,
              0.12f, 5.0f, 0.00f, false,
              0.45f, 0.26f,
              0.50f, 0.72f, 0.30f, 0.36f, 0.40f, 0.0f }
        },
        // 13 Dark Thriller Cimbalom (Dry hard wooden spoon strikes, tight chamber)
        {
            "13 Dark Thriller Cimbalom", "Spy Thriller",
            { I::Cimbalom, S::Equal12TET, 0, R::Chamber,
              0.90f, 0.94f, 0.68f, 0.50f,
              0.05f, 5.0f, 0.00f, false,
              0.10f, 0.00f,
              0.24f, 0.38f, 0.28f, 0.21f, 0.42f, 0.5f }
        },
        // 14 Temple Sitar & Tanpura (Deep meditative jawari + rich drone bed)
        {
            "14 Temple Sitar & Tanpura", "Hindustani",
            { I::KotoSitar, S::Bhairav, 0, R::Canyon,
              0.82f, 0.68f, 0.80f, 0.92f,
              0.42f, 4.4f, 0.03f, false,
              0.92f, 0.54f,
              0.56f, 0.78f, 0.28f, 0.46f, 0.38f, -0.5f }
        },
        // 15 Ghost Shakuhachi Overblow (Intense muraiki chiff & harmonic edge)
        {
            "15 Ghost Shakuhachi Overblow", "Horror / Samurai",
            { I::Shakuhachi, S::InSen, 4, R::Canyon,
              0.92f, 0.86f, 0.70f, 0.94f,
              0.50f, 5.6f, 0.11f, true,
              0.20f, 0.22f,
              0.62f, 0.84f, 0.38f, 0.45f, 0.50f, -0.5f }
        },
        // 16 Nomad Ensemble Echo (Oud with desert echo & warm drone)
        {
            "16 Nomad Ensemble Echo", "Desert Epic",
            { I::Oud, S::DorianDesert, 2, R::Canyon,
              0.84f, 0.56f, 0.80f, 0.62f,
              0.24f, 4.6f, 0.02f, false,
              0.40f, 0.40f,
              0.54f, 0.76f, 0.38f, 0.42f, 0.46f, 0.0f }
        }
    }};

    return kPresets;
}

} // namespace worldx
