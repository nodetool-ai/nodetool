#pragma once

// The structure edits on the typed document: splits, deletes, ripple deletes,
// drop resolution, group release and gap closing. Each function keeps one rule
// of the JSON clip actions (EditActions.h, ClipOps.h, TargetingEdits.h) with the
// same defaults and the same `OpError` texts, and encodes no document. A function works on a `Work` list: the boxes of the
// clips of a root. An unchanged clip keeps its box, so the undo step shares it
// (typed-document.md D5).
//
// The split of one clip, the loop unroll and the quantize bake of a midi clip
// come from edit/MusicTypedClip.h.
//
// Thread affinity: free functions on values. Any thread can run them on a root
// that it holds.

#include "edit/TypedEdits.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QString>
#include <QStringList>

#include <functional>
#include <optional>
#include <utility>
#include <vector>

namespace nt::edit::structural {

using Clip = schema::TimelineClip;
using ClipBox = schema::Box<Clip>;
// The clip boxes of a root, in document order.
using Work = std::vector<ClipBox>;

Work workOf(const schema::Root& root);
// `base` with `work` as its clips. Never null.
schema::Root materialize(const schema::Root& base, const Work& work);
// `materialize`, or null when `work` equals the clips of `base`.
schema::Root rootOf(const schema::Root& base, const Work& work);
// A clip of `next` that equals the clip with its id in `current` takes the box of
// `current` (D5), so a decoded document keeps the identity of each unchanged clip.
void keepEqualClipBoxes(schema::Document& next, const schema::Document& current);
// Null when the clips of `next` equal those of `base`.
schema::Root changedRoot(const schema::Root& base, const schema::Root& next);

// ── The document's settings that the structure edits read ──

// `mediaTracks[].clipId`: the clips that own a media track.
IdSet mediaOwnerIds(const schema::Document& doc);
double tempoBpm(const schema::Document& doc);
double tempoOffsetMs(const schema::Document& doc);

// ── Clip fields ──

// The `linkId` key is present, whatever its value (JSON `contains("linkId")`).
bool hasLinkKey(const Clip& clip);
Clip withLinkId(Clip clip, const QString& linkId);
Clip withoutLinkId(Clip clip);
Clip withoutParentId(Clip clip);
Clip withParentId(Clip clip, const QString& parentId);

// ── Selection rules ──

// The ids that are not group clips (EditActions.cpp withoutGroups).
IdSet withoutGroups(const DocIndex& index, const IdSet& ids);
// The first-appearance ids of the clips, as a set.
IdSet idsOf(const QStringList& list);

// ── Removal ──

// removeClipsLinkAware: a link group left with one member drops its linkId.
Work removeClipsLinkAware(const Work& work, const IdSet& ids);
// GroupOps removeReleasingGroups: the children of a removed group lose their parent.
Work removeReleasingGroups(const Work& work, const IdSet& ids);

// ── Split ──

// Shared by the editor registry and the headless document session.
app::EditResult splitAtTime(const schema::Root& root, const QJsonObject& payload);
// splitClip refuses this clip at this time (a group, a time remap, a time outside the clip).
bool splitRefused(const Clip& clip, double atMs);
// splitClip.ts on one clip. Throws `OpError`.
std::pair<Clip, Clip> splitClip(const Clip& clip, double atMs, double bpm = 120,
                                const QString& crossing = QStringLiteral("shorten"), double gridOffsetMs = 0);
IdSet splitTargetIds(const Work& work, double atMs, const QStringList& targetIds, const IdSet& mediaOwners);
Work splitClipsLinkAware(const Work& work, double atMs, const QStringList& targetIds, const IdSet& mediaOwners,
                         double bpm = 120, const QString& crossing = QStringLiteral("shorten"),
                         double gridOffsetMs = 0);

// ── Ripple ──

// planShift on a working list. Empty when the shift would separate linked clips.
std::optional<Work> shiftWork(const schema::Root& base, const Work& work, double fromMs, double deltaMs,
                              const IdSet& excludeIds, const RippleOptions& options);
// rippleDelete: `removed` are the deleted clips and `survivors` the other clips. The
// gaps close from the end. A refused shift leaves the survivors in place.
Work rippleDelete(const schema::Root& base, const std::vector<const Clip*>& removed, const Work& survivors,
                  const RippleOptions& options);
// closeGap: the gap on the track that holds `atMs` closes.
Work closeGap(const schema::Root& base, const Work& work, const QString& trackId, double atMs,
              const RippleOptions& options);

// ── Drop resolution (dropResolve.ts) ──

Work resolveDrop(const schema::Root& base, const Work& work, const IdSet& movedIds, const QString& mode,
                 const RippleOptions& options);

// ── The state of a drop that the JSON clipboard and asset edits share ──

// The ripple options of structure::rippleOptions: the locks of the document, the
// tracks that sync lock freezes, and the `linked` flag of the payload.
RippleOptions payloadRippleOptions(const DocIndex& index, const QJsonObject& payload, const IdSet& editedTracks);
// The ids of `key` in the payload, else in the document's own keys.
IdSet stateIds(const schema::Document& doc, const QJsonObject& payload, const QString& key);
// settleDrop of the clipboard: the dropped clips resolve in `mode`. Null when nothing changes.
schema::Root settleDrop(const schema::Root& root, const QJsonObject& payload, const IdSet& requested, const QString& mode);

// ── Fresh clips and tracks ──

// A fresh clip row with the defaults of ClipboardOps makeClip.
Clip newClip(const QString& id);
// The absent required fields of `clip` take the defaults of makeClip.
void fillClipDefaults(Clip& clip);
// cloneClips: fresh ids, parents and link groups remapped.
std::vector<Clip> cloneClips(const std::vector<Clip>& clips);

// ── Music time ──

// resolveMusicTime: `atBar` (and `beat`) on the document's tempo, else `msKey`. Throws `OpError`.
double resolveMusicTime(const schema::Document& doc, const QJsonObject& payload, const QString& msKey);

// ── Audio crossfades (audioCrossfade.ts) ──

struct CrossfadeOptions {
    // Whether the clip may be lengthened under its neighbour. Empty: always.
    std::function<bool(const Clip&)> canExtend;
    // The clip's source length in ms, when known. Unknown is not capped.
    std::function<std::optional<double>(const Clip&)> sourceDurationMs;
};
// A constant power cross-fade at each edit of the chosen audio clips, on typed rows.
Work applyAudioCrossfades(const Work& work, const IdSet& clipIds, double durationMs, const CrossfadeOptions& options = {});

// ── The registered document edits of the keyboard actions and the project settings ──

app::EditResult changeAudioTrackHeights(const schema::Root& root, const QJsonObject& payload);
app::EditResult clearAllMarkers(const schema::Root& root, const QJsonObject& payload);
app::EditResult applyDefaultAudioTransition(const schema::Root& root, const QJsonObject& payload);
// setProjectSettings: width, height, fps and the tempo, with the refusals of the dialog.
app::EditResult setProjectSettings(const schema::Root& root, const QJsonObject& payload);

}  // namespace nt::edit::structural
