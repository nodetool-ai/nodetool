#pragma once

#include "DreadParameters.h"
#include "../dsp/BowedMetalEngine.h"
#include "../dsp/DreadDroneEngine.h"
#include "../dsp/HorrorTexture.h"
#include "../dsp/DreadEffects.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>

namespace dreadx {

// Complete 3-Layer Pure-DSP Horror & Psychological Tension Synthesizer Engine
class DreadEngine {
public:
    static constexpr int kMaxVoices = 6;
    static constexpr int kScopeSize = 128;

    void prepare(double sr, int /*maxBlockSize*/ = 512) {
        sampleRate = static_cast<float>(std::max(sr, 8000.0));
        for (int i = 0; i < kMaxVoices; ++i) {
            voices[static_cast<size_t>(i)].prepare(sr, static_cast<uint32_t>(i + 1) * 0x27D4EB2Du);
        }
        texture.prepare(sr, 0xD1B54A35u);
        effects.prepare(sr);
        dreadSmoother.reset(params.dread);
        dreadSmoother.setCutoff(18.0f, sampleRate);
        presenceHpL.reset();
        presenceHpR.reset();
        reset();
    }

    void reset() noexcept {
        for (auto& v : voices) v.reset();
        texture.reset();
        effects.reset();
        presenceHpL.reset();
        presenceHpR.reset();
        modWheel = 0.0f;
        pitchBendSemis = 0.0f;
        lastPlayedNote = 36; // C2 dark root fallback for HOLD latch
        prevDroneHold = false;
        voiceAgeCounter = 0;
        scopeWriteIdx.store(0, std::memory_order_relaxed);
        for (int i = 0; i < kScopeSize; ++i) {
            scopeL[static_cast<size_t>(i)] = 0.0f;
            scopeR[static_cast<size_t>(i)] = 0.0f;
        }
        meterL.store(0.0f, std::memory_order_relaxed);
        meterR.store(0.0f, std::memory_order_relaxed);
        effectiveDreadAtom.store(params.dread, std::memory_order_relaxed);
        spectralEnergyAtom.store(0.0f, std::memory_order_relaxed);
        updateActiveNoteMask();
    }

    void setParams(const DreadParams& p) noexcept {
        const bool holdTurnedOn = p.droneHold && !prevDroneHold;
        const bool holdTurnedOff = !p.droneHold && prevDroneHold;
        params = p;
        prevDroneHold = p.droneHold;

        if (holdTurnedOn) {
            bool anyHeld = false;
            for (auto& v : voices) {
                if (v.active && v.gate) {
                    v.latched = true;
                    anyHeld = true;
                }
            }
            if (!anyHeld) {
                // Immediately latch last played note (or dark C2) so HOLD delivers instant horror drone
                noteOnInternal(lastPlayedNote, 0.82f, true);
            }
            updateActiveNoteMask();
        } else if (holdTurnedOff) {
            for (auto& v : voices) {
                if (v.latched) {
                    v.latched = false;
                    if (!v.physicallyHeld) {
                        v.gate = false;
                    }
                }
            }
            updateActiveNoteMask();
        }
    }

    void noteOn(int midiNote, float velocity) noexcept {
        if (midiNote < 0 || midiNote > 127) return;
        lastPlayedNote = midiNote;

        // If HOLD is engaged and the user plays a fresh chord/note while no physical keys are down,
        // release old latched notes so the user can shift drone pitch effortlessly.
        if (params.droneHold) {
            bool anyPhysical = false;
            for (const auto& v : voices) {
                if (v.active && v.physicallyHeld) {
                    anyPhysical = true;
                    break;
                }
            }
            if (!anyPhysical) {
                for (auto& v : voices) {
                    if (v.latched) {
                        v.latched = false;
                        v.gate = false;
                    }
                }
            }
        }

        noteOnInternal(midiNote, velocity, params.droneHold);
        updateActiveNoteMask();
    }

    void noteOff(int midiNote) noexcept {
        for (auto& v : voices) {
            if (v.active && v.midiNote == midiNote) {
                v.physicallyHeld = false;
                if (!v.latched) {
                    v.gate = false;
                }
            }
        }
        updateActiveNoteMask();
    }

    void allNotesOff() noexcept {
        for (auto& v : voices) {
            v.physicallyHeld = false;
            v.latched = false;
            v.gate = false;
        }
        updateActiveNoteMask();
    }

    void setModWheel(float value01) noexcept {
        modWheel = dsp::clampf(value01, 0.0f, 1.0f);
    }

    void setPitchBend(float semitones) noexcept {
        pitchBendSemis = dsp::clampf(semitones, -12.0f, 12.0f);
    }

    void process(float* outL, float* outR, int numSamples) noexcept {
        if (numSamples <= 0) return;

        const auto mode = static_cast<EngineMode>(std::clamp(params.mode, 0, kNumEngineModes - 1));
        const auto texType = static_cast<dsp::TextureType>(std::clamp(params.textureType, 0, kNumTextureTypes - 1));

        // Map EngineMode to Layer A physical model & Layer B mode
        dsp::MetalModel metalModel = dsp::MetalModel::Waterphone;
        bool shepardMode = false;
        float modeMetalBoost = 1.0f;
        float modeDroneBoost = 1.0f;

        switch (mode) {
            case EngineMode::Waterphone:
                metalModel = dsp::MetalModel::Waterphone;
                modeMetalBoost = 1.15f;
                modeDroneBoost = 0.85f;
                break;
            case EngineMode::BowedMetal:
                metalModel = dsp::MetalModel::BowedMetal;
                modeMetalBoost = 1.18f;
                modeDroneBoost = 0.85f;
                break;
            case EngineMode::SpringTank:
                metalModel = dsp::MetalModel::SpringTank;
                modeMetalBoost = 1.18f;
                modeDroneBoost = 0.88f;
                break;
            case EngineMode::HurdyDrone:
                metalModel = dsp::MetalModel::SpringTank;
                modeMetalBoost = 0.72f;
                modeDroneBoost = 1.24f;
                break;
            case EngineMode::ShepardRiser:
                metalModel = dsp::MetalModel::Waterphone;
                shepardMode = true;
                modeMetalBoost = 0.82f;
                modeDroneBoost = 1.22f;
                break;
        }

        // Combined DREAD macro: knob baseline + CC1 Mod Wheel sweeps cleanly up to 1.0
        const float targetDread = dsp::clampf(params.dread + modWheel * (1.0f - params.dread), 0.0f, 1.0f);

        const float attackSec = dsp::clampf(params.attack, 0.005f, 4.5f);
        const float releaseSec = 0.25f + params.metallicDecay * 3.6f;
        const float attCoeff = 1.0f - std::exp(-1.0f / std::max(attackSec * sampleRate, 1.0f));
        const float relCoeff = 1.0f - std::exp(-1.0f / std::max(releaseSec * sampleRate, 1.0f));

        // Highpass filter for DREAD harshness/screech presence enhancer
        presenceHpL.setParams(1800.0f + targetDread * 1400.0f, 0.9f, sampleRate);
        presenceHpR.setParams(1800.0f + targetDread * 1400.0f, 0.9f, sampleRate);

        float blockPeakL = 0.0f;
        float blockPeakR = 0.0f;
        float blockHighEnergy = 0.0f;
        float blockTotalEnergy = 0.0f;
        float latestDread = targetDread;

        const float bendMult = std::pow(2.0f, pitchBendSemis / 12.0f);

        for (int n = 0; n < numSamples; ++n) {
            const float effDread = dreadSmoother.process(targetDread);
            latestDread = effDread;

            float voiceSumL = 0.0f;
            float voiceSumR = 0.0f;
            float envSum = 0.0f;
            float anchorFreq = dsp::midiToHz(static_cast<float>(lastPlayedNote)) * bendMult;

            for (auto& v : voices) {
                if (!v.active) continue;

                // Envelope progression
                if (v.gate) {
                    v.env += (1.0f - v.env) * attCoeff;
                } else {
                    v.env -= v.env * relCoeff;
                    if (v.env < 1.0e-4f) {
                        v.env = 0.0f;
                        v.active = false;
                        continue;
                    }
                }

                const float fHz = dsp::midiToHz(static_cast<float>(v.midiNote)) * bendMult;
                anchorFreq = fHz;
                v.metal.setPitch(fHz);
                v.drone.setPitch(fHz);

                float mL = 0.0f, mR = 0.0f;
                if (params.layerMetal > 0.002f) {
                    v.metal.process(metalModel,
                                    params.bowPressure,
                                    params.sloshWarp,
                                    params.dissonance,
                                    params.metallicDecay,
                                    effDread,
                                    mL, mR);
                }

                float dL = 0.0f, dR = 0.0f;
                if (params.layerDrone > 0.002f) {
                    v.drone.process(shepardMode,
                                    params.bowPressure,
                                    params.sloshWarp,
                                    params.dissonance,
                                    effDread,
                                    dL, dR);
                }

                const float lGainM = params.layerMetal * modeMetalBoost;
                const float lGainD = params.layerDrone * modeDroneBoost;
                voiceSumL += (mL * lGainM + dL * lGainD) * v.env;
                voiceSumR += (mR * lGainM + dR * lGainD) * v.env;
                envSum += v.env;
            }

            // Polyphony headroom scaling
            const float polyScale = (envSum > 1.2f) ? (1.2f / std::sqrt(envSum * 1.2f)) : 1.0f;
            voiceSumL *= polyScale;
            voiceSumR *= polyScale;

            // Layer C: Atmospheric Horror Texture (gated smoothly by total voice envelope, or audible under HOLD)
            float tL = 0.0f, tR = 0.0f;
            const float texGate = dsp::clampf(envSum, 0.0f, 1.0f);
            if (params.layerTexture > 0.002f && texGate > 1.0e-4f) {
                texture.process(texType,
                                anchorFreq,
                                params.bowPressure,
                                params.sloshWarp,
                                params.dissonance,
                                effDread,
                                tL, tR);
                const float texScale = params.layerTexture * texGate * (0.68f + effDread * 0.42f);
                voiceSumL += tL * texScale;
                voiceSumR += tR * texScale;
            }

            // Master DREAD Macro escalation: boosts tension drive & high-frequency metallic harshness
            const float dreadGain = 0.62f + effDread * 0.64f;
            float sL = voiceSumL * dreadGain;
            float sR = voiceSumR * dreadGain;

            // Harmonic harshness / metallic edge enhancer scales with DREAD
            const float harshDrive = 0.10f + effDread * 1.45f;
            const float hiL = presenceHpL.processHP(sL);
            const float hiR = presenceHpR.processHP(sR);
            const float edgeL = dsp::fastTanh(hiL * (1.2f + harshDrive * 2.8f)) * (effDread * 0.48f);
            const float edgeR = dsp::fastTanh(hiR * (1.2f + harshDrive * 2.8f)) * (effDread * 0.48f);
            sL += edgeL;
            sR += edgeR;

            // Stage 4: Corrupted Analog Tape Warper + Pitch-Shifted 8x8 FDN Abyssal Cavern
            effects.process(sL, sR,
                            params.tapeCorrupt,
                            params.abyssSize,
                            params.ghostShift,
                            params.fxMix,
                            params.abyssFreeze,
                            effDread);

            // Final master gain & cinema clip-safe soft limiter
            const float gain = dsp::clampf(params.masterGain, 0.0f, 1.5f);
            sL = dsp::softLimit(dsp::sanitize(sL * gain));
            sR = dsp::softLimit(dsp::sanitize(sR * gain));

            outL[n] = sL;
            outR[n] = sR;

            // Telemetry for Chaos Orb & Output Meter
            blockPeakL = std::max(blockPeakL, std::abs(sL));
            blockPeakR = std::max(blockPeakR, std::abs(sR));
            blockTotalEnergy += 0.5f * (sL * sL + sR * sR);
            blockHighEnergy += 0.5f * (hiL * hiL + hiR * hiR);

            // Downsample into 128-point Lissajous Chaos Orb ring buffer (every 4th sample)
            if ((scopeSubSample++ & 3) == 0) {
                const int idx = scopeWriteIdx.load(std::memory_order_relaxed);
                scopeL[static_cast<size_t>(idx)] = sL;
                scopeR[static_cast<size_t>(idx)] = sR;
                scopeWriteIdx.store((idx + 1) & (kScopeSize - 1), std::memory_order_release);
            }
        }

        // Update smoothed meter & energy atomics
        const float prevML = meterL.load(std::memory_order_relaxed);
        const float prevMR = meterR.load(std::memory_order_relaxed);
        meterL.store(std::max(blockPeakL, prevML * 0.86f), std::memory_order_relaxed);
        meterR.store(std::max(blockPeakR, prevMR * 0.86f), std::memory_order_relaxed);
        effectiveDreadAtom.store(latestDread, std::memory_order_relaxed);

        const float rms = std::sqrt(blockTotalEnergy / static_cast<float>(numSamples));
        const float hiRms = std::sqrt(blockHighEnergy / static_cast<float>(numSamples));
        const float energy = dsp::clampf(rms * 1.8f + hiRms * 1.4f, 0.0f, 1.0f);
        const float prevE = spectralEnergyAtom.load(std::memory_order_relaxed);
        spectralEnergyAtom.store(dsp::lerpf(prevE, energy, 0.35f), std::memory_order_relaxed);

        updateActiveNoteMask();
    }

    // Lock-free UI telemetry accessors
    float getMeterL() const noexcept { return meterL.load(std::memory_order_relaxed); }
    float getMeterR() const noexcept { return meterR.load(std::memory_order_relaxed); }
    float getEffectiveDread() const noexcept { return effectiveDreadAtom.load(std::memory_order_relaxed); }
    float getSpectralEnergy() const noexcept { return spectralEnergyAtom.load(std::memory_order_relaxed); }
    float getModWheel() const noexcept { return modWheel; }

    void copyScope(float* destL, float* destR, int count) const noexcept {
        const int n = std::min(count, kScopeSize);
        const int wIdx = scopeWriteIdx.load(std::memory_order_acquire);
        for (int i = 0; i < n; ++i) {
            const int idx = (wIdx + i) & (kScopeSize - 1);
            destL[i] = scopeL[static_cast<size_t>(idx)];
            destR[i] = scopeR[static_cast<size_t>(idx)];
        }
    }

    bool isNoteActive(int midiNote) const noexcept {
        if (midiNote < 0 || midiNote > 127) return false;
        if (midiNote < 64) {
            return (activeMaskLow.load(std::memory_order_relaxed) & (uint64_t{1} << midiNote)) != 0;
        }
        return (activeMaskHigh.load(std::memory_order_relaxed) & (uint64_t{1} << (midiNote - 64))) != 0;
    }

private:
    struct Voice {
        dsp::BowedMetalEngine metal;
        dsp::DreadDroneEngine drone;
        int midiNote = 36;
        float velocity = 0.8f;
        float env = 0.0f;
        bool active = false;
        bool gate = false;
        bool physicallyHeld = false;
        bool latched = false;
        uint64_t age = 0;

        void prepare(double sr, uint32_t seed) {
            metal.prepare(sr, seed);
            drone.prepare(sr, seed ^ 0x9E3779B9u);
            reset();
        }

        void reset() noexcept {
            metal.reset();
            drone.reset();
            env = 0.0f;
            active = false;
            gate = false;
            physicallyHeld = false;
            latched = false;
            age = 0;
        }
    };

    void noteOnInternal(int midiNote, float velocity, bool latch) noexcept {
        Voice* target = nullptr;
        // 1. Re-use same note if already active
        for (auto& v : voices) {
            if (v.active && v.midiNote == midiNote) {
                target = &v;
                break;
            }
        }
        // 2. Find inactive voice
        if (!target) {
            for (auto& v : voices) {
                if (!v.active) {
                    target = &v;
                    break;
                }
            }
        }
        // 3. Steal oldest voice
        if (!target) {
            target = &voices[0];
            for (auto& v : voices) {
                if (v.age < target->age) target = &v;
            }
        }

        const auto mode = static_cast<EngineMode>(std::clamp(params.mode, 0, kNumEngineModes - 1));
        dsp::MetalModel mModel = dsp::MetalModel::Waterphone;
        if (mode == EngineMode::BowedMetal) mModel = dsp::MetalModel::BowedMetal;
        else if (mode == EngineMode::SpringTank || mode == EngineMode::HurdyDrone) mModel = dsp::MetalModel::SpringTank;

        const float freqHz = dsp::midiToHz(static_cast<float>(midiNote));
        target->midiNote = midiNote;
        target->velocity = dsp::clampf(velocity, 0.1f, 1.0f);
        target->active = true;
        target->gate = true;
        target->physicallyHeld = !latch || true;
        target->latched = latch;
        target->age = ++voiceAgeCounter;
        target->metal.trigger(freqHz, target->velocity, mModel);
        target->drone.trigger(freqHz, target->velocity);
    }

    void updateActiveNoteMask() noexcept {
        uint64_t lo = 0;
        uint64_t hi = 0;
        for (const auto& v : voices) {
            if (v.active && v.gate && v.midiNote >= 0 && v.midiNote < 128) {
                if (v.midiNote < 64) lo |= (uint64_t{1} << v.midiNote);
                else hi |= (uint64_t{1} << (v.midiNote - 64));
            }
        }
        activeMaskLow.store(lo, std::memory_order_relaxed);
        activeMaskHigh.store(hi, std::memory_order_relaxed);
    }

    float sampleRate = 48000.0f;
    DreadParams params;
    std::array<Voice, kMaxVoices> voices;
    dsp::HorrorTexture texture;
    dsp::DreadEffects effects;
    dsp::OnePoleLP dreadSmoother;
    dsp::TptSvf presenceHpL, presenceHpR;

    float modWheel = 0.0f;
    float pitchBendSemis = 0.0f;
    int lastPlayedNote = 36;
    bool prevDroneHold = false;
    uint64_t voiceAgeCounter = 0;
    uint32_t scopeSubSample = 0;

    std::array<float, kScopeSize> scopeL{};
    std::array<float, kScopeSize> scopeR{};
    std::atomic<int> scopeWriteIdx{0};

    std::atomic<float> meterL{0.0f};
    std::atomic<float> meterR{0.0f};
    std::atomic<float> effectiveDreadAtom{0.35f};
    std::atomic<float> spectralEnergyAtom{0.0f};
    std::atomic<uint64_t> activeMaskLow{0};
    std::atomic<uint64_t> activeMaskHigh{0};
};

} // namespace dreadx
