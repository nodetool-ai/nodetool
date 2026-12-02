#pragma once
#include "model/DocumentEdit.h"
#include <QJsonObject>

namespace nt::edit::transitions {
// The edits that the registry runs. A type change includes the cut resize in the same result.
nt::app::EditResult setClipTransitionTyped(const nt::schema::Root& root, const QJsonObject& payload);
nt::app::EditResult setTransitionDurationTyped(const nt::schema::Root& root, const QJsonObject& payload);
nt::app::EditResult removeTransitionTyped(const nt::schema::Root& root, const QJsonObject& payload);
}
