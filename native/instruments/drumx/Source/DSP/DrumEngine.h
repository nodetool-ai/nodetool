#pragma once

#include "DrumVoice.h"
#include "KickVoice.h"
#include "SnareVoice.h"
#include "ClapVoice.h"
#include "CymbalVoice.h"
#include "TomVoice.h"
#include "RoomReverb.h"
#include "MasterBus.h"

#include <array>
#include <atomic>
#include <memory>

namespace drumx {

struct KitPreset {
    const char* name;
    std::array<VoiceParams, NumVoices> voices;
    RoomReverb::Params room;
    MasterBus::Params master;
    float hihatPedal = 0.74f; // 0 = loose/sloshy .. 1 = tight/clamped
};

struct StepCell {
    bool active = false;
    float velocity = 0.85f; // 0.15 .. 1.0
    bool flam = false;      // Adds physical 24ms ghost flam grace-note!
};

struct GroovePattern {
    static constexpr int kNumSteps = 16;
    const char* name = "Custom";
    float defaultBpm = 110.0f;
    float defaultSwing = 0.0f; // 0.0 = straight 50%, 0.5 = 66% triplet swing
    std::array<std::array<StepCell, kNumSteps>, NumVoices> steps{};
};

// Complete 8-Voice Physical Drum Machine Engine + Sample-Accurate Groove Sequencer
class DrumEngine {
public:
    static constexpr int kScopeSize = 1024;
    static constexpr int kNumKitPresets = 6;
    static constexpr int kNumPatternPresets = 6;

    DrumEngine() {
        auto kv = std::make_unique<KickVoice>();
        auto sv = std::make_unique<SnareVoice>();
        auto cl = std::make_unique<ClapVoice>();
        auto ch = std::make_unique<CymbalVoice>(CymbalVoice::Mode::ClosedHat);
        auto oh = std::make_unique<CymbalVoice>(CymbalVoice::Mode::OpenHat);
        auto lt = std::make_unique<TomVoice>(92.0f);
        auto ht = std::make_unique<TomVoice>(142.0f);
        auto cy = std::make_unique<CymbalVoice>(CymbalVoice::Mode::RideCrash);

        kickVoicePtr  = kv.get();
        snareVoicePtr = sv.get();
        closedHatPtr  = ch.get();
        lowTomPtr     = lt.get();
        highTomPtr    = ht.get();

        voices[Kick]      = std::move(kv);
        voices[Snare]     = std::move(sv);
        voices[Clap]      = std::move(cl);
        voices[ClosedHat] = std::move(ch);
        voices[OpenHat]   = std::move(oh);
        voices[LowTom]    = std::move(lt);
        voices[HighTom]   = std::move(ht);
        voices[Cymbal]    = std::move(cy);

        for (int i = 0; i < NumVoices; ++i) {
            voices[i]->setVoiceIndex(i);
        }

        initKitPresets();
        initPatternPresets();
        loadKitPreset(0);
        loadPatternPreset(0);
    }

    void prepare(float sampleRate) {
        sr = std::max(sampleRate, 8000.0f);
        meterDecayCoeff = std::exp(-1.0f / (0.038f * sr));
        sendSmoothCoeff = std::exp(-1.0f / (0.010f * sr));
        for (int i = 0; i < NumVoices; ++i) {
            voices[i]->prepare(sr);
        }
        room.prepare(sr);
        master.prepare(sr);
        prepareOverheads(sr);
        reset();
    }

    void reset() {
        for (int i = 0; i < NumVoices; ++i) {
            voices[i]->reset();
            smRoomSend[i] = voiceParams[i].roomSend;
        }
        room.reset();
        master.reset();
        ohBufL.fill(0.0f);
        ohBufR.fill(0.0f);
        ohWriteIdx = 0;
        ohAirL = 0.0f;
        ohAirR = 0.0f;
        ohHpL.reset();
        ohHpR.reset();
        smOhMix = roomParams.mix;
        flamQueue.fill({ -1, 0, 0.0f });
        samplesUntilNextStep = 0.0;
        currentStep.store(0, std::memory_order_relaxed);
        seqResetPending.store(false, std::memory_order_relaxed);
        meterPeakL.store(0.0f, std::memory_order_relaxed);
        meterPeakR.store(0.0f, std::memory_order_relaxed);
        sendSmoothInit = false;
        lastDrumAirPressure = 0.0f;
        lastKickMono = 0.0f;
        lastSnareMono = 0.0f;
        lastLowTomMono = 0.0f;
        lastHighTomMono = 0.0f;
    }

    int getLatencySamples() const noexcept { return master.getLatencySamples(); }

    // Trigger a drum voice immediately (with optional physical choke group handling)
    void triggerVoice(int voiceIdx, float velocity) {
        if (voiceIdx < 0 || voiceIdx >= NumVoices) return;
        float v = clampf(velocity, 0.05f, 1.0f);

        // Hi-Hat choke group: Closed Hat physically chokes Open Hat!
        if (voiceIdx == ClosedHat) {
            voices[OpenHat]->choke(1.15f);
        }

        voices[voiceIdx]->trigger(v, voiceParams[voiceIdx]);
        padFlash[voiceIdx].store(1.0f, std::memory_order_relaxed);
    }

    // Trigger with optional acoustic flam grace note
    void triggerVoiceWithFlam(int voiceIdx, float velocity, bool flam) {
        if (!flam) {
            triggerVoice(voiceIdx, velocity);
            return;
        }
        // Grace note hits immediately at ~48% velocity, main hit lands 22ms later
        triggerVoice(voiceIdx, velocity * 0.48f);
        int delaySamp = static_cast<int>(0.022f * sr);
        for (auto& slot : flamQueue) {
            if (slot.voiceIdx < 0) {
                slot = { voiceIdx, delaySamp, velocity };
                break;
            }
        }
    }

    // Map GM MIDI notes to the 8 physical drum voices
    static int midiNoteToVoice(int note) noexcept {
        switch (note) {
            case 35: case 36: return Kick;
            case 37: case 38: case 40: return Snare;
            case 39: return Clap;
            case 42: case 44: return ClosedHat;
            case 46: return OpenHat;
            case 41: case 43: case 45: return LowTom;
            case 47: case 48: case 50: return HighTom;
            case 49: case 51: case 52: case 53: case 55: case 57: case 59: return Cymbal;
            default: return -1;
        }
    }

    // Render one stereo sample of the entire drum machine (including internal sequencer if playing)
    inline void processSample(float& outL, float& outR) noexcept {
        // 1. Advance internal groove sequencer
        if (seqPlaying.load(std::memory_order_acquire)) {
            if (seqResetPending.exchange(false, std::memory_order_acq_rel)) {
                currentStep.store(0, std::memory_order_relaxed);
                samplesUntilNextStep = 0.0;
            }
            if (samplesUntilNextStep <= 0.0) {
                int step = currentStep.load(std::memory_order_relaxed);
                fireSequencerStep(step);

                // Compute next step duration with authentic swing timing
                double bpmVal = clampf(bpm.load(std::memory_order_relaxed), 50.0f, 220.0f);
                double baseStepSamples = (60.0 / bpmVal / 4.0) * static_cast<double>(sr);
                double sw = clampf(swing.load(std::memory_order_relaxed), 0.0f, 0.55f);
                // Even steps (0,2,4...) lengthen by +sw, odd offbeat 16ths shorten by -sw
                double stepFactor = ((step & 1) == 0) ? (1.0 + sw * 0.66) : (1.0 - sw * 0.66);
                samplesUntilNextStep += baseStepSamples * stepFactor;

                int nextStep = (step + 1) % GroovePattern::kNumSteps;
                currentStep.store(nextStep, std::memory_order_relaxed);
            }
            samplesUntilNextStep -= 1.0;
        }

        // 2. Process queued flam main hits
        for (auto& slot : flamQueue) {
            if (slot.voiceIdx >= 0) {
                if (--slot.samplesRemaining <= 0) {
                    int vIdx = slot.voiceIdx;
                    float vel = slot.velocity;
                    slot.voiceIdx = -1;
                    triggerVoice(vIdx, vel);
                }
            }
        }

        // 3. Check if any voice is soloed
        bool anySolo = false;
        for (int i = 0; i < NumVoices; ++i) {
            if (voiceParams[i].solo) { anySolo = true; break; }
        }

        // 4. Sum all 8 physical drum voices + sympathetic drum coupling + stereo overhead bleed
        if (!sendSmoothInit) {
            for (int i = 0; i < NumVoices; ++i) smRoomSend[i] = voiceParams[i].roomSend;
            smOhMix = roomParams.mix;
            sendSmoothInit = true;
        }
        const float oneMinusSend = 1.0f - sendSmoothCoeff;
        smOhMix += oneMinusSend * (roomParams.mix - smOhMix);
        float drySumL = 0.0f, drySumR = 0.0f;
        float roomSendL = 0.0f, roomSendR = 0.0f;

        // 4a. Sympathetic acoustic & stand coupling between Kick, Snare, LowTom, HighTom
        // Uses direct (non-sympathetic) outputs from previous sample (1-sample delay, zero feedback!)
        if (snareVoicePtr && std::fabs(lastDrumAirPressure) > 1.0e-5f) {
            snareVoicePtr->exciteSympathetic(lastDrumAirPressure, voiceParams[Snare]);
        }
        float toKickPressure = lastSnareMono * 0.22f + lastLowTomMono * 0.34f + lastHighTomMono * 0.20f;
        float toLowTomPressure = lastKickMono * 0.32f + lastSnareMono * 0.26f + lastHighTomMono * 0.28f;
        float toHighTomPressure = lastKickMono * 0.34f + lastSnareMono * 0.30f + lastLowTomMono * 0.26f;

        if (kickVoicePtr && std::fabs(toKickPressure) > 1.0e-5f) {
            kickVoicePtr->exciteSympathetic(toKickPressure, voiceParams[Kick]);
        }
        if (lowTomPtr && std::fabs(toLowTomPressure) > 1.0e-5f) {
            lowTomPtr->exciteSympathetic(toLowTomPressure, voiceParams[LowTom]);
        }
        if (highTomPtr && std::fabs(toHighTomPressure) > 1.0e-5f) {
            highTomPtr->exciteSympathetic(toHighTomPressure, voiceParams[HighTom]);
        }

        float sympSnareFeed = 0.0f;
        float curKickM = 0.0f, curSnareM = 0.0f, curLowTomM = 0.0f, curHighTomM = 0.0f;
        const bool overheadsOn = (smOhMix > 1.0e-4f);

        for (int i = 0; i < NumVoices; ++i) {
            smRoomSend[i] += oneMinusSend * (voiceParams[i].roomSend - smRoomSend[i]);
            bool audible = anySolo ? voiceParams[i].solo : !voiceParams[i].muted;
            float vL = 0.0f, vR = 0.0f;
            voices[i]->processSample(voiceParams[i], vL, vR);
            if (audible) {
                drySumL += vL;
                drySumR += vR;
                const float rs = smRoomSend[i];
                roomSendL += vL * rs;
                roomSendR += vR * rs;

                const float vMono = 0.5f * (vL + vR);
                if (i == Kick)    { curKickM    = vMono; sympSnareFeed += vMono * 0.055f; }
                if (i == Snare)   { curSnareM   = vMono; }
                if (i == LowTom)  { curLowTomM  = vMono; sympSnareFeed += vMono * 0.095f; }
                if (i == HighTom) { curHighTomM = vMono; sympSnareFeed += vMono * 0.075f; }

                // Scatter-write drum into spaced stereo overhead pair with exact physical ITD + 1/r gain!
                if (overheadsOn && std::fabs(vMono) > 1.0e-7f) {
                    const size_t ui = static_cast<size_t>(i);
                    const float sigL = vMono * ohGainL[ui];
                    const float sigR = vMono * ohGainR[ui];
                    const int idxL0 = static_cast<int>(static_cast<unsigned>(ohWriteIdx + ohDelayIntL[ui]) & static_cast<unsigned>(kOhBufSize - 1));
                    const int idxL1 = static_cast<int>(static_cast<unsigned>(idxL0 + 1) & static_cast<unsigned>(kOhBufSize - 1));
                    ohBufL[static_cast<size_t>(idxL0)] += sigL * (1.0f - ohDelayFracL[ui]);
                    ohBufL[static_cast<size_t>(idxL1)] += sigL * ohDelayFracL[ui];

                    const int idxR0 = static_cast<int>(static_cast<unsigned>(ohWriteIdx + ohDelayIntR[ui]) & static_cast<unsigned>(kOhBufSize - 1));
                    const int idxR1 = static_cast<int>(static_cast<unsigned>(idxR0 + 1) & static_cast<unsigned>(kOhBufSize - 1));
                    ohBufR[static_cast<size_t>(idxR0)] += sigR * (1.0f - ohDelayFracR[ui]);
                    ohBufR[static_cast<size_t>(idxR1)] += sigR * ohDelayFracR[ui];
                }
            }
        }
        lastDrumAirPressure = sympSnareFeed;
        lastKickMono = curKickM;
        lastSnareMono = curSnareM;
        lastLowTomMono = curLowTomM;
        lastHighTomMono = curHighTomM;

        // 4b. Mix in subtle sympathetic Kick & Tom shell/head resonance (non-recursive)
        if (!anySolo) {
            float sL = 0.0f, sR = 0.0f;
            if (kickVoicePtr && !voiceParams[Kick].muted) {
                kickVoicePtr->processSympathetic(voiceParams[Kick], sL, sR);
                drySumL += sL; drySumR += sR;
            }
            if (lowTomPtr && !voiceParams[LowTom].muted) {
                lowTomPtr->processSympathetic(voiceParams[LowTom], sL, sR);
                drySumL += sL; drySumR += sR;
            }
            if (highTomPtr && !voiceParams[HighTom].muted) {
                highTomPtr->processSympathetic(voiceParams[HighTom], sL, sR);
                drySumL += sL; drySumR += sR;
            }
        }

        // 4c. Read stereo overhead pair with air absorption LPF & distance proximity HPF
        float ohOutL = ohBufL[static_cast<size_t>(ohWriteIdx)];
        float ohOutR = ohBufR[static_cast<size_t>(ohWriteIdx)];
        ohBufL[static_cast<size_t>(ohWriteIdx)] = 0.0f;
        ohBufR[static_cast<size_t>(ohWriteIdx)] = 0.0f;
        ohWriteIdx = static_cast<int>(static_cast<unsigned>(ohWriteIdx + 1) & static_cast<unsigned>(kOhBufSize - 1));

        if (overheadsOn || std::fabs(ohAirL) > 1.0e-7f || std::fabs(ohAirR) > 1.0e-7f) {
            ohAirL = flushDenormal(ohAirL + ohAirAlpha * (ohOutL - ohAirL));
            ohAirR = flushDenormal(ohAirR + ohAirAlpha * (ohOutR - ohAirR));
            float ohL = ohHpL.process(ohAirL);
            float ohR = ohHpR.process(ohAirR);
            // Subtle stereo overhead bleed scaled smoothly by room_mix (~-17 dB at Studio Maple 0.28)
            float ohLevel = 0.24f * std::sqrt(clampf(smOhMix, 0.0f, 1.0f));
            drySumL += ohL * ohLevel;
            drySumR += ohR * ohLevel;
        }

        // 5. True-Stereo Acoustic Room Mic Return
        float roomL = 0.0f, roomR = 0.0f;
        room.processSample(roomSendL, roomSendR, roomParams, roomL, roomR);

        float mixL = (drySumL + roomL) * 0.72f;
        float mixR = (drySumR + roomR) * 0.72f;

        // 6. Master Fatness & Glue Bus
        master.processSample(mixL, mixR, masterParams);

        outL = mixL;
        outR = mixR;

        // 7. Update oscilloscope ring buffer & SR-invariant meters (lock-free release/acquire)
        int wIdx = scopeWriteIdx.load(std::memory_order_relaxed);
        scopeBufL[static_cast<size_t>(wIdx)].store(outL, std::memory_order_relaxed);
        scopeBufR[static_cast<size_t>(wIdx)].store(outR, std::memory_order_relaxed);
        scopeWriteIdx.store(static_cast<int>(static_cast<unsigned>(wIdx + 1) & static_cast<unsigned>(kScopeSize - 1)), std::memory_order_release);

        float pL = flushDenormal(std::max(std::fabs(outL), meterPeakL.load(std::memory_order_relaxed) * meterDecayCoeff));
        float pR = flushDenormal(std::max(std::fabs(outR), meterPeakR.load(std::memory_order_relaxed) * meterDecayCoeff));
        meterPeakL.store(pL, std::memory_order_relaxed);
        meterPeakR.store(pR, std::memory_order_relaxed);
    }

    inline void processBlock(float* outL, float* outR, int numSamples) noexcept {
        for (int i = 0; i < numSamples; ++i) {
            float l = 0.0f, r = 0.0f;
            processSample(l, r);
            if (outL) outL[i] = l;
            if (outR) outR[i] = r;
        }
    }

    // Sequencer controls (thread-safe: never mutates audio-thread timing state directly)
    void setSequencerPlaying(bool play) noexcept {
        bool wasPlaying = seqPlaying.exchange(play, std::memory_order_acq_rel);
        if (play && !wasPlaying) {
            seqResetPending.store(true, std::memory_order_release);
        }
    }

    bool isSequencerPlaying() const noexcept { return seqPlaying.load(std::memory_order_relaxed); }
    int getCurrentStep() const noexcept { return currentStep.load(std::memory_order_relaxed); }
    void setBpm(float b) noexcept { bpm.store(clampf(b, 50.0f, 220.0f), std::memory_order_relaxed); }
    float getBpm() const noexcept { return bpm.load(std::memory_order_relaxed); }
    void setSwing(float s) noexcept { swing.store(clampf(s, 0.0f, 0.55f), std::memory_order_relaxed); }
    float getSwing() const noexcept { return swing.load(std::memory_order_relaxed); }

    // Presets
    const KitPreset& getKitPreset(int idx) const noexcept {
        return kitPresets[std::clamp(idx, 0, kNumKitPresets - 1)];
    }

    // Modulate hi-hat pedal pressure [0 = loose/sloshy .. 1 = tight/clamped]
    void setHiHatPedalPressure(float pressure) noexcept {
        hihatPedalPressure = clampf(pressure, 0.0f, 1.0f);
        if (closedHatPtr) {
            closedHatPtr->setPedalPressure(hihatPedalPressure);
        }
    }
    float getHiHatPedalPressure() const noexcept { return hihatPedalPressure; }

    void loadKitPreset(int idx) {
        const auto& preset = getKitPreset(idx);
        voiceParams = preset.voices;
        roomParams = preset.room;
        masterParams = preset.master;
        setHiHatPedalPressure(preset.hihatPedal);
        currentKitPreset = std::clamp(idx, 0, kNumKitPresets - 1);
    }

    const GroovePattern& getPatternPreset(int idx) const noexcept {
        return patternPresets[std::clamp(idx, 0, kNumPatternPresets - 1)];
    }

    void loadPatternPreset(int idx) noexcept {
        const auto& pat = getPatternPreset(idx);
        setPattern(pat);
        setBpm(pat.defaultBpm);
        setSwing(pat.defaultSwing);
        currentPatternPreset = std::clamp(idx, 0, kNumPatternPresets - 1);
    }

    void clearPattern() noexcept {
        const uint32_t emptyPacked = packStepCell(StepCell{});
        for (int v = 0; v < NumVoices; ++v) {
            for (int s = 0; s < GroovePattern::kNumSteps; ++s) {
                patternCells[static_cast<size_t>(v)][static_cast<size_t>(s)].store(emptyPacked, std::memory_order_release);
            }
        }
    }

    StepCell getStepCell(int voice, int step) const noexcept {
        if (voice < 0 || voice >= NumVoices || step < 0 || step >= GroovePattern::kNumSteps)
            return StepCell{};
        return unpackStepCell(patternCells[static_cast<size_t>(voice)][static_cast<size_t>(step)].load(std::memory_order_acquire));
    }

    void setStepCell(int voice, int step, const StepCell& cell) noexcept {
        if (voice < 0 || voice >= NumVoices || step < 0 || step >= GroovePattern::kNumSteps)
            return;
        patternCells[static_cast<size_t>(voice)][static_cast<size_t>(step)].store(packStepCell(cell), std::memory_order_release);
    }

    void setPattern(const GroovePattern& pat) noexcept {
        for (int v = 0; v < NumVoices; ++v) {
            for (int s = 0; s < GroovePattern::kNumSteps; ++s) {
                patternCells[static_cast<size_t>(v)][static_cast<size_t>(s)].store(
                    packStepCell(pat.steps[static_cast<size_t>(v)][static_cast<size_t>(s)]),
                    std::memory_order_release);
            }
        }
    }

    GroovePattern getPatternSnapshot() const noexcept {
        GroovePattern pat;
        for (int v = 0; v < NumVoices; ++v) {
            for (int s = 0; s < GroovePattern::kNumSteps; ++s) {
                pat.steps[static_cast<size_t>(v)][static_cast<size_t>(s)] = getStepCell(v, s);
            }
        }
        return pat;
    }

    // Accessors for parameters, meters, and scope (audio-thread owned params synced from APVTS)
    std::array<VoiceParams, NumVoices> voiceParams;
    RoomReverb::Params roomParams;
    MasterBus::Params masterParams;
    int currentKitPreset = 0;
    int currentPatternPreset = 0;

    float getMeterPeakL() const noexcept { return meterPeakL.load(std::memory_order_relaxed); }
    float getMeterPeakR() const noexcept { return meterPeakR.load(std::memory_order_relaxed); }
    float getGainReductionDb() const noexcept { return master.getGainReductionDb(); }
    float consumePadFlash(int voiceIdx) noexcept {
        if (voiceIdx < 0 || voiceIdx >= NumVoices) return 0.0f;
        float v = padFlash[voiceIdx].load(std::memory_order_relaxed);
        padFlash[voiceIdx].store(v * 0.84f, std::memory_order_relaxed);
        return v;
    }

    void copyScopeData(float* destL, float* destR, int count) const noexcept {
        int n = std::min(count, kScopeSize);
        int start = static_cast<int>(static_cast<unsigned>(scopeWriteIdx.load(std::memory_order_acquire) - n + kScopeSize) & static_cast<unsigned>(kScopeSize - 1));
        for (int i = 0; i < n; ++i) {
            int idx = (start + i) & (kScopeSize - 1);
            destL[i] = scopeBufL[static_cast<size_t>(idx)].load(std::memory_order_relaxed);
            destR[i] = scopeBufR[static_cast<size_t>(idx)].load(std::memory_order_relaxed);
        }
    }

private:
    static inline uint32_t packStepCell(const StepCell& c) noexcept {
        const uint32_t velQ = static_cast<uint32_t>(std::lround(clampf(c.velocity, 0.0f, 1.0f) * 65535.0f)) & 0xFFFFu;
        return (velQ << 16u) | (c.flam ? 2u : 0u) | (c.active ? 1u : 0u);
    }

    static inline StepCell unpackStepCell(uint32_t packed) noexcept {
        StepCell c;
        c.active = (packed & 1u) != 0u;
        c.flam = (packed & 2u) != 0u;
        c.velocity = static_cast<float>((packed >> 16u) & 0xFFFFu) * (1.0f / 65535.0f);
        return c;
    }

    struct FlamEvent {
        int voiceIdx = -1;
        int samplesRemaining = 0;
        float velocity = 0.8f;
    };

    void fireSequencerStep(int step) noexcept {
        if (step < 0 || step >= GroovePattern::kNumSteps) return;
        // Fire ClosedHat before OpenHat if both ever active
        for (int v = 0; v < NumVoices; ++v) {
            const StepCell cell = unpackStepCell(
                patternCells[static_cast<size_t>(v)][static_cast<size_t>(step)].load(std::memory_order_acquire));
            if (cell.active) {
                triggerVoiceWithFlam(v, cell.velocity, cell.flam);
            }
        }
    }

    void initKitPresets() {
        // 0: STUDIO MAPLE — Clean, fat, punchy close-mic'd + warm studio room acoustic kit
        {
            KitPreset k;
            k.name = "Studio Maple";
            k.voices[Kick]      = {  0.0f, 0.44f, 0.48f, 0.68f, 0.56f, 0.58f, 0.10f, 0.96f,  0.00f, 0.14f, false, false };
            k.voices[Snare]     = {  0.0f, 0.46f, 0.48f, 0.72f, 0.56f, 0.42f, 0.12f, 0.92f,  0.00f, 0.34f, false, false };
            k.voices[Clap]      = {  0.0f, 0.45f, 0.52f, 0.62f, 0.50f, 0.46f, 0.08f, 0.78f,  0.05f, 0.36f, false, false };
            k.voices[ClosedHat] = {  0.0f, 0.34f, 0.56f, 0.52f, 0.60f, 0.44f, 0.04f, 0.72f, -0.28f, 0.18f, false, false };
            k.voices[OpenHat]   = {  0.0f, 0.52f, 0.58f, 0.58f, 0.54f, 0.56f, 0.04f, 0.72f, -0.28f, 0.26f, false, false };
            k.voices[LowTom]    = { -1.0f, 0.58f, 0.38f, 0.68f, 0.52f, 0.56f, 0.08f, 0.88f,  0.38f, 0.32f, false, false };
            k.voices[HighTom]   = {  0.5f, 0.46f, 0.44f, 0.62f, 0.54f, 0.50f, 0.08f, 0.84f, -0.24f, 0.30f, false, false };
            k.voices[Cymbal]    = {  0.0f, 0.64f, 0.56f, 0.64f, 0.58f, 0.58f, 0.04f, 0.74f,  0.34f, 0.38f, false, false };
            k.room   = { 0.28f, 0.46f, 0.48f };
            k.master = { 0.26f, 0.28f, 0.62f, 0.12f, 0.30f, 0.90f };
            k.hihatPedal = 0.74f;
            kitPresets[0] = k;
        }

        // 1: BONHAM ROOM — Huge live stone room, deep resonant tuned drums, lively bus compression
        {
            KitPreset k = kitPresets[0];
            k.name = "Bonham Room";
            k.voices[Kick]      = { -1.5f, 0.60f, 0.42f, 0.80f, 0.46f, 0.52f, 0.16f, 0.98f,  0.00f, 0.42f, false, false };
            k.voices[Snare]     = { -2.0f, 0.66f, 0.52f, 0.78f, 0.64f, 0.62f, 0.18f, 0.94f,  0.00f, 0.64f, false, false };
            k.voices[LowTom]    = { -2.5f, 0.76f, 0.44f, 0.82f, 0.56f, 0.64f, 0.14f, 0.92f,  0.42f, 0.58f, false, false };
            k.voices[HighTom]   = { -1.0f, 0.66f, 0.48f, 0.74f, 0.56f, 0.58f, 0.14f, 0.88f, -0.30f, 0.54f, false, false };
            k.voices[Cymbal]    = { -1.0f, 0.80f, 0.52f, 0.80f, 0.48f, 0.70f, 0.08f, 0.78f,  0.38f, 0.60f, false, false };
            k.room   = { 0.50f, 0.76f, 0.34f };
            k.master = { 0.32f, 0.46f, 0.72f, 0.22f, 0.40f, 0.88f };
            k.hihatPedal = 0.52f;
            kitPresets[1] = k;
        }

        // 2: TIGHT FUNK — Dry wood booth, crisp high-tuned piccolo snare, razor-tight punch
        {
            KitPreset k = kitPresets[0];
            k.name = "Tight Funk";
            k.voices[Kick]      = {  1.5f, 0.28f, 0.58f, 0.56f, 0.66f, 0.62f, 0.08f, 0.94f,  0.00f, 0.08f, false, false };
            k.voices[Snare]     = {  3.5f, 0.28f, 0.64f, 0.74f, 0.72f, 0.50f, 0.10f, 0.92f,  0.00f, 0.16f, false, false };
            k.voices[Clap]      = {  1.5f, 0.30f, 0.62f, 0.56f, 0.38f, 0.34f, 0.08f, 0.78f,  0.08f, 0.18f, false, false };
            k.voices[ClosedHat] = {  2.0f, 0.22f, 0.66f, 0.46f, 0.72f, 0.36f, 0.04f, 0.72f, -0.32f, 0.10f, false, false };
            k.voices[OpenHat]   = {  2.0f, 0.38f, 0.64f, 0.52f, 0.64f, 0.46f, 0.04f, 0.70f, -0.32f, 0.14f, false, false };
            k.voices[LowTom]    = {  1.5f, 0.38f, 0.46f, 0.56f, 0.62f, 0.52f, 0.06f, 0.84f,  0.34f, 0.16f, false, false };
            k.voices[HighTom]   = {  2.5f, 0.32f, 0.52f, 0.52f, 0.64f, 0.48f, 0.06f, 0.82f, -0.22f, 0.16f, false, false };
            k.voices[Cymbal]    = {  1.5f, 0.52f, 0.62f, 0.32f, 0.82f, 0.44f, 0.04f, 0.72f,  0.30f, 0.20f, false, false };
            k.room   = { 0.16f, 0.24f, 0.64f };
            k.master = { 0.36f, 0.26f, 0.58f, 0.10f, 0.22f, 0.90f };
            k.hihatPedal = 0.88f;
            kitPresets[2] = k;
        }

        // 3: PUNCHY HIP-HOP — Chest-shaking deep sub kick, thick warm tape snare & clap
        {
            KitPreset k = kitPresets[0];
            k.name = "Punchy Hip-Hop";
            k.voices[Kick]      = { -2.5f, 0.64f, 0.34f, 0.88f, 0.42f, 0.68f, 0.22f, 1.00f,  0.00f, 0.10f, false, false };
            k.voices[Snare]     = { -3.0f, 0.38f, 0.36f, 0.66f, 0.62f, 0.28f, 0.24f, 0.94f,  0.00f, 0.24f, false, false };
            k.voices[Clap]      = { -1.5f, 0.42f, 0.44f, 0.76f, 0.60f, 0.50f, 0.18f, 0.84f,  0.00f, 0.28f, false, false };
            k.voices[ClosedHat] = { -1.0f, 0.26f, 0.48f, 0.54f, 0.56f, 0.38f, 0.10f, 0.68f, -0.22f, 0.12f, false, false };
            k.voices[OpenHat]   = { -1.0f, 0.46f, 0.50f, 0.60f, 0.48f, 0.52f, 0.10f, 0.70f, -0.22f, 0.18f, false, false };
            k.room   = { 0.22f, 0.34f, 0.68f };
            k.master = { 0.34f, 0.38f, 0.68f, 0.26f, 0.52f, 0.90f };
            k.hihatPedal = 0.82f;
            kitPresets[3] = k;
        }

        // 4: ARENA ROCK — Crisp beater attack, cannon snare, wide slamming toms & explosive crash
        {
            KitPreset k = kitPresets[0];
            k.name = "Arena Rock";
            k.voices[Kick]      = { -0.5f, 0.48f, 0.70f, 0.74f, 0.80f, 0.70f, 0.18f, 0.98f,  0.00f, 0.24f, false, false };
            k.voices[Snare]     = { -1.0f, 0.56f, 0.56f, 0.80f, 0.78f, 0.54f, 0.20f, 0.96f,  0.00f, 0.50f, false, false };
            k.voices[LowTom]    = { -2.0f, 0.66f, 0.48f, 0.80f, 0.68f, 0.68f, 0.16f, 0.92f,  0.54f, 0.44f, false, false };
            k.voices[HighTom]   = {  0.0f, 0.56f, 0.54f, 0.72f, 0.68f, 0.62f, 0.16f, 0.88f, -0.44f, 0.42f, false, false };
            k.voices[Cymbal]    = {  0.5f, 0.82f, 0.66f, 0.86f, 0.54f, 0.78f, 0.10f, 0.80f,  0.42f, 0.48f, false, false };
            k.room   = { 0.40f, 0.66f, 0.36f };
            k.master = { 0.38f, 0.42f, 0.72f, 0.20f, 0.38f, 0.88f };
            k.hihatPedal = 0.58f;
            kitPresets[4] = k;
        }

        // 5: ORGANIC ELECTRO — Pushed physical modeling for massive hybrid electronic/acoustic weight
        {
            KitPreset k = kitPresets[0];
            k.name = "Organic Electro";
            k.voices[Kick]      = { -3.5f, 0.76f, 0.52f, 0.90f, 0.60f, 0.82f, 0.30f, 1.00f,  0.00f, 0.12f, false, false };
            k.voices[Snare]     = {  1.5f, 0.42f, 0.66f, 0.82f, 0.70f, 0.36f, 0.26f, 0.92f,  0.00f, 0.28f, false, false };
            k.voices[Clap]      = {  1.0f, 0.52f, 0.66f, 0.72f, 0.68f, 0.60f, 0.22f, 0.86f,  0.00f, 0.36f, false, false };
            k.voices[ClosedHat] = {  3.0f, 0.24f, 0.74f, 0.64f, 0.68f, 0.54f, 0.12f, 0.72f, -0.25f, 0.16f, false, false };
            k.voices[OpenHat]   = {  2.5f, 0.62f, 0.72f, 0.72f, 0.60f, 0.72f, 0.12f, 0.74f, -0.25f, 0.26f, false, false };
            k.voices[Cymbal]    = {  2.0f, 0.70f, 0.74f, 0.74f, 0.62f, 0.78f, 0.12f, 0.76f,  0.32f, 0.34f, false, false };
            k.room   = { 0.26f, 0.44f, 0.38f };
            k.master = { 0.38f, 0.44f, 0.74f, 0.32f, 0.52f, 0.88f };
            k.hihatPedal = 0.84f;
            kitPresets[5] = k;
        }
    }

    static void setStep(GroovePattern& p, int voice, int step, float vel, bool flam = false) {
        p.steps[voice][step] = { true, vel, flam };
    }

    void initPatternPresets() {
        // 0: Studio Rock Groove (with ghost snare notes & hi-hat choke!)
        {
            GroovePattern p;
            p.name = "Studio Pocket";
            p.defaultBpm = 104.0f;
            p.defaultSwing = 0.08f;
            setStep(p, Kick, 0, 1.00f); setStep(p, Kick, 6, 0.78f); setStep(p, Kick, 8, 0.94f); setStep(p, Kick, 10, 0.84f);
            setStep(p, Snare, 4, 0.98f); setStep(p, Snare, 7, 0.34f); setStep(p, Snare, 9, 0.30f); setStep(p, Snare, 12, 1.00f); setStep(p, Snare, 15, 0.42f);
            for (int s = 0; s < 16; s += 2) {
                if (s != 14) setStep(p, ClosedHat, s, (s % 4 == 0) ? 0.88f : 0.62f);
            }
            setStep(p, OpenHat, 14, 0.78f);
            setStep(p, Cymbal, 0, 0.76f);
            patternPresets[0] = p;
        }

        // 1: Boom Bap Head-Nod
        {
            GroovePattern p;
            p.name = "Boom Bap";
            p.defaultBpm = 92.0f;
            p.defaultSwing = 0.28f;
            setStep(p, Kick, 0, 1.00f); setStep(p, Kick, 3, 0.72f); setStep(p, Kick, 7, 0.84f); setStep(p, Kick, 10, 0.95f);
            setStep(p, Snare, 4, 0.96f); setStep(p, Snare, 12, 1.00f, true);
            setStep(p, Clap, 4, 0.62f); setStep(p, Clap, 12, 0.72f);
            for (int s = 0; s < 16; s += 2) {
                if (s != 14) setStep(p, ClosedHat, s, (s % 4 == 0) ? 0.84f : 0.52f);
            }
            setStep(p, ClosedHat, 11, 0.44f);
            setStep(p, OpenHat, 14, 0.72f);
            patternPresets[1] = p;
        }

        // 2: Tight Funk Ghost-Note Pocket
        {
            GroovePattern p;
            p.name = "Funk Ghost";
            p.defaultBpm = 112.0f;
            p.defaultSwing = 0.14f;
            setStep(p, Kick, 0, 1.00f); setStep(p, Kick, 2, 0.68f); setStep(p, Kick, 6, 0.86f); setStep(p, Kick, 10, 0.92f); setStep(p, Kick, 14, 0.76f);
            setStep(p, Snare, 4, 0.98f); setStep(p, Snare, 7, 0.38f); setStep(p, Snare, 9, 0.42f); setStep(p, Snare, 12, 1.00f); setStep(p, Snare, 15, 0.46f);
            for (int s = 0; s < 16; ++s) {
                if (s == 14) setStep(p, OpenHat, s, 0.80f);
                else if (s != 15) setStep(p, ClosedHat, s, (s % 4 == 0) ? 0.86f : ((s & 1) ? 0.36f : 0.64f));
            }
            patternPresets[2] = p;
        }

        // 3: Heavy Bonham Tom Thunder
        {
            GroovePattern p;
            p.name = "Tom Thunder";
            p.defaultBpm = 98.0f;
            p.defaultSwing = 0.12f;
            setStep(p, Kick, 0, 1.00f); setStep(p, Kick, 2, 0.78f); setStep(p, Kick, 8, 0.98f); setStep(p, Kick, 11, 0.82f);
            setStep(p, Snare, 4, 1.00f, true); setStep(p, Snare, 12, 1.00f);
            setStep(p, HighTom, 6, 0.84f); setStep(p, HighTom, 14, 0.88f);
            setStep(p, LowTom, 7, 0.86f); setStep(p, LowTom, 15, 0.94f);
            setStep(p, Cymbal, 0, 0.82f); setStep(p, Cymbal, 8, 0.68f);
            setStep(p, ClosedHat, 2, 0.65f); setStep(p, ClosedHat, 10, 0.68f);
            patternPresets[3] = p;
        }

        // 4: Driving House / Club Break
        {
            GroovePattern p;
            p.name = "Club Drive";
            p.defaultBpm = 124.0f;
            p.defaultSwing = 0.10f;
            setStep(p, Kick, 0, 1.00f); setStep(p, Kick, 4, 0.98f); setStep(p, Kick, 8, 1.00f); setStep(p, Kick, 12, 0.98f);
            setStep(p, Clap, 4, 0.92f); setStep(p, Clap, 12, 0.96f);
            setStep(p, Snare, 12, 0.64f); setStep(p, Snare, 15, 0.45f);
            for (int s = 0; s < 16; ++s) {
                if (s % 4 == 2) setStep(p, OpenHat, s, 0.84f);
                else if (s % 2 == 0) setStep(p, ClosedHat, s, 0.66f);
                else if (s == 7 || s == 15) setStep(p, ClosedHat, s, 0.46f);
            }
            patternPresets[4] = p;
        }

        // 5: Half-Time Arena Slam
        {
            GroovePattern p;
            p.name = "Half-Time Slam";
            p.defaultBpm = 136.0f;
            p.defaultSwing = 0.04f;
            setStep(p, Kick, 0, 1.00f); setStep(p, Kick, 3, 0.82f); setStep(p, Kick, 6, 0.88f); setStep(p, Kick, 11, 0.86f); setStep(p, Kick, 14, 0.78f);
            setStep(p, Snare, 8, 1.00f, true);
            setStep(p, Clap, 8, 0.78f);
            setStep(p, LowTom, 14, 0.85f); setStep(p, LowTom, 15, 0.92f);
            setStep(p, Cymbal, 0, 0.88f); setStep(p, Cymbal, 4, 0.64f); setStep(p, Cymbal, 8, 0.78f); setStep(p, Cymbal, 12, 0.64f);
            patternPresets[5] = p;
        }
    }

    void prepareOverheads(float sampleRate) noexcept {
        // Spaced stereo overhead pair at (-0.45m, 1.45m, 0.0m) and (+0.45m, 1.45m, 0.0m)
        // Physical distances in meters (drummer perspective matching voice pan layout):
        static constexpr float kDistL[NumVoices] = {
            1.28f, // Kick
            0.80f, // Snare
            0.72f, // Clap
            0.56f, // ClosedHat (left)
            0.56f, // OpenHat (left)
            1.25f, // LowTom (right)
            0.64f, // HighTom (left)
            1.07f  // Cymbal (right)
        };
        static constexpr float kDistR[NumVoices] = {
            1.28f, // Kick
            0.96f, // Snare
            0.60f, // Clap
            1.10f, // ClosedHat
            1.10f, // OpenHat
            0.79f, // LowTom
            0.92f, // HighTom
            0.40f  // Cymbal
        };
        // Acoustic overhead bleed weights (cymbals & snare project strongest into overheads; kick is softer)
        static constexpr float kOhProj[NumVoices] = {
            0.42f, 0.82f, 0.58f, 0.92f, 0.96f, 0.72f, 0.76f, 1.00f
        };
        constexpr float cSound = 343.0f;
        for (size_t i = 0; i < NumVoices; ++i) {
            float dSampL = std::clamp((kDistL[i] / cSound) * sampleRate, 1.0f, static_cast<float>(kOhBufSize - 4));
            float dSampR = std::clamp((kDistR[i] / cSound) * sampleRate, 1.0f, static_cast<float>(kOhBufSize - 4));
            ohDelayIntL[i]  = static_cast<int>(dSampL);
            ohDelayFracL[i] = dSampL - static_cast<float>(ohDelayIntL[i]);
            ohDelayIntR[i]  = static_cast<int>(dSampR);
            ohDelayFracR[i] = dSampR - static_cast<float>(ohDelayIntR[i]);

            // Inverse-distance law (reference 0.75 m) scaled by vertical projection
            ohGainL[i] = kOhProj[i] * (0.75f / (0.30f + kDistL[i]));
            ohGainR[i] = kOhProj[i] * (0.75f / (0.30f + kDistR[i]));
        }
        // SR-invariant one-pole air absorption LPF (~9.2 kHz) + 115 Hz overhead HPF
        ohAirAlpha = 1.0f - std::exp(-kTwoPi * 9200.0f / std::max(sampleRate, 8000.0f));
        ohHpL.setParams(SvfFilter::Type::HighPass, 115.0f, 0.707f, sampleRate);
        ohHpR.setParams(SvfFilter::Type::HighPass, 115.0f, 0.707f, sampleRate);
    }

    static constexpr int kOhBufSize = 2048;

    float sr = 44100.0f;
    float hihatPedalPressure = 0.74f;
    float lastDrumAirPressure = 0.0f;
    float lastKickMono = 0.0f;
    float lastSnareMono = 0.0f;
    float lastLowTomMono = 0.0f;
    float lastHighTomMono = 0.0f;
    float meterDecayCoeff = 0.9994f;
    float sendSmoothCoeff = 0.997f;
    bool sendSmoothInit = false;
    float smOhMix = 0.28f;
    std::array<float, NumVoices> smRoomSend{};
    std::array<std::unique_ptr<DrumVoice>, NumVoices> voices;
    KickVoice* kickVoicePtr = nullptr;
    SnareVoice* snareVoicePtr = nullptr;
    CymbalVoice* closedHatPtr = nullptr;
    TomVoice* lowTomPtr = nullptr;
    TomVoice* highTomPtr = nullptr;
    RoomReverb room;
    MasterBus master;

    // Stereo overhead microphone pair state (fixed-size, zero heap allocation, RT-safe)
    std::array<float, kOhBufSize> ohBufL{};
    std::array<float, kOhBufSize> ohBufR{};
    std::array<int, NumVoices> ohDelayIntL{};
    std::array<int, NumVoices> ohDelayIntR{};
    std::array<float, NumVoices> ohDelayFracL{};
    std::array<float, NumVoices> ohDelayFracR{};
    std::array<float, NumVoices> ohGainL{};
    std::array<float, NumVoices> ohGainR{};
    int ohWriteIdx = 0;
    float ohAirL = 0.0f;
    float ohAirR = 0.0f;
    float ohAirAlpha = 0.7f;
    SvfFilter ohHpL, ohHpR;

    std::array<KitPreset, kNumKitPresets> kitPresets;
    std::array<GroovePattern, kNumPatternPresets> patternPresets;
    std::array<std::array<std::atomic<uint32_t>, GroovePattern::kNumSteps>, NumVoices> patternCells{};

    std::atomic<bool> seqPlaying{ false };
    std::atomic<bool> seqResetPending{ false };
    std::atomic<int> currentStep{ 0 };
    std::atomic<float> bpm{ 104.0f };
    std::atomic<float> swing{ 0.08f };
    double samplesUntilNextStep = 0.0;

    std::array<FlamEvent, 8> flamQueue;

    // Telemetry for UI (lock-free atomic scope & meters)
    std::array<std::atomic<float>, kScopeSize> scopeBufL{};
    std::array<std::atomic<float>, kScopeSize> scopeBufR{};
    std::atomic<int> scopeWriteIdx{ 0 };
    std::atomic<float> meterPeakL{ 0.0f };
    std::atomic<float> meterPeakR{ 0.0f };
    std::array<std::atomic<float>, NumVoices> padFlash{};
};

} // namespace drumx
