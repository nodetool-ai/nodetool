#pragma once
#include "edit/ClipOps.h"
#include "model/DocumentEdit.h"

namespace nt::edit::groups {
std::optional<Gap> childSpanMs(const ClipList &clips, const QString &groupId);
// groupClips, ungroupClips, deleteSelected and rippleDeleteSelected on the typed rows
// (edit/StructureEdits.h). The moves and trims of a group are in edit/TimingEdits.h.
// A null root: no change.
nt::app::EditResult groupClips(const nt::schema::Root &root, const QJsonObject &payload);
nt::app::EditResult ungroupClips(const nt::schema::Root &root, const QJsonObject &payload);
// The deleteSelected override: a selected group releases its children.
nt::app::EditResult deleteSelected(const nt::schema::Root &root, const QJsonObject &payload);
// The group path of the rippleDeleteSelected override.
nt::app::EditResult rippleDeleteSelected(const nt::schema::Root &root, const QJsonObject &payload);
} // namespace nt::edit::groups
