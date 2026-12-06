#pragma once

#include "DspUtils.h"
#include <array>
#include <string>

namespace drumx {

enum VoiceId : int {
    Kick = 0,
    Snare,
    Clap,
    ClosedHat,
    OpenHat,
    LowTom,
    HighTom,
    Cymbal,
    NumVoices
};

inline const char* voiceName(int idx) noexcept {
    static constexpr const char* names[NumVoices] = {
        "KICK", "SNARE", "CLAP", "CH HAT", "OP HAT", "LO TOM", "HI TOM", "CYMBAL"
    };
    return (idx >= 0 && idx < NumVoices) ? names[idx] : "VOICE";
}

inline const char* voiceShortName(int idx) noexcept {
    static constexpr const char* names[NumVoices] = {
        "KCK", "SNR", "CLP", "CHH", "OHH", "LTM", "HTM", "CYM"
    };
    return (idx >= 0 && idx < NumVoices) ? names[idx] : "VCE";
}

inline int voiceMidiNote(int idx) noexcept {
    static constexpr int notes[NumVoices] = {
        36, // Kick (C1)
        38, // Snare (D1)
        39, // Clap (D#1)
        42, // Closed Hat (F#1)
        46, // Open Hat (A#1)
        45, // Low Tom (A1)
        48, // High Tom (C2)
        49  // Crash/Ride Cymbal (C#2)
    };
    return (idx >= 0 && idx < NumVoices) ? notes[idx] : 36;
}

// Per-voice descriptive labels for the 6 physical modeling macro knobs
struct VoiceControlLabels {
    const char* tuneLabel;
    const char* decayLabel;
    const char* toneLabel;
    const char* bodyLabel;
    const char* snapLabel;
    const char* pitchEnvLabel;
};

inline VoiceControlLabels getVoiceLabels(int idx) noexcept {
    switch (idx) {
        case Kick:      return { "TUNE", "DECAY", "BEATER", "SUB BODY", "CLICK", "PUNCH ENV" };
        case Snare:     return { "TUNE", "DECAY", "POSITION", "WIRES", "RIM CRACK", "SHELL RING" };
        case Clap:      return { "PITCH", "TAIL", "BRIGHT", "PALM BODY", "FLAM SPREAD", "ROOM SLAP" };
        case ClosedHat: return { "TUNE", "TIGHT", "BRIGHT", "BRONZE", "STICK TIP", "SIZZLE" };
        case OpenHat:   return { "TUNE", "DECAY", "BRIGHT", "BRONZE", "STICK TIP", "WASH BLOOM" };
        case LowTom:    return { "TUNE", "DECAY", "POSITION", "SHELL", "STICK", "TENSION" };
        case HighTom:   return { "TUNE", "DECAY", "POSITION", "SHELL", "STICK", "TENSION" };
        case Cymbal:    return { "TUNE", "DECAY", "BRIGHT", "EDGE WASH", "BELL PING", "SHIMMER" };
        default:        return { "TUNE", "DECAY", "TONE", "BODY", "SNAP", "ENV" };
    }
}

struct VoiceParams {
    float tune = 0.0f;      // -12 .. +12 semitones
    float decay = 0.50f;    // 0 .. 1
    float tone = 0.50f;     // 0 .. 1
    float body = 0.50f;     // 0 .. 1
    float snap = 0.50f;     // 0 .. 1
    float pitchEnv = 0.50f; // 0 .. 1
    float drive = 0.20f;    // 0 .. 1
    float level = 0.85f;    // 0 .. 1.25
    float pan = 0.0f;       // -1 .. +1
    float roomSend = 0.22f; // 0 .. 1
    bool muted = false;
    bool solo = false;
};

// Base class for all physically-modeled drum voices
class DrumVoice {
public:
    virtual ~DrumVoice() = default;

    virtual void prepare(float sampleRate) {
        sr = std::max(sampleRate, 8000.0f);
        noiseSrScale = std::sqrt(sr / 48000.0f);
        envPeakDecay = std::exp(-1.0f / (0.028f * sr));
        stripSmoothCoeff = std::exp(-1.0f / (0.010f * sr));
        saturatorL.setSampleRate(sr);
        saturatorR.setSampleRate(sr);
        dcL.setSampleRate(sr);
        dcR.setSampleRate(sr);
        rng.seed(0x91e10da5u ^ (static_cast<uint32_t>(voiceIndex) * 2654435761u));
        reset();
    }

    virtual void reset() {
        active = false;
        saturatorL.reset();
        saturatorR.reset();
        dcL.reset();
        dcR.reset();
        rng.seed(0x91e10da5u ^ (static_cast<uint32_t>(voiceIndex) * 2654435761u));
        envPeak = 0.0f;
        stripSmoothInit = false;
        cachedPan = -999.0f;
        cachedPanGainL = 1.0f;
        cachedPanGainR = 1.0f;
    }

    void setVoiceIndex(int idx) noexcept { voiceIndex = idx; }

    virtual void trigger(float velocity, const VoiceParams& params) = 0;

    // Optional physical choke (e.g., Closed Hat choking Open Hat)
    virtual void choke(float /*chokeSpeed*/ = 1.0f) {}

    // Renders mono or stereo voice output into outL, outR (additive or direct)
    virtual void processSample(const VoiceParams& params, float& outL, float& outR) = 0;

    bool isActive() const noexcept { return active; }
    float getActivityLevel() const noexcept { return envPeak; }

protected:
    // Applies analog channel strip (saturation, DC block, constant-power pan, output level)
    inline void applyChannelStrip(float inL, float inR, const VoiceParams& p, float& outL, float& outR) noexcept {
        if (!stripSmoothInit) {
            smDrive = p.drive;
            smPan = p.pan;
            smLevel = p.level;
            stripSmoothInit = true;
        } else {
            const float oneMinus = 1.0f - stripSmoothCoeff;
            smDrive += oneMinus * (p.drive - smDrive);
            smPan   += oneMinus * (p.pan   - smPan);
            smLevel += oneMinus * (p.level - smLevel);
        }

        float sL = saturatorL.process(inL, smDrive);
        float sR = saturatorR.process(inR, smDrive);
        sL = dcL.process(sL);
        sR = dcR.process(sR);

        // Constant-power pan law (cached cos/sin, only recomputed when pan moves)
        if (std::fabs(smPan - cachedPan) > 1.0e-5f) {
            cachedPan = smPan;
            float panNorm = clampf((smPan + 1.0f) * 0.5f, 0.0f, 1.0f);
            cachedPanGainL = std::cos(panNorm * kPi * 0.5f) * 1.41421356f;
            cachedPanGainR = std::sin(panNorm * kPi * 0.5f) * 1.41421356f;
        }

        // Keep stereo width while panning cleanly
        float mono = 0.5f * (sL + sR);
        float side = 0.5f * (sL - sR);
        outL = (mono * cachedPanGainL + side * 0.75f) * smLevel;
        outR = (mono * cachedPanGainR - side * 0.75f) * smLevel;

        float peak = std::max(std::fabs(outL), std::fabs(outR));
        envPeak = flushDenormal(std::max(peak, envPeak * envPeakDecay));
    }

    float sr = 44100.0f;
    float noiseSrScale = 1.0f;
    int voiceIndex = 0;
    bool active = false;
    float envPeak = 0.0f;
    float envPeakDecay = 0.9992f;
    float stripSmoothCoeff = 0.997f;
    bool stripSmoothInit = false;
    float smDrive = 0.2f;
    float smPan = 0.0f;
    float smLevel = 0.85f;
    float cachedPan = -999.0f;
    float cachedPanGainL = 1.0f;
    float cachedPanGainR = 1.0f;
    FastRandom rng;
    AnalogSaturator saturatorL, saturatorR;
    DcBlocker dcL, dcR;
};

} // namespace drumx
