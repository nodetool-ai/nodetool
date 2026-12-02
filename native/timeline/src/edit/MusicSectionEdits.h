#pragma once

// The section edits of the music arrangement on the typed document:
// insert_time, delete_time, duplicate_range and paste_range. Each one keeps the
// rules, the `OpError` texts and the order of `newId()` calls of the JSON
// section edit that it replaced. A section edit changes many clips, the
// markers, the chords and automation of the tracks, the media tracks and the
// tempo origin. It loops over the typed rows and encodes no document. An
// unchanged clip or track keeps its box. A null root: no change.
//
// Thread affinity: free functions. Any thread can run them on a root that it holds.

#include "model/DocumentEdit.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonObject>
#include <QString>

#include <vector>

namespace nt::edit::section {

// payload {atMs | atBar + beat, ms | bars, trackIds}
app::EditResult insertTimeEdit(const schema::Root& root, const QJsonObject& payload);
// payload {fromMs, toMs | fromBar, toBar, trackIds}
app::EditResult deleteTimeEdit(const schema::Root& root, const QJsonObject& payload);
// payload {fromMs, toMs | fromBar, toBar, trackIds}
app::EditResult duplicateRangeEdit(const schema::Root& root, const QJsonObject& payload);
// payload {atMs | atBar + beat, content, mode: insert | overwrite}
app::EditResult pasteRangeEdit(const schema::Root& root, const QJsonObject& payload);

// The section of `payload` {fromMs, toMs | fromBar, toBar, trackIds} in the
// clipboard form that paste_range reads (the `content` of its payload).
QJsonObject readSectionContent(const schema::Document& doc, const QJsonObject& payload);

// sectionCut on the clips of a split_clip: each clip that crosses `at` unrolls
// its loop and splits there. The media tracks of a cut clip split with it.
std::vector<schema::Box<schema::TimelineClip>> cutClips(const std::vector<schema::Box<schema::TimelineClip>>& clips, double at,
                                                        double bpm, std::vector<schema::MediaTrack>& media,
                                                        const QString& crossing, double gridOffsetMs);

// sectionPlace of duplicate_clip: `clips` (start times relative to the copy)
// placed once at each time of `ats`, in order. No group encloses its copies.
app::EditResult placeClips(const schema::Root& root, const std::vector<schema::TimelineClip>& clips, double lengthMs,
                           const std::vector<double>& ats);

// resolveMusicTime: the time of `payload` from `atBar` and `beat`, or from `msKey`.
double musicTime(const schema::Document& doc, const QJsonObject& payload, const QString& msKey);
// The time of a whole bar from 1 (`Bar must be a whole number from 1`).
double barMs(const schema::Document& doc, double bar);

}  // namespace nt::edit::section
