#pragma once

// The step pattern algebra on the typed document (typed-document.md D9). Each
// function ports one JSON helper of the step pattern library: the same
// defaults for absent keys, the same clamps and the same error texts. A step is
// compacted as `compactStep` does, so a typed result serializes to the JSON
// that the JSON helper returned. src/midi/tst_steppatternedits.cpp holds the
// expected values that a parity run against the JSON helpers recorded.
//
// A payload (the `values` of set_steps, an `assignment` argument) stays a
// small QJsonObject. Pattern, row and step data are read and written only
// through the generated structs.
//
// Thread affinity: free functions on values, with no shared state.

#include "midi/PatternExpand.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QSet>
#include <QString>
#include <QStringList>

#include <cstdint>
#include <optional>
#include <utility>
#include <vector>

namespace nt::midi::typed {

using schema::StepCell;
using schema::StepPattern;
using schema::StepRow;
using schema::StepRowAssignment;

// ── Instrument fields that the pattern ops read ──

struct InstrumentView {
    QString type;            // "" when the track has no instrument
    QJsonValue baseNote;     // drum `baseNote` as the JSON form held it
    QStringList padNames;    // drum pads
    QStringList zoneNames;   // sampler zones
    std::vector<QJsonValue> zoneRootNotes;
    bool oneShot = false;
    bool present = false;
};
[[nodiscard]] InstrumentView instrumentView(const schema::TimelineTrack* track);
[[nodiscard]] int kitPadPitch(int pad, const InstrumentView& instrument);

// ── Assignments ──

[[nodiscard]] QString assignmentType(const StepRowAssignment& a);
[[nodiscard]] QJsonValue assignmentField(const StepRowAssignment& a, QLatin1StringView key);
[[nodiscard]] QJsonValue targetField(const StepRowAssignment& a, QLatin1StringView key);
[[nodiscard]] StepRowAssignment noteAssignment(int pitch);
[[nodiscard]] StepRowAssignment melodicAssignment(int pitch);
// {type: melodic, pitch: <the pitch of `a`>}, as the JSON helpers build it.
[[nodiscard]] StepRowAssignment melodicFrom(const StepRowAssignment& a);
// `a` with type "melodic" and every other field kept (setStepValue).
[[nodiscard]] StepRowAssignment retypedMelodic(const StepRowAssignment& a);
[[nodiscard]] StepRowAssignment kitAssignment(int pad);
[[nodiscard]] StepRowAssignment degreeAssignment(const QString& degree, int octave);
[[nodiscard]] StepRowAssignment automationAssignment(const QString& kind, std::optional<int> cc = std::nullopt,
                                                     const QString& deviceId = {}, const QString& param = {});
// `a` with the integer field `key` (pitch, pad, octave) set.
[[nodiscard]] StepRowAssignment withAssignmentInt(const StepRowAssignment& a, QLatin1StringView key, int value);
[[nodiscard]] bool isNoteRow(const StepRow& row);

// ── Steps ──

// A step as `normalizeStep` sees it.
struct StepCondition {
    QString type = QStringLiteral("always");
    int cycles = 2;
    int iteration = 1;
};
struct NormalStep {
    bool on = false;
    int velocity = 100;
    int gate = 100;
    bool tie = false;
    int note = 0;
    int repeat = 1;
    int chance = 100;
    int offset = 0;
    bool skip = false;
    StepCondition condition;
    int articulation = 0;
    int velocityRamp = 0;
    int velocityCurve = 0;
    int distribution = 0;
    std::optional<int> octave;
    std::optional<QString> stepRate;
    std::optional<double> value;
    std::optional<int> midiChannel;
};

// The value of one step key as the JSON form held it: Undefined when absent.
[[nodiscard]] QJsonValue stepValue(const StepCell& step, QLatin1StringView key);
[[nodiscard]] bool stepHas(const StepCell& step, QLatin1StringView key);
[[nodiscard]] NormalStep normalizeStep(const StepCell& step);
// compactStep of the step with `patch` merged in. A null or undefined patch
// value removes the key. Unknown keys drop, as compactStep drops them.
[[nodiscard]] StepCell patchedStep(const StepCell& step, const QJsonObject& patch = {});
[[nodiscard]] StepCell compactStep(const NormalStep& step);
[[nodiscard]] inline StepCell compactStep(const StepCell& step) { return patchedStep(step); }

// ── Rows and patterns ──

[[nodiscard]] QJsonValue rowValue(const StepRow& row, QLatin1StringView key);
[[nodiscard]] QJsonValue patternValue(const StepPattern& pattern, QLatin1StringView key);
[[nodiscard]] QStringList rowSubrows(const StepRow& row);

void setRowId(StepRow& row, const QString& id);
void setRowAssignment(StepRow& row, StepRowAssignment assignment);
void setRowInt(StepRow& row, QLatin1StringView key, int value);  // lengthSteps, loopStart, loopEnd, midiChannel
void setRowString(StepRow& row, QLatin1StringView key, const QString& value);  // stepRate, playback, automationMode
void setRowBool(StepRow& row, QLatin1StringView key, bool value);  // mute, solo, subrowsExpanded
void setRowSubrows(StepRow& row, const QStringList& modes);
void setRowName(StepRow& row, const std::optional<QString>& name);
void setRowColor(StepRow& row, const std::optional<QString>& color);
void setRowSteps(StepRow& row, schema::List<StepCell> steps);

void setPatternInt(StepPattern& pattern, QLatin1StringView key, std::int64_t value);  // lengthSteps, swing, midiChannel, seed, version
void setPatternString(StepPattern& pattern, QLatin1StringView key, const QString& value);  // stepRate, playback, ...
void setPatternBool(StepPattern& pattern, QLatin1StringView key, bool value);  // legato, mono, scaleQuantize, noTranspose
void setPatternRowSort(StepPattern& pattern, const std::optional<QString>& rowSort);
void setPatternKeyValue(StepPattern& pattern, const std::optional<nt::midi::StepKey>& key);
void setPatternRows(StepPattern& pattern, schema::List<StepRow> rows);

[[nodiscard]] nt::midi::StepKey patternKey(const StepPattern& pattern);
[[nodiscard]] QString patternRowSort(const StepPattern& pattern);  // "" when absent

// normalizeRow and normalizePattern. A row default comes from the pattern (or
// the defaults object of normalizePattern).
struct RowDefaults {
    double lengthSteps = 16;
    QString stepRate = QStringLiteral("1/16");
    QString playback = QStringLiteral("forward");
    double midiChannel = 1;
    QString automationMode = QStringLiteral("latch");
};
[[nodiscard]] RowDefaults rowDefaults(const StepPattern& pattern);
[[nodiscard]] StepRow normalizeRow(const StepRow& partial, const RowDefaults& defaults);
[[nodiscard]] StepPattern normalizePattern(const StepPattern& partial);
[[nodiscard]] QStringList defaultSubrows(const QString& assignmentType);

[[nodiscard]] StepRow resizeRowLength(const StepRow& row, int newLength);
[[nodiscard]] StepPattern resizePatternLength(const StepPattern& pattern, int newLength);
[[nodiscard]] StepPattern setPatternStepRate(const StepPattern& pattern, const QString& stepRate);
[[nodiscard]] StepPattern setPatternPlayback(const StepPattern& pattern, const QString& playback);
[[nodiscard]] StepPattern setPatternMidiChannel(const StepPattern& pattern, int midiChannel);
[[nodiscard]] StepPattern setPatternAutomationMode(const StepPattern& pattern, const QString& automationMode);
[[nodiscard]] StepPattern setPatternLoop(const StepPattern& pattern, std::optional<int> loopStart0, std::optional<int> loopEndExcl);
[[nodiscard]] StepPattern setPatternKey(const StepPattern& pattern, const QJsonObject& nextKey);
[[nodiscard]] StepRow setStepValue(const StepRow& row, int stepIndex, const QJsonObject& values, bool keepOff,
                                   QString* error);
[[nodiscard]] StepPattern applyMonoAtSteps(const StepPattern& pattern, const QString& activeRowId,
                                           const std::vector<int>& stepIndices);
[[nodiscard]] StepRow clearRowSteps(const StepRow& row, const std::optional<std::vector<int>>& indices,
                                    const QString& mode = {});
[[nodiscard]] StepPattern applyPatternRowSort(const StepPattern& pattern, const InstrumentView& instrument);
[[nodiscard]] StepRow rotateRowSteps(const StepRow& row, double by, const QString& mode = {});
[[nodiscard]] StepRow nudgeRowValues(const StepRow& row, const QString& mode, double delta, const InstrumentView& instrument);
[[nodiscard]] StepRow tieRowSteps(const StepRow& row, int fromIdx, int toIdx, bool tie);
[[nodiscard]] StepPattern randomizePatternSteps(const StepPattern& pattern, const QString& mode,
                                                const std::optional<QSet<QString>>& rowIds,
                                                const std::optional<std::vector<int>>& stepIndices, std::uint32_t seed,
                                                double density);
[[nodiscard]] StepRow transposeRowSteps(const StepRow& row, double semitones, const std::optional<std::vector<int>>& indices,
                                        const InstrumentView& instrument);
[[nodiscard]] StepPattern stripPatternSteps(const StepPattern& pattern);

// ── Labels, text and agent output ──

[[nodiscard]] QString rowLabel(const StepRow& row, const InstrumentView& instrument);
[[nodiscard]] QString patternToText(const StepPattern& pattern, const InstrumentView& instrument);
[[nodiscard]] QString patternSummary(const StepPattern& pattern);
struct InferredAssignment {
    StepRowAssignment assignment;
    std::optional<QString> customName;
};
[[nodiscard]] InferredAssignment assignmentFromRowName(const QString& name, const InstrumentView& instrument);
[[nodiscard]] StepRowAssignment advanceAssignment(const StepRowAssignment& assignment, const InstrumentView& instrument);
// patternFromText: a new pattern from SQ47 text.
[[nodiscard]] std::optional<StepPattern> patternFromText(const QString& text, const QString& name, const QJsonValue& seed,
                                                         const QString& stepRate, const InstrumentView& instrument,
                                                         QString* error);
// One parsed SQ47 line with typed steps.
struct TextLine {
    QString name;
    std::optional<QString> stepRate;
    schema::List<StepCell> steps;
};
[[nodiscard]] std::optional<std::vector<TextLine>> parseTextLines(const QString& text, QString* error);

// The default rows of a new pattern region on `track` (defaultRowsForTrack).
[[nodiscard]] schema::List<StepRow> defaultRowsForTrack(const schema::TimelineTrack& track);

}  // namespace nt::midi::typed
