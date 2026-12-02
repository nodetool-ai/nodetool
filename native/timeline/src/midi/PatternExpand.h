#pragma once

// Pure Step Sequencer data model, timing, deterministic hashing, scheduling,
// pitch resolution, pattern expansion, text conversion, MIDI->Pattern
// conversion, and track device-automation overlay (SQ1-SQ21, SQ41-SQ42, SQ47,
// SQ60).
//
// Mirrors packages/timeline/src/midi/{stepPattern,stepPatternExpand}.ts.
// Thread affinity: pure stateless functions with no shared mutable state;
// safe to call from any thread (GUI, plan-build, worker, tests). Never called
// on the real-time audio callback thread.

#include "model/generated/TimelineSchema.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QSet>
#include <QString>
#include <QStringList>

#include <array>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nt::midi {

inline constexpr int kMidiPpq = 960;
inline constexpr int kStepPatternMaxRows = 128;
inline constexpr int kStepPatternMaxSteps = 64;
inline constexpr int kStepPatternPageSize = 16;

inline constexpr std::array<std::string_view, 22> kStepRates{
    "4",  "2",  "1",  "1/2", "1/4", "1/8", "1/16", "1/32", "1/64", "1T",  "2T",
    "4T", "8T", "16T", "32T", "1D",  "2D",  "4D",   "8D",   "16D",  "32D", "64D"};

// Step rates ordered by ascending tick length (60..15360).
inline constexpr std::array<std::string_view, 22> kStepRatesByTicks{
    "1/64", "32T", "64D", "1/32", "16T", "32D", "1/16", "8T",  "16D", "1/8", "4T",
    "8D",   "1/4", "2T",  "4D",   "1/2", "1T",  "2D",   "1",   "1D",  "2",   "4"};

// Integer ticks at MIDI_PPQ = 960, or nullopt for unknown rates.
[[nodiscard]] std::optional<int> stepRateTicks(std::string_view rate) noexcept;
[[nodiscard]] bool isValidStepRate(std::string_view rate) noexcept;
[[nodiscard]] std::string_view nudgeStepRate(std::string_view rate, int delta) noexcept;

// Deterministic hashing (SQ13, SQ60): 32-bit FNV-1a and mulberry32.
[[nodiscard]] std::uint32_t fnv1a32Bytes(std::span<const std::uint8_t> bytes) noexcept;
[[nodiscard]] std::uint32_t rowKeyHash(std::string_view rowId) noexcept;
[[nodiscard]] std::uint32_t fnv1a32Uints(std::uint32_t a, std::uint32_t b, std::uint32_t c, std::uint32_t d) noexcept;
[[nodiscard]] double mulberry32(std::uint32_t state) noexcept;
[[nodiscard]] double stepHash(std::uint32_t seed, std::uint32_t rowKey, std::uint32_t step,
                              std::uint32_t cycle) noexcept;
[[nodiscard]] double stepHash(std::uint32_t seed, std::string_view rowId, std::uint32_t step,
                              std::uint32_t cycle) noexcept;

// Playback order (SQ11, SQ60).
[[nodiscard]] std::vector<int> playOrder(int n, std::string_view mode, std::uint32_t seed, std::int64_t cycle,
                                         std::uint32_t rowKey = 0, std::optional<int> prevPos = std::nullopt);
[[nodiscard]] std::vector<int> playOrder(int n, std::string_view mode, std::uint32_t seed, std::int64_t cycle,
                                         std::string_view rowId, std::optional<int> prevPos = std::nullopt);

// One scheduled step occurrence in one cycle (SQ10, SQ60).
struct RowScheduleEntry {
    int stepIndex = 0;
    std::int64_t startTick = 0;
    int lengthTicks = 0;
};

// Swing and note repeats (SQ14, SQ15, SQ60).
[[nodiscard]] std::int64_t swingDelay(std::int64_t tick, std::string_view division, double swing) noexcept;
[[nodiscard]] std::vector<std::int64_t> repeatPositions(std::int64_t totalTicks, int repeat, double distribution);
[[nodiscard]] std::vector<int> repeatVelocities(int velocity, int repeat, double velocityRamp, double velocityCurve);

// Pitch resolution (SQ4, SQ18, SQ19, SQ42, SQ60).
struct StepKey {
    int tonic = 0;               // 0 (C) .. 11 (B)
    std::string mode = "major";  // "major" | "minor"
};
[[nodiscard]] StepKey resolveStepKey(const QJsonValue& keyValue);
[[nodiscard]] int shortestTonicDelta(int fromTonic, int toTonic) noexcept;

// Validation and note/drum tables (SQ1-SQ8).
[[nodiscard]] QStringList validateStepPattern(const QJsonObject& pattern);
[[nodiscard]] QString stepNoteName(int pitch);
// The GM drum lanes the Add Row menu offers (stepEditor.ts GM_DRUM_LANES): pitch and name.
[[nodiscard]] std::vector<std::pair<int, QString>> gmDrumLanes();
// The GM drum lane name of `pitch` (all 16 lanes), or nullptr.
[[nodiscard]] const char* gmDrumLaneName(int pitch) noexcept;
// The GM pitch of a lower-case drum alias ("bd", "hat", "tamb"), or nullopt.
[[nodiscard]] std::optional<int> drumAliasPitch(const QString& lower);
[[nodiscard]] std::optional<int> parseStepNoteName(const QString& name);

// Pattern text format line parser (SQ47, SQ60).
struct ParsedPatternLine {
    QString name;
    std::optional<QString> stepRate;
    QJsonArray steps;
};
[[nodiscard]] std::vector<ParsedPatternLine> parsePatternTextLines(const QString& text, QString* error = nullptr);

[[nodiscard]] std::optional<std::vector<int>> parseStepSelection(const QJsonValue& spec, int maxSteps,
                                                                 QString* error = nullptr);

// JS Number(x.toFixed(digits)): exact decimal rounding, ties away from zero.
[[nodiscard]] double jsToFixed(double value, int digits);

// The clip-relative ticks each step of each row plays, for the Step Sequencer
// playhead (SQ10, SQ17). Uses the expander's own schedule, so loops (CE3),
// phase, clip end, per-step rates and wander/random orders match playback.
struct StepSpan {
    std::int64_t startTick = 0;
    std::int64_t endTick = 0;
    int stepIndex = 0;
};
struct PatternStepSpans {
    // Row id -> spans sorted by startTick. A row whose schedule fails is absent.
    // A clip past the 16384 loop segment budget has no rows.
    QHash<QString, std::vector<StepSpan>> rows;
    std::int64_t clipLengthTicks = 0;
    double ticksPerMs = 0;
};

// ── Typed Step Pattern engine (D9) ──────────────────────────────────────────

struct StepPitchContext {
    const schema::StepPattern* pattern = nullptr;
    const schema::List<schema::TimelineChord>* chords = nullptr;
    std::optional<StepKey> key;
    const schema::MidiInstrument* instrument = nullptr;
    const QJsonObject* rawInstrument = nullptr;
    double docTick = 0.0;
};

struct RowCycleState {
    double cycleOffset = 0.0;
    std::optional<double> lastCycle;
    std::optional<double> wanderPos;
};

struct ExpandPatternContext {
    double clipLengthTicks = 0.0;
    std::optional<double> loopLengthTicks;
    double patternPhaseTicks = 0.0;
    double clipStartDocTick = 0.0;
    QHash<QString, RowCycleState> rowCycles;
    const schema::List<schema::TimelineChord>* chords = nullptr;
    std::optional<StepKey> key;
    const schema::MidiInstrument* instrument = nullptr;
    const QJsonObject* rawInstrument = nullptr;
};

struct DeviceAutomationPoint {
    std::int64_t tick = 0;
    double value = 0.0;
};

struct DerivedDeviceAutomation {
    QString rowId;
    schema::StepAutomationTarget target;
    QString automationMode;
    std::vector<DeviceAutomationPoint> points;
};

struct ExpandPatternResult {
    schema::List<schema::MidiNote> notes;
    schema::List<schema::MidiControllerLane> controllers;
    std::vector<DerivedDeviceAutomation> deviceAutomation;
    std::optional<QString> error;
};

struct MidiToPatternOptions {
    std::optional<QString> stepRate;
    bool invalidStepRate = false;
    double windowStartTick = 0.0;
    double clipLengthTicks = 3840.0;
    std::optional<QString> name;
    std::optional<double> seed;
    const schema::MidiInstrument* instrument = nullptr;
    const QJsonObject* rawInstrument = nullptr;
};

struct MidiToPatternResult {
    std::optional<schema::StepPattern> pattern;
    int droppedNotes = 0;
    int mergedCollisions = 0;
    std::optional<QString> error;
};

[[nodiscard]] std::vector<RowScheduleEntry> rowSchedule(const schema::StepRow& row, std::uint32_t seed,
                                                        std::uint32_t cycle = 0);
[[nodiscard]] std::int64_t patternMusicalLengthTicks(const schema::StepPattern& pattern,
                                                     std::int64_t barTicks = std::int64_t{4} * kMidiPpq);
[[nodiscard]] StepKey resolveStepKey(const schema::StepKey& key);
[[nodiscard]] StepKey resolveStepKey(const schema::MusicKey& key);
[[nodiscard]] int kitPadPitch(int pad, const schema::MidiInstrument* instrument,
                              const QJsonObject* rawInstrument = nullptr);
[[nodiscard]] int kitStepPitchBend(int padPitch, const schema::StepCell& step) noexcept;
[[nodiscard]] std::optional<int> stepPitch(const schema::StepRow& row, const schema::StepCell& step,
                                           const StepPitchContext& ctx = {});
[[nodiscard]] QHash<QString, RowCycleState> parsePatternRowCycles(const QJsonValue& value);
[[nodiscard]] ExpandPatternResult expandPattern(const schema::StepPattern& pattern, const ExpandPatternContext& ctx);
[[nodiscard]] std::optional<ExpandPatternResult> expandPatternClip(const schema::TimelineClip& clip,
                                                                   const schema::Document* doc = nullptr,
                                                                   std::optional<double> overrideBpm = std::nullopt);
[[nodiscard]] std::optional<ExpandPatternResult> expandPatternClipForPlayback(
    const schema::TimelineClip& clip, const schema::Document* doc = nullptr,
    std::optional<double> overrideBpm = std::nullopt);
[[nodiscard]] schema::List<schema::AutomationLane> deriveTrackAutomationFromPatterns(
    const schema::TimelineTrack& track, std::span<const schema::TimelineClip> clips,
    const schema::Document* doc = nullptr);
[[nodiscard]] schema::List<schema::AutomationLane> deriveTrackAutomationFromPatterns(
    const schema::TimelineTrack& track, const schema::Rows<schema::TimelineClip>& clips,
    const schema::Document* doc = nullptr);
[[nodiscard]] MidiToPatternResult midiToPattern(const schema::List<schema::MidiNote>& notes,
                                                const schema::List<schema::MidiControllerLane>& controllers,
                                                const MidiToPatternOptions& options = {});
[[nodiscard]] PatternStepSpans patternStepSpans(const schema::TimelineClip& clip,
                                                const schema::Document* doc = nullptr);
[[nodiscard]] PatternStepSpans patternStepSpans(const schema::TimelineClip& clip, double bpm);

}  // namespace nt::midi
