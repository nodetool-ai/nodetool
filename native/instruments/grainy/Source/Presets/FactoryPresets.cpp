#include "FactoryPresets.h"
#include "../Parameters.h"

namespace strata
{
    const std::vector<FactoryPreset>& getFactoryPresets()
    {
        using namespace ParamID;
        static const std::vector<FactoryPreset> presets = {
            {
                "Nordic Horizon", "Cinematic Pad",
                {
                    { sourceIndex, 1 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.26f }, { posSpray, 0.16f }, { scanSpeed, 0.10f },
                    { grainSizeMs, 280.0f }, { density, 18.0f }, { windowType, 1 },
                    { reverseProb, 0.20f }, { stereoSpread, 0.78f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 1 }, { harmonicHalo, 0.24f },
                    { subLevel, 0.28f }, { subOctave, 1 },
                    { filterCutoff, 5200.0f }, { filterRes, 0.16f }, { filterMode, 0 }, { filterDrive, 0.18f }, { filterEnvAmt, 0.25f },
                    { envAttack, 1.25f }, { envDecay, 2.0f }, { envSustain, 0.85f }, { envRelease, 3.2f },
                    { xyX, 0.38f }, { xyY, 0.56f }, { orbitEnable, 0 }, { orbitRate, 0.12f }, { orbitDepth, 0.20f },
                    { lfo1Rate, 0.14f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.22f },
                    { lfo2Rate, 0.08f }, { lfo2Shape, 0 }, { lfo2Target, 1 }, { lfo2Depth, 0.16f },
                    { tapeWarmth, 0.34f }, { delayMix, 0.22f }, { delayTime, 3 }, { delayFeedback, 0.44f },
                    { reverbMix, 0.48f }, { reverbDecay, 0.86f }, { reverbDamp, 0.42f }, { shimmerAmount, 0.22f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.18f }, { masterGain, -3.0f }
                }
            },
            {
                "Glass Cathedral", "Shimmer Cloud",
                {
                    { sourceIndex, 0 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.42f }, { posSpray, 0.24f }, { scanSpeed, 0.06f },
                    { grainSizeMs, 340.0f }, { density, 22.0f }, { windowType, 3 },
                    { reverseProb, 0.38f }, { stereoSpread, 0.92f }, { pitchSemi, 0.0f },
                    { pitchSpray, 2.0f }, { pitchScale, 1 }, { harmonicHalo, 0.55f },
                    { subLevel, 0.18f }, { subOctave, 1 },
                    { filterCutoff, 9800.0f }, { filterRes, 0.12f }, { filterMode, 0 }, { filterDrive, 0.08f }, { filterEnvAmt, 0.18f },
                    { envAttack, 1.60f }, { envDecay, 2.4f }, { envSustain, 0.88f }, { envRelease, 4.5f },
                    { xyX, 0.48f }, { xyY, 0.72f }, { orbitEnable, 1 }, { orbitRate, 0.09f }, { orbitDepth, 0.24f },
                    { lfo1Rate, 0.11f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.28f },
                    { lfo2Rate, 0.06f }, { lfo2Shape, 0 }, { lfo2Target, 2 }, { lfo2Depth, 0.20f },
                    { tapeWarmth, 0.22f }, { delayMix, 0.32f }, { delayTime, 1 }, { delayFeedback, 0.54f },
                    { reverbMix, 0.62f }, { reverbDecay, 0.92f }, { reverbDamp, 0.26f }, { shimmerAmount, 0.64f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.32f }, { masterGain, -4.0f }
                }
            },
            {
                "Cycles Pulse", "Rhythmic",
                {
                    { sourceIndex, 5 }, { engineMode, 1 }, { holdMode, 0 },
                    { position, 0.08f }, { posSpray, 0.12f }, { scanSpeed, 0.28f },
                    { grainSizeMs, 115.0f }, { density, 24.0f }, { windowType, 4 },
                    { reverseProb, 0.14f }, { stereoSpread, 0.80f }, { pitchSemi, 0.0f },
                    { pitchSpray, 5.0f }, { pitchScale, 2 }, { harmonicHalo, 0.30f },
                    { pulseDivision, 5 }, { pulseSwing, 0.14f },
                    { pulseSteps[0], 1.0f }, { pulseSteps[1], 0.35f }, { pulseSteps[2], 0.78f }, { pulseSteps[3], 0.0f },
                    { pulseSteps[4], 0.92f }, { pulseSteps[5], 0.48f }, { pulseSteps[6], 0.85f }, { pulseSteps[7], 0.25f },
                    { subLevel, 0.22f }, { subOctave, 1 },
                    { filterCutoff, 7400.0f }, { filterRes, 0.24f }, { filterMode, 0 }, { filterDrive, 0.22f }, { filterEnvAmt, 0.32f },
                    { envAttack, 0.015f }, { envDecay, 0.85f }, { envSustain, 0.78f }, { envRelease, 1.25f },
                    { xyX, 0.52f }, { xyY, 0.48f }, { orbitEnable, 0 }, { orbitRate, 0.25f }, { orbitDepth, 0.18f },
                    { lfo1Rate, 0.35f }, { lfo1Shape, 1 }, { lfo1Target, 0 }, { lfo1Depth, 0.32f },
                    { lfo2Rate, 0.18f }, { lfo2Shape, 2 }, { lfo2Target, 1 }, { lfo2Depth, 0.22f },
                    { tapeWarmth, 0.28f }, { delayMix, 0.38f }, { delayTime, 3 }, { delayFeedback, 0.56f },
                    { reverbMix, 0.36f }, { reverbDecay, 0.76f }, { reverbDamp, 0.38f }, { shimmerAmount, 0.28f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.22f }, { masterGain, -2.5f }
                }
            },
            {
                "Submerged Monolith", "Dark Brass",
                {
                    { sourceIndex, 4 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.46f }, { posSpray, 0.14f }, { scanSpeed, 0.05f },
                    { grainSizeMs, 420.0f }, { density, 14.0f }, { windowType, 1 },
                    { reverseProb, 0.12f }, { stereoSpread, 0.65f }, { pitchSemi, -12.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 1 }, { harmonicHalo, 0.10f },
                    { subLevel, 0.58f }, { subOctave, 0 },
                    { filterCutoff, 1650.0f }, { filterRes, 0.28f }, { filterMode, 0 }, { filterDrive, 0.44f }, { filterEnvAmt, 0.38f },
                    { envAttack, 2.20f }, { envDecay, 2.8f }, { envSustain, 0.90f }, { envRelease, 4.2f },
                    { xyX, 0.30f }, { xyY, 0.36f }, { orbitEnable, 1 }, { orbitRate, 0.05f }, { orbitDepth, 0.18f },
                    { lfo1Rate, 0.08f }, { lfo1Shape, 2 }, { lfo1Target, 1 }, { lfo1Depth, 0.26f },
                    { lfo2Rate, 0.05f }, { lfo2Shape, 0 }, { lfo2Target, 0 }, { lfo2Depth, 0.16f },
                    { tapeWarmth, 0.58f }, { delayMix, 0.16f }, { delayTime, 0 }, { delayFeedback, 0.38f },
                    { reverbMix, 0.54f }, { reverbDecay, 0.91f }, { reverbDamp, 0.64f }, { shimmerAmount, 0.08f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.10f }, { masterGain, -2.5f }
                }
            },
            {
                "Pharlight Choir", "Vocal Texture",
                {
                    { sourceIndex, 2 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.35f }, { posSpray, 0.20f }, { scanSpeed, 0.14f },
                    { grainSizeMs, 310.0f }, { density, 20.0f }, { windowType, 0 },
                    { reverseProb, 0.28f }, { stereoSpread, 0.88f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 1 }, { harmonicHalo, 0.42f },
                    { subLevel, 0.20f }, { subOctave, 1 },
                    { filterCutoff, 6200.0f }, { filterRes, 0.14f }, { filterMode, 0 }, { filterDrive, 0.12f }, { filterEnvAmt, 0.20f },
                    { envAttack, 1.45f }, { envDecay, 2.2f }, { envSustain, 0.86f }, { envRelease, 3.8f },
                    { xyX, 0.44f }, { xyY, 0.66f }, { orbitEnable, 0 }, { orbitRate, 0.10f }, { orbitDepth, 0.20f },
                    { lfo1Rate, 0.12f }, { lfo1Shape, 0 }, { lfo1Target, 0 }, { lfo1Depth, 0.35f },
                    { lfo2Rate, 0.07f }, { lfo2Shape, 2 }, { lfo2Target, 1 }, { lfo2Depth, 0.15f },
                    { tapeWarmth, 0.26f }, { delayMix, 0.26f }, { delayTime, 1 }, { delayFeedback, 0.48f },
                    { reverbMix, 0.58f }, { reverbDecay, 0.90f }, { reverbDamp, 0.34f }, { shimmerAmount, 0.48f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.28f }, { masterGain, -3.5f }
                }
            },
            {
                "Felt Nocturne", "Intimate",
                {
                    { sourceIndex, 3 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.05f }, { posSpray, 0.10f }, { scanSpeed, 0.22f },
                    { grainSizeMs, 190.0f }, { density, 14.0f }, { windowType, 2 },
                    { reverseProb, 0.32f }, { stereoSpread, 0.64f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 4 }, { harmonicHalo, 0.18f },
                    { subLevel, 0.16f }, { subOctave, 1 },
                    { filterCutoff, 4200.0f }, { filterRes, 0.10f }, { filterMode, 0 }, { filterDrive, 0.15f }, { filterEnvAmt, 0.18f },
                    { envAttack, 0.18f }, { envDecay, 1.6f }, { envSustain, 0.72f }, { envRelease, 2.8f },
                    { xyX, 0.34f }, { xyY, 0.46f }, { orbitEnable, 0 }, { orbitRate, 0.11f }, { orbitDepth, 0.15f },
                    { lfo1Rate, 0.16f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.18f },
                    { lfo2Rate, 0.09f }, { lfo2Shape, 0 }, { lfo2Target, 2 }, { lfo2Depth, 0.12f },
                    { tapeWarmth, 0.52f }, { delayMix, 0.28f }, { delayTime, 3 }, { delayFeedback, 0.46f },
                    { reverbMix, 0.46f }, { reverbDecay, 0.83f }, { reverbDamp, 0.52f }, { shimmerAmount, 0.16f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.08f }, { masterGain, -2.0f }
                }
            },
            {
                "Auras Drift", "Evolving Pad",
                {
                    { sourceIndex, 6 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.30f }, { posSpray, 0.28f }, { scanSpeed, 0.16f },
                    { grainSizeMs, 380.0f }, { density, 20.0f }, { windowType, 1 },
                    { reverseProb, 0.25f }, { stereoSpread, 0.85f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 5 }, { harmonicHalo, 0.30f },
                    { subLevel, 0.34f }, { subOctave, 1 },
                    { filterCutoff, 3600.0f }, { filterRes, 0.22f }, { filterMode, 0 }, { filterDrive, 0.28f }, { filterEnvAmt, 0.30f },
                    { envAttack, 1.90f }, { envDecay, 2.5f }, { envSustain, 0.88f }, { envRelease, 4.0f },
                    { xyX, 0.55f }, { xyY, 0.58f }, { orbitEnable, 1 }, { orbitRate, 0.08f }, { orbitDepth, 0.28f },
                    { lfo1Rate, 0.10f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.36f },
                    { lfo2Rate, 0.06f }, { lfo2Shape, 2 }, { lfo2Target, 1 }, { lfo2Depth, 0.28f },
                    { tapeWarmth, 0.62f }, { delayMix, 0.30f }, { delayTime, 1 }, { delayFeedback, 0.52f },
                    { reverbMix, 0.52f }, { reverbDecay, 0.88f }, { reverbDamp, 0.48f }, { shimmerAmount, 0.28f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.25f }, { masterGain, -3.0f }
                }
            },
            {
                "Koto Rain", "Crystalline",
                {
                    { sourceIndex, 7 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.22f }, { posSpray, 0.48f }, { scanSpeed, 0.35f },
                    { grainSizeMs, 85.0f }, { density, 32.0f }, { windowType, 4 },
                    { reverseProb, 0.22f }, { stereoSpread, 0.96f }, { pitchSemi, 0.0f },
                    { pitchSpray, 7.0f }, { pitchScale, 2 }, { harmonicHalo, 0.48f },
                    { subLevel, 0.14f }, { subOctave, 1 },
                    { filterCutoff, 11200.0f }, { filterRes, 0.16f }, { filterMode, 0 }, { filterDrive, 0.10f }, { filterEnvAmt, 0.20f },
                    { envAttack, 0.12f }, { envDecay, 1.2f }, { envSustain, 0.78f }, { envRelease, 2.6f },
                    { xyX, 0.68f }, { xyY, 0.64f }, { orbitEnable, 0 }, { orbitRate, 0.20f }, { orbitDepth, 0.20f },
                    { lfo1Rate, 0.24f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.40f },
                    { lfo2Rate, 0.14f }, { lfo2Shape, 0 }, { lfo2Target, 3 }, { lfo2Depth, 0.25f },
                    { tapeWarmth, 0.18f }, { delayMix, 0.42f }, { delayTime, 3 }, { delayFeedback, 0.60f },
                    { reverbMix, 0.52f }, { reverbDecay, 0.86f }, { reverbDamp, 0.24f }, { shimmerAmount, 0.46f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.35f }, { masterGain, -3.5f }
                }
            },
            {
                "Dark Tension Bed", "Score Underscore",
                {
                    { sourceIndex, 4 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.58f }, { posSpray, 0.32f }, { scanSpeed, -0.08f },
                    { grainSizeMs, 480.0f }, { density, 16.0f }, { windowType, 1 },
                    { reverseProb, 0.65f }, { stereoSpread, 0.84f }, { pitchSemi, 0.0f },
                    { pitchSpray, 1.5f }, { pitchScale, 0 }, { harmonicHalo, 0.12f },
                    { subLevel, 0.46f }, { subOctave, 0 },
                    { filterCutoff, 2100.0f }, { filterRes, 0.42f }, { filterMode, 1 }, { filterDrive, 0.52f }, { filterEnvAmt, 0.35f },
                    { envAttack, 2.60f }, { envDecay, 3.0f }, { envSustain, 0.92f }, { envRelease, 5.2f },
                    { xyX, 0.62f }, { xyY, 0.40f }, { orbitEnable, 1 }, { orbitRate, 0.06f }, { orbitDepth, 0.26f },
                    { lfo1Rate, 0.07f }, { lfo1Shape, 2 }, { lfo1Target, 1 }, { lfo1Depth, 0.38f },
                    { lfo2Rate, 0.11f }, { lfo2Shape, 2 }, { lfo2Target, 4 }, { lfo2Depth, 0.06f },
                    { tapeWarmth, 0.68f }, { delayMix, 0.24f }, { delayTime, 1 }, { delayFeedback, 0.54f },
                    { reverbMix, 0.60f }, { reverbDecay, 0.93f }, { reverbDamp, 0.58f }, { shimmerAmount, 0.14f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.24f }, { masterGain, -2.0f }
                }
            },
            {
                "Frozen Glacier", "Ambient Drone",
                {
                    { sourceIndex, 2 }, { engineMode, 0 }, { holdMode, 1 },
                    { position, 0.50f }, { posSpray, 0.08f }, { scanSpeed, 0.0f },
                    { grainSizeMs, 640.0f }, { density, 16.0f }, { windowType, 1 },
                    { reverseProb, 0.50f }, { stereoSpread, 0.90f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 1 }, { harmonicHalo, 0.38f },
                    { subLevel, 0.26f }, { subOctave, 0 },
                    { filterCutoff, 4400.0f }, { filterRes, 0.12f }, { filterMode, 0 }, { filterDrive, 0.10f }, { filterEnvAmt, 0.12f },
                    { envAttack, 3.20f }, { envDecay, 3.0f }, { envSustain, 0.95f }, { envRelease, 6.5f },
                    { xyX, 0.22f }, { xyY, 0.78f }, { orbitEnable, 1 }, { orbitRate, 0.04f }, { orbitDepth, 0.16f },
                    { lfo1Rate, 0.05f }, { lfo1Shape, 0 }, { lfo1Target, 0 }, { lfo1Depth, 0.12f },
                    { lfo2Rate, 0.04f }, { lfo2Shape, 2 }, { lfo2Target, 1 }, { lfo2Depth, 0.20f },
                    { tapeWarmth, 0.38f }, { delayMix, 0.30f }, { delayTime, 1 }, { delayFeedback, 0.62f },
                    { reverbMix, 0.72f }, { reverbDecay, 0.96f }, { reverbDamp, 0.36f }, { shimmerAmount, 0.52f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.38f }, { masterGain, -4.0f }
                }
            },
            {
                "Clockwork Dust", "Rhythmic",
                {
                    { sourceIndex, 3 }, { engineMode, 1 }, { holdMode, 0 },
                    { position, 0.14f }, { posSpray, 0.18f }, { scanSpeed, 0.40f },
                    { grainSizeMs, 95.0f }, { density, 28.0f }, { windowType, 4 },
                    { reverseProb, 0.35f }, { stereoSpread, 0.82f }, { pitchSemi, 0.0f },
                    { pitchSpray, 4.0f }, { pitchScale, 3 }, { harmonicHalo, 0.25f },
                    { pulseDivision, 5 }, { pulseSwing, 0.20f },
                    { pulseSteps[0], 0.95f }, { pulseSteps[1], 0.55f }, { pulseSteps[2], 0.0f }, { pulseSteps[3], 0.80f },
                    { pulseSteps[4], 0.65f }, { pulseSteps[5], 0.0f }, { pulseSteps[6], 0.90f }, { pulseSteps[7], 0.45f },
                    { subLevel, 0.20f }, { subOctave, 1 },
                    { filterCutoff, 3800.0f }, { filterRes, 0.34f }, { filterMode, 1 }, { filterDrive, 0.30f }, { filterEnvAmt, 0.35f },
                    { envAttack, 0.01f }, { envDecay, 0.9f }, { envSustain, 0.80f }, { envRelease, 1.5f },
                    { xyX, 0.58f }, { xyY, 0.45f }, { orbitEnable, 0 }, { orbitRate, 0.18f }, { orbitDepth, 0.20f },
                    { lfo1Rate, 0.28f }, { lfo1Shape, 1 }, { lfo1Target, 0 }, { lfo1Depth, 0.42f },
                    { lfo2Rate, 0.15f }, { lfo2Shape, 2 }, { lfo2Target, 1 }, { lfo2Depth, 0.30f },
                    { tapeWarmth, 0.46f }, { delayMix, 0.44f }, { delayTime, 3 }, { delayFeedback, 0.58f },
                    { reverbMix, 0.38f }, { reverbDecay, 0.80f }, { reverbDamp, 0.44f }, { shimmerAmount, 0.24f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.24f }, { masterGain, -2.5f }
                }
            },
            {
                "Solaris Bloom", "Cinematic Swell",
                {
                    { sourceIndex, 0 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.34f }, { posSpray, 0.22f }, { scanSpeed, 0.12f },
                    { grainSizeMs, 460.0f }, { density, 26.0f }, { windowType, 3 },
                    { reverseProb, 0.45f }, { stereoSpread, 0.94f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 5 }, { harmonicHalo, 0.68f },
                    { subLevel, 0.40f }, { subOctave, 1 },
                    { filterCutoff, 8600.0f }, { filterRes, 0.18f }, { filterMode, 0 }, { filterDrive, 0.14f }, { filterEnvAmt, 0.42f },
                    { envAttack, 3.60f }, { envDecay, 2.8f }, { envSustain, 0.92f }, { envRelease, 5.8f },
                    { xyX, 0.48f }, { xyY, 0.84f }, { orbitEnable, 1 }, { orbitRate, 0.07f }, { orbitDepth, 0.25f },
                    { lfo1Rate, 0.09f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.30f },
                    { lfo2Rate, 0.05f }, { lfo2Shape, 0 }, { lfo2Target, 1 }, { lfo2Depth, 0.24f },
                    { tapeWarmth, 0.30f }, { delayMix, 0.36f }, { delayTime, 1 }, { delayFeedback, 0.58f },
                    { reverbMix, 0.66f }, { reverbDecay, 0.94f }, { reverbDamp, 0.22f }, { shimmerAmount, 0.78f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.40f }, { masterGain, -4.5f }
                }
            },
            // ---- Expanded Cinematic Orchestral Collection (Presets 13..20) ----
            {
                "Chamber Divisi", "Orchestral Strings",
                {
                    { sourceIndex, 8 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.30f }, { posSpray, 0.18f }, { scanSpeed, 0.09f },
                    { grainSizeMs, 340.0f }, { density, 22.0f }, { windowType, 1 },
                    { reverseProb, 0.22f }, { stereoSpread, 0.84f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 1 }, { harmonicHalo, 0.28f },
                    { subLevel, 0.22f }, { subOctave, 1 },
                    { filterCutoff, 6400.0f }, { filterRes, 0.12f }, { filterMode, 0 }, { filterDrive, 0.12f }, { filterEnvAmt, 0.22f },
                    { envAttack, 1.45f }, { envDecay, 2.2f }, { envSustain, 0.88f }, { envRelease, 3.6f },
                    { xyX, 0.36f }, { xyY, 0.58f }, { orbitEnable, 0 }, { orbitRate, 0.09f }, { orbitDepth, 0.18f },
                    { lfo1Rate, 0.12f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.24f },
                    { lfo2Rate, 0.07f }, { lfo2Shape, 0 }, { lfo2Target, 1 }, { lfo2Depth, 0.14f },
                    { tapeWarmth, 0.30f }, { delayMix, 0.18f }, { delayTime, 1 }, { delayFeedback, 0.38f },
                    { reverbMix, 0.52f }, { reverbDecay, 0.88f }, { reverbDamp, 0.40f }, { shimmerAmount, 0.18f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.24f }, { masterGain, -3.0f }
                }
            },
            {
                "Solo Cello Elegy", "Orchestral Strings",
                {
                    { sourceIndex, 9 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.24f }, { posSpray, 0.10f }, { scanSpeed, 0.14f },
                    { grainSizeMs, 260.0f }, { density, 15.0f }, { windowType, 2 },
                    { reverseProb, 0.14f }, { stereoSpread, 0.58f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 4 }, { harmonicHalo, 0.12f },
                    { subLevel, 0.18f }, { subOctave, 1 },
                    { filterCutoff, 4200.0f }, { filterRes, 0.14f }, { filterMode, 0 }, { filterDrive, 0.22f }, { filterEnvAmt, 0.24f },
                    { envAttack, 0.65f }, { envDecay, 1.8f }, { envSustain, 0.86f }, { envRelease, 2.8f },
                    { xyX, 0.30f }, { xyY, 0.46f }, { orbitEnable, 0 }, { orbitRate, 0.08f }, { orbitDepth, 0.14f },
                    { lfo1Rate, 0.15f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.20f },
                    { lfo2Rate, 0.06f }, { lfo2Shape, 0 }, { lfo2Target, 1 }, { lfo2Depth, 0.12f },
                    { tapeWarmth, 0.44f }, { delayMix, 0.20f }, { delayTime, 3 }, { delayFeedback, 0.40f },
                    { reverbMix, 0.46f }, { reverbDecay, 0.84f }, { reverbDamp, 0.50f }, { shimmerAmount, 0.08f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.12f }, { masterGain, -2.5f }
                }
            },
            {
                "Landforms Winds", "Orchestral Winds",
                {
                    { sourceIndex, 10 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.34f }, { posSpray, 0.26f }, { scanSpeed, 0.11f },
                    { grainSizeMs, 360.0f }, { density, 19.0f }, { windowType, 3 },
                    { reverseProb, 0.30f }, { stereoSpread, 0.88f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 3 }, { harmonicHalo, 0.32f },
                    { subLevel, 0.16f }, { subOctave, 1 },
                    { filterCutoff, 5400.0f }, { filterRes, 0.16f }, { filterMode, 0 }, { filterDrive, 0.14f }, { filterEnvAmt, 0.20f },
                    { envAttack, 1.55f }, { envDecay, 2.4f }, { envSustain, 0.86f }, { envRelease, 4.0f },
                    { xyX, 0.46f }, { xyY, 0.62f }, { orbitEnable, 1 }, { orbitRate, 0.08f }, { orbitDepth, 0.24f },
                    { lfo1Rate, 0.11f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.32f },
                    { lfo2Rate, 0.06f }, { lfo2Shape, 2 }, { lfo2Target, 1 }, { lfo2Depth, 0.22f },
                    { tapeWarmth, 0.36f }, { delayMix, 0.28f }, { delayTime, 1 }, { delayFeedback, 0.50f },
                    { reverbMix, 0.56f }, { reverbDecay, 0.89f }, { reverbDamp, 0.44f }, { shimmerAmount, 0.24f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.28f }, { masterGain, -3.0f }
                }
            },
            {
                "Spiccato Ostinato", "Orchestral Pulse",
                {
                    { sourceIndex, 1 }, { engineMode, 1 }, { holdMode, 0 },
                    { position, 0.20f }, { posSpray, 0.10f }, { scanSpeed, 0.24f },
                    { grainSizeMs, 110.0f }, { density, 24.0f }, { windowType, 4 },
                    { reverseProb, 0.06f }, { stereoSpread, 0.72f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 4 }, { harmonicHalo, 0.18f },
                    { pulseDivision, 2 }, { pulseSwing, 0.06f },
                    { pulseSteps[0], 1.0f }, { pulseSteps[1], 0.58f }, { pulseSteps[2], 0.68f }, { pulseSteps[3], 0.92f },
                    { pulseSteps[4], 0.55f }, { pulseSteps[5], 0.72f }, { pulseSteps[6], 0.88f }, { pulseSteps[7], 0.48f },
                    { subLevel, 0.30f }, { subOctave, 1 },
                    { filterCutoff, 4800.0f }, { filterRes, 0.20f }, { filterMode, 0 }, { filterDrive, 0.26f }, { filterEnvAmt, 0.34f },
                    { envAttack, 0.012f }, { envDecay, 0.9f }, { envSustain, 0.82f }, { envRelease, 1.4f },
                    { xyX, 0.48f }, { xyY, 0.44f }, { orbitEnable, 0 }, { orbitRate, 0.16f }, { orbitDepth, 0.16f },
                    { lfo1Rate, 0.22f }, { lfo1Shape, 1 }, { lfo1Target, 0 }, { lfo1Depth, 0.24f },
                    { lfo2Rate, 0.12f }, { lfo2Shape, 2 }, { lfo2Target, 1 }, { lfo2Depth, 0.18f },
                    { tapeWarmth, 0.32f }, { delayMix, 0.26f }, { delayTime, 3 }, { delayFeedback, 0.44f },
                    { reverbMix, 0.40f }, { reverbDecay, 0.80f }, { reverbDamp, 0.46f }, { shimmerAmount, 0.06f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.18f }, { masterGain, -2.0f }
                }
            },
            {
                "Abyssal Contrabass", "Orchestral Low",
                {
                    { sourceIndex, 11 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.42f }, { posSpray, 0.16f }, { scanSpeed, 0.06f },
                    { grainSizeMs, 480.0f }, { density, 14.0f }, { windowType, 1 },
                    { reverseProb, 0.15f }, { stereoSpread, 0.62f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 1 }, { harmonicHalo, 0.08f },
                    { subLevel, 0.52f }, { subOctave, 0 },
                    { filterCutoff, 1450.0f }, { filterRes, 0.22f }, { filterMode, 0 }, { filterDrive, 0.42f }, { filterEnvAmt, 0.32f },
                    { envAttack, 2.30f }, { envDecay, 2.6f }, { envSustain, 0.92f }, { envRelease, 4.4f },
                    { xyX, 0.28f }, { xyY, 0.34f }, { orbitEnable, 0 }, { orbitRate, 0.05f }, { orbitDepth, 0.14f },
                    { lfo1Rate, 0.07f }, { lfo1Shape, 2 }, { lfo1Target, 1 }, { lfo1Depth, 0.24f },
                    { lfo2Rate, 0.05f }, { lfo2Shape, 0 }, { lfo2Target, 0 }, { lfo2Depth, 0.18f },
                    { tapeWarmth, 0.56f }, { delayMix, 0.14f }, { delayTime, 0 }, { delayFeedback, 0.34f },
                    { reverbMix, 0.50f }, { reverbDecay, 0.90f }, { reverbDamp, 0.66f }, { shimmerAmount, 0.04f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.08f }, { masterGain, -2.0f }
                }
            },
            {
                "Violin Sul Tasto", "Orchestral Swell",
                {
                    { sourceIndex, 8 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.46f }, { posSpray, 0.28f }, { scanSpeed, 0.07f },
                    { grainSizeMs, 480.0f }, { density, 26.0f }, { windowType, 3 },
                    { reverseProb, 0.42f }, { stereoSpread, 0.94f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 5 }, { harmonicHalo, 0.44f },
                    { subLevel, 0.14f }, { subOctave, 1 },
                    { filterCutoff, 7800.0f }, { filterRes, 0.10f }, { filterMode, 0 }, { filterDrive, 0.08f }, { filterEnvAmt, 0.28f },
                    { envAttack, 2.60f }, { envDecay, 2.8f }, { envSustain, 0.90f }, { envRelease, 5.2f },
                    { xyX, 0.44f }, { xyY, 0.76f }, { orbitEnable, 1 }, { orbitRate, 0.06f }, { orbitDepth, 0.22f },
                    { lfo1Rate, 0.08f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.28f },
                    { lfo2Rate, 0.05f }, { lfo2Shape, 0 }, { lfo2Target, 2 }, { lfo2Depth, 0.18f },
                    { tapeWarmth, 0.28f }, { delayMix, 0.28f }, { delayTime, 1 }, { delayFeedback, 0.52f },
                    { reverbMix, 0.62f }, { reverbDecay, 0.93f }, { reverbDamp, 0.30f }, { shimmerAmount, 0.42f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.34f }, { masterGain, -4.0f }
                }
            },
            {
                "Orchestral Cathedral", "Orchestral Hybrid",
                {
                    { sourceIndex, 9 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.38f }, { posSpray, 0.22f }, { scanSpeed, 0.08f },
                    { grainSizeMs, 420.0f }, { density, 22.0f }, { windowType, 1 },
                    { reverseProb, 0.34f }, { stereoSpread, 0.90f }, { pitchSemi, 0.0f },
                    { pitchSpray, 0.0f }, { pitchScale, 1 }, { harmonicHalo, 0.52f },
                    { subLevel, 0.32f }, { subOctave, 0 },
                    { filterCutoff, 5800.0f }, { filterRes, 0.14f }, { filterMode, 0 }, { filterDrive, 0.16f }, { filterEnvAmt, 0.26f },
                    { envAttack, 2.10f }, { envDecay, 2.6f }, { envSustain, 0.90f }, { envRelease, 5.4f },
                    { xyX, 0.42f }, { xyY, 0.74f }, { orbitEnable, 1 }, { orbitRate, 0.07f }, { orbitDepth, 0.20f },
                    { lfo1Rate, 0.09f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.26f },
                    { lfo2Rate, 0.05f }, { lfo2Shape, 0 }, { lfo2Target, 1 }, { lfo2Depth, 0.20f },
                    { tapeWarmth, 0.34f }, { delayMix, 0.30f }, { delayTime, 1 }, { delayFeedback, 0.54f },
                    { reverbMix, 0.64f }, { reverbDecay, 0.94f }, { reverbDamp, 0.34f }, { shimmerAmount, 0.46f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.32f }, { masterGain, -4.0f }
                }
            },
            {
                "Nordic Woodwind Mist", "Orchestral Winds",
                {
                    { sourceIndex, 10 }, { engineMode, 0 }, { holdMode, 0 },
                    { position, 0.48f }, { posSpray, 0.34f }, { scanSpeed, 0.04f },
                    { grainSizeMs, 520.0f }, { density, 20.0f }, { windowType, 0 },
                    { reverseProb, 0.46f }, { stereoSpread, 0.94f }, { pitchSemi, 0.0f },
                    { pitchSpray, 3.0f }, { pitchScale, 5 }, { harmonicHalo, 0.38f },
                    { subLevel, 0.14f }, { subOctave, 1 },
                    { filterCutoff, 6600.0f }, { filterRes, 0.14f }, { filterMode, 0 }, { filterDrive, 0.10f }, { filterEnvAmt, 0.16f },
                    { envAttack, 2.40f }, { envDecay, 2.6f }, { envSustain, 0.88f }, { envRelease, 4.8f },
                    { xyX, 0.54f }, { xyY, 0.68f }, { orbitEnable, 1 }, { orbitRate, 0.05f }, { orbitDepth, 0.26f },
                    { lfo1Rate, 0.08f }, { lfo1Shape, 2 }, { lfo1Target, 0 }, { lfo1Depth, 0.34f },
                    { lfo2Rate, 0.06f }, { lfo2Shape, 2 }, { lfo2Target, 3 }, { lfo2Depth, 0.22f },
                    { tapeWarmth, 0.42f }, { delayMix, 0.34f }, { delayTime, 3 }, { delayFeedback, 0.56f },
                    { reverbMix, 0.60f }, { reverbDecay, 0.92f }, { reverbDamp, 0.36f }, { shimmerAmount, 0.32f },
                    { reverbFreeze, 0 }, { stereoWidth, 1.36f }, { masterGain, -3.5f }
                }
            }
        };
        return presets;
    }

    void applyPresetToAPVTS(const FactoryPreset& preset, juce::AudioProcessorValueTreeState& apvts)
    {
        for (const auto& [id, rawVal] : preset.values)
        {
            if (auto* param = apvts.getParameter(id))
            {
                const float norm = param->convertTo0to1(rawVal);
                param->setValueNotifyingHost(std::clamp(norm, 0.0f, 1.0f));
            }
        }
    }
}
