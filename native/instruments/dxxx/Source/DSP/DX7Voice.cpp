#include "DX7Voice.h"
#include <algorithm>
#include <cmath>

namespace dxxx {

namespace {
inline float flushDenormal(float x) noexcept {
    return (std::abs(x) < 1.0e-20f) ? 0.0f : x;
}
} // namespace

void DX7Voice::prepare(double sampleRate) {
    sampleRate_ = std::max(8000.0, sampleRate);
    DX7Tables::initialize();
    constexpr double kTwoPi = 6.28318530717958647692;
    dacAlphaMkI_  = static_cast<float>(1.0 - std::exp(-kTwoPi * 13500.0 / sampleRate_));
    dacAlphaMkII_ = static_cast<float>(1.0 - std::exp(-kTwoPi * 17000.0 / sampleRate_));
    reset();
}

void DX7Voice::reset() {
    active_ = false;
    released_ = false;
    stealing_ = false;
    stealGain_ = 1.0f;
    stealStep_ = 0.0f;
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
    stealing_ = false;
    stealGain_ = 1.0f;
    stealStep_ = 0.0f;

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
    dacLpfState_ = 0.0f;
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
    startStealFade(8.0);
}

void DX7Voice::startStealFade(double fadeMs) {
    if (!active_) return;
    released_ = true;
    stealing_ = true;
    const double fadeSamples = std::max(8.0, fadeMs * 0.001 * sampleRate_);
    stealStep_ = static_cast<float>(1.0 / fadeSamples);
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
    float lfoUnipolar = 0.5f * (1.0f - lfoVal);

    static constexpr float kFeedbackCycles[8] = {
        0.0f, 0.0078125f, 0.015625f, 0.03125f, 0.0625f, 0.125f, 0.205f, 0.265f
    };
    const float fbScale = kFeedbackCycles[std::clamp(patch.feedback, 0, 7)];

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

        float totalInternal = opStaticLevel_[op] - (4064.0f - egLevel);

        if (opParam.ams > 0 && lfoAmd > 0.001f) {
            float amAtten = lfoUnipolar * lfoAmd * kAmsScale[opParam.ams & 3] * 1800.0f;
            totalInternal -= amAtten;
        }

        float gain = DX7Tables::internalLevelToLinear(totalInternal);

        double freq = opParam.fixedMode ? baseFreqs_[op] : (baseFreqs_[op] * pitchMul);
        uint32_t inc24 = static_cast<uint32_t>(std::clamp(freq / sampleRate_, 0.0, 0.49) * kPhaseFullCycle);
        phase24_[op] = (phase24_[op] + inc24) & 0xFFFFFFu;

        float modCycles = 0.0f;
        uint8_t mask = alg.modMask[op];
        if (mask != 0) {
            for (int src = op + 1; src < 6; ++src) {
                if (mask & (1 << src)) {
                    modCycles += opOut_[src] * kModCyclesPerUnit;
                }
            }
        }

        if (op == alg.fbDestOp && fbScale > 0.0f) {
            float fbAvg = 0.5f * (fbPrev1_ + fbPrev2_);
            modCycles += fbAvg * fbScale;
        }

        int32_t phaseModOffset = static_cast<int32_t>(modCycles * kPhaseFullCycle);
        uint32_t effPhase = (phase24_[op] + static_cast<uint32_t>(phaseModOffset)) & 0xFFFFFFu;
        float sample = DX7Tables::fastSin(effPhase, quantize14) * gain;
        opOut_[op] = sample;

        if (isCarrier) {
            carrierSum += sample;
            carrierEnergy += gain;
        }
    }

    fbPrev2_ = fbPrev1_;
    fbPrev1_ = flushDenormal(opOut_[alg.fbSourceOp]);

    if (!anyCarrierActive) {
        active_ = false;
        stealing_ = false;
        lastEnergy_ = 0.0f;
        return 0.0f;
    }

    int numCarriers = std::max(1, countCarriers(patch.algorithm));
    float normScale = 0.175f / std::sqrt(static_cast<float>(numCarriers));
    float out = carrierSum * normScale;

    if (patch.dacMode == DacMode::DX7_MkI_12Bit) {
        out = DX7Tables::quantizeYM3012(out);
        dacLpfState_ = flushDenormal(dacLpfState_ + dacAlphaMkI_ * (out - dacLpfState_));
        out = dacLpfState_;
    } else if (patch.dacMode == DacMode::DX7_MkII_16Bit) {
        dacLpfState_ = flushDenormal(dacLpfState_ + dacAlphaMkII_ * (out - dacLpfState_));
        out = dacLpfState_;
    }

    if (stealing_) {
        // Smooth raised-cosine fade-out for zero-click voice stealing & AllNotesOff
        const float env = 0.5f - 0.5f * std::cos(3.1415926535f * stealGain_);
        out *= env;
        stealGain_ -= stealStep_;
        if (stealGain_ <= 0.0f) {
            stealGain_ = 0.0f;
            active_ = false;
            stealing_ = false;
            lastEnergy_ = 0.0f;
            return 0.0f;
        }
    }

    lastEnergy_ = carrierEnergy * stealGain_;
    return out;
}

} // namespace dxxx
