#pragma once

// The trim and timing edits on the typed document: move, nudge, trim,
// ripple trim, roll, slip, slide, rate stretch and speed. Each one keeps the
// rules and the `OpError` texts of the JSON edit that it replaced
// (EditActions.h, GroupOps.h, TargetingEdits.h, SpeedOperations.h and the
// `trim_clip` branch of applyMusicClipEdit), and encodes no document.
//
// Thread affinity: free functions. Any thread can run them on a root that it holds.

#include "model/DocumentEdit.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonObject>
#include <QString>

#include <optional>

namespace nt::edit::timing {

// The rules that differ between a built-in edit and the override that the
// app registers under the same name.
struct Mode {
    // A group clip can be the target (GroupOps.h). The built-in edits refuse it.
    bool groups = false;
    // A loop unroll reads the tempo offset (structure::editDocument). The
    // built-in edits read 0.
    bool gridOffset = false;
    // A ripple freezes the tracks in `syncLockOffTrackIds` that it does not edit (TargetingEdits.h).
    bool syncLock = false;
};
inline constexpr Mode kBuiltin{};
inline constexpr Mode kOverride{true, true, true};

// The edit named `name`: moveClip, moveSelectedClips, nudge, trimClipStart,
// trimClipEnd, rippleTrimClipStart, rippleTrimClipEnd, rollClipEdge,
// rateStretchClip, slideClip or slipClip. A null root: no change.
app::EditResult apply(const QString& name, const schema::Root& root, const QJsonObject& payload, Mode mode);
// `apply` with kBuiltin, in the shape of BuiltinClipEdit::applyTyped.
app::EditResult builtinEdit(const QString& name, const schema::Root& root, const QJsonObject& payload);
// `apply` with kOverride.
app::EditResult overrideEdit(const QString& name, const schema::Root& root, const QJsonObject& payload);

// The assistant's `trim_clip`. Throws `OpError` with the texts of
// applyMusicClipEdit. `gridOffsetMs` replaces the tempo offset of the loop
// unroll when it is set. Returns null when the trim changes nothing.
schema::Root trimMusicClip(const schema::Root& root, const QJsonObject& payload,
                           std::optional<double> gridOffsetMs = std::nullopt);

// The Speed dialog's setClipSpeed (SpeedOperations.h): one link unit, an
// optional ripple, and an empty `linkId` that links like any other.
app::EditResult setClipSpeed(const schema::Root& root, const QJsonObject& payload);
// setClipSpeed for each clip in `clipIds`, the latest clip first.
app::EditResult setClipsSpeed(const schema::Root& root, const QJsonObject& payload);
// The inspector's setClipSpeed: the built-in edit with no ripple, which also
// reads `speed`, and which refuses a locked member.
app::EditResult setClipSpeedInspector(const schema::Root& root, const QJsonObject& payload);

}  // namespace nt::edit::timing
