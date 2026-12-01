#pragma once

// The clip rules of the music edits on typed clips: the region quantize bake,
// the split of one clip, the loop unroll and the slice of the media tracks
// that a clip owns. Each function copies its JSON twin (ClipOps.h splitClip and
// unrollMusicClip, midi/RegionParams.h, targeting/RangeSplit.h) with the same
// defaults, the same `OpError` texts and the same order of `newId()` calls, so
// a typed edit returns the document that the JSON edit returned.
//
// Thread affinity: free functions on values. Any thread can run them.

#include "edit/ClipOps.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonObject>
#include <QString>

#include <optional>
#include <utility>
#include <vector>

namespace nt::edit::mclip {

using Clip = schema::TimelineClip;
inline constexpr double SECTION_EPS = 1e-6;

double ticksPerMs(double bpm);

// ── JSON `contains` on typed clips: the typed field, else a stale `extras` key ──
bool hasKey(const Clip& clip, QStringView key);
bool isMidi(const Clip& clip);
// `pattern` holds an object.
bool hasPattern(const Clip& clip);

// ── Writes that remove a key, as a JSON `remove` does ──
void removeKey(Clip& clip, QStringView key);
void setLinkId(Clip& clip, const QString& linkId);
void setId(Clip& clip, const QString& id);
void setLocked(Clip& clip, bool locked);
void setPatternPhaseTicks(Clip& clip, double ticks);

// ClipOps.cpp assertNotTimeRemapped: refuses a clip with a time remap that is no hold.
void assertNotTimeRemapped(const Clip& clip, const char* op);
// The note cut to `length` ticks: its expression keeps the points up to the cut, or goes.
schema::MidiNote cutNoteExpression(schema::MidiNote note, double length);

// ── midi/RegionParams.h ──
Clip bakeRegionQuantize(Clip clip, double bpm, double gridOffsetMs);
Clip applyRegionParams(Clip clip, double bpm, double gridOffsetMs);

// ── MIDI split helpers (ClipOps.cpp) ──
// The expression cut to the first `length` ticks. Null when nothing remains.
std::optional<schema::MidiNoteExpression> midiExpressionBefore(const schema::MidiNoteExpression& expression, double length);
// The controller lanes of the window [from, end) split at `cut`: the left lanes and the right lanes.
std::pair<schema::List<schema::MidiControllerLane>, schema::List<schema::MidiControllerLane>>
midiSplitControllers(const schema::List<schema::MidiControllerLane>& lanes, double from, double cut, double end);

// ── splitClip.ts (ClipOps.h splitClip) ──
std::pair<Clip, Clip> splitClip(const Clip& clip, double atMs, double bpm, const QString& crossing, double gridOffsetMs);

// ── unrollMusicClip: a loop as one clip per repeat ──
std::vector<Clip> unrollClip(const Clip& clip, double bpm, double gridOffsetMs);

// ── targeting/RangeSplit.h ──
// sliceMediaTrack: the samples of the source window of `half`, a fresh id, owned by `half`.
schema::MediaTrack sliceMediaTrack(const schema::MediaTrack& track, const Clip& half);
// splitOwnedMediaTracks: each track of `originalId` becomes one track per half.
void splitOwnedMediaTracks(std::vector<schema::MediaTrack>& tracks, const QString& originalId, Clip& left, Clip& right);

}  // namespace nt::edit::mclip
