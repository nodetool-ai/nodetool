#pragma once

#include "model/DocumentEdit.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QList>
#include <QPair>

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

}  // namespace nt::midi
