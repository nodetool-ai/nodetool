#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstring>
#include <string>
#include <string_view>
#include <type_traits>
#include <vector>

namespace dxxx {

/**
 * Trivially-copyable fixed-capacity ASCII string for real-time audio-thread patch copies.
 * Guarantees zero heap allocations when copying DXXXPatch inside processBlock().
 */
template <size_t Capacity>
struct FixedString {
    static_assert(Capacity >= 2, "FixedString capacity must be >= 2");
    char data[Capacity]{};

    constexpr FixedString() noexcept = default;

    FixedString(const char* s) noexcept { assign(s); }
    FixedString(std::string_view sv) noexcept { assign(sv); }
    FixedString(const std::string& s) noexcept { assign(s); }

    void assign(const char* s) noexcept {
        if (!s) {
            data[0] = '\0';
            return;
        }
        assign(std::string_view(s));
    }

    void assign(std::string_view sv) noexcept {
        const size_t n = sv.size() < (Capacity - 1) ? sv.size() : (Capacity - 1);
        if (n > 0) std::copy_n(sv.begin(), n, data);
        data[n] = '\0';
        if (n + 1 < Capacity) std::memset(data + n + 1, 0, Capacity - n - 1);
    }

    FixedString& operator=(const char* s) noexcept { assign(s); return *this; }
    FixedString& operator=(std::string_view sv) noexcept { assign(sv); return *this; }
    FixedString& operator=(const std::string& s) noexcept { assign(s); return *this; }

    const char* c_str() const noexcept { return data; }
    operator const char*() const noexcept { return data; }
    std::string_view view() const noexcept { return std::string_view(data); }
    std::string str() const { return std::string(data); }
    bool empty() const noexcept { return data[0] == '\0'; }

    bool operator==(const char* rhs) const noexcept {
        return view() == (rhs ? std::string_view(rhs) : std::string_view{});
    }
    bool operator!=(const char* rhs) const noexcept { return !(*this == rhs); }
    bool operator==(std::string_view rhs) const noexcept { return view() == rhs; }
    bool operator!=(std::string_view rhs) const noexcept { return view() != rhs; }
    bool operator==(const std::string& rhs) const noexcept { return view() == std::string_view(rhs); }
    bool operator!=(const std::string& rhs) const noexcept { return view() != std::string_view(rhs); }
};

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
    FixedString<32> name     = "E.PIANO 1";
    FixedString<32> category = "DX7 ROM1A";
    DacMode dacMode          = DacMode::DX7_MkI_12Bit;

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

static_assert(std::is_trivially_copyable_v<DXXXPatch>,
              "DXXXPatch must remain trivially copyable for allocation-free RT setPatch()");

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
