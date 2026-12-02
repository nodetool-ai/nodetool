#pragma once

#include "ProphetParams.h"
#include <array>
#include <string>

namespace prophetx
{

struct ProphetPreset
{
    const char* bankPatch; // Classic Prophet-5 Bank/Patch digits, e.g. "11" .. "28"
    const char* name;
    const char* category;
    ProphetParams params;
};

inline std::array<ProphetPreset, 16> makeFactoryPresets()
{
    std::array<ProphetPreset, 16> list;

    // 11: Prophet Brass '78 (Classic lush Rev 2 / Rev 3 poly brass)
    {
        ProphetParams p;
        p.filterRev = 1; // Rev 3 CEM3320 brass bite
        p.vintage = 0.42f;
        p.oscASaw = true; p.oscAPulse = false; p.oscAFreq = 0.0f;
        p.oscBSaw = true; p.oscBPulse = false; p.oscBFreq = 0.0f; p.oscBFine = 0.11f;
        p.mixOscA = 0.86f; p.mixOscB = 0.82f; p.mixNoise = 0.02f;
        p.filterCutoff = 0.34f; p.filterRes = 0.24f; p.filterEnvAmt = 0.56f; p.filterKbd = 1;
        p.filterAttack = 0.14f; p.filterDecay = 0.44f; p.filterSustain = 0.48f; p.filterRelease = 0.36f;
        p.ampAttack = 0.09f; p.ampDecay = 0.36f; p.ampSustain = 0.84f; p.ampRelease = 0.34f;
        p.fxReverbOn = true; p.fxReverbSize = 0.52f; p.fxReverbMix = 0.22f;
        list[0] = { "11", "Prophet Brass '78", "Brass", p };
    }

    // 12: Sync Lead (The Cars - Let's Go iconic Poly-Mod Osc B -> Osc A Hard Sync!)
    {
        ProphetParams p;
        p.filterRev = 1; // Rev 3 punch
        p.vintage = 0.28f;
        p.unison = true; p.unisonDetune = 0.12f; p.glide = 0.14f;
        p.oscAFreq = 7.0f; p.oscASaw = true; p.oscAPulse = true; p.oscAPw = 0.45f; p.oscASync = true;
        p.oscBFreq = 0.0f; p.oscBFine = 0.0f; p.oscBSaw = true; p.oscBKbd = true;
        p.mixOscA = 0.95f; p.mixOscB = 0.22f; p.mixNoise = 0.0f;
        p.polyFiltEnv = 0.68f; p.polyOscB = 0.0f; p.polyDestFreqA = true; p.polyDestPwA = false; p.polyDestFilter = false;
        p.filterCutoff = 0.62f; p.filterRes = 0.32f; p.filterEnvAmt = 0.38f; p.filterKbd = 2;
        p.filterAttack = 0.02f; p.filterDecay = 0.38f; p.filterSustain = 0.22f; p.filterRelease = 0.26f;
        p.ampAttack = 0.01f; p.ampDecay = 0.28f; p.ampSustain = 0.88f; p.ampRelease = 0.22f;
        p.fxDelayOn = true; p.fxDelayTime = 0.34f; p.fxDelayFeedback = 0.36f; p.fxDelayMix = 0.24f;
        list[1] = { "12", "Sync Lead (Cars)", "Lead", p };
    }

    // 13: Warm Rev2 Strings (Creamy SSM2040 lush ensemble strings)
    {
        ProphetParams p;
        p.filterRev = 0; // Rev 2 SSM2040 warmth
        p.vintage = 0.58f;
        p.oscAFreq = 0.0f; p.oscASaw = true; p.oscAPulse = true; p.oscAPw = 0.42f;
        p.oscBFreq = 0.0f; p.oscBFine = 0.16f; p.oscBSaw = true; p.oscBPulse = false;
        p.mixOscA = 0.78f; p.mixOscB = 0.78f; p.mixNoise = 0.0f;
        p.lfoFreq = 0.38f; p.lfoTri = true; p.wheelInitial = 0.28f;
        p.wheelDestFreqA = false; p.wheelDestFreqB = false; p.wheelDestPwA = true; p.wheelDestPwB = false;
        p.filterCutoff = 0.48f; p.filterRes = 0.16f; p.filterEnvAmt = 0.28f; p.filterKbd = 1;
        p.filterAttack = 0.42f; p.filterDecay = 0.55f; p.filterSustain = 0.78f; p.filterRelease = 0.58f;
        p.ampAttack = 0.36f; p.ampDecay = 0.45f; p.ampSustain = 0.90f; p.ampRelease = 0.55f;
        p.fxChorusOn = true; p.fxChorusMix = 0.48f;
        p.fxReverbOn = true; p.fxReverbSize = 0.65f; p.fxReverbMix = 0.28f;
        list[2] = { "13", "Warm Rev2 Strings", "Strings", p };
    }

    // 14: Poly-Mod Bell FM (Signature Prophet-5 audio-rate Osc B -> Filter & Freq A!)
    {
        ProphetParams p;
        p.filterRev = 0; // Rev 2 liquid resonance
        p.vintage = 0.25f;
        p.oscAFreq = 0.0f; p.oscASaw = false; p.oscAPulse = true; p.oscAPw = 0.50f;
        p.oscBFreq = 19.0f; p.oscBFine = 0.04f; p.oscBTri = true; p.oscBSaw = false; p.oscBKbd = true;
        p.mixOscA = 0.55f; p.mixOscB = 0.15f; p.mixNoise = 0.0f;
        p.polyFiltEnv = 0.12f; p.polyOscB = 0.58f; p.polyDestFreqA = true; p.polyDestFilter = true;
        p.filterCutoff = 0.44f; p.filterRes = 0.58f; p.filterEnvAmt = 0.44f; p.filterKbd = 2;
        p.filterAttack = 0.005f; p.filterDecay = 0.52f; p.filterSustain = 0.12f; p.filterRelease = 0.54f;
        p.ampAttack = 0.005f; p.ampDecay = 0.58f; p.ampSustain = 0.14f; p.ampRelease = 0.56f;
        p.fxDelayOn = true; p.fxDelayTime = 0.42f; p.fxDelayFeedback = 0.38f; p.fxDelayMix = 0.22f;
        p.fxReverbOn = true; p.fxReverbSize = 0.68f; p.fxReverbMix = 0.30f;
        list[3] = { "14", "Poly-Mod Bell FM", "Bell", p };
    }

    // 15: In The Air Pad (Dark, brooding 1981 Prophet-5 Rev 2 pad)
    {
        ProphetParams p;
        p.filterRev = 0; // Rev 2 SSM2040
        p.vintage = 0.64f;
        p.oscAFreq = -12.0f; p.oscASaw = true; p.oscAPulse = true; p.oscAPw = 0.32f;
        p.oscBFreq = 0.0f; p.oscBFine = -0.14f; p.oscBSaw = true; p.oscBTri = true;
        p.mixOscA = 0.82f; p.mixOscB = 0.76f; p.mixNoise = 0.05f;
        p.filterCutoff = 0.26f; p.filterRes = 0.30f; p.filterEnvAmt = 0.38f; p.filterKbd = 1;
        p.filterAttack = 0.48f; p.filterDecay = 0.65f; p.filterSustain = 0.55f; p.filterRelease = 0.66f;
        p.ampAttack = 0.38f; p.ampDecay = 0.50f; p.ampSustain = 0.88f; p.ampRelease = 0.64f;
        p.fxChorusOn = true; p.fxChorusMix = 0.42f;
        p.fxReverbOn = true; p.fxReverbSize = 0.78f; p.fxReverbMix = 0.36f;
        list[4] = { "15", "In The Air Pad", "Pad", p };
    }

    // 16: Blade Analog Swell (Epic cinematic brassy synth swell)
    {
        ProphetParams p;
        p.filterRev = 0; // Rev 2 lushness
        p.vintage = 0.52f;
        p.oscAFreq = 0.0f; p.oscASaw = true; p.oscAPulse = false;
        p.oscBFreq = -12.0f; p.oscBFine = 0.12f; p.oscBSaw = true; p.oscBPulse = false;
        p.mixOscA = 0.88f; p.mixOscB = 0.78f; p.mixNoise = 0.04f;
        p.lfoFreq = 0.28f; p.lfoTri = true; p.wheelInitial = 0.06f;
        p.wheelDestFreqA = true; p.wheelDestFreqB = true;
        p.filterCutoff = 0.22f; p.filterRes = 0.38f; p.filterEnvAmt = 0.62f; p.filterKbd = 1;
        p.filterAttack = 0.54f; p.filterDecay = 0.62f; p.filterSustain = 0.52f; p.filterRelease = 0.68f;
        p.ampAttack = 0.32f; p.ampDecay = 0.50f; p.ampSustain = 0.90f; p.ampRelease = 0.66f;
        p.fxReverbOn = true; p.fxReverbSize = 0.82f; p.fxReverbMix = 0.38f;
        list[5] = { "16", "Blade Swell", "Brass", p };
    }

    // 17: Funky Clav Sync (Snappy Rev 3 synced poly clavinet)
    {
        ProphetParams p;
        p.filterRev = 1; // Rev 3 CEM3320 snap
        p.vintage = 0.30f;
        p.oscAFreq = 4.0f; p.oscASaw = true; p.oscAPulse = true; p.oscAPw = 0.28f; p.oscASync = true;
        p.oscBFreq = 0.0f; p.oscBFine = 0.0f; p.oscBSaw = true; p.oscBPulse = false;
        p.mixOscA = 0.92f; p.mixOscB = 0.40f; p.mixNoise = 0.0f;
        p.polyFiltEnv = 0.42f; p.polyDestFreqA = true; p.polyDestPwA = true;
        p.filterCutoff = 0.32f; p.filterRes = 0.42f; p.filterEnvAmt = 0.58f; p.filterKbd = 2;
        p.filterAttack = 0.005f; p.filterDecay = 0.26f; p.filterSustain = 0.14f; p.filterRelease = 0.18f;
        p.ampAttack = 0.005f; p.ampDecay = 0.30f; p.ampSustain = 0.24f; p.ampRelease = 0.16f;
        list[6] = { "17", "Funky Clav Sync", "Keys", p };
    }

    // 18: CEM3320 Pluck (Crisp, punchy Rev 3 resonant poly pluck)
    {
        ProphetParams p;
        p.filterRev = 1; // Rev 3
        p.vintage = 0.34f;
        p.oscAFreq = 0.0f; p.oscASaw = true; p.oscAPulse = true; p.oscAPw = 0.38f;
        p.oscBFreq = 12.0f; p.oscBFine = 0.08f; p.oscBSaw = false; p.oscBPulse = true; p.oscBPw = 0.26f;
        p.mixOscA = 0.85f; p.mixOscB = 0.52f; p.mixNoise = 0.03f;
        p.filterCutoff = 0.24f; p.filterRes = 0.36f; p.filterEnvAmt = 0.66f; p.filterKbd = 2;
        p.filterAttack = 0.004f; p.filterDecay = 0.28f; p.filterSustain = 0.08f; p.filterRelease = 0.26f;
        p.ampAttack = 0.004f; p.ampDecay = 0.34f; p.ampSustain = 0.10f; p.ampRelease = 0.28f;
        p.fxDelayOn = true; p.fxDelayTime = 0.30f; p.fxDelayFeedback = 0.40f; p.fxDelayMix = 0.25f;
        list[7] = { "18", "CEM3320 Pluck", "Pluck", p };
    }

    // 21: Unison Detuned Bass (Massive 5-voice stacked analog mono bass)
    {
        ProphetParams p;
        p.filterRev = 0; // Rev 2 fat bass retention!
        p.vintage = 0.32f;
        p.unison = true; p.unisonDetune = 0.34f; p.glide = 0.12f;
        p.oscAFreq = -12.0f; p.oscASaw = true; p.oscAPulse = false;
        p.oscBFreq = -12.0f; p.oscBFine = -0.10f; p.oscBSaw = true; p.oscBPulse = true; p.oscBPw = 0.45f;
        p.mixOscA = 0.92f; p.mixOscB = 0.86f; p.mixNoise = 0.0f;
        p.filterCutoff = 0.22f; p.filterRes = 0.42f; p.filterEnvAmt = 0.56f; p.filterKbd = 1;
        p.filterAttack = 0.005f; p.filterDecay = 0.34f; p.filterSustain = 0.22f; p.filterRelease = 0.24f;
        p.ampAttack = 0.005f; p.ampDecay = 0.32f; p.ampSustain = 0.82f; p.ampRelease = 0.20f;
        list[8] = { "21", "Unison Fat Bass", "Bass", p };
    }

    // 22: Glass Poly-Mod Keys (Crystal electric keys using Osc B -> Filter FM)
    {
        ProphetParams p;
        p.filterRev = 1;
        p.vintage = 0.38f;
        p.oscAFreq = 0.0f; p.oscASaw = false; p.oscAPulse = true; p.oscAPw = 0.50f;
        p.oscBFreq = 12.0f; p.oscBFine = 0.02f; p.oscBTri = true; p.oscBSaw = false;
        p.mixOscA = 0.72f; p.mixOscB = 0.38f; p.mixNoise = 0.0f;
        p.polyFiltEnv = 0.0f; p.polyOscB = 0.36f; p.polyDestFilter = true;
        p.filterCutoff = 0.38f; p.filterRes = 0.48f; p.filterEnvAmt = 0.45f; p.filterKbd = 2;
        p.filterAttack = 0.008f; p.filterDecay = 0.46f; p.filterSustain = 0.22f; p.filterRelease = 0.42f;
        p.ampAttack = 0.008f; p.ampDecay = 0.54f; p.ampSustain = 0.30f; p.ampRelease = 0.44f;
        p.fxChorusOn = true; p.fxChorusMix = 0.30f;
        p.fxReverbOn = true; p.fxReverbSize = 0.60f; p.fxReverbMix = 0.26f;
        list[9] = { "22", "Glass Poly Keys", "Keys", p };
    }

    // 23: Vintage Drift EP (Warm detuned SSM2040 analog electric piano)
    {
        ProphetParams p;
        p.filterRev = 0;
        p.vintage = 0.72f; // Heavy vintage drift!
        p.oscAFreq = 0.0f; p.oscASaw = false; p.oscAPulse = true; p.oscAPw = 0.36f;
        p.oscBFreq = 0.0f; p.oscBFine = 0.05f; p.oscBTri = true; p.oscBSaw = false;
        p.mixOscA = 0.68f; p.mixOscB = 0.74f; p.mixNoise = 0.0f;
        p.filterCutoff = 0.34f; p.filterRes = 0.18f; p.filterEnvAmt = 0.42f; p.filterKbd = 2;
        p.filterAttack = 0.006f; p.filterDecay = 0.48f; p.filterSustain = 0.18f; p.filterRelease = 0.40f;
        p.ampAttack = 0.006f; p.ampDecay = 0.56f; p.ampSustain = 0.22f; p.ampRelease = 0.42f;
        p.fxChorusOn = true; p.fxChorusMix = 0.36f;
        p.fxReverbOn = true; p.fxReverbSize = 0.55f; p.fxReverbMix = 0.22f;
        list[10] = { "23", "Vintage Drift EP", "Keys", p };
    }

    // 24: Sci-Fi Osc B Drone (Osc B in LO FREQ + KBD OFF modulating PW A & Filter!)
    {
        ProphetParams p;
        p.filterRev = 0;
        p.vintage = 0.55f;
        p.oscAFreq = -12.0f; p.oscASaw = true; p.oscAPulse = true; p.oscAPw = 0.50f;
        p.oscBFreq = -8.0f; p.oscBFine = 0.0f; p.oscBTri = true; p.oscBSaw = false; p.oscBLoFreq = true; p.oscBKbd = false;
        p.mixOscA = 0.90f; p.mixOscB = 0.0f; p.mixNoise = 0.12f;
        p.polyFiltEnv = 0.0f; p.polyOscB = 0.46f; p.polyDestPwA = true; p.polyDestFilter = true;
        p.filterCutoff = 0.36f; p.filterRes = 0.68f; p.filterEnvAmt = 0.22f; p.filterKbd = 1;
        p.filterAttack = 0.55f; p.filterDecay = 0.60f; p.filterSustain = 0.72f; p.filterRelease = 0.70f;
        p.ampAttack = 0.48f; p.ampDecay = 0.50f; p.ampSustain = 0.88f; p.ampRelease = 0.72f;
        p.fxDelayOn = true; p.fxDelayTime = 0.55f; p.fxDelayFeedback = 0.52f; p.fxDelayMix = 0.32f;
        p.fxReverbOn = true; p.fxReverbSize = 0.80f; p.fxReverbMix = 0.38f;
        list[11] = { "24", "Sci-Fi LoFreq Pad", "FX", p };
    }

    // 25: Lush 5-Voice Pad (Creamy wide poly pad with PWM movement)
    {
        ProphetParams p;
        p.filterRev = 0;
        p.vintage = 0.62f;
        p.oscAFreq = 0.0f; p.oscASaw = true; p.oscAPulse = true; p.oscAPw = 0.46f;
        p.oscBFreq = 0.0f; p.oscBFine = 0.18f; p.oscBSaw = false; p.oscBPulse = true; p.oscBPw = 0.58f;
        p.mixOscA = 0.78f; p.mixOscB = 0.78f; p.mixNoise = 0.02f;
        p.lfoFreq = 0.26f; p.lfoTri = true; p.wheelInitial = 0.42f;
        p.wheelDestFreqA = false; p.wheelDestFreqB = false; p.wheelDestPwA = true; p.wheelDestPwB = true;
        p.filterCutoff = 0.40f; p.filterRes = 0.26f; p.filterEnvAmt = 0.34f; p.filterKbd = 1;
        p.filterAttack = 0.52f; p.filterDecay = 0.64f; p.filterSustain = 0.62f; p.filterRelease = 0.68f;
        p.ampAttack = 0.44f; p.ampDecay = 0.50f; p.ampSustain = 0.92f; p.ampRelease = 0.66f;
        p.fxChorusOn = true; p.fxChorusMix = 0.50f;
        p.fxReverbOn = true; p.fxReverbSize = 0.74f; p.fxReverbMix = 0.32f;
        list[12] = { "25", "Lush 5-Voice Pad", "Pad", p };
    }

    // 26: Punchy Synth Bass (Tight Rev 3 CEM3320 poly/mono bass)
    {
        ProphetParams p;
        p.filterRev = 1; // Rev 3 punch
        p.vintage = 0.22f;
        p.oscAFreq = -12.0f; p.oscASaw = true; p.oscAPulse = false;
        p.oscBFreq = -12.0f; p.oscBFine = 0.06f; p.oscBSaw = false; p.oscBPulse = true; p.oscBPw = 0.35f;
        p.mixOscA = 0.90f; p.mixOscB = 0.85f; p.mixNoise = 0.0f;
        p.filterCutoff = 0.20f; p.filterRes = 0.34f; p.filterEnvAmt = 0.64f; p.filterKbd = 1;
        p.filterAttack = 0.004f; p.filterDecay = 0.26f; p.filterSustain = 0.16f; p.filterRelease = 0.18f;
        p.ampAttack = 0.004f; p.ampDecay = 0.28f; p.ampSustain = 0.72f; p.ampRelease = 0.18f;
        list[13] = { "26", "Punchy Synth Bass", "Bass", p };
    }

    // 27: Analog Harpsichord (Bright narrow-pulse Rev 3 baroque keys)
    {
        ProphetParams p;
        p.filterRev = 1;
        p.vintage = 0.36f;
        p.oscAFreq = 0.0f; p.oscASaw = false; p.oscAPulse = true; p.oscAPw = 0.16f;
        p.oscBFreq = 12.0f; p.oscBFine = 0.05f; p.oscBSaw = true; p.oscBPulse = false;
        p.mixOscA = 0.86f; p.mixOscB = 0.44f; p.mixNoise = 0.04f;
        p.filterCutoff = 0.56f; p.filterRes = 0.28f; p.filterEnvAmt = 0.42f; p.filterKbd = 2;
        p.filterAttack = 0.003f; p.filterDecay = 0.34f; p.filterSustain = 0.12f; p.filterRelease = 0.22f;
        p.ampAttack = 0.003f; p.ampDecay = 0.40f; p.ampSustain = 0.10f; p.ampRelease = 0.24f;
        p.fxReverbOn = true; p.fxReverbSize = 0.50f; p.fxReverbMix = 0.22f;
        list[14] = { "27", "Analog Harpsi", "Keys", p };
    }

    // 28: Shimmering Fifths (Classic 7-semitone Prophet power-fifth poly lead/pad)
    {
        ProphetParams p;
        p.filterRev = 0; // Rev 2 warmth
        p.vintage = 0.48f;
        p.oscAFreq = 0.0f; p.oscASaw = true; p.oscAPulse = false;
        p.oscBFreq = 7.0f; p.oscBFine = 0.09f; p.oscBSaw = true; p.oscBPulse = true; p.oscBPw = 0.44f;
        p.mixOscA = 0.84f; p.mixOscB = 0.72f; p.mixNoise = 0.0f;
        p.filterCutoff = 0.42f; p.filterRes = 0.32f; p.filterEnvAmt = 0.48f; p.filterKbd = 1;
        p.filterAttack = 0.12f; p.filterDecay = 0.52f; p.filterSustain = 0.54f; p.filterRelease = 0.48f;
        p.ampAttack = 0.08f; p.ampDecay = 0.42f; p.ampSustain = 0.86f; p.ampRelease = 0.46f;
        p.fxChorusOn = true; p.fxChorusMix = 0.38f;
        p.fxDelayOn = true; p.fxDelayTime = 0.44f; p.fxDelayFeedback = 0.36f; p.fxDelayMix = 0.24f;
        p.fxReverbOn = true; p.fxReverbSize = 0.64f; p.fxReverbMix = 0.26f;
        list[15] = { "28", "Shimmering Fifths", "Lead", p };
    }

    return list;
}

} // namespace prophetx
