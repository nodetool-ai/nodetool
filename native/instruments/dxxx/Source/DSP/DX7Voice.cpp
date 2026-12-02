#include "DX7Voice.h"
#include <algorithm>
#include <cmath>

namespace dxxx {

void DX7Voice::prepare(double sampleRate) {
    sampleRate_ = sampleRate;
    DX7Tables::initialize();
    reset();
}

void DX7Voice::reset() {
    active_ = false;
    released_ = false;
    phase24_.fill(0);
    opOut_.fill(0.0f);
    fbPrev1_ = 0.0f;
    fbPrev2_ = 0.0f;
    dacLpfState_ = 0.0f;
    lastEnergy_ = 0.0f;
}

void DX7Voice::noteOn(int midiNote, int velocity, const DXXXPatch& patch) {
    midiNote_ = std::clamp(midiNote, 0, 127);
    velocity_ = std::clamp(velocity, 1, 127);
    active_ = true;
    released_ = false;

    int transposedNote = midiNote_ + (patch.transpose - 24);
    double baseNoteFreq = 440.0 * std::pow(2.0, (static_cast<double>(transposedNote) - 69.0) / 12.0);

    for (int i = 0; i < 6; ++i) {
        const auto& op = patch.ops[i];
        if (patch.oscKeySync) {
            phase24_[i] = 0;
        }
        baseFreqs_[i] = DX7Tables::computeOperatorFrequency(
            baseNoteFreq, op.fixedMode, op.coarse, op.fine, op.detune);

        float baseInternal = static_cast<float>(DX7Tables::outputLevelToInternal(op.outputLevel));
        float klsOffset = DX7Tables::keyboardLevelScale(
            midiNote_, op.klsBreakPoint, op.klsLeftDepth, op.klsRightDepth,
            op.klsLeftCurve, op.klsRightCurve);
        float velOffset = DX7Tables::velocityScale(velocity_, op.velSens);

        opStaticLevel_[i] = std::clamp(baseInternal + klsOffset + velOffset, 0.0f, 4095.0f);
        opEg_[i].trigger(op.egRate, op.egLevel, midiNote_, op.krs, sampleRate_);
        opOut_[i] = 0.0f;
    }

    pitchEg_.trigger(patch.pitchEgRate, patch.pitchEgLevel, sampleRate_);
    fbPrev1_ = 0.0f;
    fbPrev2_ = 0.0f;
    lastEnergy_ = 1.0f;
}

void DX7Voice::noteOff() {
    if (!active_ || released_) return;
    released_ = true;
    for (int i = 0; i < 6; ++i) {
        opEg_[i].release();
    }
    pitchEg_.release();
}

void DX7Voice::forceQuickRelease() {
    released_ = true;
    for (int i = 0; i < 6; ++i) {
        opEg_[i].forceQuickRelease(sampleRate_);
    }
}

float DX7Voice::processSample(const DXXXPatch& patch,
                              float lfoVal,
                              float pitchBendSemitones,
                              float modWheel0to1) {
    if (!active_) return 0.0f;

    const auto& alg = kDX7Algorithms[patch.algorithm & 31];
    const bool quantize14 = (patch.dacMode == DacMode::DX7_MkI_12Bit);

    // Pitch EG + Pitch Bend + LFO Pitch Modulation
    float pitchEgSemi = pitchEg_.process();
    // DX7 Pitch Mod Sensitivity 0..7 scales LFO PMD + Mod Wheel
    static constexpr float kPmsScale[8] = { 0.0f, 0.10f, 0.22f, 0.38f, 0.62f, 1.05f, 1.85f, 3.60f };
    float pms = kPmsScale[std::clamp(patch.lfoPitchSens, 0, 7)];
    float lfoPitchDepth = (static_cast<float>(patch.lfoPmd) / 99.0f) + modWheel0to1 * 0.45f;
    float totalPitchSemi = pitchEgSemi + pitchBendSemitones + lfoVal * pms * lfoPitchDepth;
    double pitchMul = (std::abs(totalPitchSemi) > 1e-4f)
                    ? std::pow(2.0, static_cast<double>(totalPitchSemi) / 12.0)
                    : 1.0;

    // LFO Amp Modulation (unipolar downward attenuation, authentic DX7)
    static constexpr float kAmsScale[4] = { 0.0f, 0.35f, 0.70f, 1.0f };
    float lfoAmd = (static_cast<float>(patch.lfoAmd) / 99.0f) + modWheel0to1 * 0.25f;
    float lfoUnipolar = 0.5f * (1.0f - lfoVal); // 0..1 downward dip

    // Authentic DX7 2-sample averaged self-feedback table (in cycles = radians / 2*pi).
    // Self-FM with 2-sample average remains clean and sawtooth-like up to ~0.27 cycles (~1.7 rad);
    // above ~0.32 cycles it enters chaotic Nyquist bifurcation.
    static constexpr float kFeedbackCycles[8] = {
        0.0f, 0.0078125f, 0.015625f, 0.03125f, 0.0625f, 0.125f, 0.205f, 0.265f
    };
    const float fbScale = kFeedbackCycles[std::clamp(patch.feedback, 0, 7)];

    // Authentic DX7 modulator phase deviation (~3.1*pi rad at OL=99, warm crystalline E.Piano at OL=89/58)
    constexpr float kModCyclesPerUnit = 1.55f;
    constexpr float kPhaseFullCycle = 16777216.0f; // 2^24

    float carrierSum = 0.0f;
    bool anyCarrierActive = false;
    float carrierEnergy = 0.0f;

    // Evaluate OP6 (idx 5) down to OP1 (idx 0)
    for (int op = 5; op >= 0; --op) {
        const auto& opParam = patch.ops[op];
        float egLevel = opEg_[op].process();
        const bool isCarrier = (alg.carrierMask & (1 << op)) != 0;

        if (isCarrier && !opEg_[op].isDone()) {
            anyCarrierActive = true;
        }

        if (!opParam.enabled || opParam.outputLevel == 0) {
            opOut_[op] = 0.0f;
            continue;
        }

        // Combine static level (OL + KLS + Vel) with EG level (in DX7, EG attenuates from 4064)
        float totalInternal = opStaticLevel_[op] - (4064.0f - egLevel);

        // Apply LFO Amplitude Modulation if AMS > 0
        if (opParam.ams > 0 && lfoAmd > 0.001f) {
            float amAtten = lfoUnipolar * lfoAmd * kAmsScale[opParam.ams & 3] * 1800.0f;
            totalInternal -= amAtten;
        }

        float gain = DX7Tables::internalLevelToLinear(totalInternal);

        // Advance oscillator phase (fixed-frequency operators ignore pitch bend & pitch EG)
        double freq = opParam.fixedMode ? baseFreqs_[op] : (baseFreqs_[op] * pitchMul);
        uint32_t inc24 = static_cast<uint32_t>(std::clamp(freq / sampleRate_, 0.0, 0.49) * kPhaseFullCycle);
        phase24_[op] = (phase24_[op] + inc24) & 0xFFFFFFu;

        // Gather modulation from upstream modulators
        float modCycles = 0.0f;
        uint8_t mask = alg.modMask[op];
        if (mask != 0) {
            for (int src = op + 1; src < 6; ++src) {
                if (mask & (1 << src)) {
                    modCycles += opOut_[src] * kModCyclesPerUnit;
                }
            }
        }

        // Apply 2-sample averaged feedback if this op is the feedback destination
        if (op == alg.fbDestOp && fbScale > 0.0f) {
            float fbAvg = 0.5f * (fbPrev1_ + fbPrev2_);
            modCycles += fbAvg * fbScale;
        }

        // Compute phase-modulated sine lookup
        int32_t phaseModOffset = static_cast<int32_t>(modCycles * kPhaseFullCycle);
        uint32_t effPhase = (phase24_[op] + static_cast<uint32_t>(phaseModOffset)) & 0xFFFFFFu;
        float sample = DX7Tables::fastSin(effPhase, quantize14) * gain;
        opOut_[op] = sample;

        if (isCarrier) {
            carrierSum += sample;
            carrierEnergy += gain;
        }
    }

    // Update 2-sample feedback delay line from the feedback source operator
    fbPrev2_ = fbPrev1_;
    fbPrev1_ = opOut_[alg.fbSourceOp];

    if (!anyCarrierActive) {
        active_ = false;
        lastEnergy_ = 0.0f;
        return 0.0f;
    }

    // Polyphonic headroom scaling (clean 6-10 note jazz chords with zero bus clipping!)
    int numCarriers = std::max(1, countCarriers(patch.algorithm));
    float normScale = 0.175f / std::sqrt(static_cast<float>(numCarriers));
    float out = carrierSum * normScale;

    // Hardware DAC Emulation
    if (patch.dacMode == DacMode::DX7_MkI_12Bit) {
        out = DX7Tables::quantizeYM3012(out);
        // Classic DX7 MkI warm analog reconstruction filter (~13.5 kHz single-pole)
        float alpha = std::clamp(static_cast<float>(6.2831853 * 13500.0 / (sampleRate_ + 6.2831853 * 13500.0)), 0.05f, 0.99f);
        dacLpfState_ += alpha * (out - dacLpfState_);
        out = dacLpfState_;
    } else if (patch.dacMode == DacMode::DX7_MkII_16Bit) {
        // Subtle 16-bit warm smoothing (~17 kHz)
        float alpha = std::clamp(static_cast<float>(6.2831853 * 17000.0 / (sampleRate_ + 6.2831853 * 17000.0)), 0.05f, 0.99f);
        dacLpfState_ += alpha * (out - dacLpfState_);
        out = dacLpfState_;
    }

    lastEnergy_ = carrierEnergy;
    return out;
}

} // namespace dxxx
