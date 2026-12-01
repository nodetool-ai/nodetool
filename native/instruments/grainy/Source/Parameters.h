#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <array>

namespace strata::ParamID
{
    // Source & Engine Mode
    inline constexpr const char* sourceIndex      = "sourceIndex";
    inline constexpr const char* engineMode       = "engineMode";     // 0 = Cloud, 1 = Pulse
    inline constexpr const char* holdMode         = "holdMode";

    // Granular Engine
    inline constexpr const char* position         = "position";       // 0..1
    inline constexpr const char* posSpray         = "posSpray";       // 0..1
    inline constexpr const char* scanSpeed        = "scanSpeed";      // -2..2
    inline constexpr const char* grainSizeMs      = "grainSizeMs";    // 15..800 ms
    inline constexpr const char* density          = "density";        // 1..60 grains/s
    inline constexpr const char* windowType       = "windowType";     // 0..4
    inline constexpr const char* reverseProb      = "reverseProb";    // 0..1
    inline constexpr const char* stereoSpread     = "stereoSpread";   // 0..1
    inline constexpr const char* pitchSemi        = "pitchSemi";      // -24..24
    inline constexpr const char* pitchSpray       = "pitchSpray";     // 0..12
    inline constexpr const char* pitchScale       = "pitchScale";     // 0..8
    inline constexpr const char* harmonicHalo     = "harmonicHalo";   // 0..1 (oct/+5th grain chance)

    // Pulse Mode
    inline constexpr const char* pulseDivision    = "pulseDivision";  // 0..5 (1/2, 1/4, 1/8, 1/8D, 1/8T, 1/16)
    inline constexpr const char* pulseSwing       = "pulseSwing";     // 0..0.5
    inline constexpr const char* pulseSteps[8]    = {
        "pulseStep0", "pulseStep1", "pulseStep2", "pulseStep3",
        "pulseStep4", "pulseStep5", "pulseStep6", "pulseStep7"
    };

    // Sub / Tone / Filter
    inline constexpr const char* subLevel         = "subLevel";       // 0..1
    inline constexpr const char* subOctave        = "subOctave";      // -2, -1, 0
    inline constexpr const char* filterCutoff     = "filterCutoff";   // 40..20000 Hz
    inline constexpr const char* filterRes        = "filterRes";      // 0..0.95
    inline constexpr const char* filterMode       = "filterMode";     // 0=LP, 1=BP, 2=HP
    inline constexpr const char* filterDrive      = "filterDrive";    // 0..1
    inline constexpr const char* filterEnvAmt     = "filterEnvAmt";   // -1..1

    // Amp Envelope
    inline constexpr const char* envAttack        = "envAttack";      // 0.005..8.0 s
    inline constexpr const char* envDecay         = "envDecay";       // 0.02..8.0 s
    inline constexpr const char* envSustain       = "envSustain";     // 0..1
    inline constexpr const char* envRelease       = "envRelease";     // 0.05..12.0 s

    // Atmosphere XY Pad & Orbit
    inline constexpr const char* xyX              = "xyX";            // 0..1 (Motion)
    inline constexpr const char* xyY              = "xyY";            // 0..1 (Bloom)
    inline constexpr const char* orbitEnable      = "orbitEnable";    // bool
    inline constexpr const char* orbitRate        = "orbitRate";      // 0.02..2.0 Hz
    inline constexpr const char* orbitDepth       = "orbitDepth";     // 0..0.5

    // Drift LFOs
    inline constexpr const char* lfo1Rate         = "lfo1Rate";       // 0.02..8.0 Hz
    inline constexpr const char* lfo1Shape        = "lfo1Shape";      // 0=Sine, 1=Tri, 2=Drift, 3=S&H
    inline constexpr const char* lfo1Target       = "lfo1Target";     // 0=Pos, 1=Filter, 2=Size, 3=Spray, 4=Pitch
    inline constexpr const char* lfo1Depth        = "lfo1Depth";      // -1..1

    inline constexpr const char* lfo2Rate         = "lfo2Rate";
    inline constexpr const char* lfo2Shape        = "lfo2Shape";
    inline constexpr const char* lfo2Target       = "lfo2Target";
    inline constexpr const char* lfo2Depth        = "lfo2Depth";

    // Cinematic FX Chain
    inline constexpr const char* tapeWarmth       = "tapeWarmth";     // 0..1
    inline constexpr const char* delayMix         = "delayMix";       // 0..1
    inline constexpr const char* delayTime        = "delayTime";      // 0..5 (tempo div)
    inline constexpr const char* delayFeedback    = "delayFeedback";  // 0..0.88
    inline constexpr const char* reverbMix        = "reverbMix";      // 0..1
    inline constexpr const char* reverbDecay      = "reverbDecay";    // 0.1..0.98
    inline constexpr const char* reverbDamp       = "reverbDamp";     // 0..1
    inline constexpr const char* shimmerAmount    = "shimmerAmount";  // 0..1
    inline constexpr const char* reverbFreeze     = "reverbFreeze";   // bool
    inline constexpr const char* stereoWidth      = "stereoWidth";    // 0..1.5
    inline constexpr const char* masterGain       = "masterGain";     // -24..+6 dB
}

namespace strata
{
    inline juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout()
    {
        using APF = juce::AudioParameterFloat;
        using APC = juce::AudioParameterChoice;
        using APB = juce::AudioParameterBool;
        using NR  = juce::NormalisableRange<float>;

        std::vector<std::unique_ptr<juce::RangedAudioParameter>> p;

        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::sourceIndex, 1 }, "Source",
            juce::StringArray{
                "Bowed Glass", "Nordic Strings", "Cathedral Choir", "Felt Piano",
                "Submerged Brass", "Metallophone", "Analog Tape Drift", "Eolian Harp",
                "Chamber Violins", "Solo Cello Elegy", "Alto Flutes & Winds", "Contrabass & Timpani",
                "User Sample"
            }, 1));

        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::engineMode, 1 }, "Engine Mode",
            juce::StringArray{ "Cloud", "Pulse" }, 0));

        p.push_back(std::make_unique<APB>(
            juce::ParameterID{ ParamID::holdMode, 1 }, "Hold", false));

        // Granular
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::position, 1 }, "Position", NR(0.0f, 1.0f, 0.0001f), 0.28f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::posSpray, 1 }, "Spray", NR(0.0f, 1.0f, 0.0001f), 0.14f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::scanSpeed, 1 }, "Scan", NR(-2.0f, 2.0f, 0.001f), 0.12f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::grainSizeMs, 1 }, "Grain Size", NR(15.0f, 800.0f, 0.1f, 0.42f), 220.0f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::density, 1 }, "Density", NR(1.0f, 55.0f, 0.05f, 0.55f), 16.0f));
        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::windowType, 1 }, "Window",
            juce::StringArray{ "Hann", "Blackman", "Tukey", "Gaussian", "Perc" }, 1));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::reverseProb, 1 }, "Reverse", NR(0.0f, 1.0f, 0.001f), 0.18f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::stereoSpread, 1 }, "Spread", NR(0.0f, 1.0f, 0.001f), 0.72f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::pitchSemi, 1 }, "Pitch", NR(-24.0f, 24.0f, 0.01f), 0.0f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::pitchSpray, 1 }, "Pitch Spray", NR(0.0f, 12.0f, 0.01f), 0.0f));
        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::pitchScale, 1 }, "Scale",
            juce::StringArray{
                "Free", "Oct & 5th", "Min Pent", "Dorian", "Nat Minor",
                "Lydian", "Major", "Harm Minor", "Chromatic"
            }, 1));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::harmonicHalo, 1 }, "Harmonic Halo", NR(0.0f, 1.0f, 0.001f), 0.25f));

        // Pulse Grid
        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::pulseDivision, 1 }, "Pulse Rate",
            juce::StringArray{ "1/2", "1/4", "1/8", "1/8D", "1/8T", "1/16" }, 2));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::pulseSwing, 1 }, "Swing", NR(0.0f, 0.45f, 0.001f), 0.08f));

        const std::array<float, 8> defaultSteps = { 1.0f, 0.45f, 0.8f, 0.35f, 0.9f, 0.55f, 0.75f, 0.3f };
        for (int i = 0; i < 8; ++i)
        {
            p.push_back(std::make_unique<APF>(
                juce::ParameterID{ ParamID::pulseSteps[i], 1 },
                "Pulse Step " + juce::String(i + 1),
                NR(0.0f, 1.0f, 0.01f), defaultSteps[static_cast<size_t>(i)]));
        }

        // Sub & Filter
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::subLevel, 1 }, "Sub Level", NR(0.0f, 1.0f, 0.001f), 0.25f));
        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::subOctave, 1 }, "Sub Octave",
            juce::StringArray{ "-2 Oct", "-1 Oct", "0 Oct" }, 1));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::filterCutoff, 1 }, "Cutoff", NR(40.0f, 20000.0f, 0.1f, 0.28f), 6800.0f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::filterRes, 1 }, "Resonance", NR(0.0f, 0.92f, 0.001f), 0.15f));
        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::filterMode, 1 }, "Filter Mode",
            juce::StringArray{ "Lowpass", "Bandpass", "Highpass" }, 0));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::filterDrive, 1 }, "Drive", NR(0.0f, 1.0f, 0.001f), 0.15f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::filterEnvAmt, 1 }, "Filter Env", NR(-1.0f, 1.0f, 0.001f), 0.22f));

        // Amp Envelope
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::envAttack, 1 }, "Attack", NR(0.005f, 8.0f, 0.001f, 0.35f), 0.85f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::envDecay, 1 }, "Decay", NR(0.02f, 8.0f, 0.001f, 0.35f), 1.8f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::envSustain, 1 }, "Sustain", NR(0.0f, 1.0f, 0.001f), 0.82f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::envRelease, 1 }, "Release", NR(0.05f, 12.0f, 0.001f, 0.35f), 2.6f));

        // Atmosphere XY Pad & Orbit
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::xyX, 1 }, "Atmosphere Motion", NR(0.0f, 1.0f, 0.0001f), 0.42f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::xyY, 1 }, "Atmosphere Bloom", NR(0.0f, 1.0f, 0.0001f), 0.55f));
        p.push_back(std::make_unique<APB>(
            juce::ParameterID{ ParamID::orbitEnable, 1 }, "Orbit LFO", false));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::orbitRate, 1 }, "Orbit Rate", NR(0.02f, 2.0f, 0.001f, 0.4f), 0.14f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::orbitDepth, 1 }, "Orbit Depth", NR(0.0f, 0.48f, 0.001f), 0.22f));

        // Drift LFOs
        juce::StringArray lfoShapes{ "Sine", "Triangle", "Drift", "S&H" };
        juce::StringArray lfoTargets{ "Position", "Filter", "Size", "Spray", "Pitch" };

        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::lfo1Rate, 1 }, "LFO 1 Rate", NR(0.02f, 8.0f, 0.001f, 0.35f), 0.18f));
        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::lfo1Shape, 1 }, "LFO 1 Shape", lfoShapes, 2));
        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::lfo1Target, 1 }, "LFO 1 Target", lfoTargets, 0));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::lfo1Depth, 1 }, "LFO 1 Depth", NR(-1.0f, 1.0f, 0.001f), 0.18f));

        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::lfo2Rate, 1 }, "LFO 2 Rate", NR(0.02f, 8.0f, 0.001f, 0.35f), 0.09f));
        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::lfo2Shape, 1 }, "LFO 2 Shape", lfoShapes, 0));
        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::lfo2Target, 1 }, "LFO 2 Target", lfoTargets, 1));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::lfo2Depth, 1 }, "LFO 2 Depth", NR(-1.0f, 1.0f, 0.001f), 0.14f));

        // Cinematic FX
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::tapeWarmth, 1 }, "Tape Warmth", NR(0.0f, 1.0f, 0.001f), 0.30f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::delayMix, 1 }, "Delay Mix", NR(0.0f, 1.0f, 0.001f), 0.24f));
        p.push_back(std::make_unique<APC>(
            juce::ParameterID{ ParamID::delayTime, 1 }, "Delay Time",
            juce::StringArray{ "1/4", "1/4D", "1/8", "1/8D", "1/8T", "1/16" }, 3));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::delayFeedback, 1 }, "Delay Feedback", NR(0.0f, 0.88f, 0.001f), 0.46f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::reverbMix, 1 }, "Reverb Mix", NR(0.0f, 1.0f, 0.001f), 0.42f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::reverbDecay, 1 }, "Reverb Decay", NR(0.15f, 0.985f, 0.001f), 0.82f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::reverbDamp, 1 }, "Reverb Damp", NR(0.0f, 1.0f, 0.001f), 0.40f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::shimmerAmount, 1 }, "Shimmer", NR(0.0f, 1.0f, 0.001f), 0.26f));
        p.push_back(std::make_unique<APB>(
            juce::ParameterID{ ParamID::reverbFreeze, 1 }, "Freeze", false));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::stereoWidth, 1 }, "Width", NR(0.0f, 1.5f, 0.001f), 1.15f));
        p.push_back(std::make_unique<APF>(
            juce::ParameterID{ ParamID::masterGain, 1 }, "Master", NR(-24.0f, 6.0f, 0.05f), -3.0f));

        return { p.begin(), p.end() };
    }
}
