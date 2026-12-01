#pragma once

#include "dsp/WorldReverb.h"
#include "dsp/WorldScales.h"

namespace worldx
{

enum class InstrumentType : int
{
    Duduk = 0,
    Shakuhachi,
    Erhu,
    Oud,
    KotoSitar,
    Cimbalom,
    Count
};

inline const char* getInstrumentName(InstrumentType t) noexcept
{
    switch (t)
    {
        case InstrumentType::Duduk:      return "DUDUK";
        case InstrumentType::Shakuhachi: return "SHAKUHACHI";
        case InstrumentType::Erhu:       return "ERHU";
        case InstrumentType::Oud:        return "OUD";
        case InstrumentType::KotoSitar:  return "KOTO/SITAR";
        case InstrumentType::Cimbalom:   return "CIMBALOM";
        default:                         return "DUDUK";
    }
}

inline const char* getInstrumentSubtitle(InstrumentType t) noexcept
{
    switch (t)
    {
        case InstrumentType::Duduk:      return "Armenian Apricot-Wood Double Reed";
        case InstrumentType::Shakuhachi: return "Japanese Bamboo Flute  |  Muraiki Jet";
        case InstrumentType::Erhu:       return "Chinese Bowed Spike Fiddle  |  Python Box";
        case InstrumentType::Oud:        return "Middle Eastern Fretless Double-Course Lute";
        case InstrumentType::KotoSitar:  return "Koto Silk Waveguide  /  Sitar Jawari & Taraf";
        case InstrumentType::Cimbalom:   return "Hammered Metallic Dulcimer  /  Santoor";
        default:                         return "";
    }
}

inline const char* getRootNoteName(int root) noexcept
{
    static constexpr const char* kNotes[12] = {
        "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"
    };
    return kNotes[((root % 12) + 12) % 12];
}

namespace param
{
    inline constexpr const char* instrument   = "instrument";
    inline constexpr const char* scale        = "scale";
    inline constexpr const char* rootNote     = "rootNote";
    inline constexpr const char* spaceType    = "spaceType";

    inline constexpr const char* expression   = "expression";
    inline constexpr const char* exciter      = "exciter";
    inline constexpr const char* bodyRes      = "bodyRes";
    inline constexpr const char* jawari       = "jawari";

    inline constexpr const char* vibratoDepth = "vibratoDepth";
    inline constexpr const char* vibratoRate  = "vibratoRate";
    inline constexpr const char* glideSec     = "glideSec";
    inline constexpr const char* legatoMode   = "legatoMode";

    inline constexpr const char* sympathetic  = "sympathetic";
    inline constexpr const char* droneLevel   = "droneLevel";

    inline constexpr const char* reverbMix    = "reverbMix";
    inline constexpr const char* reverbDecay  = "reverbDecay";
    inline constexpr const char* echoMix      = "echoMix";
    inline constexpr const char* echoTime     = "echoTime";
    inline constexpr const char* echoFeedback = "echoFeedback";
    inline constexpr const char* masterGainDb = "masterGainDb";
} // namespace param

struct SynthParams
{
    InstrumentType instrument = InstrumentType::Duduk;
    dsp::ScaleType scale      = dsp::ScaleType::DorianDesert;
    int rootNote              = 2; // D
    dsp::SpaceType spaceType  = dsp::SpaceType::Canyon;

    float expression   = 0.78f;
    float exciter      = 0.56f;
    float bodyRes      = 0.74f;
    float jawari       = 0.38f;

    float vibratoDepth = 0.45f;
    float vibratoRate  = 4.8f;
    float glideSec     = 0.08f;
    bool legatoMode    = true;

    float sympathetic  = 0.35f;
    float droneLevel   = 0.28f;

    float reverbMix    = 0.46f;
    float reverbDecay  = 0.68f;
    float echoMix      = 0.18f;
    float echoTime     = 0.38f;
    float echoFeedback = 0.32f;
    float masterGainDb = 0.0f;
};

} // namespace worldx
