#pragma once

#include <array>
#include <string>
#include <vector>

namespace bassx::dsp {

enum class BassType : int
{
    PBass = 0,       // Classic Split-Coil P-Bass (warm, thick woody midrange, Motown/Rock)
    JBass = 1,       // Dual Single-Coil J-Bass (scooped growl, bridge bark, funk/fusion)
    MusicMan = 2,    // Bridge Humbucker StingRay (aggressive punchy slap, active 3-band)
    Upright = 3,     // Carved Acoustic Double Bass (deep Helmholtz cavity, warm woody decay)
    Modern5 = 4      // Extended-range 5-string active soapbar (tight low B0, hi-fi punch)
};

enum class PlayStyle : int
{
    Finger = 0,      // Warm fleshy fingertip pluck
    Pick = 1,        // Crisp tortex/nylon pick attack
    Slap = 2,        // Percussive thumb slap & fret pop
    PalmMute = 3     // Foam/palm muted vintage thump
};

enum class StringType : int
{
    RoundwoundSteel = 0,   // Brightest harmonics, crunchy fret growl
    RoundwoundNickel = 1,  // Balanced fat modern electric tone
    Flatwound = 2,         // Warm, smooth, dark Motown fundamental
    Tapewound = 3          // Ultra-warm woody upright/vintage vibe
};

enum class AmpModel : int
{
    SVTClassic = 0,  // All-tube 300W SVT stack (fat iron-transformer growl)
    B15FlipTop = 1,  // Vintage 60s studio Motown tube combo (creamy, warm)
    ModernClean = 2, // Hi-fi solid-state / studio DI punch
    DarkGrit = 3     // Aggressive bi-amp tube overdrive (rock/metal)
};

enum class CabinetType : int
{
    Cab8x10 = 0,     // Classic sealed 8x10 fridge (tight punchy low-mid)
    Cab1x15 = 1,     // Vintage ported 1x15 (deep round sub thump)
    Cab4x10Horn = 2, // Modern 4x10 + tweeter (crisp slap sheen + tight lows)
    StudioDI = 3,    // Direct studio console transformer (full-range)
    UprightMic = 4   // Large-diaphragm condenser + warm wooden room
};

struct BassParameters
{
    // Instrument & Strings
    BassType bassType = BassType::PBass;
    PlayStyle playStyle = PlayStyle::Finger;
    StringType stringType = StringType::RoundwoundNickel;
    float pluckPosition = 0.25f;    // 0.08 (bridge) .. 0.45 (neck)
    float brightness = 0.58f;       // 0..1 string harmonic brightness / newness
    float sustain = 0.68f;          // 0..1 string decay sustain
    float fretBuzz = 0.28f;         // 0..1 fretboard nonlinearity / action buzz
    float stringAge = 0.22f;        // 0..1 string wear (damps upper partials, adds warmth)
    float fingerNoise = 0.30f;      // 0..1 pluck mechanical transient & slide noise
    float bodyResonance = 0.35f;    // 0..1 wood/acoustic cavity resonance mix
    float slideTimeMs = 45.0f;      // 5..250 ms legato fret slide time

    // Pickups & Onboard Preamp
    float pickupBlend = 0.25f;      // 0 = full Neck, 0.5 = both, 1.0 = full Bridge
    float toneKnob = 0.68f;         // 0..1 passive capacitive tone rolloff
    float pickupHeight = 0.55f;     // 0..1 magnetic flux nonlinearity & output heat
    float activeBassDb = 2.0f;      // -12..+12 dB onboard preamp bass
    float activeMidDb = 0.0f;       // -12..+12 dB onboard preamp mid
    float activeTrebleDb = 0.0f;    // -12..+12 dB onboard preamp treble

    // Sub Weight & Compressor
    float subOctaveMix = 0.12f;     // 0..1 analog phase-locked sub-weight / octaver
    float compAmount = 0.42f;       // 0..1 optical/FET studio bass compressor
    float compPunch = 0.50f;        // 0..1 compressor attack speed (0=fast clamp, 1=punchy transient)

    // Amp & Tone Stack
    AmpModel ampModel = AmpModel::SVTClassic;
    float ampDrive = 0.35f;         // 0..1 tube preamp & transformer saturation
    float ampBass = 0.62f;          // 0..1 amp bass knob
    float ampMid = 0.52f;           // 0..1 amp mid knob
    float ampTreble = 0.52f;        // 0..1 amp treble knob
    bool ultraLo = true;            // SVT-style deep sub contour
    bool ultraHi = false;           // SVT-style crisp top sheen

    // Cabinet & Studio FX
    CabinetType cabinetType = CabinetType::Cab8x10;
    float cabMix = 0.85f;           // 0 = pure DI, 1 = full mic'd cabinet (parallel DI+Cab!)
    float chorusMix = 0.0f;         // 0..1 high-passed analog BBD stereo bass chorus
    float roomMix = 0.14f;          // 0..1 algorithmic studio room ambience
    float masterGainDb = 0.0f;      // -18..+12 dB output trim
};

struct BassPreset
{
    std::string name;
    std::string category;
    BassParameters params;
};

inline std::vector<BassPreset> getFactoryPresets()
{
    std::vector<BassPreset> presets;

    // 1. Fat P-Bass Studio (Default — huge, round, unmistakable studio electric bass)
    {
        BassPreset p;
        p.name = "Fat P-Bass Studio";
        p.category = "Electric";
        p.params.bassType = BassType::PBass;
        p.params.playStyle = PlayStyle::Finger;
        p.params.stringType = StringType::RoundwoundNickel;
        p.params.pluckPosition = 0.27f;
        p.params.brightness = 0.58f;
        p.params.sustain = 0.72f;
        p.params.fretBuzz = 0.24f;
        p.params.stringAge = 0.22f;
        p.params.fingerNoise = 0.32f;
        p.params.bodyResonance = 0.34f;
        p.params.pickupBlend = 0.15f;
        p.params.toneKnob = 0.66f;
        p.params.pickupHeight = 0.60f;
        p.params.activeBassDb = 2.5f;
        p.params.activeMidDb = 1.0f;
        p.params.activeTrebleDb = -0.5f;
        p.params.subOctaveMix = 0.10f;
        p.params.compAmount = 0.45f;
        p.params.compPunch = 0.55f;
        p.params.ampModel = AmpModel::SVTClassic;
        p.params.ampDrive = 0.34f;
        p.params.ampBass = 0.64f;
        p.params.ampMid = 0.54f;
        p.params.ampTreble = 0.50f;
        p.params.ultraLo = true;
        p.params.ultraHi = false;
        p.params.cabinetType = CabinetType::Cab8x10;
        p.params.cabMix = 0.82f;
        p.params.roomMix = 0.14f;
        presets.push_back(p);
    }

    // 2. Motown Flatwound B-15 (James Jamerson deep woody thump)
    {
        BassPreset p;
        p.name = "Motown Flatwound B-15";
        p.category = "Vintage";
        p.params.bassType = BassType::PBass;
        p.params.playStyle = PlayStyle::PalmMute;
        p.params.stringType = StringType::Flatwound;
        p.params.pluckPosition = 0.33f;
        p.params.brightness = 0.34f;
        p.params.sustain = 0.52f;
        p.params.fretBuzz = 0.15f;
        p.params.stringAge = 0.55f;
        p.params.fingerNoise = 0.26f;
        p.params.bodyResonance = 0.45f;
        p.params.pickupBlend = 0.08f;
        p.params.toneKnob = 0.42f;
        p.params.pickupHeight = 0.65f;
        p.params.activeBassDb = 3.5f;
        p.params.activeMidDb = 2.0f;
        p.params.activeTrebleDb = -3.0f;
        p.params.subOctaveMix = 0.08f;
        p.params.compAmount = 0.55f;
        p.params.compPunch = 0.35f;
        p.params.ampModel = AmpModel::B15FlipTop;
        p.params.ampDrive = 0.42f;
        p.params.ampBass = 0.70f;
        p.params.ampMid = 0.58f;
        p.params.ampTreble = 0.36f;
        p.params.ultraLo = true;
        p.params.ultraHi = false;
        p.params.cabinetType = CabinetType::Cab1x15;
        p.params.cabMix = 0.92f;
        p.params.roomMix = 0.18f;
        presets.push_back(p);
    }

    // 3. J-Bass Bridge Growl (Jaco / Fusion singing bridge bark)
    {
        BassPreset p;
        p.name = "J-Bass Bridge Growl";
        p.category = "Electric";
        p.params.bassType = BassType::JBass;
        p.params.playStyle = PlayStyle::Finger;
        p.params.stringType = StringType::RoundwoundSteel;
        p.params.pluckPosition = 0.14f;
        p.params.brightness = 0.76f;
        p.params.sustain = 0.78f;
        p.params.fretBuzz = 0.36f;
        p.params.stringAge = 0.10f;
        p.params.fingerNoise = 0.38f;
        p.params.bodyResonance = 0.28f;
        p.params.pickupBlend = 0.82f;
        p.params.toneKnob = 0.74f;
        p.params.pickupHeight = 0.62f;
        p.params.activeBassDb = 1.5f;
        p.params.activeMidDb = 3.5f;
        p.params.activeTrebleDb = 1.5f;
        p.params.subOctaveMix = 0.0f;
        p.params.compAmount = 0.38f;
        p.params.compPunch = 0.60f;
        p.params.ampModel = AmpModel::ModernClean;
        p.params.ampDrive = 0.26f;
        p.params.ampBass = 0.56f;
        p.params.ampMid = 0.66f;
        p.params.ampTreble = 0.60f;
        p.params.ultraLo = false;
        p.params.ultraHi = false;
        p.params.cabinetType = CabinetType::Cab4x10Horn;
        p.params.cabMix = 0.78f;
        p.params.chorusMix = 0.16f;
        p.params.roomMix = 0.15f;
        presets.push_back(p);
    }

    // 4. Funk Slap Machine (StingRay / Marcus Miller explosive slap & pop)
    {
        BassPreset p;
        p.name = "Funk Slap Machine";
        p.category = "Funk";
        p.params.bassType = BassType::MusicMan;
        p.params.playStyle = PlayStyle::Slap;
        p.params.stringType = StringType::RoundwoundSteel;
        p.params.pluckPosition = 0.22f;
        p.params.brightness = 0.90f;
        p.params.sustain = 0.66f;
        p.params.fretBuzz = 0.65f;
        p.params.stringAge = 0.04f;
        p.params.fingerNoise = 0.58f;
        p.params.bodyResonance = 0.22f;
        p.params.pickupBlend = 0.52f;
        p.params.toneKnob = 0.92f;
        p.params.pickupHeight = 0.72f;
        p.params.activeBassDb = 5.0f;
        p.params.activeMidDb = -3.5f;
        p.params.activeTrebleDb = 5.5f;
        p.params.subOctaveMix = 0.08f;
        p.params.compAmount = 0.62f;
        p.params.compPunch = 0.72f;
        p.params.ampModel = AmpModel::ModernClean;
        p.params.ampDrive = 0.24f;
        p.params.ampBass = 0.68f;
        p.params.ampMid = 0.36f;
        p.params.ampTreble = 0.74f;
        p.params.ultraLo = true;
        p.params.ultraHi = true;
        p.params.cabinetType = CabinetType::Cab4x10Horn;
        p.params.cabMix = 0.72f;
        p.params.roomMix = 0.12f;
        presets.push_back(p);
    }

    // 5. Picked Punk/Rock SVT (Driving 8x10 pick grind & chest punch)
    {
        BassPreset p;
        p.name = "Picked SVT 8x10";
        p.category = "Rock";
        p.params.bassType = BassType::PBass;
        p.params.playStyle = PlayStyle::Pick;
        p.params.stringType = StringType::RoundwoundSteel;
        p.params.pluckPosition = 0.18f;
        p.params.brightness = 0.84f;
        p.params.sustain = 0.76f;
        p.params.fretBuzz = 0.48f;
        p.params.stringAge = 0.08f;
        p.params.fingerNoise = 0.52f;
        p.params.bodyResonance = 0.20f;
        p.params.pickupBlend = 0.28f;
        p.params.toneKnob = 0.85f;
        p.params.pickupHeight = 0.75f;
        p.params.activeBassDb = 2.5f;
        p.params.activeMidDb = 2.5f;
        p.params.activeTrebleDb = 3.0f;
        p.params.subOctaveMix = 0.06f;
        p.params.compAmount = 0.58f;
        p.params.compPunch = 0.48f;
        p.params.ampModel = AmpModel::DarkGrit;
        p.params.ampDrive = 0.66f;
        p.params.ampBass = 0.66f;
        p.params.ampMid = 0.62f;
        p.params.ampTreble = 0.68f;
        p.params.ultraLo = true;
        p.params.ultraHi = true;
        p.params.cabinetType = CabinetType::Cab8x10;
        p.params.cabMix = 0.88f;
        p.params.roomMix = 0.10f;
        presets.push_back(p);
    }

    // 6. Jazz Upright Double Bass (Organic carved-wood Helmholtz body)
    {
        BassPreset p;
        p.name = "Jazz Upright Double Bass";
        p.category = "Acoustic";
        p.params.bassType = BassType::Upright;
        p.params.playStyle = PlayStyle::Finger;
        p.params.stringType = StringType::Tapewound;
        p.params.pluckPosition = 0.36f;
        p.params.brightness = 0.36f;
        p.params.sustain = 0.56f;
        p.params.fretBuzz = 0.22f;
        p.params.stringAge = 0.42f;
        p.params.fingerNoise = 0.44f;
        p.params.bodyResonance = 0.88f;
        p.params.slideTimeMs = 75.0f;
        p.params.pickupBlend = 0.20f;
        p.params.toneKnob = 0.54f;
        p.params.pickupHeight = 0.22f;
        p.params.activeBassDb = 2.0f;
        p.params.activeMidDb = 1.5f;
        p.params.activeTrebleDb = -2.5f;
        p.params.subOctaveMix = 0.0f;
        p.params.compAmount = 0.26f;
        p.params.compPunch = 0.65f;
        p.params.ampModel = AmpModel::ModernClean;
        p.params.ampDrive = 0.10f;
        p.params.ampBass = 0.58f;
        p.params.ampMid = 0.56f;
        p.params.ampTreble = 0.42f;
        p.params.ultraLo = false;
        p.params.ultraHi = false;
        p.params.cabinetType = CabinetType::UprightMic;
        p.params.cabMix = 0.96f;
        p.params.roomMix = 0.32f;
        presets.push_back(p);
    }

    // 7. Modern 5-String Sub Monster (Low B0 clarity + studio OC-2 weight)
    {
        BassPreset p;
        p.name = "Modern 5-String Sub";
        p.category = "Modern";
        p.params.bassType = BassType::Modern5;
        p.params.playStyle = PlayStyle::Finger;
        p.params.stringType = StringType::RoundwoundNickel;
        p.params.pluckPosition = 0.26f;
        p.params.brightness = 0.66f;
        p.params.sustain = 0.82f;
        p.params.fretBuzz = 0.20f;
        p.params.stringAge = 0.12f;
        p.params.fingerNoise = 0.24f;
        p.params.bodyResonance = 0.26f;
        p.params.pickupBlend = 0.45f;
        p.params.toneKnob = 0.78f;
        p.params.pickupHeight = 0.58f;
        p.params.activeBassDb = 4.5f;
        p.params.activeMidDb = -1.5f;
        p.params.activeTrebleDb = 1.5f;
        p.params.subOctaveMix = 0.34f;
        p.params.compAmount = 0.58f;
        p.params.compPunch = 0.50f;
        p.params.ampModel = AmpModel::SVTClassic;
        p.params.ampDrive = 0.28f;
        p.params.ampBass = 0.72f;
        p.params.ampMid = 0.48f;
        p.params.ampTreble = 0.56f;
        p.params.ultraLo = true;
        p.params.ultraHi = false;
        p.params.cabinetType = CabinetType::Cab8x10;
        p.params.cabMix = 0.68f;
        p.params.roomMix = 0.12f;
        presets.push_back(p);
    }

    // 8. Dub / Neo-Soul Sub Cushion (Massive warm fundamental + OC-2)
    {
        BassPreset p;
        p.name = "Dub / Neo-Soul Sub";
        p.category = "Sub / Soul";
        p.params.bassType = BassType::PBass;
        p.params.playStyle = PlayStyle::PalmMute;
        p.params.stringType = StringType::Tapewound;
        p.params.pluckPosition = 0.38f;
        p.params.brightness = 0.26f;
        p.params.sustain = 0.78f;
        p.params.fretBuzz = 0.08f;
        p.params.stringAge = 0.65f;
        p.params.fingerNoise = 0.18f;
        p.params.bodyResonance = 0.42f;
        p.params.pickupBlend = 0.05f;
        p.params.toneKnob = 0.24f;
        p.params.pickupHeight = 0.55f;
        p.params.activeBassDb = 6.5f;
        p.params.activeMidDb = -2.0f;
        p.params.activeTrebleDb = -5.0f;
        p.params.subOctaveMix = 0.45f;
        p.params.compAmount = 0.66f;
        p.params.compPunch = 0.42f;
        p.params.ampModel = AmpModel::B15FlipTop;
        p.params.ampDrive = 0.36f;
        p.params.ampBass = 0.80f;
        p.params.ampMid = 0.44f;
        p.params.ampTreble = 0.28f;
        p.params.ultraLo = true;
        p.params.ultraHi = false;
        p.params.cabinetType = CabinetType::Cab1x15;
        p.params.cabMix = 0.74f;
        p.params.roomMix = 0.14f;
        presets.push_back(p);
    }

    return presets;
}

} // namespace bassx::dsp
