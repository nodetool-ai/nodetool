#pragma once

namespace prophetx
{

// Parameter IDs (shared between APVTS, UI, and presets)
namespace ParamIDs
{
    // Global / Utility
    inline constexpr const char* filterRev      = "filterRev";      // 0 = Rev 2 (SSM2040), 1 = Rev 3 (CEM3320)
    inline constexpr const char* vintage        = "vintage";        // 0..1 component tolerance spread
    inline constexpr const char* voiceMode      = "voiceMode";      // 0 = 5 Voice, 1 = 10 Voice
    inline constexpr const char* unison         = "unison";         // bool
    inline constexpr const char* unisonDetune   = "unisonDetune";   // 0..1
    inline constexpr const char* glide          = "glide";          // 0..1
    inline constexpr const char* velocitySens   = "velocitySens";   // 0..1
    inline constexpr const char* masterVolume   = "masterVolume";   // 0..1

    // POLY-MOD
    inline constexpr const char* polyFiltEnv    = "polyFiltEnv";    // -1..+1
    inline constexpr const char* polyOscB       = "polyOscB";       // -1..+1
    inline constexpr const char* polyDestFreqA  = "polyDestFreqA";  // bool
    inline constexpr const char* polyDestPwA    = "polyDestPwA";    // bool
    inline constexpr const char* polyDestFilter = "polyDestFilter"; // bool

    // LFO / WHEEL-MOD
    inline constexpr const char* lfoFreq        = "lfoFreq";        // 0..1
    inline constexpr const char* lfoSaw         = "lfoSaw";         // bool
    inline constexpr const char* lfoTri         = "lfoTri";         // bool
    inline constexpr const char* lfoSqr         = "lfoSqr";         // bool
    inline constexpr const char* wheelSourceMix = "wheelSourceMix"; // 0..1 (LFO .. NOISE)
    inline constexpr const char* wheelInitial   = "wheelInitial";   // 0..1 (initial mod depth)
    inline constexpr const char* wheelDestFreqA = "wheelDestFreqA"; // bool
    inline constexpr const char* wheelDestFreqB = "wheelDestFreqB"; // bool
    inline constexpr const char* wheelDestPwA   = "wheelDestPwA";   // bool
    inline constexpr const char* wheelDestPwB   = "wheelDestPwB";   // bool
    inline constexpr const char* wheelDestFilter= "wheelDestFilter";// bool

    // OSCILLATOR A
    inline constexpr const char* oscAFreq       = "oscAFreq";       // -24..+24 semitones
    inline constexpr const char* oscASaw        = "oscASaw";        // bool
    inline constexpr const char* oscAPulse      = "oscAPulse";      // bool
    inline constexpr const char* oscAPw         = "oscAPw";         // 0.05..0.95
    inline constexpr const char* oscASync       = "oscASync";       // bool (Osc B syncs Osc A)

    // OSCILLATOR B
    inline constexpr const char* oscBFreq       = "oscBFreq";       // -24..+24 semitones
    inline constexpr const char* oscBFine       = "oscBFine";       // -1..+1 semitones (±100 cents)
    inline constexpr const char* oscBSaw        = "oscBSaw";        // bool
    inline constexpr const char* oscBTri        = "oscBTri";        // bool
    inline constexpr const char* oscBPulse      = "oscBPulse";      // bool
    inline constexpr const char* oscBPw         = "oscBPw";         // 0.05..0.95
    inline constexpr const char* oscBLoFreq     = "oscBLoFreq";     // bool
    inline constexpr const char* oscBKbd        = "oscBKbd";        // bool

    // MIXER
    inline constexpr const char* mixOscA        = "mixOscA";        // 0..1
    inline constexpr const char* mixOscB        = "mixOscB";        // 0..1
    inline constexpr const char* mixNoise       = "mixNoise";       // 0..1

    // FILTER & FILTER ENVELOPE
    inline constexpr const char* filterCutoff   = "filterCutoff";   // 0..1
    inline constexpr const char* filterRes      = "filterRes";      // 0..1
    inline constexpr const char* filterEnvAmt   = "filterEnvAmt";   // 0..1
    inline constexpr const char* filterKbd      = "filterKbd";      // 0 = OFF, 1 = HALF, 2 = FULL
    inline constexpr const char* filterAttack   = "filterAttack";   // 0..1
    inline constexpr const char* filterDecay    = "filterDecay";    // 0..1
    inline constexpr const char* filterSustain  = "filterSustain";  // 0..1
    inline constexpr const char* filterRelease  = "filterRelease";  // 0..1

    // AMPLIFIER ENVELOPE
    inline constexpr const char* ampAttack      = "ampAttack";      // 0..1
    inline constexpr const char* ampDecay       = "ampDecay";       // 0..1
    inline constexpr const char* ampSustain     = "ampSustain";     // 0..1
    inline constexpr const char* ampRelease     = "ampRelease";     // 0..1

    // COMPANION VINTAGE FX
    inline constexpr const char* fxChorusOn     = "fxChorusOn";     // bool
    inline constexpr const char* fxChorusMix    = "fxChorusMix";    // 0..1
    inline constexpr const char* fxDelayOn      = "fxDelayOn";      // bool
    inline constexpr const char* fxDelayTime    = "fxDelayTime";    // 0..1
    inline constexpr const char* fxDelayFeedback= "fxDelayFeedback";// 0..1
    inline constexpr const char* fxDelayMix     = "fxDelayMix";     // 0..1
    inline constexpr const char* fxReverbOn     = "fxReverbOn";     // bool
    inline constexpr const char* fxReverbSize   = "fxReverbSize";   // 0..1
    inline constexpr const char* fxReverbMix    = "fxReverbMix";    // 0..1
} // namespace ParamIDs

// Pure C++ snapshot of all synth parameters for real-time audio processing & presets
struct ProphetParams
{
    // Global / Utility
    int   filterRev      = 0;     // 0 = Rev 2 (SSM2040), 1 = Rev 3 (CEM3320)
    float vintage        = 0.35f; // 0..1
    int   voiceMode      = 0;     // 0 = 5-voice, 1 = 10-voice
    bool  unison         = false;
    float unisonDetune   = 0.28f;
    float glide          = 0.0f;
    float velocitySens   = 0.35f;
    float masterVolume   = 0.78f;

    // POLY-MOD
    float polyFiltEnv    = 0.0f;  // -1..+1
    float polyOscB       = 0.0f;  // -1..+1
    bool  polyDestFreqA  = false;
    bool  polyDestPwA    = false;
    bool  polyDestFilter = false;

    // LFO / WHEEL-MOD
    float lfoFreq        = 0.42f;
    bool  lfoSaw         = false;
    bool  lfoTri         = true;
    bool  lfoSqr         = false;
    float wheelSourceMix = 0.0f;  // 0 = LFO, 1 = Noise
    float wheelInitial   = 0.0f;  // 0..1
    bool  wheelDestFreqA = true;
    bool  wheelDestFreqB = true;
    bool  wheelDestPwA   = false;
    bool  wheelDestPwB   = false;
    bool  wheelDestFilter= false;

    // OSCILLATOR A
    float oscAFreq       = 0.0f;  // -24..+24 semitones
    bool  oscASaw        = true;
    bool  oscAPulse      = false;
    float oscAPw         = 0.50f; // 0.05..0.95
    bool  oscASync       = false;

    // OSCILLATOR B
    float oscBFreq       = 0.0f;  // -24..+24 semitones
    float oscBFine       = 0.08f; // -1..+1 semitones (±100 cents)
    bool  oscBSaw        = true;
    bool  oscBTri        = false;
    bool  oscBPulse      = false;
    float oscBPw         = 0.50f;
    bool  oscBLoFreq     = false;
    bool  oscBKbd        = true;

    // MIXER
    float mixOscA        = 0.85f;
    float mixOscB        = 0.80f;
    float mixNoise       = 0.0f;

    // FILTER
    float filterCutoff   = 0.52f;
    float filterRes      = 0.25f;
    float filterEnvAmt   = 0.48f;
    int   filterKbd      = 1;     // 0 = OFF, 1 = HALF, 2 = FULL
    float filterAttack   = 0.06f;
    float filterDecay    = 0.42f;
    float filterSustain  = 0.45f;
    float filterRelease  = 0.35f;

    // AMPLIFIER
    float ampAttack      = 0.03f;
    float ampDecay       = 0.35f;
    float ampSustain     = 0.85f;
    float ampRelease     = 0.32f;

    // COMPANION FX
    bool  fxChorusOn     = false;
    float fxChorusMix    = 0.35f;
    bool  fxDelayOn      = false;
    float fxDelayTime    = 0.38f;
    float fxDelayFeedback= 0.35f;
    float fxDelayMix     = 0.24f;
    bool  fxReverbOn     = false;
    float fxReverbSize   = 0.55f;
    float fxReverbMix    = 0.22f;
};

} // namespace prophetx
