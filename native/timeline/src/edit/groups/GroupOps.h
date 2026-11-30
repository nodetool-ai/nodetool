#pragma once
#include "edit/ClipOps.h"

namespace nt::edit::groups {
ClipList trimGroup(const ClipList &clips, const QString &groupId, const QString &edge, double deltaMs);
ClipList ungroup(const ClipList &clips, const QString &groupId);
std::optional<Gap> childSpanMs(const ClipList &clips, const QString &groupId);
// groupClips, ungroupClips, deleteSelected and rippleDeleteSelected. The
// moves and trims of a group are typed (edit/TimingEdits.h).
QJsonObject applyGroupEdit(const QString &name, QJsonObject raw, const QJsonObject &payload);
} // namespace nt::edit::groups
