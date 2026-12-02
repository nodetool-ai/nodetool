#pragma once

#include "model/generated/TimelineSchema.h"

#include <QJsonObject>

namespace nt::edit {

// move_clip on the typed document, with the rules and errors of applyMusicClipEdit.
// It encodes and parses no clip. Returns null when the move changes nothing.
// Throws OpError (edit/ClipOps.h) when the move cannot go ahead.
schema::Root applyMusicMoveClip(const schema::Root& root, const QJsonObject& payload);

}  // namespace nt::edit
