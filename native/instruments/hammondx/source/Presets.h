#pragma once

#include "dsp/HammondConstants.h"
#include <array>
#include <string>
#include <vector>

namespace hammondx {

struct HammondPreset {
    std::string name;
    std::string category;

    // Drawbars 0..8
    std::array<int, 9> upperDrawbars;
    std::array<int, 9> lowerDrawbars;
    std::array<int, 2> pedalDrawbars;

    // Percussion
    bool percOn = false;
    bool percSoft = false;
    bool percFast = true;
    bool percThird = true;

    // Scanner Vibrato/Chorus
    int vibratoMode = 6; // 0=Off, 1=V1, 2=C1, 3=V2, 4=C2, 5=V3, 6=C3
    bool vibratoUpper = true;
    bool vibratoLower = false;

    // Generator & Tone
    float keyClick = 0.55f;
    float leakage = 0.25f;
    float generatorAge = 0.45f; // 0=Recapped Mint, 0.5=Classic '58, 1.0=Gritty Vintage
    bool lowerFoldback = true;

    // Preamp & Swell
    float swell = 0.85f;
    float drive = 0.35f;
    float bodyWarmth = 0.55f;

    // Leslie 122/147
    bool leslieBypass = false;
    int leslieSpeed = 1; // 0=Stop, 1=Slow, 2=Fast
    float leslieHornLevel = 0.52f;
    float leslieMicDist = 0.35f;
    float leslieStereoWidth = 0.85f;
    float leslieCabinetRes = 0.50f;

    // Spring Reverb
    float reverbMix = 0.18f;
    float reverbDecay = 0.45f;

    // Master
    float masterGain = 0.82f;
};

inline const std::vector<HammondPreset>& getFactoryPresets() {
    static const std::vector<HammondPreset> presets = {
        {
            "888 Jimmy Jazz", "Jazz",
            {8, 8, 8, 0, 0, 0, 0, 0, 0},
            {8, 3, 8, 0, 0, 0, 0, 0, 0},
            {8, 6},
            true, false, true, true, // Perc ON, Normal, Fast, 3rd
            6, true, false,          // C3 Upper
            0.58f, 0.22f, 0.45f, true,
            0.84f, 0.18f, 0.55f,
            false, 1, 0.58f, 0.32f, 0.85f, 0.48f,
            0.16f, 0.40f, 0.90f
        },
        {
            "Gospel Shout C3", "Gospel",
            {8, 8, 8, 6, 4, 6, 4, 4, 8},
            {8, 6, 8, 4, 0, 0, 0, 0, 0},
            {8, 8},
            false, false, true, false,
            6, true, true,           // C3 Both manuals
            0.52f, 0.25f, 0.48f, true,
            0.90f, 0.34f, 0.58f,
            false, 2, 0.62f, 0.36f, 0.90f, 0.52f,
            0.22f, 0.55f, 0.86f
        },
        {
            "Deep Purple Growl", "Rock",
            {8, 8, 8, 8, 5, 4, 2, 0, 0},
            {8, 8, 6, 4, 0, 0, 0, 0, 0},
            {8, 5},
            true, false, true, true,
            0, false, false,         // Dry into roaring Leslie/6550 crunch
            0.72f, 0.32f, 0.62f, false,
            0.96f, 0.82f, 0.65f,
            false, 2, 0.62f, 0.24f, 0.82f, 0.58f,
            0.12f, 0.35f, 0.84f
        },
        {
            "Booker T Green Onions", "Soul",
            {8, 8, 8, 8, 0, 0, 0, 0, 0},
            {8, 4, 8, 0, 0, 0, 0, 0, 0},
            {8, 4},
            true, false, true, false, // 2nd harmonic punch
            6, true, false,
            0.66f, 0.26f, 0.52f, true,
            0.88f, 0.40f, 0.58f,
            false, 1, 0.60f, 0.28f, 0.80f, 0.52f,
            0.20f, 0.46f, 0.88f
        },
        {
            "Whiter Shade Ballad", "Classic",
            {6, 8, 8, 6, 0, 0, 0, 0, 0},
            {8, 4, 6, 4, 0, 0, 0, 0, 0},
            {7, 5},
            false, true, false, false,
            6, true, true,
            0.35f, 0.20f, 0.40f, true,
            0.80f, 0.22f, 0.55f,
            false, 1, 0.48f, 0.45f, 0.88f, 0.48f,
            0.34f, 0.65f, 0.85f
        },
        {
            "Full Organ 888888888", "Full",
            {8, 8, 8, 8, 8, 8, 8, 8, 8},
            {8, 6, 8, 6, 4, 4, 0, 0, 0},
            {8, 8},
            false, false, true, true,
            6, true, true,
            0.60f, 0.35f, 0.50f, true,
            0.96f, 0.64f, 0.65f,
            false, 2, 0.55f, 0.35f, 0.92f, 0.55f,
            0.26f, 0.60f, 0.74f
        },
        {
            "Squabbling Perc", "Jazz",
            {8, 0, 0, 0, 0, 0, 0, 0, 8},
            {8, 4, 7, 0, 0, 0, 0, 0, 0},
            {8, 6},
            true, false, true, true,
            6, true, false,
            0.72f, 0.25f, 0.48f, true,
            0.88f, 0.38f, 0.58f,
            false, 2, 0.54f, 0.30f, 0.84f, 0.52f,
            0.15f, 0.38f, 0.86f
        },
        {
            "Warm Soul Comping", "Soul",
            {8, 4, 7, 3, 0, 0, 0, 0, 0},
            {6, 3, 6, 0, 0, 0, 0, 0, 0},
            {8, 5},
            false, true, true, false,
            4, true, true,           // C2 silky chorus
            0.40f, 0.22f, 0.50f, true,
            0.76f, 0.26f, 0.68f,
            false, 1, 0.46f, 0.42f, 0.85f, 0.55f,
            0.25f, 0.50f, 0.88f
        },
        {
            "Slow Perc Dream", "Jazz",
            {8, 0, 8, 0, 0, 0, 0, 0, 0},
            {8, 0, 6, 0, 0, 0, 0, 0, 0},
            {7, 4},
            true, true, false, true, // Soft, Slow, 3rd
            6, true, false,
            0.45f, 0.20f, 0.42f, true,
            0.82f, 0.20f, 0.58f,
            false, 1, 0.50f, 0.44f, 0.90f, 0.48f,
            0.30f, 0.58f, 0.86f
        },
        {
            "Funky Click Stabs", "Funk",
            {8, 5, 8, 6, 3, 5, 0, 3, 6},
            {8, 5, 6, 0, 0, 0, 0, 0, 0},
            {8, 6},
            true, false, true, false,
            0, false, false,
            0.90f, 0.36f, 0.55f, true,
            0.92f, 0.52f, 0.60f,
            false, 0, 0.56f, 0.24f, 0.72f, 0.62f,
            0.10f, 0.28f, 0.82f
        },
        {
            "Sub Bass Monster", "Bass",
            {8, 6, 8, 2, 0, 0, 0, 0, 0},
            {8, 6, 8, 0, 0, 0, 0, 0, 0},
            {8, 8},
            true, false, true, false,
            2, true, false,          // C1 gentle chorus
            0.50f, 0.30f, 0.65f, false, // Full C1 16' sub-bass unlocked!
            0.92f, 0.48f, 0.82f,
            false, 1, 0.42f, 0.30f, 0.78f, 0.68f,
            0.14f, 0.35f, 0.84f
        },
        {
            "Recapped Mint B-3", "Studio",
            {8, 6, 8, 5, 3, 4, 2, 2, 4},
            {6, 4, 6, 3, 0, 0, 0, 0, 0},
            {7, 6},
            true, true, true, true,
            6, true, false,
            0.48f, 0.12f, 0.08f, true, // Freshly recapped bright calibration
            0.84f, 0.18f, 0.45f,
            false, 1, 0.52f, 0.38f, 0.88f, 0.42f,
            0.20f, 0.48f, 0.85f
        }
    };
    return presets;
}

} // namespace hammondx
