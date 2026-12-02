#pragma once
#include <QByteArray>
#include <QJsonValue> // json-boundary: MsgPack binary wire codec
#include <optional>
namespace nodetool::node_editor {
QByteArray encodeMsgPack(const QJsonValue &value); // json-boundary: MsgPack binary wire codec
std::optional<QJsonValue> decodeMsgPack(const QByteArray &bytes); // json-boundary: MsgPack binary wire codec
} // namespace nodetool::node_editor
