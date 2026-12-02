#pragma once

#include "dsp/CathedralReverb.h"
#include "dsp/FormantBank.h"

namespace choirx
{

namespace ParamIDs
{
inline constexpr const char* voiceType      = "voice_type";
inline constexpr const char* ensembleSize   = "ensemble_size";

inline constexpr const char* vowelX         = "vowel_x";
inline constexpr const char* vowelY         = "vowel_y";
inline constexpr const char* vowelModDepth  = "vowel_mod_depth";
inline constexpr const char* vowelModSource = "vowel_mod_source";
inline constexpr const char* vowelModRate   = "vowel_mod_rate";

inline constexpr const char* tractShift     = "tract_shift";
inline constexpr const char* softness       = "softness";
inline constexpr const char* effort         = "effort";
inline constexpr const char* breath         = "breath";
inline constexpr const char* whisper        = "whisper";

inline constexpr const char* ensembleSpread = "ensemble_spread";
inline constexpr const char* stageWidth     = "stage_width";
inline constexpr const char* vibDepth       = "vib_depth";
inline constexpr const char* vibRate        = "vib_rate";
inline constexpr const char* vibDelay       = "vib_delay";

inline constexpr const char* attack         = "attack";
inline constexpr const char* decay          = "decay";
inline constexpr const char* sustain        = "sustain";
inline constexpr const char* release        = "release";
inline constexpr const char* legato         = "legato";
inline constexpr const char* glide          = "glide";

inline constexpr const char* spaceMode      = "space_mode";
inline constexpr const char* reverbSize     = "reverb_size";
inline constexpr const char* reverbDamp     = "reverb_damp";
inline constexpr const char* shimmer        = "shimmer";
inline constexpr const char* reverbMix      = "reverb_mix";

inline constexpr const char* dynamics       = "dynamics";
inline constexpr const char* masterVol      = "master_vol";
} // namespace ParamIDs

enum class VowelModSource : int
{
    Dynamics = 0,
    Envelope = 1,
    Lfo = 2,
    ModAndEnv = 3
};

struct SynthParams
{
    VoiceSection voiceType = VoiceSection::AutoSATB;
    int ensembleSizeIdx = 2; // 0=1x Solo, 1=2x Chamber, 2=4x Symphonic, 3=8x Massive

    float vowelX = 0.50f;
    float vowelY = 0.96f;
    float vowelModDepth = 0.0f;
    VowelModSource vowelModSource = VowelModSource::Dynamics;
    float vowelModRate = 0.28f;

    float tractShift = 0.0f; // -0.40 .. +0.40
    float softness = 0.38f;
    float effort = 0.62f;
    float breath = 0.24f;
    float whisper = 0.0f;

    float ensembleSpread = 0.52f;
    float stageWidth = 0.78f;
    float vibDepth = 0.42f;
    float vibRate = 5.45f;
    float vibDelay = 0.35f;

    float attack = 0.32f;
    float decay = 0.65f;
    float sustain = 0.88f;
    float release = 0.95f;
    bool legato = false;
    float glide = 0.09f;

    SpaceMode spaceMode = SpaceMode::Cathedral;
    float reverbSize = 0.74f;
    float reverbDamp = 0.42f;
    float shimmer = 0.08f;
    float reverbMix = 0.44f;

    float dynamics = 0.74f;
    float masterVol = 0.82f;

    inline int getSingerCount() const noexcept
    {
        switch (ensembleSizeIdx)
        {
            case 0: return 1;
            case 1: return 2;
            case 2: return 4;
            case 3:
            default: return 8;
        }
    }
};

} // namespace choirx
