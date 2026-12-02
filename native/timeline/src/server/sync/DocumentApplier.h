#pragma once

#include "model/DocumentEdit.h"
#include "model/TimelineTypes.h"
#include <functional>

class QUndoStack;
class QObject;

namespace nt::server::sync {
// Installed by the executable. The server library has no TimelineModel dependency.
using DocumentApplier = std::function<bool(QUndoStack*, const QJsonObject&, const nt::Timeline&)>;
void setDocumentApplier(DocumentApplier applier);
bool applyDocument(QUndoStack* undo, const QJsonObject& raw, const nt::Timeline& resolved);
using MediaRegistrar = std::function<void(QObject*, const nt::Clip&)>;
void setMediaRegistrar(MediaRegistrar registrar);
void registerMedia(QObject* timeline, const nt::Clip& media);
// acceptExternalUnit on the typed document (timelineExternalMerge.ts:149-273). The
// conflict holds raw JSON units from the server: each decodes with the generated
// `fromJson` of its struct, and the merge works on typed rows. A null root: no change.
nt::app::EditResult acceptExternalUnit(const nt::schema::Root& root, const QJsonObject& conflict);
} // namespace nt::server::sync
