#pragma once

#include "DreadParameters.h"
#include <array>

namespace dreadx {

struct DreadPreset {
    const char* name;
    DreadParams params;
};

inline constexpr int kNumPresets = 16;

inline const std::array<DreadPreset, kNumPresets>& getFactoryPresets() noexcept {
    static const std::array<DreadPreset, kNumPresets> presets = {{
        // 01 Waterphone Nightmare — classic sloshing stainless-steel cantilever horror glissando
        {
            "01 Waterphone Nightmare",
            {
                /*mode*/ 0, /*dread*/ 0.42f, /*droneHold*/ false,
                /*layerMetal*/ 0.92f, /*layerDrone*/ 0.44f, /*layerTexture*/ 0.32f,
                /*bowPressure*/ 0.62f, /*sloshWarp*/ 0.78f, /*dissonance*/ 0.48f, /*metallicDecay*/ 0.78f,
                /*tapeCorrupt*/ 0.24f, /*abyssSize*/ 0.76f, /*ghostShift*/ 0.52f, /*fxMix*/ 0.50f,
                /*abyssFreeze*/ false, /*textureType*/ 0, /*attack*/ 0.22f, /*masterGain*/ 0.88f
            }
        },
        // 02 Apprehension Engine Bow — scraped spring-steel rulers, bowed tank & dark low cello
        {
            "02 Apprehension Engine Bow",
            {
                /*mode*/ 2, /*dread*/ 0.48f, /*droneHold*/ false,
                /*layerMetal*/ 0.88f, /*layerDrone*/ 0.68f, /*layerTexture*/ 0.40f,
                /*bowPressure*/ 0.74f, /*sloshWarp*/ 0.44f, /*dissonance*/ 0.56f, /*metallicDecay*/ 0.82f,
                /*tapeCorrupt*/ 0.34f, /*abyssSize*/ 0.74f, /*ghostShift*/ 0.58f, /*fxMix*/ 0.48f,
                /*abyssFreeze*/ false, /*textureType*/ 2, /*attack*/ 0.16f, /*masterGain*/ 0.88f
            }
        },
        // 03 Chernobyl Geiger Drone — radioactive Geiger crackle + seismic sub-harmonic reactor hum
        {
            "03 Chernobyl Geiger Drone",
            {
                /*mode*/ 3, /*dread*/ 0.52f, /*droneHold*/ false,
                /*layerMetal*/ 0.34f, /*layerDrone*/ 0.86f, /*layerTexture*/ 0.82f,
                /*bowPressure*/ 0.58f, /*sloshWarp*/ 0.38f, /*dissonance*/ 0.62f, /*metallicDecay*/ 0.74f,
                /*tapeCorrupt*/ 0.46f, /*abyssSize*/ 0.72f, /*ghostShift*/ 0.66f, /*fxMix*/ 0.44f,
                /*abyssFreeze*/ false, /*textureType*/ 1, /*attack*/ 0.35f, /*masterGain*/ 0.86f
            }
        },
        // 04 Infinite Shepard Riser — relentless 8-octave psychoacoustic thriller suspense climb
        {
            "04 Infinite Shepard Riser",
            {
                /*mode*/ 4, /*dread*/ 0.46f, /*droneHold*/ false,
                /*layerMetal*/ 0.36f, /*layerDrone*/ 0.94f, /*layerTexture*/ 0.28f,
                /*bowPressure*/ 0.54f, /*sloshWarp*/ 0.64f, /*dissonance*/ 0.44f, /*metallicDecay*/ 0.70f,
                /*tapeCorrupt*/ 0.22f, /*abyssSize*/ 0.70f, /*ghostShift*/ 0.32f, /*fxMix*/ 0.42f,
                /*abyssFreeze*/ false, /*textureType*/ 0, /*attack*/ 0.28f, /*masterGain*/ 0.88f
            }
        },
        // 05 Bowed Cymbal Screech — 10-mode sheet-metal plate with Föppl-von Kármán cubic shimmer
        {
            "05 Bowed Cymbal Screech",
            {
                /*mode*/ 1, /*dread*/ 0.62f, /*droneHold*/ false,
                /*layerMetal*/ 0.96f, /*layerDrone*/ 0.38f, /*layerTexture*/ 0.36f,
                /*bowPressure*/ 0.86f, /*sloshWarp*/ 0.42f, /*dissonance*/ 0.68f, /*metallicDecay*/ 0.84f,
                /*tapeCorrupt*/ 0.28f, /*abyssSize*/ 0.78f, /*ghostShift*/ 0.48f, /*fxMix*/ 0.48f,
                /*abyssFreeze*/ false, /*textureType*/ 2, /*attack*/ 0.14f, /*masterGain*/ 0.84f
            }
        },
        // 06 Sub-Bass Corridor Dread — Arrival/Sicario subterranean rumble + corridor wind formants
        {
            "06 Sub-Bass Corridor Dread",
            {
                /*mode*/ 3, /*dread*/ 0.44f, /*droneHold*/ false,
                /*layerMetal*/ 0.22f, /*layerDrone*/ 0.95f, /*layerTexture*/ 0.66f,
                /*bowPressure*/ 0.36f, /*sloshWarp*/ 0.54f, /*dissonance*/ 0.46f, /*metallicDecay*/ 0.76f,
                /*tapeCorrupt*/ 0.38f, /*abyssSize*/ 0.84f, /*ghostShift*/ 0.78f, /*fxMix*/ 0.52f,
                /*abyssFreeze*/ false, /*textureType*/ 0, /*attack*/ 0.48f, /*masterGain*/ 0.90f
            }
        },
        // 07 Rusted Spring Tank Groan — dispersive metallic spring chirp & haunting mechanical resonance
        {
            "07 Rusted Spring Tank Groan",
            {
                /*mode*/ 2, /*dread*/ 0.50f, /*droneHold*/ false,
                /*layerMetal*/ 0.94f, /*layerDrone*/ 0.52f, /*layerTexture*/ 0.34f,
                /*bowPressure*/ 0.68f, /*sloshWarp*/ 0.66f, /*dissonance*/ 0.52f, /*metallicDecay*/ 0.88f,
                /*tapeCorrupt*/ 0.42f, /*abyssSize*/ 0.76f, /*ghostShift*/ 0.62f, /*fxMix*/ 0.50f,
                /*abyssFreeze*/ false, /*textureType*/ 2, /*attack*/ 0.04f, /*masterGain*/ 0.86f
            }
        },
        // 08 Hurdy-Gurdy Folk Horror — A24 Midsommar/Witch rosined wheel drone & buzzing trompette
        {
            "08 Hurdy-Gurdy Folk Horror",
            {
                /*mode*/ 3, /*dread*/ 0.46f, /*droneHold*/ false,
                /*layerMetal*/ 0.38f, /*layerDrone*/ 0.92f, /*layerTexture*/ 0.24f,
                /*bowPressure*/ 0.76f, /*sloshWarp*/ 0.48f, /*dissonance*/ 0.54f, /*metallicDecay*/ 0.66f,
                /*tapeCorrupt*/ 0.36f, /*abyssSize*/ 0.66f, /*ghostShift*/ 0.34f, /*fxMix*/ 0.40f,
                /*abyssFreeze*/ false, /*textureType*/ 2, /*attack*/ 0.18f, /*masterGain*/ 0.88f
            }
        },
        // 09 Tritone Abyss Swell — suffocating tritone bowed cluster sinking into -12st pitch cavern
        {
            "09 Tritone Abyss Swell",
            {
                /*mode*/ 1, /*dread*/ 0.66f, /*droneHold*/ false,
                /*layerMetal*/ 0.76f, /*layerDrone*/ 0.82f, /*layerTexture*/ 0.42f,
                /*bowPressure*/ 0.64f, /*sloshWarp*/ 0.58f, /*dissonance*/ 0.86f, /*metallicDecay*/ 0.84f,
                /*tapeCorrupt*/ 0.40f, /*abyssSize*/ 0.88f, /*ghostShift*/ 0.84f, /*fxMix*/ 0.58f,
                /*abyssFreeze*/ false, /*textureType*/ 0, /*attack*/ 0.65f, /*masterGain*/ 0.84f
            }
        },
        // 10 Haunted Tape Warble — heavily corrupted analog oxide flutter, dropout stutter & radio ghosts
        {
            "10 Haunted Tape Warble",
            {
                /*mode*/ 0, /*dread*/ 0.48f, /*droneHold*/ false,
                /*layerMetal*/ 0.68f, /*layerDrone*/ 0.64f, /*layerTexture*/ 0.62f,
                /*bowPressure*/ 0.48f, /*sloshWarp*/ 0.62f, /*dissonance*/ 0.50f, /*metallicDecay*/ 0.74f,
                /*tapeCorrupt*/ 0.88f, /*abyssSize*/ 0.74f, /*ghostShift*/ 0.44f, /*fxMix*/ 0.52f,
                /*abyssFreeze*/ false, /*textureType*/ 3, /*attack*/ 0.25f, /*masterGain*/ 0.86f
            }
        },
        // 11 Joker Cello Detune — bleak solo cello drone weeping with slow microtonal pitch sag
        {
            "11 Joker Cello Detune",
            {
                /*mode*/ 3, /*dread*/ 0.38f, /*droneHold*/ false,
                /*layerMetal*/ 0.26f, /*layerDrone*/ 0.94f, /*layerTexture*/ 0.22f,
                /*bowPressure*/ 0.66f, /*sloshWarp*/ 0.34f, /*dissonance*/ 0.48f, /*metallicDecay*/ 0.72f,
                /*tapeCorrupt*/ 0.44f, /*abyssSize*/ 0.72f, /*ghostShift*/ 0.26f, /*fxMix*/ 0.46f,
                /*abyssFreeze*/ false, /*textureType*/ 0, /*attack*/ 0.38f, /*masterGain*/ 0.88f
            }
        },
        // 12 Alien Monolith Hum — Arrival-inspired colossal bronze/sub-harmonic monolith resonance
        {
            "12 Alien Monolith Hum",
            {
                /*mode*/ 1, /*dread*/ 0.54f, /*droneHold*/ false,
                /*layerMetal*/ 0.72f, /*layerDrone*/ 0.88f, /*layerTexture*/ 0.54f,
                /*bowPressure*/ 0.44f, /*sloshWarp*/ 0.30f, /*dissonance*/ 0.58f, /*metallicDecay*/ 0.90f,
                /*tapeCorrupt*/ 0.30f, /*abyssSize*/ 0.90f, /*ghostShift*/ 0.88f, /*fxMix*/ 0.58f,
                /*abyssFreeze*/ false, /*textureType*/ 3, /*attack*/ 0.55f, /*masterGain*/ 0.86f
            }
        },
        // 13 Metallic Jump-Scare Stinger — razor-fast attack bowed sheet-metal & spring screech hit
        {
            "13 Metallic Jump-Scare Stinger",
            {
                /*mode*/ 1, /*dread*/ 0.84f, /*droneHold*/ false,
                /*layerMetal*/ 1.00f, /*layerDrone*/ 0.62f, /*layerTexture*/ 0.52f,
                /*bowPressure*/ 0.96f, /*sloshWarp*/ 0.68f, /*dissonance*/ 0.90f, /*metallicDecay*/ 0.76f,
                /*tapeCorrupt*/ 0.48f, /*abyssSize*/ 0.80f, /*ghostShift*/ 0.74f, /*fxMix*/ 0.46f,
                /*abyssFreeze*/ false, /*textureType*/ 2, /*attack*/ 0.008f, /*masterGain*/ 0.84f
            }
        },
        // 14 Frozen Abyssal Cavern — infinite spectral FDN freeze with ghostly waterphone shimmer
        {
            "14 Frozen Abyssal Cavern",
            {
                /*mode*/ 0, /*dread*/ 0.46f, /*droneHold*/ false,
                /*layerMetal*/ 0.84f, /*layerDrone*/ 0.56f, /*layerTexture*/ 0.48f,
                /*bowPressure*/ 0.50f, /*sloshWarp*/ 0.72f, /*dissonance*/ 0.54f, /*metallicDecay*/ 0.92f,
                /*tapeCorrupt*/ 0.32f, /*abyssSize*/ 0.96f, /*ghostShift*/ 0.72f, /*fxMix*/ 0.68f,
                /*abyssFreeze*/ true, /*textureType*/ 0, /*attack*/ 0.30f, /*masterGain*/ 0.84f
            }
        },
        // 15 Psychological Heartbeat Pulse — pulsing infrasonic beating sub + tense spring tick
        {
            "15 Psychological Heartbeat Pulse",
            {
                /*mode*/ 2, /*dread*/ 0.56f, /*droneHold*/ false,
                /*layerMetal*/ 0.58f, /*layerDrone*/ 0.92f, /*layerTexture*/ 0.56f,
                /*bowPressure*/ 0.52f, /*sloshWarp*/ 0.84f, /*dissonance*/ 0.42f, /*metallicDecay*/ 0.62f,
                /*tapeCorrupt*/ 0.38f, /*abyssSize*/ 0.68f, /*ghostShift*/ 0.54f, /*fxMix*/ 0.42f,
                /*abyssFreeze*/ false, /*textureType*/ 1, /*attack*/ 0.06f, /*masterGain*/ 0.88f
            }
        },
        // 16 Dark Descent Cluster — dissonant Shepard riser + dense microtonal cluster & dark shift
        {
            "16 Dark Descent Cluster",
            {
                /*mode*/ 4, /*dread*/ 0.70f, /*droneHold*/ false,
                /*layerMetal*/ 0.64f, /*layerDrone*/ 0.88f, /*layerTexture*/ 0.58f,
                /*bowPressure*/ 0.72f, /*sloshWarp*/ 0.52f, /*dissonance*/ 0.92f, /*metallicDecay*/ 0.82f,
                /*tapeCorrupt*/ 0.56f, /*abyssSize*/ 0.86f, /*ghostShift*/ 0.86f, /*fxMix*/ 0.56f,
                /*abyssFreeze*/ false, /*textureType*/ 3, /*attack*/ 0.42f, /*masterGain*/ 0.84f
            }
        }
    }};
    return presets;
}

} // namespace dreadx
