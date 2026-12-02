#pragma once

#include "MoogParams.h"

#include <string>
#include <vector>

namespace moogx {

struct FactoryPreset
{
    std::string name;
    std::string category;
    SynthParams params;
};

inline const std::vector<FactoryPreset>& getFactoryPresets()
{
    static const std::vector<FactoryPreset> presets = [] {
        std::vector<FactoryPreset> list;

        // 01. Lucky Man Lead — Iconic Keith Emerson 3-Osc detuned progressive rock lead
        {
            SynthParams p;
            p.glideOn = true;        p.glideTime = 0.24f;
            p.decaySwitchOn = true;
            p.osc1Range = 3;         p.osc1Wave = 2; // 8' Saw
            p.osc2Range = 3;         p.osc2Wave = 2; p.osc2Freq = 0.09f; // 8' Saw +9c
            p.osc3Range = 2;         p.osc3Wave = 3; p.osc3Freq = -0.08f; p.osc3KbdCtrl = true; // 16' Square
            p.mixOsc1Vol = 0.80f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.78f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.65f;    p.mixOsc3On = true;
            p.mixOverloadVol = 0.28f; p.mixOverloadOn = true;
            p.filterCutoff = 1150.0f; p.filterEmphasis = 0.34f; p.filterContour = 0.48f;
            p.filterKbd1 = true;     p.filterKbd2 = true;
            p.fEnvAttack = 0.025f;   p.fEnvDecay = 0.65f; p.fEnvSustain = 0.42f;
            p.aEnvAttack = 0.008f;   p.aEnvDecay = 0.55f; p.aEnvSustain = 0.85f;
            p.modMix = 1.0f;         p.modAltNoise = false; p.lfoRate = 5.4f;
            p.oscModOn = true;       p.modWheel = 0.08f;
            p.delayMix = 0.22f;      p.delayTime = 0.36f; p.delayFeedback = 0.35f;
            p.reverbMix = 0.16f;
            list.push_back({ "01 Lucky Man Lead", "Lead", p });
        }

        // 02. Funky Worm Bass — Classic Ohio Players / West Coast rubbery resonant squelch
        {
            SynthParams p;
            p.glideOn = true;        p.glideTime = 0.18f;
            p.decaySwitchOn = false;
            p.osc1Range = 2;         p.osc1Wave = 2; // 16' Saw
            p.osc2Range = 2;         p.osc2Wave = 3; p.osc2Freq = 0.06f; // 16' Square
            p.osc3Range = 1;         p.osc3Wave = 0; p.osc3Freq = 0.0f;  p.osc3KbdCtrl = true; // 32' Tri sub
            p.mixOsc1Vol = 0.86f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.66f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.48f;    p.mixOsc3On = true;
            p.mixOverloadVol = 0.32f; p.mixOverloadOn = true;
            p.filterCutoff = 320.0f; p.filterEmphasis = 0.62f; p.filterContour = 0.64f;
            p.filterKbd1 = true;     p.filterKbd2 = false;
            p.fEnvAttack = 0.002f;   p.fEnvDecay = 0.24f; p.fEnvSustain = 0.12f;
            p.aEnvAttack = 0.002f;   p.aEnvDecay = 0.28f; p.aEnvSustain = 0.78f;
            list.push_back({ "02 Funky Worm Bass", "Bass", p });
        }

        // 03. Sub Bass 1971 — Deep walnut-rattling Model D sub foundation
        {
            SynthParams p;
            p.glideOn = false;       p.decaySwitchOn = true;
            p.osc1Range = 1;         p.osc1Wave = 0; // 32' Triangle
            p.osc2Range = 2;         p.osc2Wave = 2; p.osc2Freq = 0.05f; // 16' Saw
            p.osc3Range = 1;         p.osc3Wave = 3; p.osc3Freq = -0.04f; p.osc3KbdCtrl = true; // 32' Square
            p.mixOsc1Vol = 0.90f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.58f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.42f;    p.mixOsc3On = true;
            p.mixOverloadVol = 0.38f; p.mixOverloadOn = true;
            p.filterCutoff = 210.0f; p.filterEmphasis = 0.22f; p.filterContour = 0.36f;
            p.filterKbd1 = true;     p.filterKbd2 = false; p.filterBassComp = true;
            p.fEnvAttack = 0.002f;   p.fEnvDecay = 0.32f; p.fEnvSustain = 0.08f;
            p.aEnvAttack = 0.002f;   p.aEnvDecay = 0.30f; p.aEnvSustain = 0.88f;
            list.push_back({ "03 Sub Bass 1971", "Bass", p });
        }

        // 04. Flashlight Rubber Bass — Bernie Worrell P-Funk bouncing ladder bass
        {
            SynthParams p;
            p.glideOn = false;       p.decaySwitchOn = false;
            p.osc1Range = 2;         p.osc1Wave = 2; // 16' Saw
            p.osc2Range = 2;         p.osc2Wave = 1; p.osc2Freq = 0.11f; // 16' Sharktooth
            p.osc3Range = 3;         p.osc3Wave = 4; p.osc3Freq = -0.07f; p.osc3KbdCtrl = true; // 8' Wide Pulse
            p.mixOsc1Vol = 0.84f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.78f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.48f;    p.mixOsc3On = true;
            p.mixOverloadVol = 0.42f; p.mixOverloadOn = true;
            p.filterCutoff = 280.0f; p.filterEmphasis = 0.72f; p.filterContour = 0.70f;
            p.filterKbd1 = true;     p.filterKbd2 = false;
            p.fEnvAttack = 0.0015f;  p.fEnvDecay = 0.19f; p.fEnvSustain = 0.05f;
            p.aEnvAttack = 0.0015f;  p.aEnvDecay = 0.26f; p.aEnvSustain = 0.75f;
            list.push_back({ "04 Flashlight Rubber Bass", "Bass", p });
        }

        // 05. CP3 Overload Growl — Headphone-Out -> Ext-In feedback saturation monster!
        {
            SynthParams p;
            p.glideOn = true;        p.glideTime = 0.14f;
            p.decaySwitchOn = true;
            p.osc1Range = 2;         p.osc1Wave = 2; // 16' Saw
            p.osc2Range = 2;         p.osc2Wave = 3; p.osc2Freq = 0.13f; // 16' Square
            p.osc3Range = 1;         p.osc3Wave = 2; p.osc3Freq = -0.10f; p.osc3KbdCtrl = true; // 32' Saw
            p.mixOsc1Vol = 0.94f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.90f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.76f;    p.mixOsc3On = true;
            p.mixOverloadVol = 0.88f; p.mixOverloadOn = true;
            p.filterCutoff = 680.0f; p.filterEmphasis = 0.56f; p.filterContour = 0.55f;
            p.filterKbd1 = true;     p.filterKbd2 = false;
            p.fEnvAttack = 0.002f;   p.fEnvDecay = 0.42f; p.fEnvSustain = 0.35f;
            p.aEnvAttack = 0.002f;   p.aEnvDecay = 0.38f; p.aEnvSustain = 0.90f;
            list.push_back({ "05 CP3 Overload Growl", "Bass", p });
        }

        // 06. Bernie's Clav-Moog — Percussive narrow pulse + sharktooth funk clav
        {
            SynthParams p;
            p.glideOn = false;       p.decaySwitchOn = true;
            p.osc1Range = 3;         p.osc1Wave = 5; // 8' Narrow Pulse
            p.osc2Range = 3;         p.osc2Wave = 1; p.osc2Freq = 0.04f; // 8' Sharktooth
            p.osc3Range = 4;         p.osc3Wave = 5; p.osc3Freq = -0.05f; p.osc3KbdCtrl = true; // 4' Narrow Pulse
            p.mixOsc1Vol = 0.82f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.70f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.46f;    p.mixOsc3On = true;
            p.filterCutoff = 480.0f; p.filterEmphasis = 0.44f; p.filterContour = 0.68f;
            p.filterKbd1 = true;     p.filterKbd2 = true;
            p.fEnvAttack = 0.001f;   p.fEnvDecay = 0.22f; p.fEnvSustain = 0.04f;
            p.aEnvAttack = 0.001f;   p.aEnvDecay = 0.32f; p.aEnvSustain = 0.08f;
            p.reverbMix = 0.14f;
            list.push_back({ "06 Bernie's Clav-Moog", "Keys", p });
        }

        // 07. Warm Brass Lead — Bold, swelling classic analog Minimoog brass
        {
            SynthParams p;
            p.glideOn = false;       p.decaySwitchOn = true;
            p.osc1Range = 3;         p.osc1Wave = 2; // 8' Saw
            p.osc2Range = 3;         p.osc2Wave = 2; p.osc2Freq = 0.12f;
            p.osc3Range = 3;         p.osc3Wave = 4; p.osc3Freq = -0.11f; p.osc3KbdCtrl = true;
            p.mixOsc1Vol = 0.78f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.76f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.62f;    p.mixOsc3On = true;
            p.mixOverloadVol = 0.22f; p.mixOverloadOn = true;
            p.filterCutoff = 520.0f; p.filterEmphasis = 0.26f; p.filterContour = 0.56f;
            p.filterKbd1 = true;     p.filterKbd2 = true;
            p.fEnvAttack = 0.095f;   p.fEnvDecay = 0.85f; p.fEnvSustain = 0.48f;
            p.aEnvAttack = 0.032f;   p.aEnvDecay = 0.55f; p.aEnvSustain = 0.86f;
            p.reverbMix = 0.24f;
            list.push_back({ "07 Warm Brass Lead", "Brass", p });
        }

        // 08. Self-Osc Flute — Pure Ladder Filter Self-Oscillation tracked 1:1 on keyboard!
        {
            SynthParams p;
            p.glideOn = true;        p.glideTime = 0.10f;
            p.decaySwitchOn = true;
            p.mixOsc1Vol = 0.0f;     p.mixOsc1On = false;
            p.mixOsc2Vol = 0.0f;     p.mixOsc2On = false;
            p.mixOsc3Vol = 0.0f;     p.mixOsc3On = false;
            p.mixNoiseVol = 0.10f;   p.mixNoiseOn = true; p.noisePink = true; // Subtle breath air
            p.filterCutoff = 440.0f; // Exact A4 = 440 Hz with 1:1 KBD tracking!
            p.filterEmphasis = 0.965f; // Pure clean ladder self-oscillation!
            p.filterContour = 0.0f;
            p.filterKbd1 = true;     p.filterKbd2 = true; // 1/3 + 2/3 = 1:1 tracking
            p.fEnvAttack = 0.01f;    p.fEnvDecay = 0.30f; p.fEnvSustain = 0.0f;
            p.aEnvAttack = 0.065f;   p.aEnvDecay = 0.45f; p.aEnvSustain = 0.82f;
            p.modMix = 1.0f;         p.modAltNoise = false; p.lfoRate = 5.1f;
            p.filterModOn = true;    p.modWheel = 0.025f; // Delicate flute vibrato
            p.reverbMix = 0.32f;     p.delayMix = 0.14f;
            list.push_back({ "08 Self-Osc Flute", "Lead", p });
        }

        // 09. Filter FM Bell — Audio-rate Osc 3 modulating high-emphasis Ladder Filter!
        {
            SynthParams p;
            p.glideOn = false;       p.decaySwitchOn = true;
            p.osc1Range = 3;         p.osc1Wave = 0; // 8' Triangle carrier
            p.osc2Range = 4;         p.osc2Wave = 0; p.osc2Freq = 0.02f; // 4' Triangle
            p.osc3Range = 4;         p.osc3Wave = 0; p.osc3Freq = 4.02f; p.osc3KbdCtrl = true; // Audio-rate FM mod
            p.mixOsc1Vol = 0.72f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.36f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.0f;     p.mixOsc3On = false; // Osc 3 dedicated to Filter FM!
            p.modMix = 0.0f;         p.filterModOn = true; p.oscModOn = false;
            p.modWheel = 0.62f;      // Rich metallic FM sidebands
            p.filterCutoff = 880.0f; p.filterEmphasis = 0.80f; p.filterContour = 0.38f;
            p.filterKbd1 = true;     p.filterKbd2 = true;
            p.fEnvAttack = 0.001f;   p.fEnvDecay = 1.35f; p.fEnvSustain = 0.10f;
            p.aEnvAttack = 0.001f;   p.aEnvDecay = 1.65f; p.aEnvSustain = 0.05f;
            p.delayMix = 0.26f;      p.delayTime = 0.42f; p.delayFeedback = 0.42f;
            p.reverbMix = 0.32f;
            list.push_back({ "09 Filter FM Bell", "FM/Bell", p });
        }

        // 10. Sci-Fi Osc3 Siren — Free-running LO Osc 3 sweeping Pitch & Filter
        {
            SynthParams p;
            p.glideOn = true;        p.glideTime = 0.38f;
            p.decaySwitchOn = true;
            p.osc1Range = 3;         p.osc1Wave = 2;
            p.osc2Range = 4;         p.osc2Wave = 3; p.osc2Freq = 7.0f; // Perfect fifth
            p.osc3Range = 0;         p.osc3Wave = 0; p.osc3Freq = 1.8f; p.osc3KbdCtrl = false; // LO free-running LFO!
            p.mixOsc1Vol = 0.75f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.52f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.0f;     p.mixOsc3On = false;
            p.modMix = 0.0f;         p.oscModOn = true; p.filterModOn = true;
            p.modWheel = 0.58f;
            p.filterCutoff = 920.0f; p.filterEmphasis = 0.76f; p.filterContour = 0.25f;
            p.filterKbd1 = true;     p.filterKbd2 = false;
            p.fEnvAttack = 0.08f;    p.fEnvDecay = 1.2f; p.fEnvSustain = 0.5f;
            p.aEnvAttack = 0.04f;    p.aEnvDecay = 0.9f; p.aEnvSustain = 0.85f;
            p.delayMix = 0.34f;      p.delayTime = 0.32f; p.delayFeedback = 0.52f;
            p.reverbMix = 0.26f;
            list.push_back({ "10 Sci-Fi Osc3 Siren", "FX", p });
        }

        // 11. Parliament Funk Lead — Expressive singing pulse-lead with smooth glide
        {
            SynthParams p;
            p.glideOn = true;        p.glideTime = 0.20f;
            p.decaySwitchOn = true;
            p.osc1Range = 3;         p.osc1Wave = 4; // 8' Wide Pulse
            p.osc2Range = 4;         p.osc2Wave = 5; p.osc2Freq = 0.08f; // 4' Narrow Pulse
            p.osc3Range = 3;         p.osc3Wave = 2; p.osc3Freq = -0.07f; p.osc3KbdCtrl = true;
            p.mixOsc1Vol = 0.82f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.55f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.52f;    p.mixOsc3On = true;
            p.mixOverloadVol = 0.36f; p.mixOverloadOn = true;
            p.filterCutoff = 620.0f; p.filterEmphasis = 0.58f; p.filterContour = 0.58f;
            p.filterKbd1 = true;     p.filterKbd2 = true;
            p.fEnvAttack = 0.008f;   p.fEnvDecay = 0.36f; p.fEnvSustain = 0.28f;
            p.aEnvAttack = 0.004f;   p.aEnvDecay = 0.35f; p.aEnvSustain = 0.86f;
            p.modMix = 1.0f;         p.modAltNoise = false; p.lfoRate = 5.8f;
            p.oscModOn = true;       p.modWheel = 0.06f;
            p.delayMix = 0.16f;      p.reverbMix = 0.14f;
            list.push_back({ "11 Parliament Funk Lead", "Lead", p });
        }

        // 12. Dark Berlin Sequence — Punchy hypnotic 16th-note analog ladder pluck
        {
            SynthParams p;
            p.glideOn = false;       p.decaySwitchOn = true;
            p.osc1Range = 2;         p.osc1Wave = 2; // 16' Saw
            p.osc2Range = 3;         p.osc2Wave = 3; p.osc2Freq = 0.06f; // 8' Square
            p.osc3Range = 2;         p.osc3Wave = 2; p.osc3Freq = -0.06f; p.osc3KbdCtrl = true;
            p.mixOsc1Vol = 0.82f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.62f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.54f;    p.mixOsc3On = true;
            p.mixOverloadVol = 0.30f; p.mixOverloadOn = true;
            p.filterCutoff = 260.0f; p.filterEmphasis = 0.54f; p.filterContour = 0.66f;
            p.filterKbd1 = true;     p.filterKbd2 = false;
            p.fEnvAttack = 0.001f;   p.fEnvDecay = 0.18f; p.fEnvSustain = 0.02f;
            p.aEnvAttack = 0.001f;   p.aEnvDecay = 0.24f; p.aEnvSustain = 0.06f;
            p.delayMix = 0.38f;      p.delayTime = 0.375f; p.delayFeedback = 0.48f;
            p.reverbMix = 0.20f;
            list.push_back({ "12 Dark Berlin Sequence", "Seq", p });
        }

        // 13. Soft Triangle Flute — Pure, sweet wooden analog triangle woodwind
        {
            SynthParams p;
            p.glideOn = true;        p.glideTime = 0.12f;
            p.decaySwitchOn = true;
            p.osc1Range = 3;         p.osc1Wave = 0; // 8' Triangle
            p.osc2Range = 4;         p.osc2Wave = 0; p.osc2Freq = 0.04f; // 4' Triangle
            p.osc3Range = 3;         p.osc3Wave = 0; p.osc3Freq = -0.04f; p.osc3KbdCtrl = true;
            p.mixOsc1Vol = 0.82f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.28f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.36f;    p.mixOsc3On = true;
            p.mixNoiseVol = 0.14f;   p.mixNoiseOn = true; p.noisePink = true;
            p.filterCutoff = 1650.0f; p.filterEmphasis = 0.16f; p.filterContour = 0.20f;
            p.filterKbd1 = true;     p.filterKbd2 = true;
            p.fEnvAttack = 0.065f;   p.fEnvDecay = 0.50f; p.fEnvSustain = 0.55f;
            p.aEnvAttack = 0.055f;   p.aEnvDecay = 0.42f; p.aEnvSustain = 0.82f;
            p.modMix = 1.0f;         p.modAltNoise = false; p.lfoRate = 5.0f;
            p.oscModOn = true;       p.modWheel = 0.05f;
            p.reverbMix = 0.30f;
            list.push_back({ "13 Soft Triangle Flute", "Lead", p });
        }

        // 14. Screaming Sync-ish Lead — Biting sharktooth + narrow pulse + overload + high emphasis
        {
            SynthParams p;
            p.glideOn = true;        p.glideTime = 0.16f;
            p.decaySwitchOn = true;
            p.osc1Range = 3;         p.osc1Wave = 1; // 8' Sharktooth
            p.osc2Range = 4;         p.osc2Wave = 5; p.osc2Freq = 0.15f; // 4' Narrow Pulse
            p.osc3Range = 3;         p.osc3Wave = 2; p.osc3Freq = -0.12f; p.osc3KbdCtrl = true;
            p.mixOsc1Vol = 0.88f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.84f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.70f;    p.mixOsc3On = true;
            p.mixOverloadVol = 0.72f; p.mixOverloadOn = true;
            p.filterCutoff = 980.0f; p.filterEmphasis = 0.70f; p.filterContour = 0.62f;
            p.filterKbd1 = true;     p.filterKbd2 = true;
            p.fEnvAttack = 0.004f;   p.fEnvDecay = 0.48f; p.fEnvSustain = 0.36f;
            p.aEnvAttack = 0.003f;   p.aEnvDecay = 0.40f; p.aEnvSustain = 0.90f;
            p.delayMix = 0.24f;      p.delayTime = 0.33f; p.delayFeedback = 0.38f;
            p.reverbMix = 0.18f;
            list.push_back({ "14 Screaming Sync-ish Lead", "Lead", p });
        }

        // 15. Pink Noise Percussion — Analog resonant drum / snare / zap hit
        {
            SynthParams p;
            p.glideOn = false;       p.decaySwitchOn = true;
            p.osc1Range = 2;         p.osc1Wave = 0; // 16' Triangle body thump
            p.mixOsc1Vol = 0.68f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.0f;     p.mixOsc2On = false;
            p.mixOsc3Vol = 0.0f;     p.mixOsc3On = false;
            p.mixNoiseVol = 0.88f;   p.mixNoiseOn = true; p.noisePink = true;
            p.mixOverloadVol = 0.35f; p.mixOverloadOn = true;
            p.filterCutoff = 240.0f; p.filterEmphasis = 0.68f; p.filterContour = 0.84f;
            p.filterKbd1 = true;     p.filterKbd2 = false;
            p.fEnvAttack = 0.001f;   p.fEnvDecay = 0.14f; p.fEnvSustain = 0.0f;
            p.aEnvAttack = 0.001f;   p.aEnvDecay = 0.22f; p.aEnvSustain = 0.0f;
            p.reverbMix = 0.22f;
            list.push_back({ "15 Pink Noise Percussion", "Perc", p });
        }

        // 16. Velvet Poly Pad — 4-Voice Polyphonic lush detuned Model D string/pad!
        {
            SynthParams p;
            p.voiceMode = 1;         // Poly 4!
            p.glideOn = false;       p.decaySwitchOn = true;
            p.analogDrift = 0.25f;
            p.osc1Range = 3;         p.osc1Wave = 2; // 8' Saw
            p.osc2Range = 3;         p.osc2Wave = 2; p.osc2Freq = 0.12f;
            p.osc3Range = 2;         p.osc3Wave = 4; p.osc3Freq = -0.10f; p.osc3KbdCtrl = true;
            p.mixOsc1Vol = 0.68f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.66f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.44f;    p.mixOsc3On = true;
            p.filterCutoff = 680.0f; p.filterEmphasis = 0.28f; p.filterContour = 0.38f;
            p.filterKbd1 = true;     p.filterKbd2 = false;
            p.fEnvAttack = 0.48f;    p.fEnvDecay = 1.60f; p.fEnvSustain = 0.45f;
            p.aEnvAttack = 0.38f;    p.aEnvDecay = 1.45f; p.aEnvSustain = 0.82f;
            p.delayMix = 0.22f;      p.delayTime = 0.44f; p.delayFeedback = 0.36f;
            p.reverbMix = 0.40f;
            list.push_back({ "16 Velvet Poly Pad", "Pad", p });
        }

        // 17. Acid Ladder Squelch — High-emphasis classic resonant sawtooth bassline
        {
            SynthParams p;
            p.glideOn = true;        p.glideTime = 0.15f;
            p.decaySwitchOn = false;
            p.osc1Range = 2;         p.osc1Wave = 2; // 16' Saw
            p.osc2Range = 2;         p.osc2Wave = 2; p.osc2Freq = 0.03f;
            p.mixOsc1Vol = 0.88f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.32f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.0f;     p.mixOsc3On = false;
            p.mixOverloadVol = 0.56f; p.mixOverloadOn = true;
            p.filterCutoff = 230.0f; p.filterEmphasis = 0.82f; p.filterContour = 0.76f;
            p.filterKbd1 = true;     p.filterKbd2 = false;
            p.fEnvAttack = 0.001f;   p.fEnvDecay = 0.21f; p.fEnvSustain = 0.04f;
            p.aEnvAttack = 0.001f;   p.aEnvDecay = 0.25f; p.aEnvSustain = 0.72f;
            p.delayMix = 0.16f;      p.delayTime = 0.28f; p.delayFeedback = 0.34f;
            list.push_back({ "17 Acid Ladder Squelch", "Bass", p });
        }

        // 18. Kraftwerk Electro Bass — Tight dual-saw + octave pulse robot funk bass
        {
            SynthParams p;
            p.glideOn = false;       p.decaySwitchOn = true;
            p.analogDrift = 0.06f;
            p.osc1Range = 2;         p.osc1Wave = 2; // 16' Saw
            p.osc2Range = 3;         p.osc2Wave = 3; p.osc2Freq = 0.05f; // 8' Square
            p.osc3Range = 1;         p.osc3Wave = 0; p.osc3Freq = 0.0f; p.osc3KbdCtrl = true; // 32' Tri
            p.mixOsc1Vol = 0.84f;    p.mixOsc1On = true;
            p.mixOsc2Vol = 0.64f;    p.mixOsc2On = true;
            p.mixOsc3Vol = 0.48f;    p.mixOsc3On = true;
            p.filterCutoff = 340.0f; p.filterEmphasis = 0.38f; p.filterContour = 0.62f;
            p.filterKbd1 = true;     p.filterKbd2 = false;
            p.fEnvAttack = 0.001f;   p.fEnvDecay = 0.22f; p.fEnvSustain = 0.08f;
            p.aEnvAttack = 0.001f;   p.aEnvDecay = 0.24f; p.aEnvSustain = 0.45f;
            list.push_back({ "18 Kraftwerk Electro Bass", "Bass", p });
        }

        return list;
    }();
    return presets;
}

} // namespace moogx
