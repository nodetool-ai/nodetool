#pragma once

namespace guitarx
{

enum class GuitarBodyType : int
{
    StratSingleCoil = 0,
    TeleTwang = 1,
    LpHumbucker = 2,
    JazzArchtop = 3,
    BaritoneWestern = 4
};

enum class PickupPosition : int
{
    Neck = 0,
    NeckMid = 1,
    Middle = 2,
    BridgeMid = 3,
    Bridge = 4
};

enum class PlayMode : int
{
    Pick = 0,
    Finger = 1,
    Swell = 2,
    PalmMute = 3
};

enum class AmpModelType : int
{
    TwinClean = 0,
    AcChime = 1,
    PlexiCrunch = 2,
    HighGainLead = 3
};

enum class CabModelType : int
{
    Open2x12 = 0,
    Tweed1x12 = 1,
    Closed4x12 = 2,
    DirectDI = 3
};

enum class ReverbModeType : int
{
    Spring = 0,
    Shimmer = 1
};

namespace ParamIds
{
    inline constexpr const char* guitarBody      = "guitarBody";
    inline constexpr const char* pickupPos       = "pickupPos";
    inline constexpr const char* playMode        = "playMode";
    inline constexpr const char* strumMs         = "strumMs";
    inline constexpr const char* swellMs         = "swellMs";
    inline constexpr const char* guitarTone      = "guitarTone";
    inline constexpr const char* palmMute        = "palmMute";

    inline constexpr const char* ampModel        = "ampModel";
    inline constexpr const char* ampGain         = "ampGain";
    inline constexpr const char* ampBass         = "ampBass";
    inline constexpr const char* ampMid          = "ampMid";
    inline constexpr const char* ampTreble       = "ampTreble";
    inline constexpr const char* ampPresence     = "ampPresence";
    inline constexpr const char* ampNoise        = "ampNoise";
    inline constexpr const char* feedback        = "feedback";
    inline constexpr const char* cabModel        = "cabModel";
    inline constexpr const char* master          = "master";

    inline constexpr const char* tremEnabled     = "tremEnabled";
    inline constexpr const char* tremRate        = "tremRate";
    inline constexpr const char* tremDepth       = "tremDepth";

    inline constexpr const char* chorusEnabled   = "chorusEnabled";
    inline constexpr const char* chorusRate      = "chorusRate";
    inline constexpr const char* chorusDepth     = "chorusDepth";

    inline constexpr const char* delayEnabled    = "delayEnabled";
    inline constexpr const char* delayTimeMs     = "delayTimeMs";
    inline constexpr const char* delayFeedback   = "delayFeedback";
    inline constexpr const char* delayMix        = "delayMix";

    inline constexpr const char* reverbEnabled   = "reverbEnabled";
    inline constexpr const char* reverbMode      = "reverbMode";
    inline constexpr const char* reverbDecay     = "reverbDecay";
    inline constexpr const char* reverbMix       = "reverbMix";
}

struct GuitarParameters
{
    int guitarBody = 0;       // 0..4
    int pickupPos = 4;        // 0..4 (Neck .. Bridge)
    int playMode = 0;         // 0..3 (Pick, Finger, Swell, PalmMute)
    float strumMs = 14.0f;    // 0..60 ms
    float swellMs = 420.0f;   // 40..1500 ms
    float guitarTone = 0.85f; // 0..1
    float palmMute = 0.0f;    // 0..1

    int ampModel = 0;         // 0..3
    float ampGain = 0.35f;    // 0..1
    float ampBass = 0.55f;    // 0..1
    float ampMid = 0.50f;     // 0..1
    float ampTreble = 0.62f;  // 0..1
    float ampPresence = 0.50f;// 0..1
    float ampNoise = 0.5f;    // 0..1 pickup hum + hiss into the amp (raised by the amp gain)
    float feedback = 0.0f;    // 0..1
    int cabModel = 0;         // 0..3
    float master = 0.75f;     // 0..1

    bool tremEnabled = false;
    float tremRate = 4.2f;    // 0.5..12 Hz
    float tremDepth = 0.55f;  // 0..1

    bool chorusEnabled = false;
    float chorusRate = 0.85f; // 0.1..5 Hz
    float chorusDepth = 0.40f;// 0..1

    bool delayEnabled = false;
    float delayTimeMs = 360.0f;// 60..1000 ms
    float delayFeedback = 0.38f;// 0..0.88
    float delayMix = 0.25f;   // 0..0.8

    bool reverbEnabled = true;
    int reverbMode = 0;       // 0 = Spring, 1 = Shimmer
    float reverbDecay = 0.58f;// 0.1..0.96
    float reverbMix = 0.30f;  // 0..0.85
};

} // namespace guitarx
