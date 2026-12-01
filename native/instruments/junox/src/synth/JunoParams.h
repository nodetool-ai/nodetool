#pragma once

#include <cstdint>

namespace junox
{

namespace ParamIDs
{
    // Bender / Performance
    inline constexpr const char* bendDco      = "bend_dco";
    inline constexpr const char* bendVcf      = "bend_vcf";
    inline constexpr const char* bendLfo      = "bend_lfo";
    inline constexpr const char* lfoTrig      = "lfo_trig";
    inline constexpr const char* masterTune   = "master_tune";
    inline constexpr const char* transpose    = "transpose";
    inline constexpr const char* portamento   = "portamento";

    // Arpeggiator
    inline constexpr const char* arpOn        = "arp_on";
    inline constexpr const char* arpHold      = "arp_hold";
    inline constexpr const char* arpMode      = "arp_mode";
    inline constexpr const char* arpRange     = "arp_range";
    inline constexpr const char* arpRate      = "arp_rate";
    inline constexpr const char* arpSync      = "arp_sync";

    // LFO
    inline constexpr const char* lfoRate      = "lfo_rate";
    inline constexpr const char* lfoDelay     = "lfo_delay";
    inline constexpr const char* lfoTrigMode  = "lfo_trig_mode";

    // DCO
    inline constexpr const char* dcoRange     = "dco_range";
    inline constexpr const char* dcoLfo       = "dco_lfo";
    inline constexpr const char* dcoPwm       = "dco_pwm";
    inline constexpr const char* dcoPwmMode   = "dco_pwm_mode";
    inline constexpr const char* dcoPulseOn   = "dco_pulse_on";
    inline constexpr const char* dcoSawOn     = "dco_saw_on";
    inline constexpr const char* dcoSubLevel  = "dco_sub_level";
    inline constexpr const char* dcoNoiseLevel = "dco_noise_level";

    // HPF
    inline constexpr const char* hpfFreq      = "hpf_freq";

    // VCF
    inline constexpr const char* vcfFreq      = "vcf_freq";
    inline constexpr const char* vcfRes       = "vcf_res";
    inline constexpr const char* vcfEnvPol    = "vcf_env_pol";
    inline constexpr const char* vcfEnv       = "vcf_env";
    inline constexpr const char* vcfLfo       = "vcf_lfo";
    inline constexpr const char* vcfKybd      = "vcf_kybd";

    // VCA
    inline constexpr const char* vcaMode      = "vca_mode";
    inline constexpr const char* vcaLevel     = "vca_level";

    // ENV
    inline constexpr const char* envA         = "env_a";
    inline constexpr const char* envD         = "env_d";
    inline constexpr const char* envS         = "env_s";
    inline constexpr const char* envR         = "env_r";

    // Chorus
    inline constexpr const char* chorusMode   = "chorus_mode";

    // Vintage / Utility
    inline constexpr const char* analogAge    = "analog_age";
    inline constexpr const char* chorusNoise  = "chorus_noise";
    inline constexpr const char* unison       = "unison";
    inline constexpr const char* velocitySens = "velocity_sens";
    inline constexpr const char* masterVol    = "master_vol";
} // namespace ParamIDs

struct JunoParamValues
{
    // Bender / Performance
    float bendDco      = 0.30f; // 0..1 -> up to ±12 semitones (0.30 ≈ ±2 semitones)
    float bendVcf      = 0.25f; // 0..1 -> VCF bend sweep
    float bendLfo      = 0.35f; // 0..1 -> Mod wheel / Bender Up LFO boost
    bool  lfoTrig      = false;
    float masterTune   = 0.0f;  // -50..+50 cents
    int   transpose    = 1;     // 0 = L (-12), 1 = M (0), 2 = H (+12)
    float portamento   = 0.0f;  // 0..1

    // Arpeggiator
    bool  arpOn        = false;
    bool  arpHold      = false;
    int   arpMode      = 0;     // 0 = UP, 1 = UP&DOWN, 2 = DOWN
    int   arpRange     = 0;     // 0 = 1 OCT, 1 = 2 OCT, 2 = 3 OCT
    float arpRate      = 0.42f; // 0..1
    bool  arpSync      = false;

    // LFO
    float lfoRate      = 0.48f; // 0..1
    float lfoDelay     = 0.15f; // 0..1
    int   lfoTrigMode  = 0;     // 0 = AUTO, 1 = MAN

    // DCO
    int   dcoRange     = 1;     // 0 = 16', 1 = 8', 2 = 4'
    float dcoLfo       = 0.0f;  // 0..1
    float dcoPwm       = 0.50f; // 0..1
    int   dcoPwmMode   = 0;     // 0 = LFO, 1 = MAN, 2 = ENV
    bool  dcoPulseOn   = true;
    bool  dcoSawOn     = true;
    float dcoSubLevel  = 0.35f; // 0..1
    float dcoNoiseLevel = 0.0f; // 0..1

    // HPF (0 = Bass Boost, 1 = Flat, 2 = 225Hz, 3 = 720Hz)
    int   hpfFreq      = 0;

    // VCF
    float vcfFreq      = 0.56f; // 0..1
    float vcfRes       = 0.18f; // 0..1
    int   vcfEnvPol    = 0;     // 0 = Normal (+), 1 = Inverted (-)
    float vcfEnv       = 0.32f; // 0..1
    float vcfLfo       = 0.0f;  // 0..1
    float vcfKybd      = 0.65f; // 0..1

    // VCA
    int   vcaMode      = 0;     // 0 = ENV, 1 = GATE
    float vcaLevel     = 0.55f; // 0..1 (0.5 = unity)

    // ENV
    float envA         = 0.32f;
    float envD         = 0.52f;
    float envS         = 0.72f;
    float envR         = 0.56f;

    // Chorus (0 = OFF, 1 = I, 2 = II, 3 = I+II)
    int   chorusMode   = 2;

    // Vintage / Utility
    float analogAge    = 0.38f; // 0..1 (per-voice analog calibration spread)
    float chorusNoise  = 0.30f; // 0..1 (MN3009 subtle BBD noise floor)
    bool  unison       = false;
    float velocitySens = 0.0f;  // 0..1 (0 = authentic 1982 Juno-60 non-velocity)
    float masterVol    = 0.78f; // 0..1
};

} // namespace junox
