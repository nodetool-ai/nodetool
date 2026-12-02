#pragma once

#include "../dsp/MoogVco.h"

namespace moogx {

namespace paramId {
    // Controllers
    inline constexpr const char* masterTune      = "masterTune";
    inline constexpr const char* glideTime       = "glideTime";
    inline constexpr const char* glideOn         = "glideOn";
    inline constexpr const char* decaySwitchOn   = "decaySwitchOn";
    inline constexpr const char* modMix          = "modMix";
    inline constexpr const char* modWheel        = "modWheel";
    inline constexpr const char* oscModOn        = "oscModOn";
    inline constexpr const char* filterModOn     = "filterModOn";
    inline constexpr const char* lfoRate         = "lfoRate";
    inline constexpr const char* modAltSource    = "modAltSource"; // 0 = LFO, 1 = Noise
    inline constexpr const char* analogDrift     = "analogDrift";

    // Oscillator Bank
    inline constexpr const char* osc1Range       = "osc1Range";
    inline constexpr const char* osc1Wave        = "osc1Wave";
    inline constexpr const char* osc2Range       = "osc2Range";
    inline constexpr const char* osc2Freq        = "osc2Freq";
    inline constexpr const char* osc2Wave        = "osc2Wave";
    inline constexpr const char* osc3Range       = "osc3Range";
    inline constexpr const char* osc3Freq        = "osc3Freq";
    inline constexpr const char* osc3Wave        = "osc3Wave";
    inline constexpr const char* osc3KbdCtrl     = "osc3KbdCtrl";

    // CP3 Mixer
    inline constexpr const char* mixOsc1Vol      = "mixOsc1Vol";
    inline constexpr const char* mixOsc1On       = "mixOsc1On";
    inline constexpr const char* mixOsc2Vol      = "mixOsc2Vol";
    inline constexpr const char* mixOsc2On       = "mixOsc2On";
    inline constexpr const char* mixOsc3Vol      = "mixOsc3Vol";
    inline constexpr const char* mixOsc3On       = "mixOsc3On";
    inline constexpr const char* mixNoiseVol     = "mixNoiseVol";
    inline constexpr const char* mixNoiseOn      = "mixNoiseOn";
    inline constexpr const char* noisePink       = "noisePink";
    inline constexpr const char* mixOverloadVol  = "mixOverloadVol";
    inline constexpr const char* mixOverloadOn   = "mixOverloadOn";

    // Modifiers (Filter + Loudness Contour)
    inline constexpr const char* filterCutoff    = "filterCutoff";
    inline constexpr const char* filterEmphasis  = "filterEmphasis";
    inline constexpr const char* filterContour   = "filterContour";
    inline constexpr const char* filterKbd1      = "filterKbd1";
    inline constexpr const char* filterKbd2      = "filterKbd2";
    inline constexpr const char* filterBassComp  = "filterBassComp";

    inline constexpr const char* fEnvAttack      = "fEnvAttack";
    inline constexpr const char* fEnvDecay       = "fEnvDecay";
    inline constexpr const char* fEnvSustain     = "fEnvSustain";

    inline constexpr const char* aEnvAttack      = "aEnvAttack";
    inline constexpr const char* aEnvDecay       = "aEnvDecay";
    inline constexpr const char* aEnvSustain     = "aEnvSustain";

    // Output & Utility
    inline constexpr const char* mainVolume      = "mainVolume";
    inline constexpr const char* a440On          = "a440On";

    inline constexpr const char* voiceMode       = "voiceMode";    // 0 = Mono, 1 = Poly 4, 2 = Para 3
    inline constexpr const char* notePriority    = "notePriority"; // 0 = Low, 1 = Last, 2 = High
    inline constexpr const char* retriggerMode   = "retriggerMode";// 0 = Single (Legato), 1 = Multi

    // Subtle Studio Companion FX
    inline constexpr const char* delayMix        = "delayMix";
    inline constexpr const char* delayTime       = "delayTime";
    inline constexpr const char* delayFeedback   = "delayFeedback";
    inline constexpr const char* reverbMix       = "reverbMix";
} // namespace paramId

enum class VoiceMode : int
{
    Mono = 0,
    Poly4 = 1,
    Para3 = 2
};

enum class NotePriority : int
{
    Low = 0,
    Last = 1,
    High = 2
};

// Plain POD parameter snapshot read by the DSP engine each audio block
struct SynthParams
{
    // Controllers
    float masterTune = 0.0f;         // -2.0 .. +2.0 semitones
    float glideTime = 0.08f;         // 0.0 .. 1.0 (maps to 1 ms .. 2.5 s)
    bool  glideOn = false;
    bool  decaySwitchOn = true;      // Release = Decay when ON
    float modMix = 0.0f;             // 0.0 = Osc 3, 1.0 = LFO / Noise
    float modWheel = 0.0f;           // 0.0 .. 1.0
    bool  oscModOn = false;
    bool  filterModOn = false;
    float lfoRate = 5.2f;            // 0.1 .. 25.0 Hz
    bool  modAltNoise = false;       // false = Dedicated LFO, true = Noise
    float analogDrift = 0.12f;       // 0.0 .. 1.0

    // Oscillators
    int   osc1Range = 3;             // 0=LO, 1=32', 2=16', 3=8', 4=4', 5=2'
    int   osc1Wave = 2;              // 0=Tri, 1=Shark, 2=Saw, 3=Sqr, 4=WideP, 5=NarrP
    int   osc2Range = 3;
    float osc2Freq = 0.08f;          // -7.0 .. +7.0 semitones
    int   osc2Wave = 2;
    int   osc3Range = 2;
    float osc3Freq = -0.07f;         // -7.0 .. +7.0 semitones
    int   osc3Wave = 2;              // 0=Tri, 1=RevSaw, 2=Saw, 3=Sqr, 4=WideP, 5=NarrP
    bool  osc3KbdCtrl = true;

    // Mixer
    float mixOsc1Vol = 0.80f;
    bool  mixOsc1On = true;
    float mixOsc2Vol = 0.72f;
    bool  mixOsc2On = true;
    float mixOsc3Vol = 0.60f;
    bool  mixOsc3On = true;
    float mixNoiseVol = 0.0f;
    bool  mixNoiseOn = false;
    bool  noisePink = true;
    float mixOverloadVol = 0.0f;
    bool  mixOverloadOn = false;

    // Filter
    float filterCutoff = 1400.0f;    // 20 .. 18000 Hz
    float filterEmphasis = 0.28f;    // 0 .. 1
    float filterContour = 0.45f;     // 0 .. 1
    bool  filterKbd1 = true;         // 1/3 tracking
    bool  filterKbd2 = false;        // 2/3 tracking
    bool  filterBassComp = true;     // Gentle vintage bass preservation

    // Filter Contour (ADS)
    float fEnvAttack = 0.004f;       // 0.001 .. 6.0 s
    float fEnvDecay = 0.45f;         // 0.005 .. 8.0 s
    float fEnvSustain = 0.25f;       // 0 .. 1

    // Loudness Contour (ADS)
    float aEnvAttack = 0.003f;       // 0.001 .. 6.0 s
    float aEnvDecay = 0.50f;         // 0.005 .. 8.0 s
    float aEnvSustain = 0.80f;       // 0 .. 1

    // Output & Voice Mode
    float mainVolume = 0.78f;        // 0 .. 1
    bool  a440On = false;

    int   voiceMode = 0;             // 0 = Mono, 1 = Poly 4, 2 = Para 3
    int   notePriority = 0;          // 0 = Low, 1 = Last, 2 = High
    bool  multiRetrigger = false;    // false = Single (authentic legato), true = Multi

    // Companion Studio FX
    float delayMix = 0.0f;           // 0 .. 1
    float delayTime = 0.34f;         // 0.06 .. 0.90 s
    float delayFeedback = 0.36f;     // 0 .. 0.75
    float reverbMix = 0.0f;          // 0 .. 1
};

} // namespace moogx
