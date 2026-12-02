#pragma once

#include "DX7Tables.h"
#include <array>
#include <algorithm>

namespace dxxx {

/**
 * Hardware-faithful Yamaha DX7 4-Rate / 4-Level Operator Envelope Generator.
 *
 * Operates in internal log-amplitude units (0.0 .. 4064.0), so linear ramping
 * in this domain produces exact exponential decays and DX7's signature
 * snappy "jump-start" attack curve (where rising envelopes jump up from ~0 to
 * ~1716 internal units immediately before ramping smoothly to target!).
 */
class DX7Envelope {
public:
    enum Stage {
        Stage1 = 0, // Attack (towards L1 at R1)
        Stage2 = 1, // Decay 1 (towards L2 at R2)
        Stage3 = 2, // Decay 2 / Sustain target (towards L3 at R3, then holds at L3)
        Stage4 = 3, // Release (towards L4 at R4)
        Done   = 4
    };

    void trigger(const std::array<int, 4>& rates,
                 const std::array<int, 4>& levels,
                 int midiNote,
                 int rateScaling,
                 double sampleRate) {
        rates_ = rates;
        for (int i = 0; i < 4; ++i) {
            targetLevels_[i] = static_cast<float>(DX7Tables::outputLevelToInternal(levels[i]));
        }
        midiNote_ = midiNote;
        rateScaling_ = rateScaling;
        sampleRate_ = sampleRate;

        // Start from L4 (authentic DX7 starts attack from L4 if L4 > 0, else 0)
        level_ = targetLevels_[3];
        stage_ = Stage1;
        held_ = true;
        advanceSetup();
    }

    void release() {
        if (!held_) return;
        held_ = false;
        stage_ = Stage4;
        advanceSetup();
    }

    // Immediate quick fade for voice stealing
    void forceQuickRelease(double sampleRate) {
        held_ = false;
        stage_ = Stage4;
        target_ = 0.0f;
        rising_ = false;
        inc_ = static_cast<float>(4096.0 / (0.008 * sampleRate));
    }

    float process() {
        if (stage_ == Done) return targetLevels_[3];

        if (stage_ == Stage3 && held_ && std::abs(level_ - target_) <= inc_) {
            // Holding at sustain level L3
            level_ = target_;
            return level_;
        }

        if (rising_) {
            // Authentic DX7 jump-start: rising envelope jumps quickly through silent floor (~1716)
            if (level_ < 1716.0f && target_ > 1716.0f) {
                level_ = 1716.0f;
            }
            // Slight curvature as it approaches target (authentic hardware RC-like rise feel)
            float step = inc_ * (1.0f + 0.55f * (1.0f - level_ / 4096.0f));
            level_ += step;
            if (level_ >= target_) {
                level_ = target_;
                nextStage();
            }
        } else {
            level_ -= inc_;
            if (level_ <= target_) {
                level_ = target_;
                nextStage();
            }
        }

        return level_;
    }

    bool isDone() const {
        return stage_ == Done && level_ <= 36.0f;
    }

    bool isReleased() const { return !held_; }
    float currentLevel() const { return level_; }

private:
    void nextStage() {
        if (stage_ == Stage1) {
            stage_ = Stage2;
            advanceSetup();
        } else if (stage_ == Stage2) {
            stage_ = Stage3;
            advanceSetup();
        } else if (stage_ == Stage3) {
            if (!held_) {
                stage_ = Stage4;
                advanceSetup();
            }
            // Otherwise hold at L3
        } else if (stage_ == Stage4) {
            stage_ = Done;
        }
    }

    void advanceSetup() {
        if (stage_ == Done) return;
        target_ = targetLevels_[stage_];
        rising_ = (target_ > level_);
        inc_ = DX7Tables::egRateToIncrement(rates_[stage_], midiNote_, rateScaling_, sampleRate_, rising_);
        // If already at target in stage 1 or 2, handle cleanly
        if (std::abs(target_ - level_) < 0.01f && (stage_ == Stage1 || stage_ == Stage2)) {
            nextStage();
        }
    }

    std::array<int, 4> rates_{99, 99, 99, 99};
    std::array<float, 4> targetLevels_{4064.f, 4064.f, 4064.f, 0.f};
    int midiNote_ = 60;
    int rateScaling_ = 0;
    double sampleRate_ = 44100.0;

    Stage stage_ = Done;
    bool held_ = false;
    bool rising_ = true;
    float level_ = 0.0f;
    float target_ = 0.0f;
    float inc_ = 0.0f;
};

/**
 * DX7 4-Rate / 4-Level Pitch Envelope Generator.
 * Outputs pitch offset in semitones.
 */
class DX7PitchEnvelope {
public:
    void trigger(const std::array<int, 4>& rates,
                 const std::array<int, 4>& levels,
                 double sampleRate) {
        rates_ = rates;
        for (int i = 0; i < 4; ++i) {
            targetSemi_[i] = DX7Tables::pitchEgLevelToSemitones(levels[i]);
        }
        sampleRate_ = sampleRate;
        currentSemi_ = targetSemi_[3];
        stage_ = 0;
        held_ = true;
        setupStage();
    }

    void release() {
        if (!held_) return;
        held_ = false;
        stage_ = 3;
        setupStage();
    }

    float process() {
        if (stage_ >= 4) return currentSemi_;
        if (stage_ == 2 && held_ && std::abs(currentSemi_ - target_) <= inc_) {
            currentSemi_ = target_;
            return currentSemi_;
        }
        if (currentSemi_ < target_) {
            currentSemi_ += inc_;
            if (currentSemi_ >= target_) {
                currentSemi_ = target_;
                advance();
            }
        } else if (currentSemi_ > target_) {
            currentSemi_ -= inc_;
            if (currentSemi_ <= target_) {
                currentSemi_ = target_;
                advance();
            }
        } else {
            advance();
        }
        return currentSemi_;
    }

private:
    void advance() {
        if (stage_ == 0) { stage_ = 1; setupStage(); }
        else if (stage_ == 1) { stage_ = 2; setupStage(); }
        else if (stage_ == 2) { if (!held_) { stage_ = 3; setupStage(); } }
        else { stage_ = 4; }
    }

    void setupStage() {
        if (stage_ >= 4) return;
        target_ = targetSemi_[stage_];
        int r = std::clamp(rates_[stage_], 0, 99);
        // Full pitch sweep timing
        double sec = 0.002 * std::pow(2.0, (99.0 - static_cast<double>(r)) * 0.14);
        inc_ = static_cast<float>(96.0 / (sec * sampleRate_));
    }

    std::array<int, 4> rates_{99, 99, 99, 99};
    std::array<float, 4> targetSemi_{0.f, 0.f, 0.f, 0.f};
    double sampleRate_ = 44100.0;
    float currentSemi_ = 0.0f;
    float target_ = 0.0f;
    float inc_ = 0.0f;
    int stage_ = 4;
    bool held_ = false;
};

} // namespace dxxx
