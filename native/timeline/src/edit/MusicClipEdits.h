#pragma once

// The music clip edits on the typed document: loop_clip, split_clip, set_tempo,
// music.setAutoCrossfade, join_clips, duplicate_clip and set_clip_params. Each
// one keeps the rules and the `OpError` texts of the JSON branch that it
// replaced, and encodes no document. A clip that an edit does not change keeps
// its box. A null root: no change.
//
// Thread affinity: free functions. Any thread can run them on a root that it holds.

#include "model/DocumentEdit.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonObject>

namespace nt::edit {

// payload {clipId, loopLengthMs | times | untilMs | untilBar, maxSourceDurationMs}
app::EditResult loopClipEdit(const schema::Root& root, const QJsonObject& payload);
// payload {clipId, atMs | atBar, beat, crossing}
app::EditResult splitClipEdit(const schema::Root& root, const QJsonObject& payload);
// payload {bpm, offset_ms, beats_per_bar, beat_unit, key, auto_crossfade_ms}
app::EditResult setTempoEdit(const schema::Root& root, const QJsonObject& payload);
// payload {autoCrossfadeMs}
app::EditResult setAutoCrossfadeEdit(const schema::Root& root, const QJsonObject& payload);

// payload {clips | selectedClipIds}
app::EditResult joinClipsEdit(const schema::Root& root, const QJsonObject& payload);
// payload {clipId, count, gapMs, atMs | atBar}
app::EditResult duplicateClipEdit(const schema::Root& root, const QJsonObject& payload);
// payload {clipId, patch | the patch keys, linked, maxSourceDurationMs}
app::EditResult setClipParamsEdit(const schema::Root& root, const QJsonObject& payload);

}  // namespace nt::edit
