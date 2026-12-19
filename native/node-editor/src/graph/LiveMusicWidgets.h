#pragma once
#include "NodeLayout.h"
#include <QRectF>
#include <QString>
#include <QVector>
#include <array>

class QPainter;

// UI thread only, like every card body: layouts, hit-tests, and paints run on the scene's thread.
namespace nodetool {
struct CanvasTheme;
struct CardBodyInput;
struct CardBodyPaintState;

inline constexpr auto miniKeyboardType = "nodetool.audio.live.MiniKeyboard";
inline constexpr auto stepSequencerType = "nodetool.audio.live.StepSequencer";

namespace live_music {
inline constexpr int miniKeyboardDefaultWidth = 380;
inline constexpr int miniKeyboardMinWidth = 320;
inline constexpr int miniKeyboardOctaveMin = 1;
inline constexpr int miniKeyboardOctaveMax = 6;
inline constexpr int miniKeyboardDefaultOctave = 4;
inline constexpr double miniKeyboardDefaultVelocity = 0.85;

inline constexpr int stepSequencerDefaultWidth = 440;
inline constexpr int stepSequencerMinWidth = 340;
inline constexpr int stepSequencerMaxSteps = 16;
inline constexpr int stepSequencerDefaultSteps = 8;
inline constexpr double stepSequencerMinBpm = 20.0;
inline constexpr double stepSequencerMaxBpm = 300.0;
inline constexpr double stepSequencerDefaultBpm = 120.0;
inline constexpr double stepSequencerDefaultSubdiv = 4.0;
inline constexpr double stepSequencerMinGateLen = 0.05;
inline constexpr double stepSequencerMaxGateLen = 0.98;
inline constexpr double stepSequencerDefaultGateLen = 0.65;
inline constexpr int stepSequencerMinRootNote = 24;
inline constexpr int stepSequencerMaxRootNote = 84;
inline constexpr int stepSequencerDefaultRootNote = 48;
inline constexpr int stepSequencerMinOffset = -12;
inline constexpr int stepSequencerMaxOffset = 24;

inline constexpr std::array<int, 16> stepSequencerDefaultOffsets{
    0, 3, 7, 12, 7, 10, 7, 3, 0, 3, 7, 12, 15, 12, 7, 3};
inline constexpr std::array<double, 16> stepSequencerDefaultVelocities{
    1.0, 0.75, 0.85, 0.95, 0.8, 0.75, 0.85, 0.7, 0.95, 0.7, 0.85, 0.9, 1.0, 0.85, 0.8, 0.7};

// Indices into NodeRow::optionValues for MiniKeyboard rows.
inline constexpr int kKbdOptOctave = 0;
inline constexpr int kKbdOptLatch = 1;
inline constexpr int kKbdOptNote = 2;
inline constexpr int kKbdOptGate = 3;
inline constexpr int kKbdOptFrequency = 4;
inline constexpr int kKbdOptVelocity = 5;

// Indices into NodeRow::optionValues for StepSequencer rows.
inline constexpr int kSeqOptBpm = 0;
inline constexpr int kSeqOptSteps = 1;
inline constexpr int kSeqOptSubdivision = 2;
inline constexpr int kSeqOptGateLength = 3;
inline constexpr int kSeqOptRootNote = 4;
inline constexpr int kSeqOptStepBase = 5;
inline constexpr int kSeqStepStride = 3; // [gate, offset, velocity]
} // namespace live_music

struct MiniKeyboardKey {
    int midiNote = 60;
    bool black = false;
    QRectF rect;
};

struct MiniKeyboardGeometry {
    QRectF headerRect;
    QRectF octaveDownRect;
    QRectF octaveLabelRect;
    QRectF octaveUpRect;
    QRectF holdButtonRect;
    QRectF readoutRect;
    QRectF keysFrameRect;
    QVector<MiniKeyboardKey> whiteKeys; // 14 white keys across 2 octaves
    QVector<MiniKeyboardKey> blackKeys; // 10 black keys across 2 octaves
};

enum class MiniKeyboardHitKind { None, OctaveDown, OctaveUp, HoldToggle, Key };

struct MiniKeyboardHit {
    MiniKeyboardHitKind kind = MiniKeyboardHitKind::None;
    int midiNote = -1;
};

struct StepColumnGeometry {
    int stepIndex = 0;
    QRectF columnRect;
    QRectF headerRect;
    QRectF pitchBarRect;
    QRectF gatePadRect;
};

struct StepSequencerGeometry {
    QRectF topBarRect;
    QRectF bpmRect;
    QRectF stepsToggleRect;
    QRectF steps8Rect;
    QRectF steps16Rect;
    QRectF subdivRect;
    QRectF gateLenRect;
    QRectF rootNoteRect;
    QRectF gridRect;
    QVector<StepColumnGeometry> columns;
};

enum class StepSequencerHitKind { None, Bpm, Steps8, Steps16, Subdiv, GateLength, RootNote, PitchBar, GatePad };

struct StepSequencerHit {
    StepSequencerHitKind kind = StepSequencerHitKind::None;
    int stepIndex = -1;
};

// Pure musical helpers.
double midiNoteToFrequency(int midiNote);
QString midiNoteName(int midiNote);
QString formatFrequencyHz(double hz);
// Standard 1-octave DAW layout: A=C, W=C#, S=D, E=D#, D=E, F=F, T=F#, G=G, Y=G#, H=A, U=A#, J=B, K=C+1.
// Returns 0..12 for mapped keys, or -1 otherwise.
int qwertyKeyToSemitone(int qtKey);
// Computes 0-based active playhead step index from stream time, or -1 when invalid.
int stepSequencerPlayheadStep(double streamSeconds, double bpm, double subdivision, int steps);
// Next standard subdivision in the cycle 1 -> 2 -> 4 -> 8 -> 1.
double nextStepSequencerSubdivision(double current);
QString stepSequencerSubdivisionLabel(double subdivision);

// Pure geometry & hit-testing helpers (black keys always tested before white keys).
MiniKeyboardGeometry miniKeyboardGeometry(const QRectF &bodyRect, int octave);
int miniKeyboardKeyAt(const MiniKeyboardGeometry &geom, const QPointF &local);
MiniKeyboardHit miniKeyboardHitAt(const MiniKeyboardGeometry &geom, const QPointF &local);

StepSequencerGeometry stepSequencerGeometry(const QRectF &bodyRect, int steps);
StepSequencerHit stepSequencerHitAt(const StepSequencerGeometry &geom, const QPointF &local);

// Card body layouts.
void layoutMiniKeyboard(NodeLayout &layout, const CardBodyInput &input);
void layoutStepSequencer(NodeLayout &layout, const CardBodyInput &input);

// Card body painting. Returns false for unrelated NodeRowKind values.
bool paintLiveMusicRow(QPainter *painter, const CanvasTheme &theme, const NodeLayout &layout, const NodeRow &row,
                       const CardBodyPaintState &state);
} // namespace nodetool
