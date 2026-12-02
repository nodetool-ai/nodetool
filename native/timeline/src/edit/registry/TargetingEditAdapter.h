#pragma once
#include "model/DocumentEdit.h"

#include <QJsonObject>
#include <QString>

namespace nt::edit::registry {
// The targeting edits on the typed rows: rippleDeleteSelected, resolveDropAction,
// closeGapAt and removeRange. A null root: no change.
nt::app::EditResult applyTargetingEditTyped(const QString& action, const nt::schema::Root& root,
                                            const QJsonObject& payload);
} // namespace nt::edit::registry
