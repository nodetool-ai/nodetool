#pragma once

#include "HammondConstants.h"
#include <array>
#include <cstdint>

namespace hammondx {

struct TonewheelOutput {
    float upperSignal = 0.0f;      // Upper manual main busbar (can route through vibrato)
    float lowerSignal = 0.0f;      // Lower manual busbar (can route through vibrato)
    float pedalSignal = 0.0f;      // Pedalboard bass busbar (bypasses vibrato)
    float percussionSignal = 0.0f; // Harmonic percussion busbar (bypasses vibrato)
};

struct TonewheelParams {
    std::array<float, kNumDrawbars> upperDrawbars = {8, 8, 8, 0, 0, 0, 0, 0, 0};
    std::array<float, kNumDrawbars> lowerDrawbars = {8, 3, 8, 0, 0, 0, 0, 0, 0};
    std::array<float, kNumPedalDrawbars> pedalDrawbars = {8, 6};

    bool percOn = true;
    bool percSoft = false;
    bool percFast = true;
    bool percThird = true;
    bool percSteal1Foot = true;

    float keyClick = 0.55f;      // 0..1
    float leakage = 0.25f;       // 0..1
    float generatorAge = 0.45f;  // 0=Recapped Mint, 0.5=Classic '58, 1.0=Gritty Vintage
    bool lowerFoldback = true;
    float tuningHz = 440.0f;
};

class TonewheelGenerator {
public:
    TonewheelGenerator();

    void prepare(double sampleRate);
    void reset();
    void setParams(const TonewheelParams& params);

    // Manual 0 = Upper (MIDI 36..96), Manual 1 = Lower (MIDI 36..96), Manual 2 = Pedals (MIDI 24..48)
    // Velocity <= 0 is treated as Note-Off per MIDI standard.
    void noteOn(int manual, int midiNote, float velocity);
    void noteOff(int manual, int midiNote);
    // Smooth click-free release of all held notes
    void allNotesOff();

    // Process one sample, returning separated buses for authentic vibrato routing
    TonewheelOutput processSample() noexcept;

    int getActiveKeyCount() const noexcept { return upperHeldCount_ + lowerHeldCount_ + pedalHeldCount_; }

private:
    static constexpr int kTableSize = 4096;
    static constexpr int kTableMask = kTableSize - 1;

    struct ManualKeyState {
        bool held = false;
        bool active = false;
        float velocity = 0.8f;
        std::array<float, kNumDrawbars> contactEnv{};
        std::array<int, kNumDrawbars> delaySamples{};
        std::array<bool, kNumDrawbars> contactClosed{};
    };

    struct PedalKeyState {
        bool held = false;
        bool active = false;
        float env = 0.0f;
    };

    void buildWavetables();
    void updateFrequencies();
    void updateCalibrationCurve();
    void clearAllKeysImmediate();
    void snapDrawbarSmoothers();
    float lookupTable(const std::array<float, kTableSize + 1>& table, double phase) const noexcept;
    float nextNoise() noexcept;

    double sampleRate_ = 44100.0;
    TonewheelParams params_{};

    // Per-sample smoothed drawbar gains & targets
    std::array<float, kNumDrawbars> targetUpperGains_{};
    std::array<float, kNumDrawbars> targetLowerGains_{};
    std::array<float, kNumPedalDrawbars> targetPedalGains_{};
    std::array<float, kNumDrawbars> upperGains_{};
    std::array<float, kNumDrawbars> lowerGains_{};
    std::array<float, kNumPedalDrawbars> pedalGains_{};
    bool smoothersInitialized_ = false;
    float drawbarSmoothCoeff_ = 0.002f;

    // 91 continuously spinning physical tonewheels
    std::array<double, kNumTonewheels> initialWheelPhase_{};
    std::array<double, kNumTonewheels> wheelPhase_{};
    std::array<double, kNumTonewheels> wheelInc_{};
    std::array<float, kNumTonewheels> wheelCalib_{};
    std::array<float, kNumTonewheels> wheelRawSample_{};
    std::array<float, kNumTonewheels> wheelTolerance_{}; // Deterministic vintage unit tolerance

    // Band-limited tonewheel waveforms
    std::array<float, kTableSize + 1> sineTable_{};
    std::array<float, kTableSize + 1> complexBassTable_{}; // Wheels 0..11 rich notched wheels
    std::array<float, kTableSize + 1> warmMidTable_{};     // Wheels 12..59 pickup warmth

    // Synchronous motor micro-flutter & 60Hz subtle mechanical hum
    double motorPhase_ = 0.0;
    double motorInc_ = 0.0;

    // Manuals & Pedals
    std::array<ManualKeyState, kNumManualKeys> upperKeys_{};
    std::array<ManualKeyState, kNumManualKeys> lowerKeys_{};
    std::array<PedalKeyState, kNumPedalKeys> pedalKeys_{};

    int upperHeldCount_ = 0;
    int lowerHeldCount_ = 0;
    int pedalHeldCount_ = 0;

    // Active key indices for ultra-fast sparse iteration
    std::array<int, kNumManualKeys> activeUpperIndices_{};
    int numActiveUpper_ = 0;
    std::array<int, kNumManualKeys> activeLowerIndices_{};
    int numActiveLower_ = 0;

    // Harmonic Percussion (single-trigger monophonic RC envelope)
    float percEnv_ = 0.0f;
    float percAttackEnv_ = 0.0f;
    float percAttackCoeff_ = 0.018f; // SR-invariant 1 - exp(-1 / (0.0012 * sr))
    bool percArmed_ = true;

    // Contact-arc & busbar stray-capacitance key click resonators (2-pole bandpass + woody thump)
    float clickExcUpper_ = 0.0f;
    float clickExcLower_ = 0.0f;
    float clickZ1Upper_ = 0.0f, clickZ2Upper_ = 0.0f;
    float clickZ1Lower_ = 0.0f, clickZ2Lower_ = 0.0f;
    float clickLpUpper_ = 0.0f, clickLpLower_ = 0.0f;

    // Contact RC coefficients
    float contactRiseCoeff_ = 0.25f;
    float contactFallCoeff_ = 0.08f;
    float pedalRiseCoeff_ = 0.02f;
    float pedalFallCoeff_ = 0.004f;
    float percFastDecayCoeff_ = 0.9998f;
    float percSlowDecayCoeff_ = 0.99993f;

    // Click resonator coefficients
    float clickB0_ = 0.0f, clickA1_ = 0.0f, clickA2_ = 0.0f;
    float clickThumpCoeff_ = 0.1f;

    // Fast deterministic PRNG for organic contact stagger & arc spark
    uint32_t rngState_ = 0x58B31958u;
};

} // namespace hammondx
