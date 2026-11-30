#pragma once

// Typed document edits for track instruments (`setTrackInstrument`, `setTrackInstrumentState`).
// A null root in the result means no change.
// Thread affinity: pure functions, callable from any thread.

#include "model/DocumentEdit.h"

#include <QJsonObject>

namespace nt::audio::vst {

nt::app::EditResult setTrackInstrument(const schema::Root& root, const QJsonObject& payload);
nt::app::EditResult setTrackInstrumentState(const schema::Root& root, const QJsonObject& payload);
void registerVstEdits();

}  // namespace nt::audio::vst
