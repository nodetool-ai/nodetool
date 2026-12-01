#pragma once

#include <array>
#include <string>

namespace rhodex {

enum class RhodesModel : int {
    MkI73 = 0,       // Classic 1973 Fender Rhodes Mk I Stage — warm, woody, fat bark
    Suitcase75 = 1,  // 1975 Suitcase 73 — lush, balanced, singing sustain & deep bass
    MkII80 = 2,      // 1980 Mk II — slightly harder tips, clearer bell, tighter attack
    DynoMyPiano = 3, // Chuck Monte Dyno-My-Piano — glassy bell, scooped mids, hi-fi sparkle
    StudioFat = 4    // Custom hot-rodded studio Rhodes — ultra-thick low end, creamy bark
};

enum class CabType : int {
    Suitcase4x12 = 0, // Classic Rhodes Suitcase dual-channel 4x12 cabinet (warm, huge bass)
    Twin2x12 = 1,     // Fender Twin Reverb 2x12 open-back Jensen speakers (punchy, sparkly bark)
    WarmStudio = 2,   // Studio jazz combo amp (smooth woody mid-warmth, silky highs)
    DirectDI = 3      // Clean direct preamp / DI (full-range, ideal for Dyno & modern neo-soul)
};

struct RhodesParams {
    // --- Model & Harp Physical Parameters ---
    RhodesModel model = RhodesModel::Suitcase75;
    float voicing        = 0.48f; // 0..1: Pickup vertical offset (0=center/hollow 2nd-harm bark, 0.5=classic inflection, 1=bright/singing)
    float bark           = 0.55f; // 0..1: Pickup closeness / nonlinearity drive (how hard it barks on velocity)
    float bell           = 0.50f; // 0..1: Tine upper bending modes (f2 ~6.3x, f3 ~16.8x) brilliance & presence
    float hammerHardness = 0.48f; // 0..1: Neoprene hammer tip hardness (soft woolly -> crisp wood-core)
    float decay          = 0.58f; // 0..1: Tine & tonebar sustain length
    float release        = 0.42f; // 0..1: Felt damper pad release softness / damping time
    float mechNoise      = 0.35f; // 0..1: Hammer knock, woody keybed thump & felt release noise
    float age            = 0.35f; // 0..1: Per-key micro-tuning, stretch tuning, tonebar beating, voicing variance
    float stereoWidth    = 0.30f; // 0..1: Subtle keyboard stereo panning (bass left -> treble right)

    // --- Preamp, EQ & Tube Amp / Cab ---
    float bass           = 0.58f; // 0..1 (0.5 = neutral, >0.5 = fat Suitcase bass boost)
    float mid            = 0.50f; // 0..1 (0.5 = neutral, <0.5 = Dyno scoop, >0.5 = warm woody mid push)
    float treble         = 0.52f; // 0..1 (0.5 = neutral, >0.5 = crystalline sparkle)
    float tubeDrive      = 0.28f; // 0..1: 12AX7 + 6L6 tube warmth, saturation & dynamic sag
    CabType cabType      = CabType::Suitcase4x12;

    // --- Classic Suitcase Opto-LDR Stereo Vibrato ---
    bool  tremoloOn      = true;
    float tremoloRate    = 0.36f; // 0..1 (~0.6 Hz to 9.5 Hz)
    float tremoloDepth   = 0.45f; // 0..1
    float tremoloStereo  = 0.85f; // 0..1 (0 = mono tremolo, 1 = full Suitcase L/R ping-pong pan)

    // --- Analog Optical Phaser (Small Stone / Phase 90) ---
    bool  phaserOn       = false;
    float phaserRate     = 0.25f; // 0..1 (~0.08 Hz to 4.0 Hz)
    float phaserDepth    = 0.65f; // 0..1
    float phaserFeedback = 0.52f; // 0..1
    float phaserMix      = 0.50f; // 0..1

    // --- BBD Stereo Chorus (CE-1 / Dyno Tri-Stereo) ---
    bool  chorusOn       = false;
    float chorusRate     = 0.28f; // 0..1 (~0.15 Hz to 3.5 Hz)
    float chorusDepth    = 0.48f; // 0..1
    float chorusMix      = 0.38f; // 0..1

    // --- Vintage Spring / Studio Plate Reverb ---
    bool  reverbOn       = true;
    float reverbMix      = 0.22f; // 0..1
    float reverbSize     = 0.48f; // 0..1
    float reverbDamping  = 0.45f; // 0..1

    // --- Output ---
    float volume         = 0.78f; // 0..1
    float velocityCurve  = 0.50f; // 0..1 (0=soft/easy bark, 0.5=linear/natural, 1=heavy/wide dynamic)
};

struct RhodesPreset {
    const char* name;
    const char* category;
    RhodesParams params;
};

inline const std::array<RhodesPreset, 10>& getFactoryPresets() {
    static const std::array<RhodesPreset, 10> presets = {{
        // 1. Classic 75 Suitcase — The flagship fat, warm, shimmering Rhodes
        {
            "Classic '75 Suitcase", "Suitcase",
            [] {
                RhodesParams p;
                p.model = RhodesModel::Suitcase75;
                p.voicing = 0.46f;
                p.bark = 0.58f;
                p.bell = 0.52f;
                p.hammerHardness = 0.48f;
                p.decay = 0.62f;
                p.release = 0.42f;
                p.mechNoise = 0.36f;
                p.age = 0.35f;
                p.stereoWidth = 0.28f;
                p.bass = 0.58f;
                p.mid = 0.50f;
                p.treble = 0.54f;
                p.tubeDrive = 0.14f;
                p.cabType = CabType::Suitcase4x12;
                p.tremoloOn = true;
                p.tremoloRate = 0.38f;
                p.tremoloDepth = 0.48f;
                p.tremoloStereo = 0.90f;
                p.phaserOn = false;
                p.chorusOn = false;
                p.reverbOn = true;
                p.reverbMix = 0.22f;
                p.reverbSize = 0.46f;
                p.reverbDamping = 0.45f;
                p.volume = 0.70f;
                return p;
            }()
        },
        // 2. Mk I '73 Herbie Bark — Funky, aggressive, chewy midrange bark
        {
            "Mk I '73 Funk Bark", "Mk I",
            [] {
                RhodesParams p;
                p.model = RhodesModel::MkI73;
                p.voicing = 0.36f; // Classic funky bark voicing — punchy & woody without fuzz!
                p.bark = 0.74f;
                p.bell = 0.56f;
                p.hammerHardness = 0.62f;
                p.decay = 0.54f;
                p.release = 0.34f;
                p.mechNoise = 0.42f;
                p.age = 0.40f;
                p.stereoWidth = 0.22f;
                p.bass = 0.54f;
                p.mid = 0.58f;
                p.treble = 0.58f;
                p.tubeDrive = 0.22f;
                p.cabType = CabType::Twin2x12;
                p.tremoloOn = false;
                p.phaserOn = false;
                p.chorusOn = false;
                p.reverbOn = true;
                p.reverbMix = 0.16f;
                p.reverbSize = 0.35f;
                p.reverbDamping = 0.40f;
                p.volume = 0.76f;
                return p;
            }()
        },
        // 3. Neo-Soul Butter — Ultra-fat, warm, pillowy chords (D'Angelo / Erykah Badu / Robert Glasper)
        {
            "Neo-Soul Butter", "Studio",
            [] {
                RhodesParams p;
                p.model = RhodesModel::StudioFat;
                p.voicing = 0.54f;
                p.bark = 0.46f;
                p.bell = 0.36f;
                p.hammerHardness = 0.34f;
                p.decay = 0.72f;
                p.release = 0.52f;
                p.mechNoise = 0.32f;
                p.age = 0.42f;
                p.stereoWidth = 0.32f;
                p.bass = 0.64f;
                p.mid = 0.52f;
                p.treble = 0.42f;
                p.tubeDrive = 0.16f;
                p.cabType = CabType::WarmStudio;
                p.tremoloOn = true;
                p.tremoloRate = 0.24f;
                p.tremoloDepth = 0.36f;
                p.tremoloStereo = 0.80f;
                p.phaserOn = false;
                p.chorusOn = true;
                p.chorusRate = 0.22f;
                p.chorusDepth = 0.35f;
                p.chorusMix = 0.26f;
                p.reverbOn = true;
                p.reverbMix = 0.24f;
                p.reverbSize = 0.52f;
                p.reverbDamping = 0.60f;
                p.volume = 0.66f;
                return p;
            }()
        },
        // 4. Dyno-My-Piano '81 — Glassy 80s LA studio bell + Tri-Stereo Chorus
        {
            "Dyno-My-Piano '81", "Dyno",
            [] {
                RhodesParams p;
                p.model = RhodesModel::DynoMyPiano;
                p.voicing = 0.72f;
                p.bark = 0.48f;
                p.bell = 0.78f;
                p.hammerHardness = 0.72f;
                p.decay = 0.68f;
                p.release = 0.45f;
                p.mechNoise = 0.25f;
                p.age = 0.18f;
                p.stereoWidth = 0.40f;
                p.bass = 0.58f;
                p.mid = 0.28f; // Classic Dyno mid scoop
                p.treble = 0.74f;
                p.tubeDrive = 0.06f;
                p.cabType = CabType::DirectDI;
                p.tremoloOn = false;
                p.phaserOn = false;
                p.chorusOn = true;
                p.chorusRate = 0.32f;
                p.chorusDepth = 0.58f;
                p.chorusMix = 0.46f;
                p.reverbOn = true;
                p.reverbMix = 0.30f;
                p.reverbSize = 0.62f;
                p.reverbDamping = 0.30f;
                p.volume = 0.78f;
                return p;
            }()
        },
        // 5. 70s Jazz Fusion Phaser — Small Stone swirl + Twin Reverb bite
        {
            "70s Fusion Phaser", "FX",
            [] {
                RhodesParams p;
                p.model = RhodesModel::MkI73;
                p.voicing = 0.38f;
                p.bark = 0.68f;
                p.bell = 0.58f;
                p.hammerHardness = 0.56f;
                p.decay = 0.60f;
                p.release = 0.38f;
                p.mechNoise = 0.38f;
                p.age = 0.38f;
                p.stereoWidth = 0.25f;
                p.bass = 0.56f;
                p.mid = 0.54f;
                p.treble = 0.58f;
                p.tubeDrive = 0.20f;
                p.cabType = CabType::Twin2x12;
                p.tremoloOn = false;
                p.phaserOn = true;
                p.phaserRate = 0.24f;
                p.phaserDepth = 0.78f;
                p.phaserFeedback = 0.62f;
                p.phaserMix = 0.58f;
                p.chorusOn = false;
                p.reverbOn = true;
                p.reverbMix = 0.24f;
                p.reverbSize = 0.50f;
                p.reverbDamping = 0.45f;
                p.volume = 0.68f;
                return p;
            }()
        },
        // 6. Midnight Jazz Ballad — Bill Evans / Chick Corea intimate warmth
        {
            "Midnight Jazz Ballad", "Jazz",
            [] {
                RhodesParams p;
                p.model = RhodesModel::Suitcase75;
                p.voicing = 0.52f;
                p.bark = 0.42f;
                p.bell = 0.48f;
                p.hammerHardness = 0.40f;
                p.decay = 0.70f;
                p.release = 0.50f;
                p.mechNoise = 0.42f;
                p.age = 0.38f;
                p.stereoWidth = 0.36f;
                p.bass = 0.60f;
                p.mid = 0.50f;
                p.treble = 0.48f;
                p.tubeDrive = 0.22f;
                p.cabType = CabType::WarmStudio;
                p.tremoloOn = true;
                p.tremoloRate = 0.26f;
                p.tremoloDepth = 0.28f;
                p.tremoloStereo = 0.75f;
                p.phaserOn = false;
                p.chorusOn = false;
                p.reverbOn = true;
                p.reverbMix = 0.32f;
                p.reverbSize = 0.60f;
                p.reverbDamping = 0.52f;
                p.volume = 0.80f;
                return p;
            }()
        },
        // 7. Twin Reverb Grit — Driven tube amp Rhodes for rock / soul / blues
        {
            "Twin Reverb Grit", "Amped",
            [] {
                RhodesParams p;
                p.model = RhodesModel::MkI73;
                p.voicing = 0.32f;
                p.bark = 0.82f;
                p.bell = 0.54f;
                p.hammerHardness = 0.60f;
                p.decay = 0.56f;
                p.release = 0.36f;
                p.mechNoise = 0.44f;
                p.age = 0.48f;
                p.stereoWidth = 0.15f;
                p.bass = 0.54f;
                p.mid = 0.64f;
                p.treble = 0.62f;
                p.tubeDrive = 0.74f;
                p.cabType = CabType::Twin2x12;
                p.tremoloOn = true;
                p.tremoloRate = 0.46f;
                p.tremoloDepth = 0.38f;
                p.tremoloStereo = 0.20f; // Mostly mono amp tremolo
                p.phaserOn = false;
                p.chorusOn = false;
                p.reverbOn = true;
                p.reverbMix = 0.20f;
                p.reverbSize = 0.42f;
                p.reverbDamping = 0.38f;
                p.volume = 0.72f;
                return p;
            }()
        },
        // 8. Mk II '80 Bell Clean — Crisp, articulated pop/R&B stage piano
        {
            "Mk II '80 Stage Clean", "Mk II",
            [] {
                RhodesParams p;
                p.model = RhodesModel::MkII80;
                p.voicing = 0.58f;
                p.bark = 0.50f;
                p.bell = 0.64f;
                p.hammerHardness = 0.62f;
                p.decay = 0.58f;
                p.release = 0.38f;
                p.mechNoise = 0.34f;
                p.age = 0.24f;
                p.stereoWidth = 0.30f;
                p.bass = 0.56f;
                p.mid = 0.48f;
                p.treble = 0.62f;
                p.tubeDrive = 0.20f;
                p.cabType = CabType::Suitcase4x12;
                p.tremoloOn = false;
                p.phaserOn = false;
                p.chorusOn = false;
                p.reverbOn = true;
                p.reverbMix = 0.18f;
                p.reverbSize = 0.40f;
                p.reverbDamping = 0.40f;
                p.volume = 0.78f;
                return p;
            }()
        },
        // 9. Dreamy Suitcase Lush — Wide stereo pan + BBD chorus + spacious plate
        {
            "Dreamy Suitcase Lush", "Ambient",
            [] {
                RhodesParams p;
                p.model = RhodesModel::Suitcase75;
                p.voicing = 0.56f;
                p.bark = 0.44f;
                p.bell = 0.60f;
                p.hammerHardness = 0.44f;
                p.decay = 0.78f;
                p.release = 0.58f;
                p.mechNoise = 0.28f;
                p.age = 0.30f;
                p.stereoWidth = 0.42f;
                p.bass = 0.66f;
                p.mid = 0.44f;
                p.treble = 0.60f;
                p.tubeDrive = 0.24f;
                p.cabType = CabType::Suitcase4x12;
                p.tremoloOn = true;
                p.tremoloRate = 0.30f;
                p.tremoloDepth = 0.64f;
                p.tremoloStereo = 1.00f;
                p.phaserOn = false;
                p.chorusOn = true;
                p.chorusRate = 0.24f;
                p.chorusDepth = 0.50f;
                p.chorusMix = 0.40f;
                p.reverbOn = true;
                p.reverbMix = 0.42f;
                p.reverbSize = 0.76f;
                p.reverbDamping = 0.42f;
                p.volume = 0.76f;
                return p;
            }()
        },
        // 10. Raw Direct Harp DI — Pure naked physical model, zero FX, pure studio DI
        {
            "Raw Harp Direct DI", "Direct",
            [] {
                RhodesParams p;
                p.model = RhodesModel::MkI73;
                p.voicing = 0.45f;
                p.bark = 0.60f;
                p.bell = 0.54f;
                p.hammerHardness = 0.50f;
                p.decay = 0.60f;
                p.release = 0.40f;
                p.mechNoise = 0.40f;
                p.age = 0.35f;
                p.stereoWidth = 0.25f;
                p.bass = 0.52f;
                p.mid = 0.50f;
                p.treble = 0.50f;
                p.tubeDrive = 0.08f;
                p.cabType = CabType::DirectDI;
                p.tremoloOn = false;
                p.phaserOn = false;
                p.chorusOn = false;
                p.reverbOn = false;
                p.volume = 0.82f;
                return p;
            }()
        }
    }};
    return presets;
}

} // namespace rhodex
