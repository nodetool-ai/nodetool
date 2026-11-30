#pragma once

#include "model/DocumentEdit.h"
#include "model/generated/TimelineSchema.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QList>
#include <QPair>
#include <QStringList>

#include <cstddef>
#include <memory>
#include <vector>

namespace nt::midi {

// The note cap of one clip (MIDI_MAX_NOTES_PER_CLIP in the protocol schema).
inline constexpr int MAX_NOTES_PER_CLIP = 4096;

// Limits of the controller lanes and expression curves (protocol schema).
inline constexpr int MAX_CONTROLLER_LANES_PER_CLIP = 32;
inline constexpr int MAX_CONTROLLER_POINTS_PER_LANE = 4096;
inline constexpr int MAX_EXPRESSION_POINTS = 256;

// The valid notes of `notes`, as the protocol `midiNote` schema reads them.
[[nodiscard]] bool sanitizeNotes(const QJsonArray& notes, QJsonArray& out);

// The valid controller lanes of one clip.
[[nodiscard]] bool sanitizeControllers(const QJsonArray& lanes, QJsonArray& out);

// Legacy JSON edit functions (kept for comparison tests and callers operating on raw JSON).
[[nodiscard]] QJsonObject setClipControllers(QJsonObject raw, const QJsonObject& payload);
[[nodiscard]] QJsonObject setClipNotes(QJsonObject raw, const QJsonObject& payload);
[[nodiscard]] QJsonObject setClipEvents(QJsonObject raw, const QJsonObject& payload);
[[nodiscard]] QJsonObject patchClipNotes(const QString& name, QJsonObject raw, const QJsonObject& payload);

// Native typed edits operating directly on the persistent `schema::Root` tree (Step 2.8).
[[nodiscard]] nt::app::EditResult patchTypedNotes(const QString& name, const nt::schema::Root& before, const QJsonObject& payload);
[[nodiscard]] nt::app::EditResult setTypedClipNotes(const nt::schema::Root& before, const QJsonObject& payload);
[[nodiscard]] nt::app::EditResult setTypedClipControllers(const nt::schema::Root& before, const QJsonObject& payload);
[[nodiscard]] nt::app::EditResult setTypedClipEvents(const nt::schema::Root& before, const QJsonObject& payload);

// Moves the notes `ids` of the clip by one shared delta, as the piano roll arrow keys do. The
// deltas are rounded, then clamped so that no note leaves tick 0 or the pitch range 0..127.
// `rows` maps a note id to its expected row. A wrong row falls back to a scan of the clip.
// Ids that name no note are left out. No result when nothing moves.
[[nodiscard]] nt::app::EditResult moveTypedNotes(const nt::schema::Root& before, const QString& clipId,
                                                 const QStringList& ids, double deltaTick, double deltaPitch,
                                                 const QHash<QString, std::size_t>* rows = nullptr);
// Changes the length of the notes `ids` by `deltaTick`, never below `minTick` (at least 1).
// Expression points past a new end are dropped, and a cut curve ends at the new end with
// its value there. No result when no length changes.
[[nodiscard]] nt::app::EditResult resizeTypedNotes(const nt::schema::Root& before, const QString& clipId,
                                                   const QStringList& ids, double deltaTick, double minTick,
                                                   const QHash<QString, std::size_t>* rows = nullptr);

}  // namespace nt::midi
