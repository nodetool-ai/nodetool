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
#include <mutex>

namespace drumx {

struct KitPreset {
    const char* name;
    std::array<VoiceParams, NumVoices> voices;
    RoomReverb::Params room;
    MasterBus::Params master;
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
        voices[Kick]      = std::make_unique<KickVoice>();
        voices[Snare]     = std::make_unique<SnareVoice>();
        voices[Clap]      = std::make_unique<ClapVoice>();
        voices[ClosedHat] = std::make_unique<CymbalVoice>(CymbalVoice::Mode::ClosedHat);
        voices[OpenHat]   = std::make_unique<CymbalVoice>(CymbalVoice::Mode::OpenHat);
        voices[LowTom]    = std::make_unique<TomVoice>(92.0f);
        voices[HighTom]   = std::make_unique<TomVoice>(142.0f);
        voices[Cymbal]    = std::make_unique<CymbalVoice>(CymbalVoice::Mode::RideCrash);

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
        for (int i = 0; i < NumVoices; ++i) {
            voices[i]->prepare(sr);
        }
        room.prepare(sr);
        master.prepare(sr);
        flamQueue.fill({ -1, 0, 0.0f });
    }

    void reset() {
        for (int i = 0; i < NumVoices; ++i) voices[i]->reset();
        room.reset();
        master.reset();
        flamQueue.fill({ -1, 0, 0.0f });
    }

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
        if (seqPlaying.load(std::memory_order_relaxed)) {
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

        // 4. Sum all 8 physical drum voices + room sends
        float drySumL = 0.0f, drySumR = 0.0f;
        float roomSendL = 0.0f, roomSendR = 0.0f;

        for (int i = 0; i < NumVoices; ++i) {
            bool audible = anySolo ? voiceParams[i].solo : !voiceParams[i].muted;
            float vL = 0.0f, vR = 0.0f;
            voices[i]->processSample(voiceParams[i], vL, vR);
            if (audible) {
                drySumL += vL;
                drySumR += vR;
                float rs = voiceParams[i].roomSend;
                roomSendL += vL * rs;
                roomSendR += vR * rs;
            }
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

        // 7. Update oscilloscope ring buffer & meters
        int wIdx = scopeWriteIdx.load(std::memory_order_relaxed);
        scopeBufL[wIdx] = outL;
        scopeBufR[wIdx] = outR;
        scopeWriteIdx.store((wIdx + 1) & (kScopeSize - 1), std::memory_order_relaxed);

        float pL = std::max(std::fabs(outL), meterPeakL.load(std::memory_order_relaxed) * 0.9994f);
        float pR = std::max(std::fabs(outR), meterPeakR.load(std::memory_order_relaxed) * 0.9994f);
        meterPeakL.store(pL, std::memory_order_relaxed);
        meterPeakR.store(pR, std::memory_order_relaxed);
    }

    // Sequencer controls
    void setSequencerPlaying(bool play) noexcept {
        bool wasPlaying = seqPlaying.exchange(play, std::memory_order_relaxed);
        if (play && !wasPlaying) {
            currentStep.store(0, std::memory_order_relaxed);
            samplesUntilNextStep = 0.0;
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

    void loadKitPreset(int idx) {
        const auto& preset = getKitPreset(idx);
        voiceParams = preset.voices;
        roomParams = preset.room;
        masterParams = preset.master;
        currentKitPreset = std::clamp(idx, 0, kNumKitPresets - 1);
    }

    const GroovePattern& getPatternPreset(int idx) const noexcept {
        return patternPresets[std::clamp(idx, 0, kNumPatternPresets - 1)];
    }

    void loadPatternPreset(int idx) {
        const auto& pat = getPatternPreset(idx);
        activePattern = pat;
        setBpm(pat.defaultBpm);
        setSwing(pat.defaultSwing);
        currentPatternPreset = std::clamp(idx, 0, kNumPatternPresets - 1);
    }

    void clearPattern() {
        for (auto& track : activePattern.steps) {
            for (auto& cell : track) {
                cell = StepCell{};
            }
        }
    }

    // Accessors for parameters, pattern, meters, and scope
    std::array<VoiceParams, NumVoices> voiceParams;
    RoomReverb::Params roomParams;
    MasterBus::Params masterParams;
    GroovePattern activePattern;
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
        int start = (scopeWriteIdx.load(std::memory_order_relaxed) - n + kScopeSize) & (kScopeSize - 1);
        for (int i = 0; i < n; ++i) {
            int idx = (start + i) & (kScopeSize - 1);
            destL[i] = scopeBufL[idx];
            destR[i] = scopeBufR[idx];
        }
    }

private:
    struct FlamEvent {
        int voiceIdx = -1;
        int samplesRemaining = 0;
        float velocity = 0.8f;
    };

    void fireSequencerStep(int step) noexcept {
        if (step < 0 || step >= GroovePattern::kNumSteps) return;
        // Fire ClosedHat before OpenHat if both ever active
        for (int v = 0; v < NumVoices; ++v) {
            const auto& cell = activePattern.steps[v][step];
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

    float sr = 44100.0f;
    std::array<std::unique_ptr<DrumVoice>, NumVoices> voices;
    RoomReverb room;
    MasterBus master;

    std::array<KitPreset, kNumKitPresets> kitPresets;
    std::array<GroovePattern, kNumPatternPresets> patternPresets;

    std::atomic<bool> seqPlaying{ false };
    std::atomic<int> currentStep{ 0 };
    std::atomic<float> bpm{ 104.0f };
    std::atomic<float> swing{ 0.08f };
    double samplesUntilNextStep = 0.0;

    std::array<FlamEvent, 8> flamQueue;

    // Telemetry for UI
    std::array<float, kScopeSize> scopeBufL{};
    std::array<float, kScopeSize> scopeBufR{};
    std::atomic<int> scopeWriteIdx{ 0 };
    std::atomic<float> meterPeakL{ 0.0f };
    std::atomic<float> meterPeakR{ 0.0f };
    std::array<std::atomic<float>, NumVoices> padFlash{};
};

} // namespace drumx
