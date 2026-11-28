#include "TonewheelGenerator.h"
#include <algorithm>
#include <cmath>

namespace hammondx {

TonewheelGenerator::TonewheelGenerator() {
    // Deterministic subtle vintage tonewheel calibration tolerances (+/- 0.7 dB)
    // and randomized initial spinning phases so wheels don't start artificially aligned!
    uint32_t s = 0x1958B301u;
    auto randFloat = [&s]() {
        s = s * 1664525u + 1013904223u;
        return static_cast<float>(s >> 8) * (1.0f / 16777216.0f);
    };

    for (int w = 0; w < kNumTonewheels; ++w) {
        wheelPhase_[w] = static_cast<double>(randFloat());
        // Subtle per-wheel manufacturing/capacitor tolerance around 1.0
        wheelTolerance_[w] = 0.93f + 0.14f * randFloat();
    }

    buildWavetables();
    prepare(44100.0);
}

void TonewheelGenerator::buildWavetables() {
    for (int i = 0; i <= kTableSize; ++i) {
        const double t = kTwoPi * static_cast<double>(i) / static_cast<double>(kTableSize);

        // Pure sine
        sineTable_[i] = static_cast<float>(std::sin(t));

        // Authentic Hammond complex bass wheels (wheels 1..12, C1..B1):
        // Rich odd + even harmonics so 16' and Pedal bass notes growl and have body!
        const double bassWave =
            1.00 * std::sin(t)
            + 0.34 * std::sin(2.0 * t + 0.18)
            + 0.28 * std::sin(3.0 * t + 0.05)
            + 0.12 * std::sin(4.0 * t + 0.30)
            + 0.10 * std::sin(5.0 * t)
            + 0.04 * std::sin(6.0 * t);
        complexBassTable_[i] = static_cast<float>(bassWave * 0.72);

        // Mid-range magnetic pickup harmonic warmth (gentle 2nd & 3rd overtone)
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

    // Motor shaft base frequency (20 Hz synchronous motor)
    motorInc_ = 20.0 / sampleRate_;

    // Ultra-fast contact closure (~0.24 ms rise, ~0.75 ms release)
    // Fast enough to preserve the crisp organic B-3 phase-step key click without harsh digital aliasing
    contactRiseCoeff_ = 1.0f - std::exp(-1.0f / static_cast<float>(sampleRate_ * 0.00024));
    contactFallCoeff_ = 1.0f - std::exp(-1.0f / static_cast<float>(sampleRate_ * 0.00075));

    // Pedalboard contacts have heavier mechanical inertia & softer attack/release (~6ms / ~22ms)
    pedalRiseCoeff_ = 1.0f - std::exp(-1.0f / static_cast<float>(sampleRate_ * 0.006));
    pedalFallCoeff_ = 1.0f - std::exp(-1.0f / static_cast<float>(sampleRate_ * 0.024));

    // Authentic B-3 RC percussion decay time constants
    // Fast: ~165ms to -20dB (tau ~ 72ms), Slow: ~550ms to -20dB (tau ~ 240ms)
    percFastDecayCoeff_ = std::exp(-1.0f / static_cast<float>(sampleRate_ * 0.082));
    percSlowDecayCoeff_ = std::exp(-1.0f / static_cast<float>(sampleRate_ * 0.295));

    // Busbar contact-arc & matching-transformer click resonator (~3.4 kHz resonant bandpass, Q ~ 2.2)
    const double fc = std::min(3400.0, sampleRate_ * 0.35);
    const double r = std::exp(-kPi * (fc / 2.1) / sampleRate_);
    const double w0 = kTwoPi * fc / sampleRate_;
    clickA1_ = static_cast<float>(-2.0 * r * std::cos(w0));
    clickA2_ = static_cast<float>(r * r);
    clickB0_ = static_cast<float>(1.0 - r);

    // Subtle wooden keybed thump lowpass (~350 Hz)
    clickThumpCoeff_ = 1.0f - std::exp(-static_cast<float>(kTwoPi * 380.0 / sampleRate_));

    setParams(params_);
}

void TonewheelGenerator::reset() {
    allNotesOff();
    percEnv_ = 0.0f;
    percAttackEnv_ = 0.0f;
    percArmed_ = true;
    clickExcUpper_ = clickExcLower_ = 0.0f;
    clickZ1Upper_ = clickZ2Upper_ = 0.0f;
    clickZ1Lower_ = clickZ2Lower_ = 0.0f;
    clickLpUpper_ = clickLpLower_ = 0.0f;
}

void TonewheelGenerator::updateFrequencies() {
    for (int w = 0; w < kNumTonewheels; ++w) {
        const double freq = getTonewheelFrequency(w, params_.tuningHz);
        wheelInc_[w] = freq / sampleRate_;
    }
}

void TonewheelGenerator::updateCalibrationCurve() {
    // Models the vintage LC filter / wax-capacitor calibration curve across all 91 wheels.
    // age = 0.0 -> Recapped bright crisp studio B-3
    // age = 0.5 -> Classic 1958 fat warm B-3 (boosted low-mids, sweet singing highs)
    // age = 1.0 -> Heavily aged gritty vintage B-3 (extra low-mid beef, darker top, wider tolerance)
    const float age = std::clamp(params_.generatorAge, 0.0f, 1.0f);

    for (int w = 0; w < kNumTonewheels; ++w) {
        // Authentic Hammond taper: warm body, rich mid-presence, smooth vintage HF taper
        float curve = 1.0f;
        // Subtle bass warmth (wheels 0..24) without muddy boom
        if (w < 24) {
            const float bassFactor = 1.0f - (static_cast<float>(w) / 24.0f);
            curve += bassFactor * (0.06f + 0.08f * age);
        }
        // Low-mid fatness bell around wheels 24..50 (~130..580 Hz)
        const float midDist = (static_cast<float>(w) - 36.0f) / 18.0f;
        curve += std::exp(-midDist * midDist) * (0.05f + 0.10f * age);

        // Gentle high-wheel wax-cap roll-off above wheel 68 (~1.7 kHz -> 5.9 kHz)
        if (w > 68) {
            const float hfNorm = static_cast<float>(w - 68) / 22.0f;
            const float hfRolloff = hfNorm * hfNorm * (0.06f + 0.24f * age);
            curve *= std::max(0.55f, 1.0f - hfRolloff);
        }

        // Apply per-wheel vintage tolerance scaled by age
        const float tol = 1.0f + (wheelTolerance_[w] - 1.0f) * (0.20f + 0.80f * age);
        wheelCalib_[w] = curve * tol;
    }
}

void TonewheelGenerator::setParams(const TonewheelParams& params) {
    const bool freqChanged = std::abs(params.tuningHz - params_.tuningHz) > 0.01f;
    const bool ageChanged = std::abs(params.generatorAge - params_.generatorAge) > 0.001f;

    params_ = params;

    for (int d = 0; d < kNumDrawbars; ++d) {
        upperGains_[d] = getDrawbarGain(params_.upperDrawbars[d]);
        lowerGains_[d] = getDrawbarGain(params_.lowerDrawbars[d]);
    }
    for (int d = 0; d < kNumPedalDrawbars; ++d) {
        pedalGains_[d] = getDrawbarGain(params_.pedalDrawbars[d]);
    }

    if (freqChanged) {
        updateFrequencies();
    }
    if (ageChanged) {
        updateCalibrationCurve();
    }
}

void TonewheelGenerator::noteOn(int manual, int midiNote, float velocity) {
    const float vel = std::clamp(velocity, 0.05f, 1.0f);

    if (manual == 0) {
        if (midiNote < kManualMinNote || midiNote > kManualMaxNote) return;
        const int idx = midiNote - kManualMinNote;
        auto& k = upperKeys_[idx];

        if (!k.held) {
            // Authentic B-3 Single-Trigger Harmonic Percussion:
            // Fires ONLY when all Upper Manual keys were previously up!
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

        // Stagger the 9 busbar contacts!
        // Real B-3 key press closes the 9 silver contacts across ~0.3ms (hard strike) to ~2.8ms (soft press)
        const float maxStaggerMs = 0.35f + (1.0f - vel) * 2.2f;
        const float maxStaggerSamples = maxStaggerMs * 0.001f * static_cast<float>(sampleRate_);
        for (int d = 0; d < kNumDrawbars; ++d) {
            // Slight mechanical slant across busbars + organic micro-randomization
            const float jitter = 0.5f * (nextNoise() + 1.0f); // 0..1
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
                percArmed_ = true; // Re-arm single-trigger percussion once all keys lifted!
            }
            // Slight stagger on contact break too (~0.2..1.2 ms)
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

inline float TonewheelGenerator::lookupTable(const std::array<float, kTableSize + 1>& table, double phase) const noexcept {
    const double scaled = phase * static_cast<double>(kTableSize);
    const int idx = static_cast<int>(scaled) & kTableMask;
    const float frac = static_cast<float>(scaled - static_cast<double>(static_cast<int>(scaled)));
    return table[idx] + frac * (table[idx + 1] - table[idx]);
}

inline float TonewheelGenerator::nextNoise() noexcept {
    rngState_ = rngState_ * 1664525u + 1013904223u;
    // Uniform [-1, 1]
    return static_cast<float>(static_cast<int32_t>(rngState_)) * (1.0f / 2147483648.0f);
}

TonewheelOutput TonewheelGenerator::processSample() noexcept {
    // 1. Advance synchronous motor & all 91 physical tonewheels continuously
    motorPhase_ += motorInc_;
    if (motorPhase_ >= 1.0) motorPhase_ -= 1.0;
    const double motorFlutter = 1.0 + 0.00022 * std::sin(kTwoPi * motorPhase_);

    const float warmBlend = 0.35f + 0.65f * params_.generatorAge;
    for (int w = 0; w < kNumTonewheels; ++w) {
        wheelPhase_[w] += wheelInc_[w] * motorFlutter;
        if (wheelPhase_[w] >= 1.0) {
            wheelPhase_[w] -= 1.0;
        }

        float sample = 0.0f;
        if (w < 12) {
            // Complex bass wheels (C1..B1): fat harmonically-notched iron wheels
            sample = lookupTable(complexBassTable_, wheelPhase_[w]);
        } else if (w < 58) {
            // Mid wheels: subtle pickup warmth blended by generator age
            const float pure = lookupTable(sineTable_, wheelPhase_[w]);
            const float warm = lookupTable(warmMidTable_, wheelPhase_[w]);
            sample = pure + warmBlend * (warm - pure);
        } else {
            // Upper wheels: pure band-limited sine (zero aliasing!)
            sample = lookupTable(sineTable_, wheelPhase_[w]);
        }

        wheelRawSample_[w] = sample * wheelCalib_[w];
    }

    // Per-wheel busbar tap accumulators (true physical shared-tonewheel busbar model!)
    std::array<float, kNumTonewheels> upperWheelTap{};
    std::array<float, kNumTonewheels> lowerWheelTap{};
    std::array<float, kNumTonewheels> percWheelTap{};
    std::array<float, kNumTonewheels> pedalWheelTap{};

    const int percDrawbarIdx = params_.percThird ? 4 : 3; // 2-2/3' (idx 4) or 4' (idx 3)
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

                // Detect exact moment of silver contact closure for busbar arc click!
                if (k.held && !k.contactClosed[d]) {
                    k.contactClosed[d] = true;
                    if (drawbarGain > 0.001f || needForPerc) {
                        const int w = getFoldedTonewheelIndex(midiNote, d, params_.lowerFoldback);
                        // Contact arc depends on instantaneous tonewheel voltage + subtle micro-spark!
                        const float instantVolt = wheelRawSample_[w];
                        const float clickWeight = (drawbarGain > 0.001f ? (0.35f + 0.65f * drawbarGain) : 0.45f);
                        const float arcImpulse = (instantVolt * 0.72f + nextNoise() * 0.42f)
                                               * clickWeight * (0.65f + 0.35f * k.velocity);
                        clickExcUpper_ += arcImpulse;
                    }
                }

                k.contactEnv[d] += coeff * (target - k.contactEnv[d]);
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

                k.contactEnv[d] += coeff * (target - k.contactEnv[d]);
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

    // 4. Process 25-key Pedalboard (16' and 8' drawbars using complex bass wheels 0..24 + 12..36)
    if (pedalHeldCount_ > 0 || pedalGains_[0] > 0.0f || pedalGains_[1] > 0.0f) {
        for (int i = 0; i < kNumPedalKeys; ++i) {
            auto& p = pedalKeys_[i];
            if (!p.active) continue;
            const float target = p.held ? 1.0f : 0.0f;
            p.env += (p.held ? pedalRiseCoeff_ : pedalFallCoeff_) * (target - p.env);
            if (p.env > 1e-4f) {
                // Pedal 16' taps wheels 0..24 (C1..C3), Pedal 8' taps wheels 12..36 (C2..C4)
                // Plus authentic B-3 pedalboard passive harmonic network (adds subtle 5-1/3' & 4' overtones!)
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
    const bool anyNotePlaying = (numActiveUpper_ > 0 || numActiveLower_ > 0 || pedalHeldCount_ > 0);

    for (int w = 0; w < kNumTonewheels; ++w) {
        const float wave = wheelRawSample_[w];

        // Parallel resistance-wire busbar loading:
        // Softly compresses when multiple keys share the exact same tonewheel (authentic Hammond glue!)
        float uTap = upperWheelTap[w];
        if (uTap > 0.0f) {
            const float loaded = uTap / (1.0f + 0.16f * uTap);
            upperSum += loaded * wave;

            // Physical bin crosstalk: adjacent pickups in the generator bin (w+12, w+48, w-12) bleed into this busbar!
            if (leakAmt > 0.0001f) {
                const int wBin1 = (w + 48 < kNumTonewheels) ? (w + 48) : (w - 48);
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
                const int wBin1 = (w + 48 < kNumTonewheels) ? (w + 48) : (w - 48);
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

        // Subtle continuous chassis generator "iron bed" leakage when keys are playing
        if (anyNotePlaying && chassisLeak > 0.0f && (w % 4 == 0)) {
            upperSum += wave * chassisLeak;
        }
    }

    // 6. Key Click Resonator (silver-palladium contact arc + woody keybed transient)
    const float clickScale = params_.keyClick * 0.24f;
    // Upper click bandpass resonator + low thump
    const float uBand = clickB0_ * clickExcUpper_ - clickA1_ * clickZ1Upper_ - clickA2_ * clickZ2Upper_;
    clickZ2Upper_ = clickZ1Upper_;
    clickZ1Upper_ = uBand;
    clickLpUpper_ += clickThumpCoeff_ * (clickExcUpper_ - clickLpUpper_);
    clickExcUpper_ = 0.0f;
    upperSum += (uBand * 0.78f + clickLpUpper_ * 0.28f) * clickScale;

    // Lower click bandpass resonator + low thump
    const float lBand = clickB0_ * clickExcLower_ - clickA1_ * clickZ1Lower_ - clickA2_ * clickZ2Lower_;
    clickZ2Lower_ = clickZ1Lower_;
    clickZ1Lower_ = lBand;
    clickLpLower_ += clickThumpCoeff_ * (clickExcLower_ - clickLpLower_);
    clickExcLower_ = 0.0f;
    lowerSum += (lBand * 0.78f + clickLpLower_ * 0.28f) * clickScale;

    // 7. Harmonic Percussion Envelope & Normal/Soft Mix
    float percOut = 0.0f;
    if (params_.percOn && percEnv_ > 1e-5f) {
        // Fast 1.2ms attack smoothing so percussion has punchy attack without digital pop
        percAttackEnv_ += 0.06f * (1.0f - percAttackEnv_);
        const float decayCoeff = params_.percFast ? percFastDecayCoeff_ : percSlowDecayCoeff_;
        percEnv_ *= decayCoeff;
        const float percLevel = params_.percSoft ? 0.42f : 0.92f;
        percOut = percSum * percEnv_ * percAttackEnv_ * percLevel;
    } else {
        percEnv_ = 0.0f;
    }

    // Authentic B-3 Percussion Normal Volume Drop (~2.5 dB attenuation of upper main bus when Perc ON & Normal)
    const float upperMainAtten = (params_.percOn && !params_.percSoft) ? 0.76f : 1.0f;

    // Normalize bus gains to clean vintage AO-28 preamp headroom (~ -16 dBFS nominal)
    // with authentic Upper lead presence, smooth Lower comping, and tight weighty Pedal bass
    constexpr float kBusNorm = 0.064f;
    TonewheelOutput out;
    out.upperSignal = upperSum * (kBusNorm * 1.10f) * upperMainAtten;
    out.lowerSignal = lowerSum * (kBusNorm * 0.78f);
    out.pedalSignal = pedalSum * (kBusNorm * 0.82f);
    out.percussionSignal = percOut * (kBusNorm * 1.45f);
    return out;
}

} // namespace hammondx
