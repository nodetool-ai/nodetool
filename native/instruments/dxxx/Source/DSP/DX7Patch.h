#pragma once

#include <array>
#include <cstdint>
#include <string>
#include <vector>

namespace dxxx {

enum class DacMode : int {
    DX7_MkI_12Bit = 0, // Authentic YM3012 12-bit floating-point DAC + warm analog reconstruction filter
    DX7_MkII_16Bit = 1,// 16-bit DX7 MkII / TX802 warm output stage
    Pure32Bit = 2      // Modern pristine 32-bit floating-point output
};

struct DX7OperatorParams {
    std::array<int, 4> egRate  = { 99, 99, 99, 99 }; // R1..R4 (0..99)
    std::array<int, 4> egLevel = { 99, 99, 99,  0 }; // L1..L4 (0..99)
    int klsBreakPoint = 39;   // 0..99 (39 = C3)
    int klsLeftDepth  = 0;    // 0..99
    int klsRightDepth = 0;    // 0..99
    int klsLeftCurve  = 0;    // 0=-LIN, 1=-EXP, 2=+EXP, 3=+LIN
    int klsRightCurve = 0;    // 0=-LIN, 1=-EXP, 2=+EXP, 3=+LIN
    int krs           = 0;    // Keyboard Rate Scaling 0..7
    int ams           = 0;    // Amp Mod Sensitivity 0..3
    int velSens       = 0;    // Key Velocity Sensitivity 0..7
    int outputLevel   = 0;    // 0..99
    bool fixedMode    = false;// false=Ratio, true=Fixed Hz
    int coarse        = 1;    // 0..31 (0 = 0.5x in ratio mode)
    int fine          = 0;    // 0..99
    int detune        = 0;    // -7..+7 (DX7 SysEx stores 0..14 where 7 = 0)
    bool enabled      = true;
};

struct FxChainParams {
    // Vintage Stereo Tremolo / Autopan (classic companion for DX7 E.Piano & Clav)
    float vibRate         = 4.6f;  // Hz (0.5..12)
    float vibDepth        = 0.0f;  // 0..1
    float vibStereo       = 1.0f;  // 0=mono tremolo, 1=stereo autopan

    // Analog Output Stage (Tube Warmth + Baxandall Bass/Treble EQ + Optional Vintage Amp Cab)
    float preampDrive     = 0.00f; // 0..1 (0 = pristine linear DX7 output!)
    float preampBass      = 0.05f; // -1..+1
    float preampTreble    = 0.05f; // -1..+1
    bool  cabSimEnabled   = false; // Vintage 2x12 amp coloration

    // Vintage Analog BBD Stereo Chorus (Roland JC-120 / Tri-Stereo — essential 80s DX7 pairing!)
    float chorusRate      = 0.52f; // Hz
    float chorusDepth     = 0.48f; // 0..1
    float chorusMix       = 0.30f; // 0..1

    // Studio Plate Reverb (8-line Hadamard FDN)
    float reverbSize      = 0.58f; // 0..1
    float reverbDamp      = 0.42f; // 0..1
    float reverbMix       = 0.22f; // 0..1

    float masterVolume    = 0.85f; // 0..1
};

struct DXXXPatch {
    std::string name     = "E.PIANO 1";
    std::string category = "DX7 ROM1A";
    DacMode dacMode      = DacMode::DX7_MkI_12Bit;

    // Full Yamaha DX7 6-Operator FM Voice Data
    std::array<DX7OperatorParams, 6> ops{}; // ops[0]=OP1 .. ops[5]=OP6
    std::array<int, 4> pitchEgRate  = { 99, 99, 99, 99 };
    std::array<int, 4> pitchEgLevel = { 50, 50, 50, 50 };
    int algorithm     = 4;     // 0..31 (4 = Algorithm 5!)
    int feedback      = 6;     // 0..7
    bool oscKeySync   = false;
    int lfoSpeed      = 34;    // 0..99
    int lfoDelay      = 33;    // 0..99
    int lfoPmd        = 0;     // 0..99
    int lfoAmd        = 0;     // 0..99
    bool lfoSync      = false;
    int lfoWave       = 4;     // 0..5 (4 = Sine)
    int lfoPitchSens  = 3;     // 0..7
    int transpose     = 24;    // 0..48 (24 = C3 = 0 semitones)

    // Stereo Voice Spread (TX816 / DX7 MkII subtle key-panning)
    float stereoSpread = 0.28f;

    // Studio Output FX
    FxChainParams fx{};
};

class PatchLibrary {
public:
    // Curated pure Yamaha DX7 6-Op FM factory bank (ROM1A classics + TX816/studio presets)
    static std::vector<DXXXPatch> createFactoryBank();

    // Parse standard Yamaha DX7 SysEx (.syx):
    // Supports 4104-byte 32-voice packed bulk dumps (VMEM) and 163-byte single voice (VCED).
    static std::vector<DXXXPatch> parseDX7SysEx(const uint8_t* data, size_t size);

    static DXXXPatch unpackVMEM(const uint8_t* vmem128);
    static DXXXPatch unpackVCED(const uint8_t* vced155);
};

} // namespace dxxx
