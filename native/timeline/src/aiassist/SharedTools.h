#pragma once
// The shared ui_timeline_* tools (packages/protocol/src/api-schemas/timeline-tool-contracts.ts)
// that the native editor has no handler of its own for (parity G18). The Assistant and the MCP
// server advertise them under the names and schemas web uses, and run them on the server's shared
// ops engine through timeline.applyTools: the editor sends its live document and applies the
// document that comes back as one undo step. scripts/shared-tools-gen.mjs writes the contracts.
// Thread-safe: functions over constant data.
#include <QJsonObject>
#include <QStringList>
#include <QVariantList>

namespace nt::aiassist::sharedtools {
// The tools that run on the server, in name order.
const QStringList& remoteNames();
bool isRemote(const QString& name);
// One entry per remote tool: name, description and the contract's parameters with timeline_id added.
QVariantList toolDescriptions();
// The shared op a call becomes: {op: the name without ui_timeline_, ...args without timeline_id}.
QJsonObject opOf(const QString& name, const QJsonObject& args);
}  // namespace nt::aiassist::sharedtools
