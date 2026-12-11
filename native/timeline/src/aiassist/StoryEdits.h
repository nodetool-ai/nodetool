#pragma once

// The storyboard, transcript and assistant edits on the typed document
// (typed-document.md D9). Each one keeps the rules and the `OpError` texts of
// the JSON edit that it replaced, reads the document through `schema::Root`
// and returns the changed root, or a null root when nothing changes. The
// payload stays JSON, because it is the wire form of a command.
//
// Every part of the document is read and written through its typed struct.
//
// Thread affinity: free functions. Any thread can run them on a root that it holds.

#include "model/DocumentEdit.h"
#include "model/generated/TimelineSchema.h"
#include "transcript/SpeechEdges.h"

#include <QJsonObject>
#include <QString>
#include <QStringList>

#include <optional>
#include <vector>

namespace nt::aiassist::typed {

// ── Helpers that other edit groups can use ──

// A clip authored as a small JSON object (a payload clip or a new clip), with the load-time defaults
// of `normalizeDocument` (`sourceType`, `status`, `versions`).
schema::TimelineClip newClip(const QJsonObject& fields);
// A track authored as a small JSON object.
schema::Box<schema::TimelineTrack> newTrack(const QJsonObject& fields);
// The ids of the clips, in document order.
QStringList clipIds(const schema::Document& doc);
// `next` as an edit result: a null root when it equals `root`.
app::EditResult finish(const schema::Root& root, schema::Document next);
// The payload's document as the new root. The old root's boxes stay shared where equal.
schema::Root replacementRoot(const schema::Root& root, const QJsonObject& document);

// ── Assistant tool calls (AgentBridge.cpp) ──

// "ui_timeline_set_setup", "ui_timeline_plan_beats", "ui_timeline_update_beat" and "ui_timeline_remove_beat".
app::EditResult assistantPlanning(const QString& name, const schema::Root& root, const QJsonObject& payload);
app::EditResult commitBeatGeneration(const schema::Root& root, const QJsonObject& payload);
app::EditResult generateClip(const schema::Root& root, const QJsonObject& payload);
// "ui_timeline_set_clip_binding".
app::EditResult setClipBinding(const schema::Root& root, const QJsonObject& payload);
// "ui_timeline_move_clip", "ui_timeline_delete_clip" and "ui_timeline_split_clip". They compose the typed
// structure and timing edits (StructureEdits.h, TimingEdits.h). A move drops the moved clips in overwrite mode.
app::EditResult moveClip(const schema::Root& root, const QJsonObject& payload);
app::EditResult deleteClip(const schema::Root& root, const QJsonObject& payload);
app::EditResult splitClip(const schema::Root& root, const QJsonObject& payload);
app::EditResult foldedCommand(const schema::Root& root, const QJsonObject& payload);
app::EditResult placeShot(const schema::Root& root, const QJsonObject& payload);

// ── Transcript and beats (AssistDocument.cpp, TranscriptBeats.cpp, TranscriptRequest.cpp) ──

app::EditResult correctTranscript(const schema::Root& root, const QJsonObject& payload);
app::EditResult deleteTranscriptRange(const schema::Root& root, const QJsonObject& payload);
// Ripple-cuts every filler word at its word times, or with `ranges` ([{startMs, endMs}] in sequence time)
// exactly those ranges: the cuts that AudioRoles::removeFillers measured against the audio.
app::EditResult removeFillers(const schema::Root& root, const QJsonObject& payload);
// The ranges removeFillers cuts without `ranges`: each filler word at its word times, in sequence time.
std::vector<std::pair<double, double>> fillerWordRanges(const schema::Document& doc);
// Consecutive filler words in one clip's captions, in sequence time, with the spoken words on each side.
struct FillerRun {
    QString clipId;
    QString text;
    transcript::Span clipSpan;
    transcript::Span removed;
    std::optional<transcript::Span> before;
    std::optional<transcript::Span> after;
};
std::vector<FillerRun> fillerRuns(const schema::Document& doc);
app::EditResult applyTranscription(const schema::Root& root, const QJsonObject& payload);
// The beat edits refuse a change to a locked unit (AssistEdits.cpp beatEdit).
app::EditResult addBeat(const schema::Root& root, const QJsonObject& payload);
app::EditResult setBeatText(const schema::Root& root, const QJsonObject& payload);
app::EditResult deleteBeat(const schema::Root& root, const QJsonObject& payload);
app::EditResult reorderBeats(const schema::Root& root, const QJsonObject& payload);
// The beat take edit has its own lock check (TranscriptBeats.cpp).
app::EditResult applyBeatTake(const schema::Root& root, const QJsonObject& payload);

// ── Generation (GenerationController.cpp) ──

app::EditResult insertGeneration(const schema::Root& root, const QJsonObject& payload);
app::EditResult insertImageVideo(const schema::Root& root, const QJsonObject& payload);

}  // namespace nt::aiassist::typed
