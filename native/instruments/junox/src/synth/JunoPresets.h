#pragma once

#include "JunoParams.h"
#include <array>
#include <string_view>

namespace junox
{

struct JunoPreset
{
    const char* bankCode; // Authentic Juno-60 2-digit patch code: "11".."18", "21".."28"
    const char* name;
    JunoParamValues params;
};

inline const std::array<JunoPreset, 16>& getFactoryPresets() noexcept
{
    static const std::array<JunoPreset, 16> kPresets = []() {
        std::array<JunoPreset, 16> list{};

        // 11: Warm Juno Strings (The signature lush 1982 Juno-60 pad!)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = true; p.dcoPulseOn = true;
            p.dcoPwmMode = 0; p.dcoPwm = 0.62f; p.dcoSubLevel = 0.38f; p.dcoNoiseLevel = 0.03f;
            p.lfoRate = 0.34f; p.lfoDelay = 0.08f; p.dcoLfo = 0.06f;
            p.hpfFreq = 0; // Authentic Juno-60 Bass Boost!
            p.vcfFreq = 0.56f; p.vcfRes = 0.16f; p.vcfEnv = 0.24f; p.vcfEnvPol = 0; p.vcfKybd = 0.65f;
            p.vcaMode = 0; p.vcaLevel = 0.54f;
            p.envA = 0.38f; p.envD = 0.56f; p.envS = 0.78f; p.envR = 0.60f;
            p.chorusMode = 2; // Chorus II
            list[0] = { "11", "Warm Juno Strings", p };
        }

        // 12: 1982 Poly Brass (Punchy, bright Roland analog brass)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = true; p.dcoPulseOn = false;
            p.dcoSubLevel = 0.45f; p.dcoNoiseLevel = 0.02f;
            p.lfoRate = 0.52f; p.lfoDelay = 0.32f; p.dcoLfo = 0.08f;
            p.hpfFreq = 1;
            p.vcfFreq = 0.36f; p.vcfRes = 0.22f; p.vcfEnv = 0.52f; p.vcfEnvPol = 0; p.vcfKybd = 0.60f;
            p.vcaMode = 0; p.vcaLevel = 0.58f;
            p.envA = 0.14f; p.envD = 0.46f; p.envS = 0.58f; p.envR = 0.36f;
            p.chorusMode = 1; // Chorus I
            list[1] = { "12", "1982 Poly Brass", p };
        }

        // 13: Sub Bass Monster (HPF 0 Bass Boost + deep sub + snappy IR3109 pluck)
        {
            JunoParamValues p;
            p.dcoRange = 0; // 16'
            p.dcoSawOn = true; p.dcoPulseOn = true; p.dcoPwmMode = 1; p.dcoPwm = 0.25f;
            p.dcoSubLevel = 0.88f; p.dcoNoiseLevel = 0.0f;
            p.hpfFreq = 0; // Bass Boost!
            p.vcfFreq = 0.24f; p.vcfRes = 0.28f; p.vcfEnv = 0.48f; p.vcfEnvPol = 0; p.vcfKybd = 0.35f;
            p.vcaMode = 0; p.vcaLevel = 0.62f;
            p.envA = 0.0f; p.envD = 0.38f; p.envS = 0.22f; p.envR = 0.24f;
            p.chorusMode = 0; // Tight punchy mono bass
            list[2] = { "13", "Sub Bass Monster", p };
        }

        // 14: Dreamy PWM Pad (Deep shimmering PWM + Chorus I+II)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = false; p.dcoPulseOn = true;
            p.dcoPwmMode = 0; p.dcoPwm = 0.86f; p.dcoSubLevel = 0.30f; p.dcoNoiseLevel = 0.04f;
            p.lfoRate = 0.24f; p.lfoDelay = 0.0f; p.dcoLfo = 0.04f;
            p.hpfFreq = 0;
            p.vcfFreq = 0.50f; p.vcfRes = 0.26f; p.vcfEnv = 0.28f; p.vcfLfo = 0.08f; p.vcfKybd = 0.72f;
            p.vcaMode = 0; p.vcaLevel = 0.56f;
            p.envA = 0.56f; p.envD = 0.65f; p.envS = 0.82f; p.envR = 0.74f;
            p.chorusMode = 2;
            list[3] = { "14", "Dreamy PWM Pad", p };
        }

        // 15: Synthwave Arp Pluck (Crisp outrun arpeggio classic)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = true; p.dcoPulseOn = true;
            p.dcoPwmMode = 1; p.dcoPwm = 0.38f; p.dcoSubLevel = 0.42f;
            p.hpfFreq = 1;
            p.vcfFreq = 0.26f; p.vcfRes = 0.30f; p.vcfEnv = 0.58f; p.vcfKybd = 0.55f;
            p.vcaMode = 0; p.vcaLevel = 0.68f;
            p.envA = 0.0f; p.envD = 0.34f; p.envS = 0.16f; p.envR = 0.34f;
            p.chorusMode = 1;
            p.arpMode = 0; p.arpRange = 1; p.arpRate = 0.50f;
            list[4] = { "15", "Synthwave Pluck", p };
        }

        // 16: Glassy Bell Keys (High resonance IR3109 + 100% keyboard tracking)
        {
            JunoParamValues p;
            p.dcoRange = 2; // 4'
            p.dcoSawOn = false; p.dcoPulseOn = true; p.dcoPwmMode = 1; p.dcoPwm = 0.76f;
            p.dcoSubLevel = 0.22f; p.dcoNoiseLevel = 0.05f;
            p.hpfFreq = 2;
            p.vcfFreq = 0.44f; p.vcfRes = 0.76f; p.vcfEnv = 0.46f; p.vcfKybd = 1.0f;
            p.vcaMode = 0; p.vcaLevel = 0.55f;
            p.envA = 0.0f; p.envD = 0.54f; p.envS = 0.18f; p.envR = 0.62f;
            p.chorusMode = 2;
            list[5] = { "16", "Glassy Bell Keys", p };
        }

        // 17: Midnight Cinema Brass (Slow majestic filter swell)
        {
            JunoParamValues p;
            p.dcoRange = 0; // 16'
            p.dcoSawOn = true; p.dcoPulseOn = true; p.dcoPwmMode = 0; p.dcoPwm = 0.48f;
            p.dcoSubLevel = 0.50f; p.dcoNoiseLevel = 0.03f;
            p.lfoRate = 0.42f; p.lfoDelay = 0.48f; p.dcoLfo = 0.10f;
            p.hpfFreq = 0;
            p.vcfFreq = 0.28f; p.vcfRes = 0.34f; p.vcfEnv = 0.56f; p.vcfKybd = 0.50f;
            p.vcaMode = 0; p.vcaLevel = 0.54f;
            p.envA = 0.46f; p.envD = 0.62f; p.envS = 0.70f; p.envR = 0.66f;
            p.chorusMode = 2;
            list[6] = { "17", "Cinema Swell", p };
        }

        // 18: Funky Rez Clav (Thin pulse wave + snappy filter bark)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = false; p.dcoPulseOn = true;
            p.dcoPwmMode = 2; p.dcoPwm = 0.78f; // ENV -> PWM!
            p.dcoSubLevel = 0.18f;
            p.hpfFreq = 2;
            p.vcfFreq = 0.34f; p.vcfRes = 0.54f; p.vcfEnv = 0.52f; p.vcfKybd = 0.65f;
            p.vcaMode = 0; p.vcaLevel = 0.68f;
            p.envA = 0.0f; p.envD = 0.30f; p.envS = 0.10f; p.envR = 0.22f;
            p.chorusMode = 1;
            list[7] = { "18", "Funky Rez Clav", p };
        }

        // 21: Liquid Acid Bass (High-Q IR3109 squelch)
        {
            JunoParamValues p;
            p.dcoRange = 0; p.dcoSawOn = true; p.dcoPulseOn = false;
            p.dcoSubLevel = 0.45f;
            p.hpfFreq = 0;
            p.vcfFreq = 0.22f; p.vcfRes = 0.74f; p.vcfEnv = 0.64f; p.vcfKybd = 0.45f;
            p.vcaMode = 0; p.vcaLevel = 0.62f;
            p.envA = 0.0f; p.envD = 0.34f; p.envS = 0.12f; p.envR = 0.22f;
            p.chorusMode = 0;
            p.portamento = 0.25f;
            list[8] = { "21", "Liquid Acid Bass", p };
        }

        // 22: Rotary Organ (VCA GATE mode + iconic Chorus I+II shimmer!)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = false; p.dcoPulseOn = true;
            p.dcoPwmMode = 1; p.dcoPwm = 0.55f; p.dcoSubLevel = 0.78f;
            p.hpfFreq = 1;
            p.vcfFreq = 0.64f; p.vcfRes = 0.14f; p.vcfEnv = 0.08f; p.vcfKybd = 0.75f;
            p.vcaMode = 1; // GATE mode!
            p.vcaLevel = 0.54f;
            p.envA = 0.0f; p.envD = 0.20f; p.envS = 0.85f; p.envR = 0.15f;
            p.chorusMode = 3; // Hidden I+II rotary mode!
            list[9] = { "22", "Rotary Organ I+II", p };
        }

        // 23: Vintage Analog Choir (Formant-like HPF 2 + warm LPF resonance)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = true; p.dcoPulseOn = true;
            p.dcoPwmMode = 0; p.dcoPwm = 0.72f; p.dcoSubLevel = 0.12f; p.dcoNoiseLevel = 0.08f;
            p.lfoRate = 0.46f; p.lfoDelay = 0.28f; p.dcoLfo = 0.09f;
            p.hpfFreq = 2; // 225 Hz HPF shapes vocal band
            p.vcfFreq = 0.46f; p.vcfRes = 0.48f; p.vcfEnv = 0.16f; p.vcfKybd = 0.80f;
            p.vcaMode = 0; p.vcaLevel = 0.58f;
            p.envA = 0.50f; p.envD = 0.60f; p.envS = 0.85f; p.envR = 0.64f;
            p.chorusMode = 2;
            list[10] = { "23", "Vintage Choir", p };
        }

        // 24: Pure IR3109 Sine Flute (Self-oscillating filter, ZERO DCO waveforms!)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = false; p.dcoPulseOn = false;
            p.dcoSubLevel = 0.0f; p.dcoNoiseLevel = 0.02f; // Just breath air!
            p.lfoRate = 0.54f; p.lfoDelay = 0.35f; p.vcfLfo = 0.04f;
            p.hpfFreq = 1;
            p.vcfFreq = 0.394f; // Tuned right around C4 (261.6 Hz)
            p.vcfRes = 0.96f;   // Pure musical IR3109 self-oscillation!
            p.vcfEnv = 0.02f; p.vcfKybd = 1.0f; // Exact 1V/oct tracking!
            p.vcaMode = 0; p.vcaLevel = 0.62f;
            p.envA = 0.22f; p.envD = 0.42f; p.envS = 0.86f; p.envR = 0.45f;
            p.chorusMode = 1;
            list[11] = { "24", "IR3109 Sine Flute", p };
        }

        // 25: Italo Disco Bass (Punchy octave bass)
        {
            JunoParamValues p;
            p.dcoRange = 0; p.dcoSawOn = true; p.dcoPulseOn = true;
            p.dcoPwmMode = 1; p.dcoPwm = 0.44f; p.dcoSubLevel = 0.72f;
            p.hpfFreq = 0;
            p.vcfFreq = 0.30f; p.vcfRes = 0.36f; p.vcfEnv = 0.56f; p.vcfKybd = 0.45f;
            p.vcaMode = 0; p.vcaLevel = 0.60f;
            p.envA = 0.0f; p.envD = 0.30f; p.envS = 0.26f; p.envR = 0.18f;
            p.chorusMode = 1;
            list[12] = { "25", "Italo Disco Bass", p };
        }

        // 26: Inverted Swell Pad (Classic Juno-60 Inverted VCF ENV polarity!)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = true; p.dcoPulseOn = true;
            p.dcoPwmMode = 0; p.dcoPwm = 0.56f; p.dcoSubLevel = 0.35f;
            p.lfoRate = 0.30f; p.lfoDelay = 0.12f; p.dcoLfo = 0.06f;
            p.hpfFreq = 0;
            p.vcfFreq = 0.76f; p.vcfRes = 0.32f; p.vcfEnv = 0.52f;
            p.vcfEnvPol = 1; // INVERTED (-) polarity! Filter closes on attack then blooms open on decay!
            p.vcfKybd = 0.65f;
            p.vcaMode = 0; p.vcaLevel = 0.55f;
            p.envA = 0.16f; p.envD = 0.66f; p.envS = 0.15f; p.envR = 0.64f;
            p.chorusMode = 2;
            list[13] = { "26", "Inverted Swell", p };
        }

        // 27: 6-Voice Unison Lead (Stacked analog detune screamer)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = true; p.dcoPulseOn = true;
            p.dcoPwmMode = 0; p.dcoPwm = 0.45f; p.dcoSubLevel = 0.55f;
            p.lfoRate = 0.56f; p.lfoDelay = 0.30f; p.dcoLfo = 0.10f;
            p.hpfFreq = 0;
            p.vcfFreq = 0.48f; p.vcfRes = 0.42f; p.vcfEnv = 0.44f; p.vcfKybd = 0.75f;
            p.vcaMode = 0; p.vcaLevel = 0.58f;
            p.envA = 0.04f; p.envD = 0.42f; p.envS = 0.78f; p.envR = 0.34f;
            p.chorusMode = 1;
            p.unison = true;
            p.portamento = 0.32f;
            list[14] = { "27", "Unison Detune Lead", p };
        }

        // 28: Init Saw (Clean authentic Juno-60 starting canvas)
        {
            JunoParamValues p;
            p.dcoRange = 1; p.dcoSawOn = true; p.dcoPulseOn = false;
            p.dcoPwmMode = 1; p.dcoPwm = 0.0f; p.dcoSubLevel = 0.0f; p.dcoNoiseLevel = 0.0f;
            p.lfoRate = 0.45f; p.lfoDelay = 0.0f; p.dcoLfo = 0.0f;
            p.hpfFreq = 1; // Flat
            p.vcfFreq = 0.85f; p.vcfRes = 0.0f; p.vcfEnv = 0.0f; p.vcfEnvPol = 0; p.vcfKybd = 0.5f;
            p.vcaMode = 0; p.vcaLevel = 0.55f;
            p.envA = 0.0f; p.envD = 0.40f; p.envS = 0.80f; p.envR = 0.28f;
            p.chorusMode = 0;
            list[15] = { "28", "Init Juno Saw", p };
        }

        return list;
    }();
    return kPresets;
}

} // namespace junox
