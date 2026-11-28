#pragma once

#include <array>
#include <cstdint>

namespace impactx
{

constexpr int kNumPads = 12;
constexpr int kNumPresets = 16;
constexpr int kNumSteps = 16;
constexpr int kFirstPadMidiNote = 36;  // C2
constexpr int kLastPadMidiNote = 47;   // B2
constexpr int kFirstChromaticNote = 48; // C3
constexpr int kLastChromaticNote = 84;  // C6

enum class PadId : int
{
    // Row 1: War Drums & Taiko Membranes
    ODaiko = 0,       // C2 (36)
    TaikoEnsemble,    // C#2 (37)
    GranCassa,        // D2 (38)
    WarToms,          // D#2 (39) - Toms / Frame Drum / Rim-Stick

    // Row 2: Metallic Percussion & Industrial Slams
    AnvilSlam,        // E2 (40)
    ScrapyardPipe,    // F2 (41)
    GongSwell,        // F#2 (42)
    BowedMetal,       // G2 (43)

    // Row 3: Trailer FX
    SubDrop,          // G#2 (44)
    HybridBraaam,     // A2 (45)
    CinematicRiser,   // A#2 (46)
    WhooshHit         // B2 (47)
};

enum class PadCategory : int
{
    WarDrum = 0,
    Metal = 1,
    TrailerFx = 2
};

enum class StageSpace : int
{
    Studio = 0,
    ScoringStage = 1,
    Cathedral = 2,
    Colosseum = 3
};

enum class ChromaticTarget : int
{
    Braaam = 0,
    SubDrop = 1,
    BowedMetal = 2,
    SelectedPad = 3
};

enum class SequencerIntensity : int
{
    Low = 0,
    Medium = 1,
    Epic = 2
};

// Sub-character variants allow all physical models (including Rim/Stick Ensemble!) to be selected per kit
enum class VoiceCharacter : int
{
    Default = 0,
    Alternate = 1 // e.g., Rim/Stick Ensemble for WarToms, Brake Drum for Pipe, Reverse Boom for Riser
};

struct PadParams
{
    float tuneSemitones = 0.0f; // -12 .. +12
    float decay = 0.55f;        // 0 .. 1 (maps to physical decay or riser duration 1..4s)
    float punch = 0.65f;        // 0 .. 1 (transient / beater / slam impact)
    float flamSpread = 0.35f;   // 0 .. 1 (ensemble flam / stereo detune spread / shimmer)
    float drive = 0.25f;        // 0 .. 1 (harmonic saturation / brass growl / nonlinear cascade)
    float pan = 0.0f;           // -1 .. +1
    float stageSend = 0.35f;    // 0 .. 1
    float level = 0.85f;        // 0 .. 1
    bool muted = false;
    bool soloed = false;
    VoiceCharacter character = VoiceCharacter::Default;
};

struct MasterParams
{
    StageSpace stageSpace = StageSpace::ScoringStage;
    float subWeight = 0.45f;    // 0 .. 1 (low-shelf punch)
    float slamComp = 0.40f;     // 0 .. 1 (parallel slam compression)
    float stageSize = 0.55f;    // 0 .. 1 (FDN decay/size scaler)
    float stageMix = 0.35f;     // 0 .. 1 (master reverb return level)
    float outputGain = 0.82f;   // 0 .. 1 (-inf .. +6 dB)
    ChromaticTarget chromaticTarget = ChromaticTarget::Braaam;
    float bpm = 112.0f;
    SequencerIntensity intensity = SequencerIntensity::Epic;
    bool sequencerPlaying = false;
};

struct PadStaticInfo
{
    const char* shortName;
    const char* fullName;
    const char* midiNoteName;
    int midiNote;
    PadCategory category;
};

inline constexpr std::array<PadStaticInfo, kNumPads> kPadInfo = {{
    { "O-DAIKO",     "Sub War Drum",       "C2",  36, PadCategory::WarDrum },
    { "TAIKO ENS",   "Ensemble Flam",      "C#2", 37, PadCategory::WarDrum },
    { "GRAN CASSA",  "Surdo / Bass Drum",  "D2",  38, PadCategory::WarDrum },
    { "TOMS / RIM",  "War Toms / Sticks",  "D#2", 39, PadCategory::WarDrum },

    { "ANVIL SLAM",  "Steel Impact",       "E2",  40, PadCategory::Metal },
    { "SCRAP PIPE",  "Pipe / Brake Drum",  "F2",  41, PadCategory::Metal },
    { "GONG SWELL",  "Tam-Tam Bloom",      "F#2", 42, PadCategory::Metal },
    { "BOWED METAL", "Horror Stinger",     "G2",  43, PadCategory::Metal },

    { "SUB DROP",    "Seismic 808 Drop",   "G#2", 44, PadCategory::TrailerFx },
    { "BRAAAM",      "Hybrid Brass",       "A2",  45, PadCategory::TrailerFx },
    { "RISER BOOM",  "Reverse Swell",      "A#2", 46, PadCategory::TrailerFx },
    { "WHOOSH HIT",  "Doppler Pass-By",    "B2",  47, PadCategory::TrailerFx }
}};

inline const char* stageSpaceName(StageSpace s) noexcept
{
    switch (s)
    {
        case StageSpace::Studio:       return "STUDIO";
        case StageSpace::ScoringStage: return "STAGE";
        case StageSpace::Cathedral:    return "CATHEDRAL";
        case StageSpace::Colosseum:    return "COLOSSEUM";
    }
    return "STAGE";
}

inline const char* chromaticTargetName(ChromaticTarget t) noexcept
{
    switch (t)
    {
        case ChromaticTarget::Braaam:      return "BRAAAM";
        case ChromaticTarget::SubDrop:     return "SUB DROP";
        case ChromaticTarget::BowedMetal:  return "BOWED METAL";
        case ChromaticTarget::SelectedPad: return "SELECTED PAD";
    }
    return "BRAAAM";
}

} // namespace impactx
