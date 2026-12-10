#pragma once

#include "WorldParameters.h"
#include "dsp/CimbalomVoice.h"
#include "dsp/DudukVoice.h"
#include "dsp/ErhuVoice.h"
#include "dsp/OudVoice.h"
#include "dsp/PluckedExoticVoice.h"
#include "dsp/ShakuhachiVoice.h"
#include "dsp/WorldReverb.h"
#include "dsp/WorldScales.h"

#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>

namespace worldx
{

constexpr int kMaxVoices = 8;
constexpr int kScopeSize = 256;
constexpr int kSpectrumBands = 24;

// Real-time lock-free UI visualization snapshot
struct VisualizerSnapshot
{
    std::array<float, kScopeSize> waveform{};
    std::array<float, kSpectrumBands> spectrum{};
    float meterL = 0.0f;
    float meterR = 0.0f;
    float excitationLevel = 0.0f;
    float jawariLevel = 0.0f;
    float droneLevel = 0.0f;
    int activeVoices = 0;
    int lastNote = 62;
    float lastFreqHz = 293.66f;
    std::array<bool, 128> heldNotes{};
};

class WorldEngine
{
public:
    void prepare(double sr)
    {
        sampleRate = static_cast<float>(std::max(8000.0, sr));
        for (auto& v : voices)
            v.prepare(sampleRate);

        tanpura.prepare(sampleRate);
        space.prepare(sampleRate);

        // 24 logarithmic resonant spectrum analyzer filters (90 Hz -> 9 kHz)
        for (int b = 0; b < kSpectrumBands; ++b)
        {
            const float t = static_cast<float>(b) / static_cast<float>(kSpectrumBands - 1);
            const float fc = 90.0f * std::pow(100.0f, t);
            specFilters[static_cast<size_t>(b)].setBandpass(fc, 3.2f, sampleRate);
            specEnv[static_cast<size_t>(b)] = 0.0f;
        }

        // Precompute SR-invariant meter / spectrum smoothing & master gain smoothing
        specAtkCoeff = 1.0f - std::exp(-1.0f / (0.00014f * sampleRate));
        specRelCoeff = std::exp(-1.0f / (0.0139f * sampleRate));
        meterAtkCoeff = 1.0f - std::exp(-1.0f / (0.000105f * sampleRate));
        meterRelCoeff = std::exp(-1.0f / (0.026f * sampleRate));
        excMeterCoeff = 1.0f - std::exp(-1.0f / (0.0052f * sampleRate));
        masterGainSmoothCoeff = 1.0f - std::exp(-1.0f / (0.010f * sampleRate));

        reset();
    }

    void reset() noexcept
    {
        for (auto& v : voices)
            v.reset();
        tanpura.reset();
        space.reset();
        sustainPedal = false;
        pitchBendSemitones = 0.0f;
        modWheel = 0.0f;
        noteOrderCounter = 0;
        activeNoteStackCount = 0;
        heldNotes.fill(false);
        scopePos = 0;
        scopeBuf.fill(0.0f);
        for (auto& f : specFilters)
            f.reset();
        specEnv.fill(0.0f);
        envMeterL = envMeterR = 0.0f;
        excMeter = jawariMeter = 0.0f;
        lastNote = 62;
        lastFreqHz = 293.66f;
        lastMasterGainDb = -999.0f;
        targetMasterGain = 1.0f;
        smoothedMasterGain = 1.0f;
        masterGainSeeded = false;
    }

    // Smooth release of all sounding notes (used for MIDI CC120/CC123 AllNotesOff/AllSoundOff)
    void allNotesOff() noexcept
    {
        sustainPedal = false;
        activeNoteStackCount = 0;
        heldNotes.fill(false);
        for (auto& v : voices)
        {
            v.sustained = false;
            v.release();
        }
    }

    void setParams(const SynthParams& p) noexcept
    {
        if (p.instrument != params.instrument)
        {
            // Cleanly silence voices from previous instrument engine
            for (auto& v : voices)
                v.reset();
            activeNoteStackCount = 0;
        }
        params = p;
    }

    const SynthParams& getParams() const noexcept { return params; }

    void noteOn(int midiNote, float velocity) noexcept
    {
        if (midiNote < 0 || midiNote > 127)
            return;

        heldNotes[static_cast<size_t>(midiNote)] = true;
        const float vel = dsp::clampf(velocity, 0.05f, 1.0f);
        const float freq = dsp::midiToWorldFreq(midiNote, params.scale, params.rootNote, pitchBendSemitones);
        lastNote = midiNote;
        lastFreqHz = freq;

        // Track mono legato stack
        pushNoteStack(midiNote, vel);

        if (params.legatoMode)
        {
            auto& v = voices[0];
            const bool isLegato = v.isActive() && activeNoteStackCount > 1;
            v.trigger(params.instrument, 0, midiNote, freq, vel, isLegato, effectiveParams());
            return;
        }

        // Polyphonic voice allocation (reuse same note, or free slot, or oldest slot)
        int chosen = -1;
        for (int i = 0; i < kMaxVoices; ++i)
        {
            if (voices[i].isActive() && voices[i].midiNote == midiNote)
            {
                chosen = i;
                break;
            }
        }
        if (chosen < 0)
        {
            for (int i = 0; i < kMaxVoices; ++i)
            {
                if (!voices[i].isActive())
                {
                    chosen = i;
                    break;
                }
            }
        }
        if (chosen < 0)
        {
            uint64_t oldest = UINT64_MAX;
            chosen = 0;
            for (int i = 0; i < kMaxVoices; ++i)
            {
                if (voices[i].order < oldest)
                {
                    oldest = voices[i].order;
                    chosen = i;
                }
            }
        }

        voices[static_cast<size_t>(chosen)].order = ++noteOrderCounter;
        voices[static_cast<size_t>(chosen)].sustained = false;
        voices[static_cast<size_t>(chosen)].trigger(params.instrument, chosen, midiNote, freq, vel, false, effectiveParams());
    }

    void noteOff(int midiNote) noexcept
    {
        if (midiNote < 0 || midiNote > 127)
            return;

        heldNotes[static_cast<size_t>(midiNote)] = false;
        removeNoteStack(midiNote);

        if (params.legatoMode)
        {
            if (activeNoteStackCount > 0)
            {
                const int prevNote = noteStack[activeNoteStackCount - 1];
                const float prevVel = noteStackVel[activeNoteStackCount - 1];
                const float freq = dsp::midiToWorldFreq(prevNote, params.scale, params.rootNote, pitchBendSemitones);
                lastNote = prevNote;
                lastFreqHz = freq;
                voices[0].trigger(params.instrument, 0, prevNote, freq, prevVel, true, effectiveParams());
            }
            else if (!sustainPedal)
            {
                voices[0].release();
            }
            else
            {
                voices[0].sustained = true;
            }
            return;
        }

        for (auto& v : voices)
        {
            if (v.isActive() && v.midiNote == midiNote)
            {
                if (sustainPedal)
                    v.sustained = true;
                else
                    v.release();
            }
        }
    }

    void setModWheel(float normalized01) noexcept
    {
        modWheel = dsp::clampf(normalized01, 0.0f, 1.0f);
    }

    void setPitchBend(float semitones) noexcept
    {
        pitchBendSemitones = dsp::clampf(semitones, -12.0f, 12.0f);
        for (auto& v : voices)
        {
            if (v.isActive())
            {
                const float f = dsp::midiToWorldFreq(v.midiNote, params.scale, params.rootNote, pitchBendSemitones);
                v.updateFreq(f);
            }
        }
    }

    void setSustainPedal(bool down) noexcept
    {
        sustainPedal = down;
        if (!down)
        {
            for (auto& v : voices)
            {
                if (v.sustained)
                {
                    v.sustained = false;
                    v.release();
                }
            }
        }
    }

    void processSample(float& outL, float& outR) noexcept
    {
        const SynthParams eff = effectiveParams();

        float sumL = 0.0f;
        float sumR = 0.0f;
        float voiceExc = 0.0f;
        float voiceJawari = 0.0f;
        int activeCount = 0;

        for (int i = 0; i < kMaxVoices; ++i)
        {
            auto& v = voices[static_cast<size_t>(i)];
            if (!v.isActive())
                continue;

            ++activeCount;
            float mExc = 0.0f;
            float mJaw = 0.0f;
            const float s = v.process(eff, mExc, mJaw);

            // Hoisted static stereo pan gains (computed once in trigger() -> zero per-sample cos/sin!)
            sumL += s * v.panGainL;
            sumR += s * v.panGainR;

            voiceExc = std::max(voiceExc, mExc);
            voiceJawari = std::max(voiceJawari, mJaw);
        }

        // Gentle polyphony headroom scaling
        const float polyScale = (activeCount > 1) ? (1.0f / std::sqrt(1.0f + 0.38f * static_cast<float>(activeCount - 1))) : 1.0f;
        sumL *= polyScale;
        sumR *= polyScale;

        // Acoustic Tanpura / Desert Drone companion
        float droneL = 0.0f, droneR = 0.0f;
        tanpura.process(droneL, droneR, eff.droneLevel, eff.rootNote, eff.jawari);

        float mixL = sumL + droneL;
        float mixR = sumR + droneR;

        // Lush Canyon / Temple / Chamber FDN Reverb + Stereo Ping-Pong Echo
        space.process(mixL, mixR,
                      eff.reverbMix, eff.reverbDecay, eff.spaceType,
                      eff.echoMix, eff.echoTime, eff.echoFeedback);

        // Master output gain (hoisted pow(10, dB/20) + per-sample smoothing!) + gentle analog-style soft limiter
        const float clampedGainDb = dsp::clampf(eff.masterGainDb, -24.0f, 12.0f);
        if (std::abs(clampedGainDb - lastMasterGainDb) > 1.0e-4f || !masterGainSeeded)
        {
            lastMasterGainDb = clampedGainDb;
            targetMasterGain = std::pow(10.0f, clampedGainDb * 0.05f);
            if (!masterGainSeeded)
            {
                smoothedMasterGain = targetMasterGain;
                masterGainSeeded = true;
            }
        }
        smoothedMasterGain += (targetMasterGain - smoothedMasterGain) * masterGainSmoothCoeff;
        outL = dsp::flushDenormal(dsp::softClip(mixL * smoothedMasterGain * 0.92f));
        outR = dsp::flushDenormal(dsp::softClip(mixR * smoothedMasterGain * 0.92f));

        // Telemetry updates for centerpiece Acoustic Body & Excitation Visualizer
        const float mono = 0.5f * (outL + outR);
        scopeBuf[static_cast<size_t>(scopePos)] = mono;
        scopePos = (scopePos + 1) & (kScopeSize - 1);

        const float absL = std::abs(outL);
        const float absR = std::abs(outR);
        const bool audioIdle = (activeCount == 0 && absL < 1.0e-6f && absR < 1.0e-6f && eff.droneLevel < 0.001f);

        // Gate 24-band UI spectrum analyzer when audio is idle (zero wasted biquad CPU on silence!)
        if (!audioIdle)
        {
            for (int b = 0; b < kSpectrumBands; ++b)
            {
                const float v = std::abs(specFilters[static_cast<size_t>(b)].process(mono));
                float& e = specEnv[static_cast<size_t>(b)];
                e = (v > e) ? (e + specAtkCoeff * (v - e)) : dsp::flushDenormal(e * specRelCoeff);
            }
        }
        else
        {
            for (int b = 0; b < kSpectrumBands; ++b)
                specEnv[static_cast<size_t>(b)] = dsp::flushDenormal(specEnv[static_cast<size_t>(b)] * specRelCoeff);
        }

        envMeterL = (absL > envMeterL) ? (envMeterL + meterAtkCoeff * (absL - envMeterL)) : dsp::flushDenormal(envMeterL * meterRelCoeff);
        envMeterR = (absR > envMeterR) ? (envMeterR + meterAtkCoeff * (absR - envMeterR)) : dsp::flushDenormal(envMeterR * meterRelCoeff);
        excMeter = dsp::flushDenormal(excMeter + excMeterCoeff * (voiceExc - excMeter));
        jawariMeter = dsp::flushDenormal(jawariMeter + excMeterCoeff * (voiceJawari - jawariMeter));
        lastActiveVoices = activeCount;
    }

    VisualizerSnapshot captureSnapshot() const noexcept
    {
        VisualizerSnapshot snap;
        for (int i = 0; i < kScopeSize; ++i)
            snap.waveform[static_cast<size_t>(i)] = scopeBuf[static_cast<size_t>((scopePos + i) & (kScopeSize - 1))];
        snap.spectrum = specEnv;
        snap.meterL = envMeterL;
        snap.meterR = envMeterR;
        snap.excitationLevel = excMeter;
        snap.jawariLevel = jawariMeter;
        snap.droneLevel = params.droneLevel;
        snap.activeVoices = lastActiveVoices;
        snap.lastNote = lastNote;
        snap.lastFreqHz = lastFreqHz;
        snap.heldNotes = heldNotes;
        return snap;
    }

private:
    struct VoiceSlot
    {
        InstrumentType currentInstrument = InstrumentType::Duduk;
        int midiNote = 60;
        bool sustained = false;
        uint64_t order = 0;
        float panGainL = 0.70710678f;
        float panGainR = 0.70710678f;

        dsp::DudukVoice duduk;
        dsp::ShakuhachiVoice shakuhachi;
        dsp::ErhuVoice erhu;
        dsp::OudVoice oud;
        dsp::PluckedExoticVoice kotoSitar;
        dsp::CimbalomVoice cimbalom;

        void prepare(float sr)
        {
            duduk.prepare(sr);
            shakuhachi.prepare(sr);
            erhu.prepare(sr);
            oud.prepare(sr);
            kotoSitar.prepare(sr);
            cimbalom.prepare(sr);
        }

        void reset() noexcept
        {
            duduk.reset();
            shakuhachi.reset();
            erhu.reset();
            oud.reset();
            kotoSitar.reset();
            cimbalom.reset();
            sustained = false;
        }

        bool isActive() const noexcept
        {
            switch (currentInstrument)
            {
                case InstrumentType::Duduk:      return duduk.isActive();
                case InstrumentType::Shakuhachi: return shakuhachi.isActive();
                case InstrumentType::Erhu:       return erhu.isActive();
                case InstrumentType::Oud:        return oud.isActive();
                case InstrumentType::KotoSitar:  return kotoSitar.isActive();
                case InstrumentType::Cimbalom:   return cimbalom.isActive();
                default:                         return false;
            }
        }

        void trigger(InstrumentType inst, int voiceIdx, int note, float freq, float vel, bool legato, const SynthParams& p) noexcept
        {
            if (currentInstrument != inst)
            {
                reset();
                currentInstrument = inst;
            }
            midiNote = note;

            // Precompute stereo pan gains once per note trigger (hoists cos/sin out of sample loop)
            const float notePan = dsp::clampf((static_cast<float>(note) - 60.0f) * 0.012f, -0.28f, 0.28f);
            const float voicePan = (voiceIdx % 2 == 0 ? -0.08f : 0.08f);
            const float pan = dsp::clampf(0.5f + notePan + voicePan, 0.18f, 0.82f);
            panGainL = std::cos(pan * dsp::kPi * 0.5f);
            panGainR = std::sin(pan * dsp::kPi * 0.5f);

            switch (inst)
            {
                case InstrumentType::Duduk:
                {
                    dsp::DudukVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, p.vibratoDepth, p.vibratoRate, p.glideSec};
                    duduk.noteOn(freq, vel, legato, vp);
                    break;
                }
                case InstrumentType::Shakuhachi:
                {
                    dsp::ShakuhachiVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, p.vibratoDepth, p.vibratoRate, p.glideSec};
                    shakuhachi.noteOn(freq, vel, legato, vp);
                    break;
                }
                case InstrumentType::Erhu:
                {
                    dsp::ErhuVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, p.vibratoDepth, p.vibratoRate, p.glideSec};
                    erhu.noteOn(freq, vel, legato, vp);
                    break;
                }
                case InstrumentType::Oud:
                {
                    dsp::OudVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, p.vibratoDepth, p.vibratoRate, p.glideSec};
                    oud.noteOn(freq, vel, legato, vp);
                    break;
                }
                case InstrumentType::KotoSitar:
                {
                    dsp::PluckedExoticVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, p.sympathetic, p.vibratoDepth, p.vibratoRate, p.scale, p.rootNote};
                    kotoSitar.noteOn(freq, vel, legato, vp);
                    break;
                }
                case InstrumentType::Cimbalom:
                {
                    dsp::CimbalomVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, 0.25f};
                    cimbalom.noteOn(freq, vel, legato, vp);
                    break;
                }
                default:
                    break;
            }
        }

        void updateFreq(float freq) noexcept
        {
            switch (currentInstrument)
            {
                case InstrumentType::Duduk:      duduk.setTargetFrequency(freq); break;
                case InstrumentType::Shakuhachi: shakuhachi.setTargetFrequency(freq); break;
                case InstrumentType::Erhu:       erhu.setTargetFrequency(freq); break;
                case InstrumentType::Oud:        oud.setTargetFrequency(freq); break;
                case InstrumentType::KotoSitar:  kotoSitar.setTargetFrequency(freq); break;
                case InstrumentType::Cimbalom:   cimbalom.setTargetFrequency(freq); break;
                default: break;
            }
        }

        void release() noexcept
        {
            switch (currentInstrument)
            {
                case InstrumentType::Duduk:      duduk.noteOff(); break;
                case InstrumentType::Shakuhachi: shakuhachi.noteOff(); break;
                case InstrumentType::Erhu:       erhu.noteOff(); break;
                case InstrumentType::Oud:        oud.noteOff(); break;
                case InstrumentType::KotoSitar:  kotoSitar.noteOff(); break;
                case InstrumentType::Cimbalom:   cimbalom.noteOff(); break;
                default: break;
            }
        }

        float process(const SynthParams& p, float& outExc, float& outJawari) noexcept
        {
            switch (currentInstrument)
            {
                case InstrumentType::Duduk:
                {
                    dsp::DudukVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, p.vibratoDepth, p.vibratoRate, p.glideSec};
                    const float y = duduk.process(vp);
                    outExc = duduk.getBreathMeter();
                    outJawari = p.jawari * outExc;
                    return y;
                }
                case InstrumentType::Shakuhachi:
                {
                    dsp::ShakuhachiVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, p.vibratoDepth, p.vibratoRate, p.glideSec};
                    const float y = shakuhachi.process(vp);
                    outExc = shakuhachi.getBreathMeter();
                    outJawari = p.jawari * outExc;
                    return y;
                }
                case InstrumentType::Erhu:
                {
                    dsp::ErhuVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, p.vibratoDepth, p.vibratoRate, p.glideSec};
                    const float y = erhu.process(vp);
                    outExc = erhu.getBowMeter();
                    outJawari = p.bodyRes * outExc;
                    return y;
                }
                case InstrumentType::Oud:
                {
                    dsp::OudVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, p.vibratoDepth, p.vibratoRate, p.glideSec};
                    const float y = oud.process(vp);
                    outExc = oud.getMeter();
                    outJawari = p.jawari * outExc;
                    return y;
                }
                case InstrumentType::KotoSitar:
                {
                    dsp::PluckedExoticVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, p.sympathetic, p.vibratoDepth, p.vibratoRate, p.scale, p.rootNote};
                    const float y = kotoSitar.process(vp);
                    outExc = std::min(1.0f, std::abs(y) * 2.4f);
                    outJawari = kotoSitar.getJawariMeter();
                    return y;
                }
                case InstrumentType::Cimbalom:
                {
                    dsp::CimbalomVoice::Params vp{p.expression, p.exciter, p.bodyRes, p.jawari, 0.25f};
                    const float y = cimbalom.process(vp);
                    outExc = cimbalom.getMeter();
                    outJawari = p.jawari * outExc;
                    return y;
                }
                default:
                    return 0.0f;
            }
        }
    };

    SynthParams effectiveParams() const noexcept
    {
        SynthParams eff = params;
        // CC1 ModWheel dynamically boosts breath/bow expression and vibrato depth smoothly
        if (modWheel > 0.001f)
        {
            eff.expression = dsp::clampf(eff.expression * 0.65f + modWheel * 0.55f, 0.1f, 1.0f);
            eff.vibratoDepth = dsp::clampf(eff.vibratoDepth + modWheel * 0.25f, 0.0f, 1.0f);
        }
        return eff;
    }

    void pushNoteStack(int note, float vel) noexcept
    {
        removeNoteStack(note);
        if (activeNoteStackCount < 16)
        {
            noteStack[static_cast<size_t>(activeNoteStackCount)] = note;
            noteStackVel[static_cast<size_t>(activeNoteStackCount)] = vel;
            ++activeNoteStackCount;
        }
    }

    void removeNoteStack(int note) noexcept
    {
        for (int i = 0; i < activeNoteStackCount; ++i)
        {
            if (noteStack[static_cast<size_t>(i)] == note)
            {
                for (int j = i; j < activeNoteStackCount - 1; ++j)
                {
                    noteStack[static_cast<size_t>(j)] = noteStack[static_cast<size_t>(j + 1)];
                    noteStackVel[static_cast<size_t>(j)] = noteStackVel[static_cast<size_t>(j + 1)];
                }
                --activeNoteStackCount;
                break;
            }
        }
    }

    float sampleRate = 48000.0f;
    SynthParams params;
    std::array<VoiceSlot, kMaxVoices> voices;
    dsp::TanpuraDrone tanpura;
    dsp::WorldSpaceProcessor space;

    bool sustainPedal = false;
    float pitchBendSemitones = 0.0f;
    float modWheel = 0.0f;
    uint64_t noteOrderCounter = 0;

    std::array<int, 16> noteStack{};
    std::array<float, 16> noteStackVel{};
    int activeNoteStackCount = 0;

    std::array<bool, 128> heldNotes{};
    std::array<float, kScopeSize> scopeBuf{};
    int scopePos = 0;
    std::array<dsp::Biquad, kSpectrumBands> specFilters;
    std::array<float, kSpectrumBands> specEnv{};

    float envMeterL = 0.0f, envMeterR = 0.0f;
    float excMeter = 0.0f, jawariMeter = 0.0f;
    int lastActiveVoices = 0;
    int lastNote = 62;
    float lastFreqHz = 293.66f;

    // Precomputed SR-invariant telemetry & master gain smoothers
    float specAtkCoeff = 0.14f, specRelCoeff = 0.9985f;
    float meterAtkCoeff = 0.18f, meterRelCoeff = 0.9992f;
    float excMeterCoeff = 0.004f;
    float masterGainSmoothCoeff = 0.002f;
    float lastMasterGainDb = -999.0f;
    float targetMasterGain = 1.0f;
    float smoothedMasterGain = 1.0f;
    bool masterGainSeeded = false;
};

} // namespace worldx
