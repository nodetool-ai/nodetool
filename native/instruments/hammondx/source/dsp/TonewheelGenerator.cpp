#include "TonewheelGenerator.h"
#include <algorithm>
#include <cmath>

namespace hammondx {

namespace {
inline float flushDenormal(float x) noexcept {
    return (std::abs(x) < 1.0e-20f) ? 0.0f : x;
}
} // namespace

TonewheelGenerator::TonewheelGenerator() {
    // Deterministic subtle vintage tonewheel calibration tolerances (+/- 0.7 dB)
    // and randomized initial spinning phases so wheels don't start artificially aligned!
    uint32_t s = 0x1958B301u;
    auto randFloat = [&s]() {
        s = s * 1664525u + 1013904223u;
        return static_cast<float>(s >> 8) * (1.0f / 16777216.0f);
    };

    for (int w = 0; w < kNumTonewheels; ++w) {
        initialWheelPhase_[w] = static_cast<double>(randFloat());
        wheelPhase_[w] = initialWheelPhase_[w];
        wheelTolerance_[w] = 0.93f + 0.14f * randFloat();
    }

    buildWavetables();
    prepare(44100.0);
}

void TonewheelGenerator::buildWavetables() {
    for (int i = 0; i <= kTableSize; ++i) {
        const double t = kTwoPi * static_cast<double>(i) / static_cast<double>(kTableSize);

        sineTable_[i] = static_cast<float>(std::sin(t));

        const double bassWave =
            1.00 * std::sin(t)
            + 0.34 * std::sin(2.0 * t + 0.18)
            + 0.28 * std::sin(3.0 * t + 0.05)
            + 0.12 * std::sin(4.0 * t + 0.30)
            + 0.10 * std::sin(5.0 * t)
            + 0.04 * std::sin(6.0 * t);
        complexBassTable_[i] = static_cast<float>(bassWave * 0.72);

        const double warmWave =
            1.00 * std::sin(t)
            + 0.055 * std::sin(2.0 * t + 0.12)
            + 0.028 * std::sin(3.0 * t);
        warmMidTable_[i] = static_cast<float>(warmWave * 0.96);
    }
}

void TonewheelGenerator::prepare(double sampleRate) {
    sampleRate_ = std::max(8000.0, sampleRate);

    updateFrequencies();
    updateCalibrationCurve();

    motorInc_ = 20.0 / sampleRate_;

    // Per-sample drawbar smoother (~12 ms)
    drawbarSmoothCoeff_ = static_cast<float>(1.0 - std::exp(-1.0 / (sampleRate_ * 0.012)));

    // Ultra-fast contact closure (~0.24 ms rise, ~0.75 ms release)
    contactRiseCoeff_ = static_cast<float>(1.0 - std::exp(-1.0 / (sampleRate_ * 0.00024)));
    contactFallCoeff_ = static_cast<float>(1.0 - std::exp(-1.0 / (sampleRate_ * 0.00075)));

    // Pedalboard contacts (~6ms / ~24ms)
    pedalRiseCoeff_ = static_cast<float>(1.0 - std::exp(-1.0 / (sampleRate_ * 0.006)));
    pedalFallCoeff_ = static_cast<float>(1.0 - std::exp(-1.0 / (sampleRate_ * 0.024)));

    // Authentic B-3 RC percussion attack (~1.2 ms, SR-invariant!) & decay
    percAttackCoeff_    = static_cast<float>(1.0 - std::exp(-1.0 / (sampleRate_ * 0.0012)));
    percFastDecayCoeff_ = static_cast<float>(std::exp(-1.0 / (sampleRate_ * 0.082)));
    percSlowDecayCoeff_ = static_cast<float>(std::exp(-1.0 / (sampleRate_ * 0.295)));

    // Busbar contact-arc & matching-transformer click resonator (~3.4 kHz resonant bandpass, Q ~ 2.1)
    const double fc = std::min(3400.0, sampleRate_ * 0.35);
    const double r = std::exp(-kPi * (fc / 2.1) / sampleRate_);
    const double w0 = kTwoPi * fc / sampleRate_;
    clickA1_ = static_cast<float>(-2.0 * r * std::cos(w0));
    clickA2_ = static_cast<float>(r * r);
    clickB0_ = static_cast<float>(1.0 - r);

    // Subtle wooden keybed thump lowpass (~380 Hz)
    clickThumpCoeff_ = static_cast<float>(1.0 - std::exp(-kTwoPi * 380.0 / sampleRate_));

    setParams(params_);
    snapDrawbarSmoothers();
    smoothersInitialized_ = false;
}

void TonewheelGenerator::clearAllKeysImmediate() {
    for (auto& k : upperKeys_) {
        k.held = false;
        k.active = false;
        k.contactEnv.fill(0.0f);
        k.delaySamples.fill(0);
        k.contactClosed.fill(false);
    }
    for (auto& k : lowerKeys_) {
        k.held = false;
        k.active = false;
        k.contactEnv.fill(0.0f);
        k.delaySamples.fill(0);
        k.contactClosed.fill(false);
    }
    for (auto& p : pedalKeys_) {
        p.held = false;
        p.active = false;
        p.env = 0.0f;
    }
    numActiveUpper_ = 0;
    numActiveLower_ = 0;
    upperHeldCount_ = 0;
    lowerHeldCount_ = 0;
    pedalHeldCount_ = 0;
    percArmed_ = true;
}

void TonewheelGenerator::snapDrawbarSmoothers() {
    upperGains_ = targetUpperGains_;
    lowerGains_ = targetLowerGains_;
    pedalGains_ = targetPedalGains_;
}

void TonewheelGenerator::reset() {
    clearAllKeysImmediate();
    wheelPhase_ = initialWheelPhase_;
    motorPhase_ = 0.0;
    rngState_ = 0x58B31958u;
    percEnv_ = 0.0f;
    percAttackEnv_ = 0.0f;
    percArmed_ = true;
    clickExcUpper_ = clickExcLower_ = 0.0f;
    clickZ1Upper_ = clickZ2Upper_ = 0.0f;
    clickZ1Lower_ = clickZ2Lower_ = 0.0f;
    clickLpUpper_ = clickLpLower_ = 0.0f;
    snapDrawbarSmoothers();
    smoothersInitialized_ = false;
}

void TonewheelGenerator::updateFrequencies() {
    for (int w = 0; w < kNumTonewheels; ++w) {
        const double freq = getTonewheelFrequency(w, params_.tuningHz);
        wheelInc_[w] = freq / sampleRate_;
    }
}

void TonewheelGenerator::updateCalibrationCurve() {
    const float age = std::clamp(params_.generatorAge, 0.0f, 1.0f);

    for (int w = 0; w < kNumTonewheels; ++w) {
        float curve = 1.0f;
        if (w < 24) {
            const float bassFactor = 1.0f - (static_cast<float>(w) / 24.0f);
            curve += bassFactor * (0.06f + 0.08f * age);
        }
        const float midDist = (static_cast<float>(w) - 36.0f) / 18.0f;
        curve += std::exp(-midDist * midDist) * (0.05f + 0.10f * age);

        if (w > 68) {
            const float hfNorm = static_cast<float>(w - 68) / 22.0f;
            const float hfRolloff = hfNorm * hfNorm * (0.06f + 0.24f * age);
            curve *= std::max(0.55f, 1.0f - hfRolloff);
        }

        const float tol = 1.0f + (wheelTolerance_[w] - 1.0f) * (0.20f + 0.80f * age);
        wheelCalib_[w] = curve * tol;
    }
}

void TonewheelGenerator::setParams(const TonewheelParams& params) {
    const bool freqChanged = std::abs(params.tuningHz - params_.tuningHz) > 0.01f;
    const bool ageChanged = std::abs(params.generatorAge - params_.generatorAge) > 0.001f;

    params_ = params;

    for (int d = 0; d < kNumDrawbars; ++d) {
        targetUpperGains_[d] = getDrawbarGain(params_.upperDrawbars[d]);
        targetLowerGains_[d] = getDrawbarGain(params_.lowerDrawbars[d]);
    }
    for (int d = 0; d < kNumPedalDrawbars; ++d) {
        targetPedalGains_[d] = getDrawbarGain(params_.pedalDrawbars[d]);
    }

    if (freqChanged) {
        updateFrequencies();
    }
    if (ageChanged) {
        updateCalibrationCurve();
    }
}

void TonewheelGenerator::noteOn(int manual, int midiNote, float velocity) {
    // MIDI spec: velocity 0 Note-On is equivalent to Note-Off
    if (velocity <= 0.0f) {
        noteOff(manual, midiNote);
        return;
    }
    const float vel = std::clamp(velocity, 0.05f, 1.0f);

    if (manual == 0) {
        if (midiNote < kManualMinNote || midiNote > kManualMaxNote) return;
        const int idx = midiNote - kManualMinNote;
        auto& k = upperKeys_[idx];

        if (!k.held) {
            if (upperHeldCount_ == 0 && percArmed_ && params_.percOn) {
                percEnv_ = 1.0f;
                percAttackEnv_ = 0.0f;
                percArmed_ = false;
            }
            ++upperHeldCount_;
        }

        k.held = true;
        k.velocity = vel;

        if (!k.active) {
            k.active = true;
            activeUpperIndices_[numActiveUpper_++] = idx;
        }

        const float maxStaggerMs = 0.35f + (1.0f - vel) * 2.2f;
        const float maxStaggerSamples = maxStaggerMs * 0.001f * static_cast<float>(sampleRate_);
        for (int d = 0; d < kNumDrawbars; ++d) {
            const float jitter = 0.5f * (nextNoise() + 1.0f);
            const float normPos = (static_cast<float>(d) / 8.0f) * 0.45f + jitter * 0.55f;
            k.delaySamples[d] = static_cast<int>(normPos * maxStaggerSamples);
            k.contactClosed[d] = false;
        }
    } else if (manual == 1) {
        if (midiNote < kManualMinNote || midiNote > kManualMaxNote) return;
        const int idx = midiNote - kManualMinNote;
        auto& k = lowerKeys_[idx];

        if (!k.held) {
            ++lowerHeldCount_;
        }
        k.held = true;
        k.velocity = vel;

        if (!k.active) {
            k.active = true;
            activeLowerIndices_[numActiveLower_++] = idx;
        }

        const float maxStaggerMs = 0.35f + (1.0f - vel) * 2.2f;
        const float maxStaggerSamples = maxStaggerMs * 0.001f * static_cast<float>(sampleRate_);
        for (int d = 0; d < kNumDrawbars; ++d) {
            const float jitter = 0.5f * (nextNoise() + 1.0f);
            const float normPos = (static_cast<float>(d) / 8.0f) * 0.45f + jitter * 0.55f;
            k.delaySamples[d] = static_cast<int>(normPos * maxStaggerSamples);
            k.contactClosed[d] = false;
        }
    } else if (manual == 2) {
        if (midiNote < kPedalMinNote || midiNote > kPedalMaxNote) return;
        const int idx = midiNote - kPedalMinNote;
        auto& p = pedalKeys_[idx];
        if (!p.held) {
            ++pedalHeldCount_;
        }
        p.held = true;
        p.active = true;
    }
}

void TonewheelGenerator::noteOff(int manual, int midiNote) {
    if (manual == 0) {
        if (midiNote < kManualMinNote || midiNote > kManualMaxNote) return;
        const int idx = midiNote - kManualMinNote;
        auto& k = upperKeys_[idx];
        if (k.held) {
            k.held = false;
            upperHeldCount_ = std::max(0, upperHeldCount_ - 1);
            if (upperHeldCount_ == 0) {
                percArmed_ = true;
            }
            const float maxStaggerSamples = 0.0011f * static_cast<float>(sampleRate_);
            for (int d = 0; d < kNumDrawbars; ++d) {
                const float jitter = 0.5f * (nextNoise() + 1.0f);
                k.delaySamples[d] = static_cast<int>(jitter * maxStaggerSamples);
            }
        }
    } else if (manual == 1) {
        if (midiNote < kManualMinNote || midiNote > kManualMaxNote) return;
        const int idx = midiNote - kManualMinNote;
        auto& k = lowerKeys_[idx];
        if (k.held) {
            k.held = false;
            lowerHeldCount_ = std::max(0, lowerHeldCount_ - 1);
            const float maxStaggerSamples = 0.0011f * static_cast<float>(sampleRate_);
            for (int d = 0; d < kNumDrawbars; ++d) {
                const float jitter = 0.5f * (nextNoise() + 1.0f);
                k.delaySamples[d] = static_cast<int>(jitter * maxStaggerSamples);
            }
        }
    } else if (manual == 2) {
        if (midiNote < kPedalMinNote || midiNote > kPedalMaxNote) return;
        const int idx = midiNote - kPedalMinNote;
        auto& p = pedalKeys_[idx];
        if (p.held) {
            p.held = false;
            pedalHeldCount_ = std::max(0, pedalHeldCount_ - 1);
        }
    }
}

void TonewheelGenerator::allNotesOff() {
    // Smooth click-free release: unhold all keys so contacts ramp cleanly to zero
    for (auto& k : upperKeys_) {
        k.held = false;
        k.delaySamples.fill(0);
    }
    for (auto& k : lowerKeys_) {
        k.held = false;
        k.delaySamples.fill(0);
    }
    for (auto& p : pedalKeys_) {
        p.held = false;
    }
    upperHeldCount_ = 0;
    lowerHeldCount_ = 0;
    pedalHeldCount_ = 0;
    percArmed_ = true;
}

inline float TonewheelGenerator::lookupTable(const std::array<float, kTableSize + 1>& table, double phase) const noexcept {
    const double scaled = phase * static_cast<double>(kTableSize);
    const int idx = static_cast<int>(scaled) & kTableMask;
    const float frac = static_cast<float>(scaled - static_cast<double>(static_cast<int>(scaled)));
    return table[idx] + frac * (table[idx + 1] - table[idx]);
}

inline float TonewheelGenerator::nextNoise() noexcept {
    rngState_ = rngState_ * 1664525u + 1013904223u;
    return static_cast<float>(static_cast<int32_t>(rngState_)) * (1.0f / 2147483648.0f);
}

TonewheelOutput TonewheelGenerator::processSample() noexcept {
    // Smooth drawbar gains per sample (snap on first sample after prepare/reset)
    if (!smoothersInitialized_) {
        snapDrawbarSmoothers();
        smoothersInitialized_ = true;
    } else {
        for (int d = 0; d < kNumDrawbars; ++d) {
            upperGains_[d] += drawbarSmoothCoeff_ * (targetUpperGains_[d] - upperGains_[d]);
            lowerGains_[d] += drawbarSmoothCoeff_ * (targetLowerGains_[d] - lowerGains_[d]);
        }
        for (int d = 0; d < kNumPedalDrawbars; ++d) {
            pedalGains_[d] += drawbarSmoothCoeff_ * (targetPedalGains_[d] - pedalGains_[d]);
        }
    }

    // 1. Advance synchronous motor & all 91 physical tonewheels continuously
    motorPhase_ += motorInc_;
    if (motorPhase_ >= 1.0) motorPhase_ -= 1.0;
    const double motorFlutter = 1.0 + 0.00022 * std::sin(kTwoPi * motorPhase_);

    bool anyPedalActive = false;
    for (int i = 0; i < kNumPedalKeys; ++i) {
        if (pedalKeys_[i].active) { anyPedalActive = true; break; }
    }
    const bool anyNotePlaying = (numActiveUpper_ > 0 || numActiveLower_ > 0 || anyPedalActive);
    const bool clickTailActive = (std::abs(clickZ1Upper_) > 1e-7f || std::abs(clickZ2Upper_) > 1e-7f ||
                                  std::abs(clickLpUpper_) > 1e-7f || std::abs(clickZ1Lower_) > 1e-7f ||
                                  std::abs(clickZ2Lower_) > 1e-7f || std::abs(clickLpLower_) > 1e-7f);

    if (!anyNotePlaying) {
        // Fast idle phase advance (keeps physical spinning phase accurate with minimal CPU)
        for (int w = 0; w < kNumTonewheels; ++w) {
            wheelPhase_[w] += wheelInc_[w] * motorFlutter;
            if (wheelPhase_[w] >= 1.0) wheelPhase_[w] -= 1.0;
        }
        if (params_.percOn && percEnv_ > 1e-5f) {
            percAttackEnv_ += percAttackCoeff_ * (1.0f - percAttackEnv_);
            percEnv_ *= (params_.percFast ? percFastDecayCoeff_ : percSlowDecayCoeff_);
        } else {
            percEnv_ = 0.0f;
        }
        if (!clickTailActive) {
            return {};
        }
    }

    const float warmBlend = 0.35f + 0.65f * params_.generatorAge;
    if (anyNotePlaying) {
        for (int w = 0; w < kNumTonewheels; ++w) {
            wheelPhase_[w] += wheelInc_[w] * motorFlutter;
            if (wheelPhase_[w] >= 1.0) {
                wheelPhase_[w] -= 1.0;
            }

            float sample = 0.0f;
            if (w < 12) {
                sample = lookupTable(complexBassTable_, wheelPhase_[w]);
            } else if (w < 58) {
                const float pure = lookupTable(sineTable_, wheelPhase_[w]);
                const float warm = lookupTable(warmMidTable_, wheelPhase_[w]);
                sample = pure + warmBlend * (warm - pure);
            } else {
                sample = lookupTable(sineTable_, wheelPhase_[w]);
            }

            wheelRawSample_[w] = sample * wheelCalib_[w];
        }
    }

    std::array<float, kNumTonewheels> upperWheelTap{};
    std::array<float, kNumTonewheels> lowerWheelTap{};
    std::array<float, kNumTonewheels> percWheelTap{};
    std::array<float, kNumTonewheels> pedalWheelTap{};

    const int percDrawbarIdx = params_.percThird ? 4 : 3;
    const bool steal1Foot = params_.percOn && params_.percSteal1Foot;

    // 2. Process Upper Manual 9-contact keybed
    int writeIdx = 0;
    for (int i = 0; i < numActiveUpper_; ++i) {
        const int keyIdx = activeUpperIndices_[i];
        auto& k = upperKeys_[keyIdx];
        const int midiNote = kManualMinNote + keyIdx;
        bool anyContactActive = k.held;

        for (int d = 0; d < kNumDrawbars; ++d) {
            const float drawbarGain = (d == 8 && steal1Foot) ? 0.0f : upperGains_[d];
            const bool needForPerc = (params_.percOn && d == percDrawbarIdx && percEnv_ > 1e-4f);

            if (k.delaySamples[d] > 0) {
                --k.delaySamples[d];
                anyContactActive = true;
            } else {
                const float target = k.held ? 1.0f : 0.0f;
                const float coeff = k.held ? contactRiseCoeff_ : contactFallCoeff_;

                if (k.held && !k.contactClosed[d]) {
                    k.contactClosed[d] = true;
                    if (drawbarGain > 0.001f || needForPerc) {
                        const int w = getFoldedTonewheelIndex(midiNote, d, params_.lowerFoldback);
                        const float instantVolt = wheelRawSample_[w];
                        const float clickWeight = (drawbarGain > 0.001f ? (0.35f + 0.65f * drawbarGain) : 0.45f);
                        const float arcImpulse = (instantVolt * 0.72f + nextNoise() * 0.42f)
                                               * clickWeight * (0.65f + 0.35f * k.velocity);
                        clickExcUpper_ += arcImpulse;
                    }
                }

                k.contactEnv[d] = flushDenormal(k.contactEnv[d] + coeff * (target - k.contactEnv[d]));
            }

            const float env = k.contactEnv[d];
            if (env > 1e-4f) {
                anyContactActive = true;
                if (drawbarGain > 0.001f || needForPerc) {
                    const int w = getFoldedTonewheelIndex(midiNote, d, params_.lowerFoldback);
                    if (drawbarGain > 0.001f) {
                        upperWheelTap[w] += env * drawbarGain;
                    }
                    if (needForPerc) {
                        percWheelTap[w] += env;
                    }
                }
            } else if (!k.held) {
                k.contactEnv[d] = 0.0f;
            }
        }

        if (anyContactActive) {
            activeUpperIndices_[writeIdx++] = keyIdx;
        } else {
            k.active = false;
        }
    }
    numActiveUpper_ = writeIdx;

    // 3. Process Lower Manual 9-contact keybed
    writeIdx = 0;
    for (int i = 0; i < numActiveLower_; ++i) {
        const int keyIdx = activeLowerIndices_[i];
        auto& k = lowerKeys_[keyIdx];
        const int midiNote = kManualMinNote + keyIdx;
        bool anyContactActive = k.held;

        for (int d = 0; d < kNumDrawbars; ++d) {
            const float drawbarGain = lowerGains_[d];
            if (k.delaySamples[d] > 0) {
                --k.delaySamples[d];
                anyContactActive = true;
            } else {
                const float target = k.held ? 1.0f : 0.0f;
                const float coeff = k.held ? contactRiseCoeff_ : contactFallCoeff_;

                if (k.held && !k.contactClosed[d]) {
                    k.contactClosed[d] = true;
                    if (drawbarGain > 0.001f) {
                        const int w = getFoldedTonewheelIndex(midiNote, d, params_.lowerFoldback);
                        const float arcImpulse = (wheelRawSample_[w] * 0.72f + nextNoise() * 0.40f)
                                               * (0.35f + 0.65f * drawbarGain) * (0.65f + 0.35f * k.velocity);
                        clickExcLower_ += arcImpulse;
                    }
                }

                k.contactEnv[d] = flushDenormal(k.contactEnv[d] + coeff * (target - k.contactEnv[d]));
            }

            const float env = k.contactEnv[d];
            if (env > 1e-4f) {
                anyContactActive = true;
                if (drawbarGain > 0.001f) {
                    const int w = getFoldedTonewheelIndex(midiNote, d, params_.lowerFoldback);
                    lowerWheelTap[w] += env * drawbarGain;
                }
            } else if (!k.held) {
                k.contactEnv[d] = 0.0f;
            }
        }

        if (anyContactActive) {
            activeLowerIndices_[writeIdx++] = keyIdx;
        } else {
            k.active = false;
        }
    }
    numActiveLower_ = writeIdx;

    // 4. Process 25-key Pedalboard
    if (anyPedalActive) {
        for (int i = 0; i < kNumPedalKeys; ++i) {
            auto& p = pedalKeys_[i];
            if (!p.active) continue;
            const float target = p.held ? 1.0f : 0.0f;
            p.env = flushDenormal(p.env + (p.held ? pedalRiseCoeff_ : pedalFallCoeff_) * (target - p.env));
            if (p.env > 1e-4f) {
                const int w16 = i;
                const int w8 = i + 12;
                const int w53 = i + 19;
                const int w4 = i + 24;
                if (pedalGains_[0] > 0.001f) {
                    pedalWheelTap[w16] += p.env * pedalGains_[0] * 1.15f;
                    if (w53 < kNumTonewheels) pedalWheelTap[w53] += p.env * pedalGains_[0] * 0.14f;
                }
                if (pedalGains_[1] > 0.001f) {
                    pedalWheelTap[w8] += p.env * pedalGains_[1] * 0.95f;
                    if (w4 < kNumTonewheels) pedalWheelTap[w4] += p.env * pedalGains_[1] * 0.22f;
                }
            } else if (!p.held) {
                p.env = 0.0f;
                p.active = false;
            }
        }
    }

    // 5. Sum 91 Tonewheel Outputs with Resistive Busbar Loading & Authentic Tonewheel Crosstalk/Leakage
    float upperSum = 0.0f;
    float lowerSum = 0.0f;
    float percSum = 0.0f;
    float pedalSum = 0.0f;

    const float leakAmt = params_.leakage * 0.042f;
    const float chassisLeak = params_.leakage * 0.0014f;

    if (anyNotePlaying) {
        for (int w = 0; w < kNumTonewheels; ++w) {
            const float wave = wheelRawSample_[w];

            float uTap = upperWheelTap[w];
            if (uTap > 0.0f) {
                const float loaded = uTap / (1.0f + 0.16f * uTap);
                upperSum += loaded * wave;

                if (leakAmt > 0.0001f) {
                    const int wBin1 = (w + 48 < kNumTonewheels) ? (w + 48) : ((w >= 48) ? (w - 48) : (w + 48 - kNumTonewheels));
                    const int wBin2 = (w + 12 < kNumTonewheels) ? (w + 12) : (w - 12);
                    const int wAdj  = (w + 1 < kNumTonewheels)  ? (w + 1)  : (w - 1);
                    upperSum += loaded * leakAmt * (
                        0.50f * wheelRawSample_[wBin1]
                        + 0.32f * wheelRawSample_[wBin2]
                        + 0.18f * wheelRawSample_[wAdj]
                    );
                }
            }

            float lTap = lowerWheelTap[w];
            if (lTap > 0.0f) {
                const float loaded = lTap / (1.0f + 0.16f * lTap);
                lowerSum += loaded * wave;

                if (leakAmt > 0.0001f) {
                    const int wBin1 = (w + 48 < kNumTonewheels) ? (w + 48) : ((w >= 48) ? (w - 48) : (w + 48 - kNumTonewheels));
                    lowerSum += loaded * leakAmt * 0.65f * wheelRawSample_[wBin1];
                }
            }

            float pTap = percWheelTap[w];
            if (pTap > 0.0f) {
                const float loaded = pTap / (1.0f + 0.20f * pTap);
                percSum += loaded * wave;
            }

            float pedTap = pedalWheelTap[w];
            if (pedTap > 0.0f) {
                const float loaded = pedTap / (1.0f + 0.18f * pedTap);
                pedalSum += loaded * wave;
            }

            if (chassisLeak > 0.0f && (w % 4 == 0)) {
                upperSum += wave * chassisLeak;
            }
        }
    }

    // 6. Key Click Resonator
    const float clickScale = params_.keyClick * 0.24f;
    const float uBand = flushDenormal(clickB0_ * clickExcUpper_ - clickA1_ * clickZ1Upper_ - clickA2_ * clickZ2Upper_);
    clickZ2Upper_ = clickZ1Upper_;
    clickZ1Upper_ = uBand;
    clickLpUpper_ = flushDenormal(clickLpUpper_ + clickThumpCoeff_ * (clickExcUpper_ - clickLpUpper_));
    clickExcUpper_ = 0.0f;
    upperSum += (uBand * 0.78f + clickLpUpper_ * 0.28f) * clickScale;

    const float lBand = flushDenormal(clickB0_ * clickExcLower_ - clickA1_ * clickZ1Lower_ - clickA2_ * clickZ2Lower_);
    clickZ2Lower_ = clickZ1Lower_;
    clickZ1Lower_ = lBand;
    clickLpLower_ = flushDenormal(clickLpLower_ + clickThumpCoeff_ * (clickExcLower_ - clickLpLower_));
    clickExcLower_ = 0.0f;
    lowerSum += (lBand * 0.78f + clickLpLower_ * 0.28f) * clickScale;

    // 7. Harmonic Percussion Envelope & Normal/Soft Mix (SR-invariant attack & decay!)
    float percOut = 0.0f;
    if (params_.percOn && percEnv_ > 1e-5f) {
        percAttackEnv_ += percAttackCoeff_ * (1.0f - percAttackEnv_);
        const float decayCoeff = params_.percFast ? percFastDecayCoeff_ : percSlowDecayCoeff_;
        percEnv_ = flushDenormal(percEnv_ * decayCoeff);
        const float percLevel = params_.percSoft ? 0.42f : 0.92f;
        percOut = percSum * percEnv_ * percAttackEnv_ * percLevel;
    } else {
        percEnv_ = 0.0f;
    }

    const float upperMainAtten = (params_.percOn && !params_.percSoft) ? 0.76f : 1.0f;

    constexpr float kBusNorm = 0.064f;
    TonewheelOutput out;
    out.upperSignal = upperSum * (kBusNorm * 1.10f) * upperMainAtten;
    out.lowerSignal = lowerSum * (kBusNorm * 0.78f);
    out.pedalSignal = pedalSum * (kBusNorm * 0.82f);
    out.percussionSignal = percOut * (kBusNorm * 1.45f);
    return out;
}

} // namespace hammondx
