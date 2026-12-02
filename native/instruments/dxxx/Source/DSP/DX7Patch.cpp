#include "DX7Patch.h"
#include <algorithm>
#include <cctype>

namespace dxxx {

namespace {

static DXXXPatch makeDX7EPiano1() {
    // Exact Yamaha DX7 ROM1A #11 "E.PIANO 1" parameters!
    DXXXPatch p;
    p.name = "E.PIANO 1";
    p.category = "DX7 ROM1A";
    p.dacMode = DacMode::DX7_MkI_12Bit;
    p.algorithm = 4; // Algorithm 5: [6(fb)->5] + [4->3] + [2->1]
    p.feedback = 6;
    p.oscKeySync = false;
    p.lfoSpeed = 34;
    p.lfoDelay = 33;
    p.lfoPmd = 0;
    p.lfoAmd = 0;
    p.lfoSync = false;
    p.lfoWave = 4; // Sine
    p.lfoPitchSens = 3;
    p.transpose = 24;
    p.stereoSpread = 0.30f;

    // Verified Yamaha ROM1A #11 E.PIANO 1:
    //   OP1+OP2: 14:1 crystalline tine bell stack (velSens=7 on OP2!)
    //   OP3+OP4: 1:1 warm singing body (velSens=6 on OP4!)
    //   OP5+OP6: 1:1 detuned (-7/+7) feedback=6 warm chorused body + bark!
    p.ops[0] = { {96, 25, 25, 67}, {99, 75, 0, 0},  0, 0,  0, 0, 0, 3, 0, 2, 99, false,  1, 0,  3, true };
    p.ops[1] = { {95, 50, 35, 78}, {99, 75, 0, 0},  0, 0,  0, 0, 0, 3, 0, 7, 58, false, 14, 0,  0, true };
    p.ops[2] = { {95, 20, 20, 50}, {99, 95, 0, 0},  0, 0,  0, 0, 0, 3, 0, 2, 99, false,  1, 0,  0, true };
    p.ops[3] = { {95, 29, 20, 50}, {99, 95, 0, 0},  0, 0,  0, 0, 0, 3, 0, 6, 89, false,  1, 0,  0, true };
    p.ops[4] = { {95, 20, 20, 50}, {99, 95, 0, 0},  0, 0,  0, 0, 0, 3, 0, 0, 99, false,  1, 0, -7, true };
    p.ops[5] = { {95, 29, 20, 50}, {99, 95, 0, 0}, 31, 0, 19, 0, 0, 3, 0, 6, 79, false,  1, 0,  7, true };

    p.fx.vibRate = 4.4f;
    p.fx.vibDepth = 0.0f;
    p.fx.vibStereo = 1.0f;
    p.fx.preampDrive = 0.00f;
    p.fx.preampBass = 0.08f;
    p.fx.preampTreble = 0.06f;
    p.fx.cabSimEnabled = false;
    p.fx.chorusRate = 0.52f;
    p.fx.chorusDepth = 0.44f;
    p.fx.chorusMix = 0.30f;
    p.fx.reverbSize = 0.58f;
    p.fx.reverbDamp = 0.44f;
    p.fx.reverbMix = 0.24f;
    p.fx.masterVolume = 0.90f;
    return p;
}

} // namespace

std::vector<DXXXPatch> PatchLibrary::createFactoryBank() {
    std::vector<DXXXPatch> bank;

    // 1. E.PIANO 1 (Exact Yamaha ROM1A #11)
    bank.push_back(makeDX7EPiano1());

    // 2. FULLTINES 85 (Lush TX816 / DX7 MkII LA Studio Tines)
    {
        DXXXPatch p = makeDX7EPiano1();
        p.name = "FULLTINES 85";
        p.category = "DX7 E.Pianos";
        p.dacMode = DacMode::DX7_MkII_16Bit;
        p.ops[1].outputLevel = 65; // Brighter shimmering 14x tine bell
        p.ops[1].egRate[1] = 44;
        p.ops[3].outputLevel = 86;
        p.ops[4].detune = -5;
        p.ops[5].detune = 5;
        p.ops[5].outputLevel = 76;
        p.fx.chorusRate = 0.46f;
        p.fx.chorusDepth = 0.58f;
        p.fx.chorusMix = 0.44f;
        p.fx.reverbSize = 0.68f;
        p.fx.reverbMix = 0.28f;
        bank.push_back(p);
    }

    // 3. WARM FM TINE (Pure 6-Op FM Suitcase-Voiced E.Piano with velocity bark & stereo autopan!)
    {
        DXXXPatch p = makeDX7EPiano1();
        p.name = "WARM FM TINE";
        p.category = "DX7 E.Pianos";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 4; // Alg 5
        p.feedback = 7;
        // Pair 1-2: Inharmonic cantilever tine ratio 6.50 (Coarse 6, Fine 50) for organic bell!
        p.ops[0] = { {96, 26, 22, 66}, {99, 78, 0, 0},  0, 0,  0, 0, 0, 3, 0, 2, 96, false, 1,  0,  2, true };
        p.ops[1] = { {97, 56, 42, 76}, {99, 68, 0, 0},  0, 0, 12, 0, 0, 4, 0, 7, 62, false, 6, 50,  0, true };
        // Pair 3-4: Warm woody body (1:1, strong velocity bark on OP4!)
        p.ops[2] = { {95, 22, 18, 56}, {99, 92, 0, 0},  0, 0,  0, 0, 0, 3, 0, 1, 99, false, 1,  0,  0, true };
        p.ops[3] = { {96, 38, 28, 58}, {99, 86, 0, 0},  0, 0,  8, 0, 0, 3, 0, 7, 92, false, 1,  0,  0, true };
        // Pair 5-6: Feedback 7 growl & subtle detuned warmth (2:1 modulator for hollow 2nd/3rd bark!)
        p.ops[4] = { {95, 24, 20, 56}, {99, 90, 0, 0},  0, 0,  0, 0, 0, 3, 0, 1, 94, false, 1,  0, -3, true };
        p.ops[5] = { {97, 46, 36, 62}, {99, 74, 0, 0}, 31, 0, 24, 0, 0, 3, 0, 7, 83, false, 2,  0,  3, true };

        p.fx.vibRate = 4.6f;
        p.fx.vibDepth = 0.42f;
        p.fx.vibStereo = 1.0f;
        p.fx.preampDrive = 0.06f;
        p.fx.preampBass = 0.16f;
        p.fx.preampTreble = 0.06f;
        p.fx.cabSimEnabled = true;
        p.fx.chorusMix = 0.08f;
        p.fx.reverbSize = 0.54f;
        p.fx.reverbMix = 0.20f;
        bank.push_back(p);
    }

    // 4. E.PIANO 2 (Crisp 1984 Pop Funk FM E.Piano)
    {
        DXXXPatch p = makeDX7EPiano1();
        p.name = "E.PIANO 2";
        p.category = "DX7 E.Pianos";
        p.ops[1].coarse = 7;
        p.ops[1].outputLevel = 68;
        p.ops[3].coarse = 2;
        p.ops[3].outputLevel = 84;
        p.ops[5].outputLevel = 82;
        p.fx.chorusMix = 0.26f;
        p.fx.preampTreble = 0.20f;
        bank.push_back(p);
    }

    // 5. DX7 BRASS 1 (ROM1A #1 - Legendary 80s FM Polysynth Brass)
    {
        DXXXPatch p;
        p.name = "BRASS 1";
        p.category = "DX7 ROM1A";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 21; // Alg 22: 6(fb)->5,4,3 + 2->1
        p.feedback = 7;
        p.oscKeySync = true;
        p.lfoSpeed = 37; p.lfoDelay = 0; p.lfoPmd = 5; p.lfoWave = 0; p.lfoPitchSens = 3;
        p.ops[0] = { {72, 76, 99, 71}, {99, 88, 96, 0}, 39, 0,  0, 0, 0, 0, 0, 0, 98, false, 1, 0,  1, true };
        p.ops[1] = { {62, 51, 29, 71}, {82, 95, 96, 0}, 39, 0,  7, 0, 0, 0, 0, 2, 86, false, 1, 0,  0, true };
        p.ops[2] = { {77, 76, 82, 71}, {99, 98, 98, 0}, 39, 0,  0, 0, 0, 0, 0, 2, 99, false, 1, 0, -2, true };
        p.ops[3] = { {77, 36, 41, 71}, {99, 98, 98, 0}, 39, 0,  0, 0, 0, 0, 0, 2, 99, false, 1, 0,  2, true };
        p.ops[4] = { {77, 36, 41, 71}, {99, 98, 98, 0}, 39, 0,  0, 0, 0, 0, 0, 2, 98, false, 1, 0,  0, true };
        p.ops[5] = { {49, 99, 28, 68}, {98, 98, 91, 0}, 39, 0, 54, 0, 0, 2, 0, 2, 84, false, 1, 0,  0, true };
        p.fx.chorusMix = 0.26f;
        p.fx.reverbMix = 0.24f;
        bank.push_back(p);
    }

    // 6. DX7 BASS 1 (ROM1A #15 - Iconic Punchy 80s FM Slap/Synth Bass!)
    {
        DXXXPatch p;
        p.name = "BASS 1";
        p.category = "Basses & Leads";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 15; // Alg 16: [6(fb)->5 + 4->3 + 2] -> 1
        p.feedback = 7;
        p.oscKeySync = true;
        p.transpose = 12; // -1 octave
        p.ops[0] = { {96, 54, 24, 68}, {99, 88, 68, 0}, 39, 0,  0, 0, 0, 2, 0, 2, 99, false, 1, 0, 0, true };
        p.ops[1] = { {99, 64, 44, 68}, {99, 72, 35, 0}, 39, 0, 15, 0, 0, 3, 0, 4, 86, false, 1, 0, 0, true };
        p.ops[2] = { {99, 68, 45, 70}, {99, 65, 20, 0}, 39, 0, 20, 0, 0, 3, 0, 5, 84, false, 2, 0, 0, true };
        p.ops[3] = { {99, 76, 55, 72}, {99, 50,  0, 0}, 39, 0, 10, 0, 0, 3, 0, 6, 78, false, 1, 0, 0, true };
        p.ops[4] = { {99, 72, 40, 70}, {99, 45,  0, 0}, 39, 0, 10, 0, 0, 2, 0, 5, 80, false, 3, 0, 0, true };
        p.ops[5] = { {99, 80, 50, 75}, {99, 60,  0, 0}, 39, 0, 10, 0, 0, 2, 0, 5, 79, false, 1, 0, 0, true };
        p.fx.preampDrive = 0.20f;
        p.fx.preampBass = 0.28f;
        p.fx.chorusMix = 0.0f;
        p.fx.reverbMix = 0.06f;
        bank.push_back(p);
    }

    // 7. SOLID HOUSE BASS (TX81Z / DX7 Lately-style FM Bass)
    {
        DXXXPatch p;
        p.name = "SOLID FM BASS";
        p.category = "Basses & Leads";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 2; // Alg 3: [6(fb)->5->4] + [3->2->1]
        p.feedback = 6;
        p.oscKeySync = true;
        p.transpose = 12;
        p.ops[0] = { {99, 48, 30, 72}, {99, 85, 55, 0}, 39, 0,  0, 0, 0, 2, 0, 2, 99, false, 1, 0, 0, true };
        p.ops[1] = { {99, 60, 42, 72}, {99, 68, 30, 0}, 39, 0, 12, 0, 0, 2, 0, 4, 85, false, 2, 0, 0, true };
        p.ops[2] = { {99, 72, 55, 75}, {99, 52,  0, 0}, 39, 0, 15, 0, 0, 3, 0, 5, 76, false, 1, 0, 0, true };
        p.ops[3] = { {99, 52, 32, 72}, {99, 80, 45, 0}, 39, 0,  0, 0, 0, 2, 0, 2, 90, false, 1, 0, 2, true };
        p.ops[4] = { {99, 66, 48, 72}, {99, 58, 22, 0}, 39, 0, 10, 0, 0, 2, 0, 5, 82, false, 1, 0, 0, true };
        p.ops[5] = { {99, 74, 52, 75}, {99, 58, 15, 0}, 39, 0, 10, 0, 0, 3, 0, 5, 78, false, 4, 0, 0, true };
        p.fx.preampDrive = 0.18f;
        p.fx.preampBass = 0.30f;
        p.fx.chorusMix = 0.0f;
        p.fx.reverbMix = 0.05f;
        bank.push_back(p);
    }

    // 8. TUB BELLS (ROM1A #26 - Iconic Inharmonic FM Tubular Chimes)
    {
        DXXXPatch p;
        p.name = "TUB BELLS";
        p.category = "Pads & Bells";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 4; // Alg 5
        p.feedback = 5;
        p.oscKeySync = true;
        p.ops[0] = { {99, 26, 18, 32}, {99, 80, 0, 0}, 39, 0,  0, 0, 0, 2, 0, 2, 99, false, 1,  0,  0, true };
        p.ops[1] = { {99, 34, 26, 36}, {99, 72, 0, 0}, 39, 0, 12, 0, 0, 3, 0, 4, 82, false, 3, 50,  0, true };
        p.ops[2] = { {99, 24, 18, 28}, {99, 76, 0, 0}, 39, 0,  0, 0, 0, 2, 0, 2, 92, false, 1,  0,  3, true };
        p.ops[3] = { {99, 44, 34, 42}, {99, 65, 0, 0}, 39, 0, 15, 0, 0, 3, 0, 5, 76, false, 7,  0, -2, true };
        p.ops[4] = { {99, 48, 36, 48}, {99, 70, 0, 0}, 39, 0,  0, 0, 0, 3, 0, 3, 84, false, 2,  0,  0, true };
        p.ops[5] = { {99, 68, 52, 60}, {99, 55, 0, 0}, 39, 0, 10, 0, 0, 3, 0, 6, 78, false, 5, 42,  0, true };
        p.fx.chorusMix = 0.24f;
        p.fx.reverbSize = 0.78f;
        p.fx.reverbMix = 0.36f;
        bank.push_back(p);
    }

    // 9. MARIMBA (ROM1A #22 - Woody Percussive FM Mallet)
    {
        DXXXPatch p;
        p.name = "MARIMBA";
        p.category = "DX7 ROM1A";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 4; // Alg 5
        p.feedback = 3;
        p.oscKeySync = true;
        p.ops[0] = { {99, 52, 40, 58}, {99, 78, 0, 0}, 39, 0,  0, 0, 0, 4, 0, 3, 99, false,  1,  0, 0, true };
        p.ops[1] = { {99, 78, 65, 75}, {99, 42, 0, 0}, 39, 0, 15, 0, 0, 4, 0, 5, 76, false,  4,  0, 0, true };
        p.ops[2] = { {99, 72, 60, 72}, {99, 50, 0, 0}, 39, 0,  0, 0, 0, 4, 0, 4, 86, false,  4,  0, 2, true };
        p.ops[3] = { {99, 85, 74, 82}, {99, 32, 0, 0}, 39, 0, 10, 0, 0, 4, 0, 6, 72, false, 10,  0, 0, true };
        p.ops[4] = { {99, 88, 78, 85}, {99, 25, 0, 0}, 39, 0,  0, 0, 0, 3, 0, 5, 72, false,  1,  0, 0, true };
        p.ops[5] = { {99, 92, 85, 88}, {99, 20, 0, 0}, 39, 0,  0, 0, 0, 3, 0, 6, 76, false,  3, 98, 0, true };
        p.fx.chorusMix = 0.10f;
        p.fx.reverbSize = 0.48f;
        p.fx.reverbMix = 0.22f;
        bank.push_back(p);
    }

    // 10. CLAV 1 (Snappy Funky FM Clavinet)
    {
        DXXXPatch p;
        p.name = "CLAV 1";
        p.category = "DX7 ROM1A";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 3; // Alg 4
        p.feedback = 7;
        p.oscKeySync = true;
        p.ops[0] = { {99, 44, 34, 78}, {99, 80, 0, 0}, 39, 0,  0, 0, 0, 3, 0, 2, 99, false, 1, 0, 0, true };
        p.ops[1] = { {99, 54, 42, 78}, {99, 75, 0, 0}, 39, 0, 12, 0, 0, 3, 0, 5, 86, false, 2, 0, 0, true };
        p.ops[2] = { {99, 64, 48, 78}, {99, 65, 0, 0}, 39, 0, 18, 0, 0, 3, 0, 6, 80, false, 3, 0, 0, true };
        p.ops[3] = { {99, 48, 38, 80}, {99, 82, 0, 0}, 39, 0,  0, 0, 0, 3, 0, 3, 92, false, 1, 0, 1, true };
        p.ops[4] = { {99, 58, 46, 80}, {99, 72, 0, 0}, 39, 0, 10, 0, 0, 3, 0, 5, 82, false, 4, 0, 0, true };
        p.ops[5] = { {99, 70, 56, 82}, {99, 60, 0, 0}, 39, 0, 10, 0, 0, 3, 0, 6, 78, false, 1, 0, 0, true };
        p.fx.cabSimEnabled = true;
        p.fx.preampDrive = 0.28f;
        p.fx.preampTreble = 0.25f;
        p.fx.chorusMix = 0.0f;
        p.fx.reverbMix = 0.14f;
        bank.push_back(p);
    }

    // 11. E.ORGAN 1 (Alg 32 Additive Tonewheel Drawbars!)
    {
        DXXXPatch p;
        p.name = "E.ORGAN 1";
        p.category = "DX7 ROM1A";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 31; // Alg 32: All 6 carriers = additive drawbars!
        p.feedback = 4;
        p.oscKeySync = false;
        p.lfoSpeed = 46; p.lfoPmd = 8; p.lfoAmd = 15; p.lfoWave = 4; p.lfoPitchSens = 2;
        p.ops[0] = { {95, 99, 99, 82}, {99, 99, 99, 0}, 39, 0, 0, 0, 0, 0, 1, 0, 96, false, 0,  0,  0, true };
        p.ops[1] = { {95, 99, 99, 82}, {99, 99, 99, 0}, 39, 0, 0, 0, 0, 0, 1, 0, 99, false, 1,  0,  1, true };
        p.ops[2] = { {95, 99, 99, 82}, {99, 99, 99, 0}, 39, 0, 0, 0, 0, 0, 1, 0, 88, false, 1, 50,  0, true };
        p.ops[3] = { {95, 99, 99, 82}, {99, 99, 99, 0}, 39, 0, 0, 0, 0, 0, 1, 0, 90, false, 2,  0, -1, true };
        p.ops[4] = { {99, 78, 70, 85}, {99, 25, 25, 0}, 39, 0, 0, 0, 0, 1, 0, 0, 86, false, 3,  0,  0, true };
        p.ops[5] = { {99, 92, 85, 85}, {99, 55, 55, 0}, 39, 0, 0, 0, 0, 0, 1, 0, 84, false, 4,  0,  0, true };
        p.fx.cabSimEnabled = true;
        p.fx.preampDrive = 0.36f;
        p.fx.vibRate = 6.2f;
        p.fx.vibDepth = 0.24f;
        p.fx.chorusRate = 1.4f;
        p.fx.chorusDepth = 0.55f;
        p.fx.chorusMix = 0.32f;
        p.fx.reverbMix = 0.22f;
        bank.push_back(p);
    }

    // 12. GLASS PAD (Lush Slow Shimmering FM Pad)
    {
        DXXXPatch p;
        p.name = "GLASS PAD";
        p.category = "Pads & Bells";
        p.dacMode = DacMode::DX7_MkII_16Bit;
        p.algorithm = 4; // Alg 5
        p.feedback = 5;
        p.oscKeySync = false;
        p.lfoSpeed = 28; p.lfoDelay = 45; p.lfoPmd = 12; p.lfoWave = 4; p.lfoPitchSens = 3;
        p.ops[0] = { {38, 40, 40, 34}, {99, 96, 94, 0}, 39, 0,  0, 0, 0, 0, 0, 1, 96, false, 1, 0, -4, true };
        p.ops[1] = { {32, 35, 35, 34}, {99, 85, 76, 0}, 39, 0, 15, 0, 0, 0, 0, 3, 76, false, 2, 0,  0, true };
        p.ops[2] = { {36, 40, 40, 32}, {99, 96, 94, 0}, 39, 0,  0, 0, 0, 0, 0, 1, 96, false, 1, 0,  4, true };
        p.ops[3] = { {30, 30, 35, 30}, {99, 88, 78, 0}, 39, 0, 15, 0, 0, 0, 0, 4, 80, false, 3, 0,  1, true };
        p.ops[4] = { {28, 34, 35, 30}, {99, 92, 85, 0}, 39, 0,  0, 0, 0, 0, 0, 2, 88, false, 2, 0,  0, true };
        p.ops[5] = { {42, 42, 42, 36}, {99, 80, 65, 0}, 39, 0, 20, 0, 0, 0, 0, 5, 68, false, 7, 0, -2, true };
        p.fx.vibDepth = 0.14f;
        p.fx.vibRate = 1.8f;
        p.fx.chorusRate = 0.42f;
        p.fx.chorusDepth = 0.65f;
        p.fx.chorusMix = 0.48f;
        p.fx.reverbSize = 0.84f;
        p.fx.reverbDamp = 0.35f;
        p.fx.reverbMix = 0.44f;
        bank.push_back(p);
    }

    // 13. STRINGS 1 (Warm Ensemble Sweep)
    {
        DXXXPatch p;
        p.name = "STRINGS 1";
        p.category = "Pads & Bells";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 1; // Alg 2: [6->5->4->3] + [2(fb)->1]
        p.feedback = 7;
        p.oscKeySync = false;
        p.lfoSpeed = 35; p.lfoDelay = 40; p.lfoPmd = 10; p.lfoWave = 4; p.lfoPitchSens = 2;
        p.ops[0] = { {44, 50, 50, 40}, {99, 98, 96, 0}, 39, 0,  0, 0, 0, 0, 0, 1, 98, false, 1, 0, -3, true };
        p.ops[1] = { {48, 55, 50, 42}, {99, 94, 90, 0}, 39, 0, 10, 0, 0, 0, 0, 2, 84, false, 1, 0,  0, true };
        p.ops[2] = { {40, 48, 50, 38}, {99, 98, 96, 0}, 39, 0,  0, 0, 0, 0, 0, 1, 96, false, 1, 0,  3, true };
        p.ops[3] = { {46, 52, 50, 40}, {99, 92, 86, 0}, 39, 0, 10, 0, 0, 0, 0, 3, 78, false, 1, 0,  0, true };
        p.ops[4] = { {50, 52, 50, 42}, {99, 86, 80, 0}, 39, 0, 15, 0, 0, 0, 0, 3, 74, false, 2, 0,  0, true };
        p.ops[5] = { {54, 55, 50, 44}, {99, 80, 72, 0}, 39, 0, 15, 0, 0, 0, 0, 4, 70, false, 3, 0,  0, true };
        p.fx.chorusMix = 0.45f;
        p.fx.reverbSize = 0.72f;
        p.fx.reverbMix = 0.34f;
        bank.push_back(p);
    }

    // 14. FUSION LEAD (Expressive 80s FM Solo Lead)
    {
        DXXXPatch p;
        p.name = "FUSION LEAD";
        p.category = "Basses & Leads";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 0; // Alg 1: [6(fb)->5->4->3] + [2->1]
        p.feedback = 7;
        p.oscKeySync = true;
        p.lfoSpeed = 40; p.lfoDelay = 30; p.lfoPmd = 14; p.lfoWave = 4; p.lfoPitchSens = 3;
        p.ops[0] = { {88, 65, 65, 68}, {99, 95, 92, 0}, 39, 0,  0, 0, 0, 1, 0, 2, 96, false, 1, 0, -2, true };
        p.ops[1] = { {85, 60, 50, 68}, {99, 85, 76, 0}, 39, 0,  8, 0, 0, 1, 0, 4, 86, false, 1, 0,  0, true };
        p.ops[2] = { {88, 65, 65, 68}, {99, 95, 92, 0}, 39, 0,  0, 0, 0, 1, 0, 2, 98, false, 1, 0,  2, true };
        p.ops[3] = { {82, 58, 52, 68}, {99, 88, 80, 0}, 39, 0, 10, 0, 0, 1, 0, 4, 84, false, 1, 0,  0, true };
        p.ops[4] = { {80, 55, 48, 68}, {99, 82, 72, 0}, 39, 0, 12, 0, 0, 1, 0, 5, 76, false, 2, 0,  0, true };
        p.ops[5] = { {90, 62, 50, 68}, {99, 86, 78, 0}, 39, 0, 15, 0, 0, 1, 0, 5, 78, false, 1, 0,  0, true };
        p.fx.cabSimEnabled = true;
        p.fx.preampDrive = 0.28f;
        p.fx.chorusMix = 0.22f;
        p.fx.reverbMix = 0.26f;
        bank.push_back(p);
    }

    // 15. HARPSICHORD (Crisp Plucked Baroque FM)
    {
        DXXXPatch p;
        p.name = "HARPSICHORD";
        p.category = "DX7 ROM1A";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 4; // Alg 5
        p.feedback = 7;
        p.oscKeySync = true;
        p.ops[0] = { {99, 44, 34, 82}, {99, 76, 0, 0}, 39, 0,  0, 0, 0, 3, 0, 1, 99, false, 1, 0,  0, true };
        p.ops[1] = { {99, 46, 36, 82}, {99, 82, 0, 0}, 39, 0,  8, 0, 0, 3, 0, 2, 86, false, 1, 0,  0, true };
        p.ops[2] = { {99, 48, 38, 82}, {99, 74, 0, 0}, 39, 0,  0, 0, 0, 3, 0, 1, 90, false, 2, 0,  1, true };
        p.ops[3] = { {99, 54, 42, 84}, {99, 78, 0, 0}, 39, 0, 10, 0, 0, 3, 0, 3, 84, false, 3, 0,  0, true };
        p.ops[4] = { {99, 52, 42, 84}, {99, 70, 0, 0}, 39, 0,  0, 0, 0, 3, 0, 2, 86, false, 1, 0, -1, true };
        p.ops[5] = { {99, 56, 46, 84}, {99, 80, 0, 0}, 39, 0, 12, 0, 0, 3, 0, 3, 82, false, 4, 0,  0, true };
        p.fx.chorusMix = 0.0f;
        p.fx.reverbSize = 0.56f;
        p.fx.reverbMix = 0.24f;
        bank.push_back(p);
    }

    // 16. VIBES 1 (Warm Motor-Tremolo Jazz Vibraphone)
    {
        DXXXPatch p;
        p.name = "VIBES 1";
        p.category = "Pads & Bells";
        p.dacMode = DacMode::DX7_MkI_12Bit;
        p.algorithm = 4; // Alg 5
        p.feedback = 2;
        p.oscKeySync = true;
        p.lfoSpeed = 36; p.lfoAmd = 32; p.lfoWave = 4;
        p.ops[0] = { {99, 34, 24, 52}, {99, 82, 0, 0}, 39, 0,  0, 0, 0, 3, 2, 2, 99, false, 1, 0,  0, true };
        p.ops[1] = { {99, 78, 65, 76}, {99, 38, 0, 0}, 39, 0, 15, 0, 0, 4, 0, 5, 70, false, 4, 0,  0, true };
        p.ops[2] = { {99, 44, 34, 58}, {99, 70, 0, 0}, 39, 0,  0, 0, 0, 3, 1, 3, 82, false, 4, 0,  2, true };
        p.ops[3] = { {99, 84, 72, 80}, {99, 30, 0, 0}, 39, 0, 12, 0, 0, 4, 0, 6, 62, false, 9, 0,  0, true };
        p.ops[4] = { {99, 34, 24, 52}, {99, 80, 0, 0}, 39, 0,  0, 0, 0, 3, 2, 2, 90, false, 1, 0, -2, true };
        p.ops[5] = { {99, 86, 74, 82}, {99, 24, 0, 0}, 39, 0,  0, 0, 0, 3, 0, 5, 65, false, 3, 0,  0, true };
        p.fx.vibRate = 5.4f;
        p.fx.vibDepth = 0.28f;
        p.fx.chorusMix = 0.12f;
        p.fx.reverbSize = 0.64f;
        p.fx.reverbMix = 0.30f;
        bank.push_back(p);
    }

    return bank;
}

DXXXPatch PatchLibrary::unpackVMEM(const uint8_t* v) {
    DXXXPatch p;
    p.dacMode = DacMode::DX7_MkI_12Bit;
    p.category = "Imported SysEx";
    p.fx.cabSimEnabled = false;
    p.fx.vibDepth = 0.0f;
    p.fx.chorusMix = 0.18f;
    p.fx.reverbMix = 0.18f;

    for (int i = 0; i < 6; ++i) {
        const uint8_t* opData = v + i * 17;
        int opIdx = 5 - i;
        auto& op = p.ops[opIdx];
        op.egRate[0]  = opData[0] & 0x7F;
        op.egRate[1]  = opData[1] & 0x7F;
        op.egRate[2]  = opData[2] & 0x7F;
        op.egRate[3]  = opData[3] & 0x7F;
        op.egLevel[0] = opData[4] & 0x7F;
        op.egLevel[1] = opData[5] & 0x7F;
        op.egLevel[2] = opData[6] & 0x7F;
        op.egLevel[3] = opData[7] & 0x7F;
        op.klsBreakPoint = opData[8] & 0x7F;
        op.klsLeftDepth  = opData[9] & 0x7F;
        op.klsRightDepth = opData[10] & 0x7F;
        op.klsLeftCurve  = opData[11] & 0x03;
        op.klsRightCurve = (opData[11] >> 2) & 0x03;
        op.krs           = opData[12] & 0x07;
        op.detune        = static_cast<int>((opData[12] >> 3) & 0x0F) - 7;
        op.ams           = opData[13] & 0x03;
        op.velSens       = (opData[13] >> 2) & 0x07;
        op.outputLevel   = opData[14] & 0x7F;
        op.fixedMode     = (opData[15] & 0x01) != 0;
        op.coarse        = (opData[15] >> 1) & 0x1F;
        op.fine          = opData[16] & 0x7F;
        op.enabled       = true;
    }

    p.pitchEgRate[0]  = v[102] & 0x7F;
    p.pitchEgRate[1]  = v[103] & 0x7F;
    p.pitchEgRate[2]  = v[104] & 0x7F;
    p.pitchEgRate[3]  = v[105] & 0x7F;
    p.pitchEgLevel[0] = v[106] & 0x7F;
    p.pitchEgLevel[1] = v[107] & 0x7F;
    p.pitchEgLevel[2] = v[108] & 0x7F;
    p.pitchEgLevel[3] = v[109] & 0x7F;

    p.algorithm    = v[110] & 0x1F;
    p.feedback     = v[111] & 0x07;
    p.oscKeySync   = ((v[111] >> 3) & 0x01) != 0;
    p.lfoSpeed     = v[112] & 0x7F;
    p.lfoDelay     = v[113] & 0x7F;
    p.lfoPmd       = v[114] & 0x7F;
    p.lfoAmd       = v[115] & 0x7F;
    p.lfoSync      = (v[116] & 0x01) != 0;
    p.lfoWave      = (v[116] >> 1) & 0x07;
    p.lfoPitchSens = (v[116] >> 4) & 0x07;
    p.transpose    = v[117] & 0x7F;

    std::string rawName;
    for (int c = 0; c < 10; ++c) {
        char ch = static_cast<char>(v[118 + c] & 0x7F);
        rawName.push_back((ch >= 32 && ch <= 126) ? ch : ' ');
    }
    while (!rawName.empty() && rawName.back() == ' ') rawName.pop_back();
    p.name = rawName.empty() ? "SYSEX VOICE" : rawName;
    return p;
}

DXXXPatch PatchLibrary::unpackVCED(const uint8_t* v) {
    DXXXPatch p;
    p.dacMode = DacMode::DX7_MkI_12Bit;
    p.category = "Imported SysEx";
    p.fx.cabSimEnabled = false;
    p.fx.vibDepth = 0.0f;
    p.fx.chorusMix = 0.18f;
    p.fx.reverbMix = 0.18f;

    for (int i = 0; i < 6; ++i) {
        const uint8_t* o = v + i * 21;
        int opIdx = 5 - i;
        auto& op = p.ops[opIdx];
        op.egRate[0]  = o[0] & 0x7F;
        op.egRate[1]  = o[1] & 0x7F;
        op.egRate[2]  = o[2] & 0x7F;
        op.egRate[3]  = o[3] & 0x7F;
        op.egLevel[0] = o[4] & 0x7F;
        op.egLevel[1] = o[5] & 0x7F;
        op.egLevel[2] = o[6] & 0x7F;
        op.egLevel[3] = o[7] & 0x7F;
        op.klsBreakPoint = o[8] & 0x7F;
        op.klsLeftDepth  = o[9] & 0x7F;
        op.klsRightDepth = o[10] & 0x7F;
        op.klsLeftCurve  = o[11] & 0x03;
        op.klsRightCurve = o[12] & 0x03;
        op.krs           = o[13] & 0x07;
        op.ams           = o[14] & 0x03;
        op.velSens       = o[15] & 0x07;
        op.outputLevel   = o[16] & 0x7F;
        op.fixedMode     = (o[17] & 0x01) != 0;
        op.coarse        = o[18] & 0x1F;
        op.fine          = o[19] & 0x7F;
        op.detune        = static_cast<int>(o[20] & 0x0F) - 7;
        op.enabled       = true;
    }

    p.pitchEgRate[0]  = v[126] & 0x7F;
    p.pitchEgRate[1]  = v[127] & 0x7F;
    p.pitchEgRate[2]  = v[128] & 0x7F;
    p.pitchEgRate[3]  = v[129] & 0x7F;
    p.pitchEgLevel[0] = v[130] & 0x7F;
    p.pitchEgLevel[1] = v[131] & 0x7F;
    p.pitchEgLevel[2] = v[132] & 0x7F;
    p.pitchEgLevel[3] = v[133] & 0x7F;
    p.algorithm    = v[134] & 0x1F;
    p.feedback     = v[135] & 0x07;
    p.oscKeySync   = (v[136] & 0x01) != 0;
    p.lfoSpeed     = v[137] & 0x7F;
    p.lfoDelay     = v[138] & 0x7F;
    p.lfoPmd       = v[139] & 0x7F;
    p.lfoAmd       = v[140] & 0x7F;
    p.lfoSync      = (v[141] & 0x01) != 0;
    p.lfoWave      = v[142] & 0x07;
    p.lfoPitchSens = v[143] & 0x07;
    p.transpose    = v[144] & 0x7F;

    std::string rawName;
    for (int c = 0; c < 10; ++c) {
        char ch = static_cast<char>(v[145 + c] & 0x7F);
        rawName.push_back((ch >= 32 && ch <= 126) ? ch : ' ');
    }
    while (!rawName.empty() && rawName.back() == ' ') rawName.pop_back();
    p.name = rawName.empty() ? "SYSEX VOICE" : rawName;
    return p;
}

std::vector<DXXXPatch> PatchLibrary::parseDX7SysEx(const uint8_t* data, size_t size) {
    std::vector<DXXXPatch> result;
    if (!data || size < 128) return result;

    if (size >= 4104 && data[0] == 0xF0 && data[1] == 0x43 && data[3] == 0x09) {
        for (int i = 0; i < 32; ++i) result.push_back(unpackVMEM(data + 6 + i * 128));
        return result;
    }
    if (size == 4096) {
        for (int i = 0; i < 32; ++i) result.push_back(unpackVMEM(data + i * 128));
        return result;
    }
    if (size >= 163 && data[0] == 0xF0 && data[1] == 0x43 && data[3] == 0x00) {
        result.push_back(unpackVCED(data + 6));
        return result;
    }
    for (size_t pos = 0; pos + 4104 <= size; ++pos) {
        if (data[pos] == 0xF0 && data[pos + 1] == 0x43 && data[pos + 3] == 0x09) {
            for (int i = 0; i < 32; ++i) result.push_back(unpackVMEM(data + pos + 6 + i * 128));
            return result;
        }
    }
    return result;
}

} // namespace dxxx
