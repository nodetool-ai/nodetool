#pragma once

#include "../dsp/DspUtils.h"
#include "../dsp/MetalImpact.h"
#include "../dsp/ScoringStageFx.h"
#include "../dsp/TaikoEngine.h"
#include "../dsp/TrailerFxVoices.h"
#include "ImpactPresets.h"
#include "ImpactSequencer.h"
#include "ImpactTypes.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>

namespace impactx
{

struct TelemetrySnapshot
{
    static constexpr int kWavePoints = 256;
    static constexpr int kSpectrumBands = 24;

    std::array<float, kWavePoints> waveL{};
    std::array<float, kWavePoints> waveR{};
    std::array<float, kSpectrumBands> spectrum{};
    std::array<float, kNumPads> padFlash{};
    float peakL = 0.0f;
    float peakR = 0.0f;
    float rmsL = 0.0f;
    float rmsR = 0.0f;
    float limiterGrDb = 0.0f;
    int activeStep = -1;
};

// Complete 12-Pad Polyphonic Pure-DSP Cinematic Percussion & Trailer FX Engine
class ImpactEngine
{
public:
    static constexpr int kPadPolyphony = 4;
    static constexpr int kChromaPolyphony = 6;

    void prepare(float sampleRate) noexcept
    {
        sr_ = std::max(sampleRate, 8000.0f);
        for (int p = 0; p < 4; ++p)
            for (int v = 0; v < kPadPolyphony; ++v)
                taikoVoices_[p][v].prepare(sr_);

        for (int p = 0; p < 4; ++p)
            for (int v = 0; v < kPadPolyphony; ++v)
                metalVoices_[p][v].prepare(sr_);

        for (int v = 0; v < kPadPolyphony; ++v)
        {
            subDropVoices_[v].prepare(sr_);
            riserVoices_[v].prepare(sr_);
            whooshVoices_[v].prepare(sr_);
        }

        for (int v = 0; v < kChromaPolyphony; ++v)
        {
            braaamVoices_[v].prepare(sr_);
            chromaSubVoices_[v].prepare(sr_);
            chromaBowedVoices_[v].prepare(sr_);
        }

        reverb_.prepare(sr_);
        masterBus_.prepare(sr_);
        sequencer_.prepare(sr_);

        // Prepare 24-band log-spaced spectrum analyzer bank (35 Hz .. 12 kHz)
        constexpr float fMin = 35.0f;
        constexpr float fMax = 12000.0f;
        for (int b = 0; b < TelemetrySnapshot::kSpectrumBands; ++b)
        {
            const float u = static_cast<float>(b) / static_cast<float>(TelemetrySnapshot::kSpectrumBands - 1);
            const float fc = fMin * std::pow(fMax / fMin, u);
            specFilters_[b].reset();
            specFilters_[b].setParams(sr_, fc, 2.8f);
            specEnv_[b] = 0.0f;
        }

        applyPreset(0);
    }

    void reset() noexcept
    {
        for (int p = 0; p < 4; ++p)
            for (int v = 0; v < kPadPolyphony; ++v)
                taikoVoices_[p][v].reset();
        for (int p = 0; p < 4; ++p)
            for (int v = 0; v < kPadPolyphony; ++v)
                metalVoices_[p][v].reset();
        for (int v = 0; v < kPadPolyphony; ++v)
        {
            subDropVoices_[v].reset();
            riserVoices_[v].reset();
            whooshVoices_[v].reset();
        }
        for (int v = 0; v < kChromaPolyphony; ++v)
        {
            braaamVoices_[v].reset();
            chromaSubVoices_[v].reset();
            chromaBowedVoices_[v].reset();
        }
        reverb_.reset();
        masterBus_.reset();
        sequencer_.reset();
        padFlash_.fill(0.0f);
        specEnv_.fill(0.0f);
        peakHoldL_ = peakHoldR_ = rmsAccL_ = rmsAccR_ = 0.0f;
    }

    void applyPreset(int presetIndex) noexcept
    {
        const auto& presets = getFactoryPresets();
        const int idx = std::clamp(presetIndex, 0, kNumPresets - 1);
        const auto& preset = presets[idx];
        currentPreset_ = idx;
        pads_ = preset.pads;
        const bool wasPlaying = master_.sequencerPlaying;
        master_ = preset.master;
        master_.sequencerPlaying = wasPlaying;
        sequencer_.setPattern(preset.pattern);
        updateReverbParams();
    }

    int currentPreset() const noexcept { return currentPreset_; }

    PadParams& padParams(int pad) noexcept { return pads_[std::clamp(pad, 0, kNumPads - 1)]; }
    const PadParams& padParams(int pad) const noexcept { return pads_[std::clamp(pad, 0, kNumPads - 1)]; }

    MasterParams& masterParams() noexcept { return master_; }
    const MasterParams& masterParams() const noexcept { return master_; }

    ImpactSequencer& sequencer() noexcept { return sequencer_; }
    const ImpactSequencer& sequencer() const noexcept { return sequencer_; }

    void setSelectedPad(int pad) noexcept { selectedPad_ = std::clamp(pad, 0, kNumPads - 1); }
    int selectedPad() const noexcept { return selectedPad_; }

    void updateReverbParams() noexcept
    {
        reverb_.setSpace(master_.stageSpace, master_.stageSize);
        cachedSpace_ = master_.stageSpace;
        cachedStageSize_ = master_.stageSize;
    }

    // MIDI Note On: C2..B2 (36..47) trigger the 12 pads; C3..C6 (48..84) play chromatic target instrument!
    void handleMidiNoteOn(int midiNote, float velocity) noexcept
    {
        const float vel = dsp::clampf(velocity, 0.05f, 1.0f);
        if (midiNote >= kFirstPadMidiNote && midiNote <= kLastPadMidiNote)
        {
            triggerPad(midiNote - kFirstPadMidiNote, vel);
            return;
        }

        if (midiNote >= kFirstChromaticNote && midiNote <= kLastChromaticNote)
        {
            triggerChromatic(midiNote, vel);
            return;
        }
    }

    void handleMidiNoteOff(int midiNote) noexcept
    {
        if (midiNote == kFirstPadMidiNote + static_cast<int>(PadId::HybridBraaam))
        {
            for (auto& v : braaamVoices_)
                if (v.isActive() && v.midiNote() == midiNote)
                    v.release();
        }
        else if (midiNote == kFirstPadMidiNote + static_cast<int>(PadId::BowedMetal))
        {
            for (auto& v : metalVoices_[3])
                if (v.isActive())
                    v.release();
        }
        else if (midiNote >= kFirstChromaticNote && midiNote <= kLastChromaticNote)
        {
            for (auto& v : braaamVoices_)
                if (v.isActive() && v.midiNote() == midiNote)
                    v.release();
            for (auto& v : chromaBowedVoices_)
                if (v.isActive())
                    v.release();
        }
    }

    void triggerPad(int padIndex, float velocity, float pitchMultiplier = 1.0f) noexcept
    {
        if (padIndex < 0 || padIndex >= kNumPads)
            return;

        const float vel = dsp::clampf(velocity, 0.05f, 1.0f);
        const auto& params = pads_[padIndex];
        padFlash_[padIndex] = std::max(padFlash_[padIndex], vel);
        const uint32_t seed = ++triggerCounter_ * 2654435761u + static_cast<uint32_t>(padIndex * 97);

        if (padIndex < 4)
        {
            auto& pool = taikoVoices_[padIndex];
            auto& voice = pool[taikoCursor_[padIndex] % kPadPolyphony];
            ++taikoCursor_[padIndex];

            dsp::TaikoVoice::Mode mode = dsp::TaikoVoice::Mode::ODaiko;
            if (padIndex == 0)      mode = dsp::TaikoVoice::Mode::ODaiko;
            else if (padIndex == 1) mode = dsp::TaikoVoice::Mode::TaikoEnsemble;
            else if (padIndex == 2) mode = dsp::TaikoVoice::Mode::GranCassa;
            else                    mode = (params.character == VoiceCharacter::Alternate)
                                               ? dsp::TaikoVoice::Mode::RimStick
                                               : dsp::TaikoVoice::Mode::WarToms;

            voice.trigger(mode, vel, params, seed, pitchMultiplier);
            return;
        }

        if (padIndex < 8)
        {
            const int mIdx = padIndex - 4;
            auto& pool = metalVoices_[mIdx];
            auto& voice = pool[metalCursor_[mIdx] % kPadPolyphony];
            ++metalCursor_[mIdx];

            dsp::MetalImpactVoice::Mode mode = dsp::MetalImpactVoice::Mode::AnvilSlam;
            if (mIdx == 0)      mode = dsp::MetalImpactVoice::Mode::AnvilSlam;
            else if (mIdx == 1) mode = dsp::MetalImpactVoice::Mode::ScrapyardPipe;
            else if (mIdx == 2) mode = dsp::MetalImpactVoice::Mode::GongSwell;
            else                mode = dsp::MetalImpactVoice::Mode::BowedMetal;

            voice.trigger(mode, vel, params, seed, pitchMultiplier);
            return;
        }

        switch (static_cast<PadId>(padIndex))
        {
            case PadId::SubDrop:
            {
                auto& voice = subDropVoices_[subCursor_ % kPadPolyphony];
                ++subCursor_;
                voice.trigger(vel, params, pitchMultiplier);
                break;
            }
            case PadId::HybridBraaam:
            {
                auto& voice = braaamVoices_[braaamCursor_ % kChromaPolyphony];
                ++braaamCursor_;
                // Default A2 Braaam plays massive low D2 / C2 trailer brass (65.41 Hz)
                voice.trigger(vel, params, kFirstPadMidiNote + 9, 65.4064f * pitchMultiplier, seed);
                break;
            }
            case PadId::CinematicRiser:
            {
                auto& voice = riserVoices_[riserCursor_ % kPadPolyphony];
                ++riserCursor_;
                voice.trigger(vel, params, master_.bpm, seed);
                break;
            }
            case PadId::WhooshHit:
            {
                auto& voice = whooshVoices_[whooshCursor_ % kPadPolyphony];
                ++whooshCursor_;
                voice.trigger(vel, params, seed);
                break;
            }
            default:
                break;
        }
    }

    void triggerChromatic(int midiNote, float velocity) noexcept
    {
        const float vel = dsp::clampf(velocity, 0.05f, 1.0f);
        const uint32_t seed = ++triggerCounter_ * 2654435761u + static_cast<uint32_t>(midiNote * 131);

        // Map C3 (48) -> ratio 1.0 (base C2 = 65.4064 Hz for Braaam, base sweep for Sub Drop)
        const float ratioFromC3 = dsp::semitonesToRatio(static_cast<float>(midiNote - kFirstChromaticNote));

        switch (master_.chromaticTarget)
        {
            case ChromaticTarget::Braaam:
            {
                const int padIdx = static_cast<int>(PadId::HybridBraaam);
                padFlash_[padIdx] = std::max(padFlash_[padIdx], vel);
                auto& voice = braaamVoices_[braaamCursor_ % kChromaPolyphony];
                ++braaamCursor_;
                const float freqHz = 65.4064f * ratioFromC3; // C3 -> C2 (65.41 Hz), C4 -> C3 (130.81 Hz)
                voice.trigger(vel, pads_[padIdx], midiNote, freqHz, seed);
                break;
            }
            case ChromaticTarget::SubDrop:
            {
                const int padIdx = static_cast<int>(PadId::SubDrop);
                padFlash_[padIdx] = std::max(padFlash_[padIdx], vel);
                auto& voice = chromaSubVoices_[chromaSubCursor_ % kChromaPolyphony];
                ++chromaSubCursor_;
                voice.trigger(vel, pads_[padIdx], ratioFromC3);
                break;
            }
            case ChromaticTarget::BowedMetal:
            {
                const int padIdx = static_cast<int>(PadId::BowedMetal);
                padFlash_[padIdx] = std::max(padFlash_[padIdx], vel);
                auto& voice = chromaBowedVoices_[chromaBowedCursor_ % kChromaPolyphony];
                ++chromaBowedCursor_;
                voice.trigger(dsp::MetalImpactVoice::Mode::BowedMetal, vel, pads_[padIdx], seed, ratioFromC3);
                break;
            }
            case ChromaticTarget::SelectedPad:
            {
                triggerPad(selectedPad_, vel, ratioFromC3);
                break;
            }
        }
    }

    void processBlock(float* outL, float* outR, int numSamples) noexcept
    {
        if (master_.stageSpace != cachedSpace_ || std::fabs(master_.stageSize - cachedStageSize_) > 0.002f)
            updateReverbParams();

        bool anySolo = false;
        for (int p = 0; p < kNumPads; ++p)
            if (pads_[p].soloed)
                anySolo = true;

        std::array<float, kNumPads> padGain{};
        std::array<float, kNumPads> padSend{};
        for (int p = 0; p < kNumPads; ++p)
        {
            const bool audible = anySolo ? pads_[p].soloed : !pads_[p].muted;
            padGain[p] = audible ? (pads_[p].level * 0.72f) : 0.0f;
            padSend[p] = pads_[p].stageSend * 0.85f;
        }

        const float flashDecay = std::exp(-static_cast<float>(numSamples) / (0.19f * sr_));
        const float meterDecay = std::exp(-static_cast<float>(numSamples) / (0.22f * sr_));
        peakHoldL_ *= meterDecay;
        peakHoldR_ *= meterDecay;
        float blockSqL = 0.0f;
        float blockSqR = 0.0f;

        for (int s = 0; s < numSamples; ++s)
        {
            // Advance built-in 16-step cinematic ostinato sequencer
            sequencer_.processSample(master_.sequencerPlaying, master_.bpm, master_.intensity,
                                     [this](int pad, float vel) noexcept { triggerPad(pad, vel); });

            float dryL = 0.0f, dryR = 0.0f;
            float sendL = 0.0f, sendR = 0.0f;

            auto accumulatePad = [&](int p, float vL, float vR) noexcept
            {
                const float g = padGain[p];
                if (g <= 0.0f)
                    return;
                const float sL = vL * g;
                const float sR = vR * g;
                dryL += sL;
                dryR += sR;
                const float rSend = padSend[p];
                sendL += sL * rSend;
                sendR += sR * rSend;
            };

            // War Drums (Pads 0..3)
            for (int p = 0; p < 4; ++p)
            {
                float pL = 0.0f, pR = 0.0f;
                for (int v = 0; v < kPadPolyphony; ++v)
                {
                    if (taikoVoices_[p][v].isActive())
                    {
                        float vl = 0.0f, vr = 0.0f;
                        taikoVoices_[p][v].processSample(vl, vr);
                        pL += vl;
                        pR += vr;
                    }
                }
                accumulatePad(p, pL, pR);
            }

            // Metals (Pads 4..7)
            for (int m = 0; m < 4; ++m)
            {
                float pL = 0.0f, pR = 0.0f;
                for (int v = 0; v < kPadPolyphony; ++v)
                {
                    if (metalVoices_[m][v].isActive())
                    {
                        float vl = 0.0f, vr = 0.0f;
                        metalVoices_[m][v].processSample(vl, vr);
                        pL += vl;
                        pR += vr;
                    }
                }
                if (m == 3)
                {
                    for (int v = 0; v < kChromaPolyphony; ++v)
                    {
                        if (chromaBowedVoices_[v].isActive())
                        {
                            float vl = 0.0f, vr = 0.0f;
                            chromaBowedVoices_[v].processSample(vl, vr);
                            pL += vl;
                            pR += vr;
                        }
                    }
                }
                accumulatePad(4 + m, pL, pR);
            }

            // Pad 8: Sub Drop (+ chromatic sub voices)
            {
                float pL = 0.0f, pR = 0.0f;
                for (int v = 0; v < kPadPolyphony; ++v)
                {
                    if (subDropVoices_[v].isActive())
                    {
                        float vl = 0.0f, vr = 0.0f;
                        subDropVoices_[v].processSample(vl, vr);
                        pL += vl;
                        pR += vr;
                    }
                }
                for (int v = 0; v < kChromaPolyphony; ++v)
                {
                    if (chromaSubVoices_[v].isActive())
                    {
                        float vl = 0.0f, vr = 0.0f;
                        chromaSubVoices_[v].processSample(vl, vr);
                        pL += vl;
                        pR += vr;
                    }
                }
                accumulatePad(8, pL, pR);
            }

            // Pad 9: Hybrid Braaam (pad + chromatic polyphony)
            {
                float pL = 0.0f, pR = 0.0f;
                for (int v = 0; v < kChromaPolyphony; ++v)
                {
                    if (braaamVoices_[v].isActive())
                    {
                        float vl = 0.0f, vr = 0.0f;
                        braaamVoices_[v].processSample(vl, vr);
                        pL += vl;
                        pR += vr;
                    }
                }
                accumulatePad(9, pL, pR);
            }

            // Pad 10: Cinematic Riser
            {
                float pL = 0.0f, pR = 0.0f;
                for (int v = 0; v < kPadPolyphony; ++v)
                {
                    if (riserVoices_[v].isActive())
                    {
                        float vl = 0.0f, vr = 0.0f;
                        riserVoices_[v].processSample(vl, vr);
                        pL += vl;
                        pR += vr;
                    }
                }
                accumulatePad(10, pL, pR);
            }

            // Pad 11: Whoosh / Pass-By
            {
                float pL = 0.0f, pR = 0.0f;
                for (int v = 0; v < kPadPolyphony; ++v)
                {
                    if (whooshVoices_[v].isActive())
                    {
                        float vl = 0.0f, vr = 0.0f;
                        whooshVoices_[v].processSample(vl, vr);
                        pL += vl;
                        pR += vr;
                    }
                }
                accumulatePad(11, pL, pR);
            }

            // Scoring Stage 8x8 Householder FDN Reverb Return
            float wetL = 0.0f, wetR = 0.0f;
            reverb_.processSample(sendL, sendR, wetL, wetR);

            float mixL = dryL + wetL * (master_.stageMix * 0.95f);
            float mixR = dryR + wetR * (master_.stageMix * 0.95f);

            // Master Slam Bus (Sub Weight + Transient Shaper + Parallel Slam Comp + Transformer + True-Peak Limiter)
            masterBus_.processSample(mixL, mixR, master_);

            outL[s] = mixL;
            outR[s] = mixR;

            // Update telemetry buffers
            const float absL = std::fabs(mixL);
            const float absR = std::fabs(mixR);
            if (absL > peakHoldL_) peakHoldL_ = absL;
            if (absR > peakHoldR_) peakHoldR_ = absR;
            blockSqL += mixL * mixL;
            blockSqR += mixR * mixR;

            // Decimate waveform every 4 samples so 256 points span ~21 ms of rich cinematic waves
            if ((waveDecim_++ & 3) == 0)
            {
                waveRingL_[waveWriteIdx_] = mixL;
                waveRingR_[waveWriteIdx_] = mixR;
                waveWriteIdx_ = (waveWriteIdx_ + 1) % TelemetrySnapshot::kWavePoints;
            }

            // 24-band live log spectrum analyzer
            const float mono = 0.5f * (mixL + mixR);
            for (int b = 0; b < TelemetrySnapshot::kSpectrumBands; ++b)
            {
                const float bandOut = std::fabs(specFilters_[b].process(mono, dsp::SvfFilter::Type::BandPass));
                const float coeff = (bandOut > specEnv_[b]) ? 0.015f : 0.00055f;
                specEnv_[b] = dsp::flushDenormal(specEnv_[b] + coeff * (bandOut - specEnv_[b]));
            }
        }

        for (int p = 0; p < kNumPads; ++p)
            padFlash_[p] = dsp::flushDenormal(padFlash_[p] * flashDecay);

        const float invN = 1.0f / static_cast<float>(std::max(1, numSamples));
        const float instRmsL = std::sqrt(blockSqL * invN);
        const float instRmsR = std::sqrt(blockSqR * invN);
        rmsAccL_ = dsp::lerpf(rmsAccL_, instRmsL, 0.35f);
        rmsAccR_ = dsp::lerpf(rmsAccR_, instRmsR, 0.35f);
    }

    TelemetrySnapshot captureTelemetry() const noexcept
    {
        TelemetrySnapshot snap{};
        const int start = waveWriteIdx_;
        for (int i = 0; i < TelemetrySnapshot::kWavePoints; ++i)
        {
            const int idx = (start + i) % TelemetrySnapshot::kWavePoints;
            snap.waveL[i] = waveRingL_[idx];
            snap.waveR[i] = waveRingR_[idx];
        }
        for (int b = 0; b < TelemetrySnapshot::kSpectrumBands; ++b)
            snap.spectrum[b] = dsp::clampf(specEnv_[b] * 1.9f, 0.0f, 1.0f);
        snap.padFlash = padFlash_;
        snap.peakL = peakHoldL_;
        snap.peakR = peakHoldR_;
        snap.rmsL = rmsAccL_;
        snap.rmsR = rmsAccR_;
        snap.limiterGrDb = masterBus_.getLimiterGainReductionDb();
        snap.activeStep = sequencer_.currentStep();
        return snap;
    }

private:
    float sr_ = 48000.0f;
    int currentPreset_ = 0;
    int selectedPad_ = 0;
    uint32_t triggerCounter_ = 0;

    std::array<PadParams, kNumPads> pads_{};
    MasterParams master_{};
    StageSpace cachedSpace_ = StageSpace::ScoringStage;
    float cachedStageSize_ = 0.55f;

    std::array<std::array<dsp::TaikoVoice, kPadPolyphony>, 4> taikoVoices_{};
    std::array<int, 4> taikoCursor_{};

    std::array<std::array<dsp::MetalImpactVoice, kPadPolyphony>, 4> metalVoices_{};
    std::array<int, 4> metalCursor_{};

    std::array<dsp::SubDropVoice, kPadPolyphony> subDropVoices_{};
    int subCursor_ = 0;

    std::array<dsp::BraaamVoice, kChromaPolyphony> braaamVoices_{};
    int braaamCursor_ = 0;

    std::array<dsp::SubDropVoice, kChromaPolyphony> chromaSubVoices_{};
    int chromaSubCursor_ = 0;

    std::array<dsp::MetalImpactVoice, kChromaPolyphony> chromaBowedVoices_{};
    int chromaBowedCursor_ = 0;

    std::array<dsp::RiserVoice, kPadPolyphony> riserVoices_{};
    int riserCursor_ = 0;

    std::array<dsp::WhooshVoice, kPadPolyphony> whooshVoices_{};
    int whooshCursor_ = 0;

    dsp::ScoringStageReverb reverb_;
    dsp::MasterSlamBus masterBus_;
    ImpactSequencer sequencer_;

    // Telemetry state
    std::array<float, TelemetrySnapshot::kWavePoints> waveRingL_{};
    std::array<float, TelemetrySnapshot::kWavePoints> waveRingR_{};
    int waveWriteIdx_ = 0;
    int waveDecim_ = 0;
    std::array<dsp::SvfFilter, TelemetrySnapshot::kSpectrumBands> specFilters_{};
    std::array<float, TelemetrySnapshot::kSpectrumBands> specEnv_{};
    std::array<float, kNumPads> padFlash_{};
    float peakHoldL_ = 0.0f, peakHoldR_ = 0.0f;
    float rmsAccL_ = 0.0f, rmsAccR_ = 0.0f;
};

} // namespace impactx
