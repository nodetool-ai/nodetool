#include "GranularEngine.h"
#include <cmath>
#include <algorithm>

namespace strata::dsp
{
    namespace
    {
        constexpr double kTwoPi = 6.28318530717958647692;
        constexpr float kHalfPi = 1.57079632679489661923f;

        double divisionToBeats(int div) noexcept
        {
            switch (div)
            {
                case 0: return 2.0;          // 1/2
                case 1: return 1.0;          // 1/4
                case 2: return 0.5;          // 1/8
                case 3: return 0.75;         // 1/8 dotted
                case 4: return 1.0 / 3.0;    // 1/8 triplet
                case 5: return 0.25;         // 1/16
                default: return 0.5;
            }
        }
    }

    GranularEngine::GranularEngine()
    {
        reset();
    }

    void GranularEngine::prepare(double sr, int /*maxBlockSize*/)
    {
        sampleRate = std::max(8000.0, sr);
        (void) getWindowLut(); // Pre-initialize window LUT off audio thread
        for (auto& v : voices)
        {
            v.ampEnv.prepare(sampleRate);
            v.filter.prepare(sampleRate);
        }
        reset();
    }

    void GranularEngine::reset()
    {
        for (auto& v : voices)
        {
            v.active = false;
            v.heldByKey = false;
            v.latched = false;
            v.scanOffset = 0.0;
            v.grainTriggerAccum = 0.0;
            v.pulseSampleAccum = 0.0;
            v.pulseStepIndex = 0;
            v.subPhase = 0.0;
            v.filterUpdateCounter = 0u;
            v.ampEnv.reset();
            v.filter.reset();
        }
        for (auto& g : grains)
            g.active = false;

        voiceAgeCounter = 0;
        rngState = 0x5EED1234u;
        lastHoldState = false;

        uiActiveGrains.store(0, std::memory_order_relaxed);
        uiActiveVoices.store(0, std::memory_order_relaxed);
    }

    void GranularEngine::setSample(std::shared_ptr<const SampleData> newSample)
    {
        if (newSample.get() == activeSampleRaw)
            return;

        for (auto& g : grains)
            g.active = false;

        ownedSample = std::move(newSample);
        activeSampleRaw = ownedSample.get();
    }

    void GranularEngine::setSampleRaw(const SampleData* newSample) noexcept
    {
        if (newSample == activeSampleRaw)
            return;

        for (auto& g : grains)
            g.active = false;

        activeSampleRaw = newSample;
    }

    float GranularEngine::nextRandom() noexcept
    {
        rngState = rngState * 1664525u + 1013904223u;
        return static_cast<float>((rngState >> 8) & 0x00FFFFFFu) / 16777216.0f;
    }

    void GranularEngine::noteOn(int midiNote, float velocity)
    {
        // First try to reuse same note or find an idle voice
        int chosen = -1;
        for (size_t i = 0; i < static_cast<size_t>(kMaxVoices); ++i)
        {
            if (voices[i].active && voices[i].midiNote == midiNote)
            {
                chosen = static_cast<int>(i);
                break;
            }
        }

        if (chosen < 0)
        {
            for (size_t i = 0; i < static_cast<size_t>(kMaxVoices); ++i)
            {
                if (!voices[i].active)
                {
                    chosen = static_cast<int>(i);
                    break;
                }
            }
        }

        // Steal oldest releasing voice, or oldest active voice
        if (chosen < 0)
        {
            uint64_t oldestAge = UINT64_MAX;
            for (size_t i = 0; i < static_cast<size_t>(kMaxVoices); ++i)
            {
                const uint64_t priorityAge = voices[i].heldByKey ? voices[i].age + (1ULL << 40) : voices[i].age;
                if (priorityAge < oldestAge)
                {
                    oldestAge = priorityAge;
                    chosen = static_cast<int>(i);
                }
            }
        }

        auto& v = voices[static_cast<size_t>(chosen)];
        v.active = true;
        v.heldByKey = true;
        v.latched = lastHoldState;
        v.midiNote = midiNote;
        v.velocity = std::clamp(velocity, 0.05f, 1.0f);
        v.age = ++voiceAgeCounter;
        v.scanOffset = 0.0;
        v.grainTriggerAccum = 0.0; // Spawn first grain immediately on attack
        v.pulseSampleAccum = 0.0;
        v.pulseStepIndex = 0;
        v.filterUpdateCounter = 0u;
        v.filter.reset();
        v.ampEnv.noteOn();
    }

    void GranularEngine::noteOff(int midiNote)
    {
        for (auto& v : voices)
        {
            if (v.active && v.midiNote == midiNote && v.heldByKey)
            {
                v.heldByKey = false;
                if (!lastHoldState)
                    v.ampEnv.noteOff();
            }
        }
    }

    void GranularEngine::setHoldMode(bool enabled)
    {
        if (lastHoldState && !enabled)
        {
            // Release all latched voices whose physical keys are no longer held
            for (auto& v : voices)
            {
                if (v.active && !v.heldByKey)
                {
                    v.latched = false;
                    v.ampEnv.noteOff();
                }
            }
        }
        lastHoldState = enabled;
    }

    void GranularEngine::allNotesOff()
    {
        for (auto& v : voices)
        {
            v.heldByKey = false;
            v.latched = false;
            v.ampEnv.noteOff();
        }
    }

    inline float GranularEngine::hermiteSample(const float* data, int numSamples, double pos) noexcept
    {
        if (numSamples <= 4) return 0.0f;

        // Smooth wrap inside sample bounds
        while (pos < 0.0) pos += static_cast<double>(numSamples);
        while (pos >= static_cast<double>(numSamples)) pos -= static_cast<double>(numSamples);

        const int i1 = static_cast<int>(pos);
        const float frac = static_cast<float>(pos - static_cast<double>(i1));

        // Branch-only index wrap (zero integer % divisions in the 128-grain inner loop!)
        const int i0 = (i1 == 0) ? (numSamples - 1) : (i1 - 1);
        const int i2 = (i1 + 1 < numSamples) ? (i1 + 1) : (i1 + 1 - numSamples);
        const int i3 = (i1 + 2 < numSamples) ? (i1 + 2) : (i1 + 2 - numSamples);

        const float y0 = data[i0];
        const float y1 = data[i1];
        const float y2 = data[i2];
        const float y3 = data[i3];

        // 4-point, 3rd-order Hermite (Catmull-Rom) interpolation
        const float c0 = y1;
        const float c1 = 0.5f * (y2 - y0);
        const float c2 = y0 - 2.5f * y1 + 2.0f * y2 - 0.5f * y3;
        const float c3 = 0.5f * (y3 - y0) + 1.5f * (y1 - y2);

        return ((c3 * frac + c2) * frac + c1) * frac + c0;
    }

    void GranularEngine::spawnGrain(int voiceIdx, const GranularParams& params,
                                    float velocityAccent, const SampleData& sample)
    {
        const int sampleLen = sample.buffer.getNumSamples();
        if (sampleLen < 64) return;

        // Find free grain slot (or steal the grain closest to completion)
        int slot = -1;
        float maxPhase = -1.0f;
        for (size_t i = 0; i < static_cast<size_t>(kMaxGrains); ++i)
        {
            if (!grains[i].active)
            {
                slot = static_cast<int>(i);
                break;
            }
            if (grains[i].phase > maxPhase)
            {
                maxPhase = grains[i].phase;
                slot = static_cast<int>(i);
            }
        }
        if (slot < 0) return;

        auto& g = grains[static_cast<size_t>(slot)];
        const auto& v = voices[static_cast<size_t>(voiceIdx)];

        // Compute normalized start position with scan + stochastic spray
        double normPos = static_cast<double>(params.position) + v.scanOffset
                       + static_cast<double>(nextBipolar() * params.posSpray * 0.45f);
        normPos = normPos - std::floor(normPos); // Seamless [0, 1) wrap

        // Compute pitch: MIDI note relative to sample root + coarse + bend + spray + harmonic halo
        float semiOffset = static_cast<float>(v.midiNote - sample.rootMidiNote)
                         + params.pitchSemi + params.pitchBendSemi;

        float randomSemi = 0.0f;
        if (params.pitchSpray > 0.01f)
            randomSemi = nextBipolar() * params.pitchSpray;

        // Cinematic Harmonic Halo: probabilistic +12st, +7st, or -12st shimmering grains
        if (params.harmonicHalo > 0.01f)
        {
            const float roll = nextRandom();
            if (roll < params.harmonicHalo * 0.42f)
                randomSemi += 12.0f;
            else if (roll < params.harmonicHalo * 0.68f)
                randomSemi += 7.0f;
            else if (roll < params.harmonicHalo * 0.82f)
                randomSemi -= 12.0f;
        }

        const float quantizedOffset = quantizePitchOffset(randomSemi, params.pitchScale);
        const float totalSemi = semiOffset + quantizedOffset;

        const double srRatio = sample.sampleRate / sampleRate;
        double rate = std::pow(2.0, static_cast<double>(totalSemi) / 12.0) * srRatio;
        const bool reversed = (nextRandom() < params.reverseProb);
        if (reversed) rate = -rate;

        // Grain duration in samples (subtle ±10% organic length variation in Cloud mode)
        const float lenJitter = (params.engineMode == 0) ? (1.0f + nextBipolar() * 0.10f) : 1.0f;
        const float sizeSamples = std::max(64.0f,
            (params.grainSizeMs * 0.001f * static_cast<float>(sampleRate)) * lenJitter);

        // Constant-power stereo panning + Haas micro-decorrelation
        const float pan = std::clamp(0.5f + nextBipolar() * 0.5f * params.stereoSpread, 0.02f, 0.98f);
        const float panAngle = pan * kHalfPi;
        const float gainL = std::cos(panAngle);
        const float gainR = std::sin(panAngle);

        // Subtle Haas offset (up to ±8ms at max stereoSpread) for wide cinematic immersion
        const int maxHaas = static_cast<int>(sampleRate * 0.008 * params.stereoSpread);
        const int haasSamples = (maxHaas > 4) ? static_cast<int>(nextBipolar() * static_cast<float>(maxHaas)) : 0;

        // Density-aware overlap compensation so high-density clouds stay lush & headroom-safe
        const float expectedOverlap = std::max(1.0f, (params.grainSizeMs * 0.001f) * params.density);
        const float overlapNorm = 1.0f / std::sqrt(expectedOverlap * 0.72f + 0.35f);

        g.active = true;
        g.voiceIndex = voiceIdx;
        g.readPos = normPos * static_cast<double>(sampleLen);
        g.increment = rate;
        g.phase = 0.0f;
        g.phaseInc = 1.0f / sizeSamples;
        g.gainL = gainL;
        g.gainR = gainR;
        g.ampScale = overlapNorm * velocityAccent * 0.85f;
        g.pitchOffsetSemi = quantizedOffset;
        g.pan = pan;
        g.haasOffsetSamples = haasSamples;
        g.window = params.windowType;
    }

    void GranularEngine::process(juce::AudioBuffer<float>& output,
                                 const GranularParams& params,
                                 int startSample, int numSamples)
    {
        setHoldMode(params.holdMode);

        const SampleData* sample = activeSampleRaw;
        if (sample == nullptr || sample->buffer.getNumSamples() < 64)
            return;

        const auto* srcL = sample->buffer.getReadPointer(0);
        const auto* srcR = sample->buffer.getReadPointer(1);
        const int srcLen = sample->buffer.getNumSamples();

        auto* outL = output.getWritePointer(0) + startSample;
        auto* outR = output.getWritePointer(1) + startSample;

        // Precompute per-voice envelope parameters & pulse interval
        const double beatsPerSec = std::clamp(params.bpm, 40.0, 240.0) / 60.0;
        const double basePulseSamples = (divisionToBeats(params.pulseDivision) / beatsPerSec) * sampleRate;

        // Sample-rate-invariant scan advancement rate per sample in normalized [0..1] buffer units
        const double srcSr = (sample->sampleRate > 0.0) ? sample->sampleRate : 48000.0;
        const double scanPerSample = (static_cast<double>(params.scanSpeed) * (srcSr / sampleRate)) / static_cast<double>(srcLen);
        const double baseCloudPeriod = sampleRate / std::max(0.5, static_cast<double>(params.density));

        // Update envelope parameters & filter settings once per sub-block
        for (int vi = 0; vi < kMaxVoices; ++vi)
        {
            auto& v = voices[static_cast<size_t>(vi)];
            if (!v.active) continue;
            v.ampEnv.setParameters(params.envAttack, params.envDecay, params.envSustain, params.envRelease);
        }

        // Per-voice scratch accumulation buffers (stack allocated, zero heap alloc)
        float voiceBufL[kMaxVoices];
        float voiceBufR[kMaxVoices];
        float voiceEnvVal[kMaxVoices];

        const float subOctMult = (params.subOctave == 0) ? 0.25f
                               : (params.subOctave == 1) ? 0.5f : 1.0f;

        for (int n = 0; n < numSamples; ++n)
        {
            // 1. Advance active voices (envelope, scan head, grain schedulers, sub oscillator)
            for (int vi = 0; vi < kMaxVoices; ++vi)
            {
                auto& v = voices[static_cast<size_t>(vi)];
                voiceBufL[vi] = 0.0f;
                voiceBufR[vi] = 0.0f;
                voiceEnvVal[vi] = 0.0f;

                if (!v.active) continue;

                const float env = v.ampEnv.processSample();
                voiceEnvVal[vi] = env;

                if (!v.ampEnv.isActive())
                {
                    v.active = false;
                    // Deactivate orphaned grains belonging to finished voice
                    for (auto& g : grains)
                        if (g.active && g.voiceIndex == vi)
                            g.active = false;
                    continue;
                }

                // Advance scan playhead smoothly
                v.scanOffset += scanPerSample;
                if (v.scanOffset >= 1.0) v.scanOffset -= 1.0;
                else if (v.scanOffset < 0.0) v.scanOffset += 1.0;

                // Schedule new grains
                if (params.engineMode == 0)
                {
                    // CLOUD MODE: asynchronous stochastic grain cloud
                    v.grainTriggerAccum -= 1.0;
                    if (v.grainTriggerAccum <= 0.0)
                    {
                        spawnGrain(vi, params, 1.0f, *sample);
                        // ±35% stochastic jitter breaks up metallic comb-filtering
                        const double jitter = 0.65 + 0.70 * static_cast<double>(nextRandom());
                        v.grainTriggerAccum = std::max(24.0, baseCloudPeriod * jitter);
                    }
                }
                else
                {
                    // PULSE MODE: tempo-synced rhythmic Cycles-style grain grid
                    v.pulseSampleAccum -= 1.0;
                    if (v.pulseSampleAccum <= 0.0)
                    {
                        const float stepAccent = params.pulseSteps[static_cast<size_t>(v.pulseStepIndex)];
                        if (stepAccent > 0.03f)
                        {
                            // Spawn 1-2 layered grains on strong accents for lush cinematic punch
                            spawnGrain(vi, params, stepAccent * 1.15f, *sample);
                            if (params.density > 18.0f && stepAccent > 0.65f)
                                spawnGrain(vi, params, stepAccent * 0.65f, *sample);
                        }

                        const bool isEven = (v.pulseStepIndex % 2) == 0;
                        const double swingFactor = isEven
                            ? (1.0 + static_cast<double>(params.pulseSwing))
                            : (1.0 - static_cast<double>(params.pulseSwing));
                        v.pulseSampleAccum = std::max(64.0, basePulseSamples * swingFactor);
                        v.pulseStepIndex = (v.pulseStepIndex + 1) & 7;
                    }
                }

                // Engine B: Warm Sub / Harmonic Resonance Layer
                if (params.subLevel > 0.001f)
                {
                    const double noteHz = 440.0 * std::pow(2.0, (static_cast<double>(v.midiNote) + params.pitchBendSemi - 69.0) / 12.0);
                    const double subFreq = std::clamp(noteHz * static_cast<double>(subOctMult), 22.0, 4000.0);
                    v.subPhase += kTwoPi * subFreq / sampleRate;
                    if (v.subPhase >= kTwoPi) v.subPhase -= kTwoPi;

                    // Fundamental + warm 2nd harmonic + gentle 3rd harmonic body
                    const float subSig = (0.76f * std::sin(static_cast<float>(v.subPhase))
                                       + 0.18f * std::sin(static_cast<float>(v.subPhase * 2.0))
                                       + 0.06f * std::sin(static_cast<float>(v.subPhase * 3.0)))
                                       * params.subLevel * 0.42f;
                    voiceBufL[vi] += subSig;
                    voiceBufR[vi] += subSig;
                }
            }

            // 2. Render all active grains into their owning voice buffers
            for (auto& g : grains)
            {
                if (!g.active) continue;
                const int vi = g.voiceIndex;
                if (vi < 0 || vi >= kMaxVoices || !voices[static_cast<size_t>(vi)].active)
                {
                    g.active = false;
                    continue;
                }

                const float win = evaluateWindow(g.window, g.phase) * g.ampScale;
                const float sL = hermiteSample(srcL, srcLen, g.readPos);
                const float sR = hermiteSample(srcR, srcLen, g.readPos + static_cast<double>(g.haasOffsetSamples));

                // Blend stereo source with constant-power grain pan
                const float mono = 0.5f * (sL + sR);
                const float outGrainL = (sL * 0.55f + mono * 0.45f) * g.gainL * win;
                const float outGrainR = (sR * 0.55f + mono * 0.45f) * g.gainR * win;

                voiceBufL[vi] += outGrainL;
                voiceBufR[vi] += outGrainR;

                g.readPos += g.increment;
                if (g.readPos < 0.0) g.readPos += static_cast<double>(srcLen);
                else if (g.readPos >= static_cast<double>(srcLen)) g.readPos -= static_cast<double>(srcLen);

                g.phase += g.phaseInc;
                if (g.phase >= 1.0f)
                    g.active = false;
            }

            // 3. Apply per-voice ZDF filter, velocity, and amp envelope, then sum to stereo bus
            float mixL = 0.0f, mixR = 0.0f;
            for (int vi = 0; vi < kMaxVoices; ++vi)
            {
                auto& v = voices[static_cast<size_t>(vi)];
                if (!v.active) continue;

                // Persistent per-voice 16-sample filter update counter (100% block-size invariant!)
                if ((v.filterUpdateCounter++ & 15u) == 0u)
                {
                    const float keyTrack = std::pow(2.0f, static_cast<float>(v.midiNote - 60) / 36.0f);
                    const float envOct = params.filterEnvAmt * voiceEnvVal[vi] * 3.2f;
                    const float expressOct = (params.modWheel * 1.4f + params.aftertouch * 1.6f);
                    const float cutoff = params.filterCutoff * keyTrack * std::pow(2.0f, envOct + expressOct);
                    v.filter.setParameters(cutoff, params.filterRes, params.filterMode, params.filterDrive);
                }

                float vl = voiceBufL[vi];
                float vr = voiceBufR[vi];
                v.filter.processStereo(vl, vr);

                const float amp = voiceEnvVal[vi] * (0.35f + 0.65f * v.velocity);
                mixL += vl * amp;
                mixR += vr * amp;
            }

            outL[n] += mixL;
            outR[n] += mixR;
        }

        // 4. Publish lock-free telemetry snapshot for the UI particle cloud
        int activeV = 0;
        float leadPlayhead = params.position;
        uint64_t newestAge = 0;
        int leadStep = 0;

        for (int vi = 0; vi < kMaxVoices; ++vi)
        {
            if (voices[static_cast<size_t>(vi)].active)
            {
                ++activeV;
                if (voices[static_cast<size_t>(vi)].age >= newestAge)
                {
                    newestAge = voices[static_cast<size_t>(vi)].age;
                    double p = static_cast<double>(params.position) + voices[static_cast<size_t>(vi)].scanOffset;
                    p -= std::floor(p);
                    leadPlayhead = static_cast<float>(p);
                    leadStep = (voices[static_cast<size_t>(vi)].pulseStepIndex + 7) & 7;
                }
            }
        }

        auto& vis = visualBuffers[static_cast<size_t>(visualWriteIdx)];
        int activeG = 0;
        int visCount = 0;
        for (const auto& g : grains)
        {
            if (!g.active) continue;
            ++activeG;
            if (visCount < kVisualGrainSlots)
            {
                auto& pt = vis[static_cast<size_t>(visCount++)];
                pt.active = true;
                pt.position = std::clamp(static_cast<float>(g.readPos / static_cast<double>(srcLen)), 0.0f, 1.0f);
                pt.pitchNorm = std::clamp(0.5f + g.pitchOffsetSemi / 24.0f, 0.05f, 0.95f);
                pt.amplitude = evaluateWindow(g.window, g.phase);
                pt.pan = g.pan;
            }
        }
        for (int i = visCount; i < kVisualGrainSlots; ++i)
            vis[static_cast<size_t>(i)].active = false;

        const uint32_t prevMid = visualMidState.exchange(
            static_cast<uint32_t>(visualWriteIdx) | kVisualDirtyBit,
            std::memory_order_acq_rel);
        visualWriteIdx = static_cast<int>(prevMid & kVisualIndexMask);
        uiPlayheadPos.store(leadPlayhead, std::memory_order_relaxed);
        uiActiveGrains.store(activeG, std::memory_order_relaxed);
        uiActiveVoices.store(activeV, std::memory_order_relaxed);
        uiPulseStep.store(leadStep, std::memory_order_relaxed);
    }

    void GranularEngine::copyVisualGrains(std::array<GrainVisualPoint, kVisualGrainSlots>& dest) const noexcept
    {
        const uint32_t cur = visualMidState.load(std::memory_order_acquire);
        if ((cur & kVisualDirtyBit) != 0u)
        {
            const uint32_t prev = visualMidState.exchange(
                static_cast<uint32_t>(visualReadIdx),
                std::memory_order_acq_rel);
            visualReadIdx = static_cast<int>(prev & kVisualIndexMask);
        }
        dest = visualBuffers[static_cast<size_t>(visualReadIdx)];
    }
}
