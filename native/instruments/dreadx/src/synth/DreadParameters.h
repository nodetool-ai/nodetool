#pragma once

#include <array>
#include <cstdint>

namespace dreadx {

enum class EngineMode : int {
    Waterphone = 0,
    BowedMetal = 1,
    SpringTank = 2,
    HurdyDrone = 3,
    ShepardRiser = 4
};

inline constexpr int kNumEngineModes = 5;

inline constexpr std::array<const char*, kNumEngineModes> kEngineModeNames = {
    "WATERPHONE",
    "BOWED METAL",
    "SPRING TANK",
    "HURDY DRONE",
    "SHEPARD RISER"
};

inline constexpr int kNumTextureTypes = 4;

inline constexpr std::array<const char*, kNumTextureTypes> kTextureTypeNames = {
    "WIND",
    "GEIGER",
    "SCRAPE",
    "STATIC"
};

namespace ParamIds {
    inline constexpr const char* mode          = "mode";
    inline constexpr const char* dread         = "dread";
    inline constexpr const char* droneHold     = "droneHold";
    inline constexpr const char* layerMetal    = "layerMetal";
    inline constexpr const char* layerDrone    = "layerDrone";
    inline constexpr const char* layerTexture  = "layerTexture";
    inline constexpr const char* bowPressure   = "bowPressure";
    inline constexpr const char* sloshWarp     = "sloshWarp";
    inline constexpr const char* dissonance    = "dissonance";
    inline constexpr const char* metallicDecay = "metallicDecay";
    inline constexpr const char* tapeCorrupt   = "tapeCorrupt";
    inline constexpr const char* abyssSize     = "abyssSize";
    inline constexpr const char* ghostShift    = "ghostShift";
    inline constexpr const char* fxMix         = "fxMix";
    inline constexpr const char* abyssFreeze   = "abyssFreeze";
    inline constexpr const char* textureType   = "textureType";
    inline constexpr const char* attack        = "attack";
    inline constexpr const char* masterGain    = "masterGain";
}

// Pure C++ parameter snapshot passed cleanly into the DSP engine
struct DreadParams {
    int mode = 0;                 // 0..4 (EngineMode)
    float dread = 0.35f;          // 0..1 centerpiece macro (also driven by CC1)
    bool droneHold = false;       // Drone latch

    float layerMetal = 0.78f;     // 0..1 Layer A: Metal / Bow
    float layerDrone = 0.62f;     // 0..1 Layer B: Drone / Sub / Shepard
    float layerTexture = 0.35f;   // 0..1 Layer C: Atmospheric Horror Texture

    float bowPressure = 0.55f;    // 0..1 Stick-slip bow pressure / bite
    float sloshWarp = 0.52f;      // 0..1 Waterphone slosh / pitch warp / Shepard speed
    float dissonance = 0.42f;     // 0..1 Tritone/minor-2nd beating & mode stretch
    float metallicDecay = 0.68f;  // 0..1 Modal ringout & release

    float tapeCorrupt = 0.32f;    // 0..1 Analog wow/flutter, dropout, oxide saturation
    float abyssSize = 0.68f;      // 0..1 8x8 Householder FDN cavern size
    float ghostShift = 0.45f;     // 0..1 Downward pitch-shift feedback (-1/-6/-12 st)
    float fxMix = 0.45f;          // 0..1 Wet/dry Abyssal Cavern mix

    bool abyssFreeze = false;     // Infinite cavern spectral freeze
    int textureType = 0;          // 0..3 (CorridorWind, GeigerCrackle, ScrapedWire, RadioStatic)
    float attack = 0.18f;         // 0.005..4.0 seconds
    float masterGain = 0.85f;     // 0..1.5
};

} // namespace dreadx
