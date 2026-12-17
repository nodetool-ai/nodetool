#pragma once
// The chord track and clip harmony edits of the Harmony panel and the chord
// lane (web HarmonyPanel.tsx, ChordLaneBody.tsx and the chord ops of
// packages/timeline/src/ops/chords.ts). Each is registered with
// nt::app::registerEdit, so it is one undo step through TimelineModel::applyEdit.
// A locked track or clip, a track that is not a chord track and a clip that is
// not a midi clip refuse the edit (a null root).
//
// chords.place          {trackId, chord: {id?, startTick, durationTick, root, quality, inversion}}
//                       Places the chord, trimming or splitting the chords under it.
// chords.update         {trackId, chordId, root?, quality?, inversion?}
// chords.remove         {trackId, chordIds}
// chords.fillProgression{trackId, index, key, fromTick, toTick}
//                       Progression `index` of the library in `key`, over whole bars.
// chords.transpose      {trackId, semitones}
// chords.detect         {trackId?, clipIds, resolution: "bar" | "half" | "beat"}
//                       Reads the notes of the midi clips into the chord track
//                       (the first one, made when the document has none).
// chords.fitNotes       {clipIds, chordTrackId?, mode: "scale" | "chord"}
//                       Moves each heard note onto the scale (or the tones) of the chord under it.
// harmony.set           {clipId, harmony: {...}} merges the keys into the clip's
//                       harmony. A null value removes its key.
// harmony.loadComp      {clipId, index} loads comp library entry `index`.
// harmony.addChordTrack {clipId, name} inserts a chord track above the clip's
//                       track and makes the clip follow it.
//
// Thread affinity: free functions, callable from any thread on a root it holds.

#include "model/DocumentEdit.h"

#include <QJsonObject>

namespace nt::midi {

app::EditResult placeChordEdit(const schema::Root& root, const QJsonObject& payload);
app::EditResult updateChordEdit(const schema::Root& root, const QJsonObject& payload);
app::EditResult removeChordsEdit(const schema::Root& root, const QJsonObject& payload);
app::EditResult fillProgressionEdit(const schema::Root& root, const QJsonObject& payload);
app::EditResult transposeChordsEdit(const schema::Root& root, const QJsonObject& payload);
app::EditResult detectChordsEdit(const schema::Root& root, const QJsonObject& payload);
app::EditResult fitNotesToChordsEdit(const schema::Root& root, const QJsonObject& payload);
app::EditResult setClipHarmonyEdit(const schema::Root& root, const QJsonObject& payload);
app::EditResult loadCompEdit(const schema::Root& root, const QJsonObject& payload);
app::EditResult addChordTrackEdit(const schema::Root& root, const QJsonObject& payload);

}  // namespace nt::midi
