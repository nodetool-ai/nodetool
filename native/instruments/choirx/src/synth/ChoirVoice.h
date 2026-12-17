#pragma once

#include "dsp/FormantBank.h"
#include "dsp/GlottalSource.h"
#include "synth/ChoirParams.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace choirx
{

// Single virtual singer inside an ensemble voice.
// Each singer has independent pitch micro-detune, slow pitch drift,
// uncorrelated vibrato rate/phase/onset delay, individual vocal-tract
// length scatter, and stereo placement on the scoring stage.
struct VirtualSinger
{
    GlottalSource glottal;
    FormantBank formants;

    float detuneNorm = 0.0f;      // [-1, +1] fixed micro-detune seed
    float tractScatterNorm = 0.0f;// [-1, +1] fixed vocal tract length scatter
    float vibRateScale = 1.0f;    // [0.87, 1.14] uncorrelated vibrato rate
    float vibDelayScale = 1.0f;   // [0.75, 1.30] uncorrelated onset delay
    float panPos = 0.0f;          // [-1, +1] base stereo position across choir loft
    float driftRateHz = 0.2f;     // [0.11, 0.33] slow organic drift rate

    double vibPhase = 0.0;
    double driftPhase = 0.0;
    float cachedPan = -2.0f;
    float cachedPanL = 0.70710678f;
    float cachedPanR = 0.70710678f;

    void prepare(double sampleRate, int voiceIdx, int singerIdx) noexcept
    {
        const uint32_t seed = static_cast<uint32_t>(voiceIdx * 7919 + singerIdx * 104729 + 1337) * 2654435761u;
        glottal.prepare(sampleRate, seed);
        formants.prepare(sampleRate);

        // Golden-ratio quasirandom distribution so even 2, 4, or 8 singers are evenly balanced!
        static constexpr std::array<float, 8> kPanTable {
             0.00f, -0.58f,  0.58f, -0.92f,  0.92f, -0.32f,  0.32f, -0.76f
        };
        static constexpr std::array<float, 8> kDetuneTable {
             0.00f, -0.45f,  0.48f, -0.88f,  0.91f, -0.24f,  0.27f,  0.70f
        };
        static constexpr std::array<float, 8> kScatterTable {
             0.00f,  0.52f, -0.48f,  0.92f, -0.90f, -0.26f,  0.29f, -0.68f
        };
        static constexpr std::array<float, 8> kVibRateTable {
             1.00f,  0.91f,  1.09f,  0.86f,  1.14f,  0.96f,  1.05f,  0.89f
        };
        static constexpr std::array<float, 8> kVibDelayTable {
             0.95f,  1.12f,  0.82f,  1.26f,  0.76f,  1.04f,  0.89f,  1.18f
        };
        static constexpr std::array<float, 8> kDriftRateTable {
             0.16f,  0.23f,  0.13f,  0.29f,  0.19f,  0.31f,  0.14f,  0.26f
        };

        const size_t idx = static_cast<size_t>(singerIdx & 7);
        const float voiceSign = (voiceIdx % 2 == 0) ? 1.0f : -1.0f;
        panPos = kPanTable[idx] * voiceSign;
        detuneNorm = kDetuneTable[idx] * voiceSign;
        tractScatterNorm = kScatterTable[idx] * voiceSign;
        vibRateScale = kVibRateTable[idx];
        vibDelayScale = kVibDelayTable[idx];
        driftRateHz = kDriftRateTable[idx] + 0.02f * static_cast<float>(voiceIdx % 5);

        resetPhases(voiceIdx, singerIdx);
    }

    void resetPhases(int voiceIdx, int singerIdx) noexcept
    {
        const double u1 = std::fmod((voiceIdx * 0.6180339887 + singerIdx * 0.3819660113), 1.0);
        const double u2 = std::fmod((voiceIdx * 0.7548776662 + singerIdx * 0.5698402909), 1.0);
        glottal.setInitialPhase(u1);
        vibPhase = u2 * 6.283185307179586;
        driftPhase = u1 * 6.283185307179586;
    }
};

class ChoirVoice
{
public:
    static constexpr int kMaxSingers = 8;

    enum class EnvStage : int
    {
        Idle = 0,
        Attack,
        Decay,
        Sustain,
        Release,
        FastRelease
    };

    void prepare(double sampleRate, int vIndex) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        invSr = 1.0 / sr;
        voiceIndex = vIndex;
        sustainCoeff = static_cast<float>(std::exp(-12.0 * invSr));
        // ~5 ms anti-click fast release (-60 dB in 5 ms)
        fastRelCoeff = static_cast<float>(std::exp(-6.907755 * invSr / 0.005));
        stealDecayCoeff = fastRelCoeff;
        for (int s = 0; s < kMaxSingers; ++s)
            singers[static_cast<size_t>(s)].prepare(sr, vIndex, s);
        reset();
    }

    void reset() noexcept
    {
        active = false;
        releasing = false;
        envStage = EnvStage::Idle;
        envVal = 0.0f;
        midiNote = 60;
        currentMidiNote = 60.0f;
        targetMidiNote = 60.0f;
        velocity = 0.8f;
        noteAgeSec = 0.0f;
        ageSamples = 0;
        ctrlCounter = 0;
        lastOutL = 0.0f;
        lastOutR = 0.0f;
        stealTailL = 0.0f;
        stealTailR = 0.0f;
        for (int s = 0; s < kMaxSingers; ++s)
        {
            singers[static_cast<size_t>(s)].glottal.reset();
            singers[static_cast<size_t>(s)].formants.reset();
            singers[static_cast<size_t>(s)].resetPhases(voiceIndex, s);
            singers[static_cast<size_t>(s)].cachedPan = -2.0f;
        }
    }

    void noteOn(int note, float vel, uint64_t timestamp, bool legatoGlide, const SynthParams& p) noexcept
    {
        const bool wasActive = active && envStage != EnvStage::Idle;
        midiNote = note;
        targetMidiNote = static_cast<float>(note);
        velocity = std::clamp(vel, 0.08f, 1.0f);
        ageSamples = timestamp;
        releasing = false;

        if (legatoGlide && wasActive)
        {
            // Expressive legato: glide pitch without retriggering attack/vibrato harshly!
            if (envStage == EnvStage::Release || envStage == EnvStage::FastRelease)
                envStage = EnvStage::Attack;
            return;
        }

        // Anti-click voice steal fade: smoothly decay previous voice output over ~5 ms
        // while the new note attacks cleanly from envVal = 0.
        if (wasActive)
        {
            stealTailL += lastOutL;
            stealTailR += lastOutR;
        }

        active = true;
        currentMidiNote = targetMidiNote;
        envVal = 0.0f;
        envStage = EnvStage::Attack;
        noteAgeSec = 0.0f;
        ctrlCounter = 0;
        lastOutL = 0.0f;
        lastOutR = 0.0f;

        // Trigger gentle consonant "H" breath puff & fresh formant state
        const int count = p.getSingerCount();
        for (int s = 0; s < count; ++s)
        {
            auto& sg = singers[static_cast<size_t>(s)];
            sg.glottal.reset();
            sg.formants.reset();
            sg.resetPhases(voiceIndex, s);
            sg.glottal.triggerOnsetBreath(0.65f + 0.55f * velocity);
        }
    }

    void noteOff() noexcept
    {
        if (active && envStage != EnvStage::Idle)
        {
            releasing = true;
            if (envStage != EnvStage::FastRelease)
                envStage = EnvStage::Release;
        }
    }

    void forceReleaseQuick() noexcept
    {
        if (active && envStage != EnvStage::Idle)
        {
            releasing = true;
            envStage = EnvStage::FastRelease;
        }
    }

    bool isActive() const noexcept { return active; }
    bool isReleasing() const noexcept { return releasing; }
    int getMidiNote() const noexcept { return midiNote; }
    float getCurrentMidiNote() const noexcept { return currentMidiNote; }
    float getEnvValue() const noexcept { return envVal; }
    uint64_t getAge() const noexcept { return ageSamples; }

    // Render one sample pair directly into stereo accumulators
    inline void processSample(const SynthParams& p,
                              float smoothedVowelX,
                              float smoothedVowelY,
                              float smoothedTractShift,
                              float effDynamics,
                              float pitchBendSemitones,
                              float globalLfoSin,
                              float& outL,
                              float& outR,
                              float& outEffVowelX,
                              float& outEffVowelY) noexcept
    {
        // Decay any anti-click voice-steal micro-fade tail
        if (std::abs(stealTailL) > 1.0e-6f || std::abs(stealTailR) > 1.0e-6f)
        {
            stealTailL *= stealDecayCoeff;
            stealTailR *= stealDecayCoeff;
            outL += stealTailL;
            outR += stealTailR;
        }
        else
        {
            stealTailL = 0.0f;
            stealTailR = 0.0f;
        }

        if (!active)
            return;

        // 1. Smooth ADSR Amplitude Envelope
        switch (envStage)
        {
            case EnvStage::Attack:
            {
                const float atkSec = std::max(0.008f, p.attack);
                const float step = static_cast<float>(invSr) / atkSec;
                envVal += step;
                if (envVal >= 1.0f)
                {
                    envVal = 1.0f;
                    envStage = EnvStage::Decay;
                }
                break;
            }
            case EnvStage::Decay:
            {
                const float decSec = std::max(0.02f, p.decay);
                const float coeff = std::exp(-2.8f * static_cast<float>(invSr) / decSec);
                envVal = p.sustain + (envVal - p.sustain) * coeff;
                if (std::abs(envVal - p.sustain) < 0.001f)
                {
                    envVal = p.sustain;
                    envStage = EnvStage::Sustain;
                }
                break;
            }
            case EnvStage::Sustain:
            {
                envVal = p.sustain + (envVal - p.sustain) * sustainCoeff;
                break;
            }
            case EnvStage::Release:
            {
                const float relSec = std::max(0.025f, p.release);
                const float coeff = std::exp(-4.6f * static_cast<float>(invSr) / relSec);
                envVal *= coeff;
                if (envVal < 1.0e-4f)
                {
                    envVal = 0.0f;
                    lastOutL = 0.0f;
                    lastOutR = 0.0f;
                    envStage = EnvStage::Idle;
                    active = false;
                    releasing = false;
                    return;
                }
                break;
            }
            case EnvStage::FastRelease:
            {
                envVal *= fastRelCoeff;
                if (envVal < 1.0e-4f)
                {
                    envVal = 0.0f;
                    lastOutL = 0.0f;
                    lastOutR = 0.0f;
                    envStage = EnvStage::Idle;
                    active = false;
                    releasing = false;
                    return;
                }
                break;
            }
            case EnvStage::Idle:
            default:
                active = false;
                return;
        }

        // Smooth pitch portamento / legato glide
        if (std::abs(targetMidiNote - currentMidiNote) > 1.0e-4f)
        {
            const float glideSec = std::max(0.006f, p.glide);
            const float glideAlpha = 1.0f - std::exp(-5.0f * static_cast<float>(invSr) / glideSec);
            currentMidiNote += glideAlpha * (targetMidiNote - currentMidiNote);
        }

        noteAgeSec += static_cast<float>(invSr);

        // Expressive dynamics combining Velocity + CC1/Dynamics knob
        const float dyn = std::clamp(effDynamics * (0.42f + 0.58f * velocity), 0.05f, 1.0f);
        const float effEffort = std::clamp(p.effort * (0.35f + 0.78f * dyn), 0.04f, 1.0f);
        const float effSoftness = std::clamp(p.softness + (1.0f - dyn) * 0.22f, 0.04f, 0.96f);

        // Compute live Vowel XY modulation using smoothed base vowel coordinates
        float modVal = 0.0f;
        switch (p.vowelModSource)
        {
            case VowelModSource::Dynamics:  modVal = dyn; break;
            case VowelModSource::Envelope:  modVal = envVal; break;
            case VowelModSource::Lfo:       modVal = 0.5f * (1.0f + globalLfoSin); break;
            case VowelModSource::ModAndEnv: modVal = 0.55f * dyn + 0.45f * envVal; break;
        }

        const float effVX = std::clamp(smoothedVowelX + p.vowelModDepth * 0.44f * modVal, 0.0f, 1.0f);
        const float effVY = std::clamp(smoothedVowelY + p.vowelModDepth * 0.86f * modVal, 0.0f, 1.0f);
        outEffVowelX = effVX;
        outEffVowelY = effVY;

        const int singerCount = p.getSingerCount();
        const bool updateFormantsNow = (ctrlCounter == 0);
        if (++ctrlCounter >= 16)
            ctrlCounter = 0;

        // Base note frequency
        const double baseMidi = static_cast<double>(currentMidiNote) + static_cast<double>(pitchBendSemitones);
        const double baseFreq = 440.0 * std::pow(2.0, (baseMidi - 69.0) / 12.0);

        const float satbSeatBias = (p.voiceType == VoiceSection::AutoSATB)
                                       ? std::clamp((currentMidiNote - 60.0f) / 28.0f, -0.35f, 0.35f) * p.stageWidth
                                       : 0.0f;

        const float countNorm = 1.0f / std::sqrt(static_cast<float>(singerCount));
        const float dynGain = (0.18f + 0.82f * dyn * dyn) * envVal * countNorm * 0.42f;

        const float twoPiInvSr = 6.2831853f * static_cast<float>(invSr);
        const float spread = p.ensembleSpread;
        const float maxDetuneCents = (singerCount > 1) ? (3.5f + 14.5f * spread) : 0.0f;
        const float baseVibSemi = p.vibDepth * 0.38f * (0.60f + 0.40f * dyn);

        float sumL = 0.0f;
        float sumR = 0.0f;

        for (int s = 0; s < singerCount; ++s)
        {
            auto& sg = singers[static_cast<size_t>(s)];

            if (updateFormantsNow)
            {
                const float scatterAmt = (singerCount > 1) ? (0.028f + 0.045f * spread) : 0.0f;
                const float scatterMult = 1.0f + sg.tractScatterNorm * scatterAmt;
                const auto fp = VowelDatabase::computeEffectiveFormants(
                    effVX, effVY, p.voiceType, currentMidiNote, smoothedTractShift, effEffort, scatterMult);
                sg.formants.update(fp);
            }

            const float delaySec = std::max(0.02f, p.vibDelay * sg.vibDelayScale);
            float vibBloom = 0.0f;
            if (noteAgeSec > delaySec * 0.35f)
            {
                const float u = std::clamp((noteAgeSec - delaySec * 0.35f) / (delaySec * 0.95f + 0.25f), 0.0f, 1.0f);
                vibBloom = u * u * (3.0f - 2.0f * u);
            }

            sg.vibPhase += static_cast<double>(p.vibRate * sg.vibRateScale * twoPiInvSr);
            if (sg.vibPhase >= 6.283185307179586)
                sg.vibPhase -= 6.283185307179586;

            sg.driftPhase += static_cast<double>(sg.driftRateHz * twoPiInvSr);
            if (sg.driftPhase >= 6.283185307179586)
                sg.driftPhase -= 6.283185307179586;

            const float vibSemi = static_cast<float>(std::sin(sg.vibPhase)) * baseVibSemi * vibBloom;
            const float driftCents = static_cast<float>(std::sin(sg.driftPhase)) * (1.8f + 4.5f * spread);
            const float totalSemi = vibSemi + (sg.detuneNorm * maxDetuneCents + driftCents) * 0.01f;

            const double singerFreq = baseFreq * std::pow(2.0, static_cast<double>(totalSemi) / 12.0);

            const float exc = sg.glottal.process(singerFreq, effSoftness, effEffort, p.breath, p.whisper);
            const float vocal = sg.formants.process(exc);

            // Cached equal-power stereo placement across choir loft
            const float pan = std::clamp(sg.panPos * p.stageWidth * 0.88f + satbSeatBias, -0.95f, 0.95f);
            if (std::abs(pan - sg.cachedPan) > 1.0e-4f)
            {
                sg.cachedPan = pan;
                const float angle = (pan * 0.5f + 0.5f) * 1.57079633f;
                sg.cachedPanL = std::cos(angle);
                sg.cachedPanR = std::sin(angle);
            }
            sumL += vocal * sg.cachedPanL;
            sumR += vocal * sg.cachedPanR;
        }

        lastOutL = sumL * dynGain;
        lastOutR = sumR * dynGain;
        outL += lastOutL;
        outR += lastOutR;
    }

private:
    double sr = 48000.0;
    double invSr = 1.0 / 48000.0;
    int voiceIndex = 0;

    float sustainCoeff = 0.99975f;
    float fastRelCoeff = 0.9716f;
    float stealDecayCoeff = 0.9716f;

    bool active = false;
    bool releasing = false;
    EnvStage envStage = EnvStage::Idle;
    float envVal = 0.0f;
    int midiNote = 60;
    float currentMidiNote = 60.0f;
    float targetMidiNote = 60.0f;
    float velocity = 0.8f;
    float noteAgeSec = 0.0f;
    uint64_t ageSamples = 0;
    int ctrlCounter = 0;
    float lastOutL = 0.0f;
    float lastOutR = 0.0f;
    float stealTailL = 0.0f;
    float stealTailR = 0.0f;

    std::array<VirtualSinger, kMaxSingers> singers;
};

} // namespace choirx
