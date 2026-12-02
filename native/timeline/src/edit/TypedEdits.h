#pragma once

// Shared helpers for typed edits (typed-document.md D9). A typed edit reads
// and writes `schema::Root` and converts no document to JSON. Each helper
// copies one rule of the JSON clip actions (EditActions.h, ClipOps.h): the
// same defaults for absent keys, the same lock and link rules and the same
// `OpError` texts. A typed edit built on them returns the document that its
// JSON twin returned. The GUIDE of the JSON edit conversion explains how to
// prove that with a parity test.
//
// Thread affinity: free functions and value types with no shared state. A
// `DocIndex` and a `ClipChanges` belong to the thread of the one edit that
// made them.

#include "edit/ClipOps.h"
#include "model/DocumentEdit.h"
#include "model/generated/TimelineSchema.h"

#include <QHash>
#include <QJsonObject>
#include <QJsonValue>
#include <QString>
#include <QStringList>

#include <algorithm>
#include <cstddef>
#include <map>
#include <optional>
#include <vector>

namespace nt::edit {

// ── Payload parse ──

// `selectedIds`, or `clipId` alone when `selectedIds` is empty.
QStringList selectionIds(const QJsonObject& payload);
// `maxSourceDurationMs` when it is a number.
std::optional<double> maxSourceDurationMs(const QJsonObject& payload);

// ── Clip fields with the defaults of the JSON helpers ──

bool isGroupClip(const schema::TimelineClip& clip);
// The link group id. Empty when the clip has none (absent, null or "").
QString clipLinkId(const schema::TimelineClip& clip);
// The `linkId` key as the JSON form held it: Undefined when absent.
QJsonValue linkIdValue(const schema::TimelineClip& clip);
double clipEndMs(const schema::TimelineClip& clip);
double sourceRate(const schema::TimelineClip& clip);
double clipInPointMs(const schema::TimelineClip& clip);
// `outPointMs`, else the in point plus the duration at the source rate.
double clipOutPointMs(const schema::TimelineClip& clip);
// A time remap with at least one keyframe.
bool hasTimeRemap(const schema::TimelineClip& clip);
// A remap whose keyframes all hold one source time (a frame hold).
bool isHoldRemap(const schema::TimelineClip& clip);
// `timeRemap` is present and not null, with or without keyframes.
bool hasTimeRemapKey(const schema::TimelineClip& clip);
// `loopLengthMs` is set and shorter than the clip.
bool isLooped(const schema::TimelineClip& clip);
// defaults.ts clipFitsTrack on typed rows.
bool clipFitsTrack(const schema::TimelineClip& clip, const schema::TimelineTrack& track);

// ── Clip field writes. Each clears the omitted bit and the stale `extras` key, as a JSON insert does. ──

void setClipStartMs(schema::TimelineClip& clip, double value);
void setClipDurationMs(schema::TimelineClip& clip, double value);
void setClipTrackId(schema::TimelineClip& clip, const QString& value);
void setClipInPointMs(schema::TimelineClip& clip, double value);
void setClipOutPointMs(schema::TimelineClip& clip, double value);
void setClipSpeedMultiplier(schema::TimelineClip& clip, double value);
void setClipCaption(schema::TimelineClip& clip, schema::ClipCaption caption);

// ── Document index ──

// What an empty `linkId` ("") means. The clip actions treat it as no link.
// The speed edits treat it as a link like any other.
enum class EmptyLink { None, Link };

// One pass over the clips and tracks of a root. A lookup returns the first
// match in document order, as the JSON helpers do. The link and child maps
// are built on first use.
class DocIndex {
public:
    explicit DocIndex(schema::Root root, EmptyLink emptyLink = EmptyLink::None);

    const schema::Root& root() const { return m_root; }
    const schema::Document& doc() const { return *m_root; }
    std::size_t clipCount() const { return m_root->clips.size(); }
    const schema::TimelineClip& clipAt(std::size_t index) const { return m_root->clips[index].get(); }
    std::optional<std::size_t> clipIndex(const QString& id) const;
    const schema::TimelineClip* clip(const QString& id) const;
    // The first track with this id.
    const schema::TimelineTrack* track(const QString& id) const;
    // The link key of a clip under the empty-link rule of this index. Empty: no link.
    std::optional<QString> linkOf(const schema::TimelineClip& clip) const;

    // ── Lock checks ──
    const IdSet& lockedTrackIds() const { return m_lockedTracks; }
    // The clip or its track is locked.
    bool clipLocked(const schema::TimelineClip& clip) const;

    // ── Link and group units (TimelineStore.ts) ──
    // editableUserTargets: the targets whose whole unit (link group and, when
    // asked, group descendants) holds no locked clip.
    IdSet editableTargets(const IdSet& targetIds, bool followLinks, bool includeGroupDescendants) const;
    bool editable(const QString& id, bool followLinks, bool includeGroupDescendants) const;
    // lockedUserTargetIds: every clip whose unit holds a locked clip.
    IdSet lockedTargetIds() const;
    // moveUnitIds: the roots, their descendants and, when asked, their link groups.
    IdSet moveUnitIds(const QStringList& rootIds, bool followLinks) const;
    // The clip and, when asked, every clip of its link group.
    IdSet linkGroupIds(const schema::TimelineClip& clip, bool followLinks) const;
    IdSet groupDescendantIds(const QString& groupId) const;
    // The clip indices of one link key, in document order.
    const std::vector<std::size_t>& linkMembers(const QString& link) const;

private:
    const QHash<QString, std::vector<std::size_t>>& links() const;
    const QHash<QString, std::vector<std::size_t>>& children() const;

    schema::Root m_root;
    EmptyLink m_emptyLink;
    QHash<QString, std::size_t> m_clipById;
    IdSet m_lockedTracks;
    mutable std::optional<QHash<QString, std::vector<std::size_t>>> m_links;
    mutable std::optional<QHash<QString, std::vector<std::size_t>>> m_children;
};

// ── Writes ──

// The clips that an edit replaces, by index. `commit()` copies only the
// changed rows and shares every other box with the old root (D5).
class ClipChanges {
public:
    explicit ClipChanges(const DocIndex& index) : m_index(index) {}

    const DocIndex& index() const { return m_index; }
    // The current value of a clip: the replacement, else the root's clip.
    const schema::TimelineClip& clip(std::size_t index) const;
    void set(std::size_t index, schema::TimelineClip clip);
    bool touched(std::size_t index) const { return m_changed.contains(index); }
    // The indices of the replaced clips whose value differs from the root.
    std::vector<std::size_t> changedIndices() const;
    // Null when no replaced clip differs from the root.
    schema::Root commit() const;

private:
    const DocIndex& m_index;
    std::map<std::size_t, schema::TimelineClip> m_changed;
};

// ── Clip operations (ClipOps.h on typed clips, same `OpError` texts) ──

// trimClip.ts: moves one edge by `deltaMs` (a positive delta grows the clip).
schema::TimelineClip trimClip(const schema::TimelineClip& clip, const QString& edge, double deltaMs,
                              std::optional<double> maxDurationMs = std::nullopt);
// Moves each word by `offsetMs` after scaling it by `scale`.
schema::ClipCaption retimeCaption(const schema::ClipCaption& caption, double offsetMs, double scale = 1.0);
// The source-anchored animations resliced to the source window [fromMs, toMs].
schema::List<schema::ClipAnimation> resliceSourceAnimations(const schema::List<schema::ClipAnimation>& animations,
                                                            double fromMs, double toMs, double clipDurationMs);

// ── Clamp rules ──

// The end-trim delta capped so the out point stays inside the source.
double clampEndTrimDeltaToSource(const schema::TimelineClip& clip, double deltaMs,
                                 std::optional<double> maxSourceDurationMs);

// ── Ripple ──

// rippleEdit.ts planShift on the current values of `changes`: moves every
// unpinned clip that starts at or after `fromMs` by `deltaMs`. Returns false
// and leaves `changes` as it was when the shift would separate linked clips.
bool planShift(ClipChanges& changes, double fromMs, double deltaMs, const IdSet& excludeIds,
               const RippleOptions& options);

// ── Music resources ──

// musicResourceId over typed rows: an exact id, a unique 12-character id
// prefix or a unique name. Throws `OpError` for none or several.
template <typename Rows>
QString resolveResourceId(const Rows& rows, const QString& ref, const QString& kind) {
    for (const auto& row : rows) {
        if (row->idOr() == ref) { return ref; }
    }
    const auto hex = [](const QString& value) {
        return std::all_of(value.begin(), value.end(), [](QChar c) { return (c >= u'0' && c <= u'9') || (c >= u'a' && c <= u'f'); });
    };
    QString found;
    for (const auto& row : rows) {
        const auto id = row->idOr();
        const bool prefix = ref.size() == 12 && hex(ref) && id.size() == 32 && hex(id) && id.startsWith(ref);
        if (prefix || (!ref.isEmpty() && row->nameOr().compare(ref, Qt::CaseInsensitive) == 0)) {
            if (!found.isEmpty()) { throw OpError(("Ambiguous " + kind + ": " + ref).toStdString()); }
            found = id;
        }
    }
    if (found.isEmpty()) { throw OpError(("No " + kind + ": " + ref).toStdString()); }
    return found;
}

// sectionLocked: the clip, or the first track with its track id, is locked.
bool sectionLocked(const schema::Document& doc, const schema::TimelineClip& clip);

// ── Phase B: one section per group (json-edit conversion). A group adds lines only to its own section. ──

// ── group 1 ──

// ── group 2 ──

// ── group 3 ──

// ── group 4 ──

// animation/sourceCurves.ts isSourceAnchoredAnimation: a custom animation on the source clock.
bool isSourceAnchoredClipAnimation(const schema::ClipAnimation& animation);
// keyframes.ts isKeyframeAnimation: a keyframed custom emphasis with no delay.
bool isKeyframeClipAnimation(const schema::ClipAnimation& animation);
// sourceCurves.ts sliceSourceAnimation: the curves cut to the source window [fromMs, toMs].
schema::ClipAnimation sliceSourceClipAnimation(const schema::ClipAnimation& animation, double fromMs, double toMs,
                                               double clipDurationMs);

// ── group 5 ──

// ── group 6 ──

}  // namespace nt::edit
