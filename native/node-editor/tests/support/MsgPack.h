#pragma once
// Qt wrappers over the run socket codec in native/runs, for the wire fakes.
#include <nodetool/runs/msgpack.h>
#include <QByteArray>
#include <QJsonDocument> // json-boundary: MsgPack test wire codec
#include <QJsonValue> // json-boundary: MsgPack test wire codec
#include <QJsonArray> // json-boundary: MsgPack test wire codec
#include <cstddef>
#include <optional>
#include <span>
namespace nodetool::node_editor {
inline QByteArray encodeMsgPack(const QJsonValue &value) { // json-boundary: MsgPack test wire codec
  const auto json = QJsonDocument::fromVariant(QVariantList{value.toVariant()}).toJson(QJsonDocument::Compact); // json-boundary: MsgPack test wire codec
  // Strip the wrapping array, so scalars encode too.
  const auto inner = json.mid(1, json.size() - 2);
  auto bytes = nodetool::runs::encodeMsgPack(std::string_view(inner.constData(), std::size_t(inner.size())));
  if (!bytes) { return {}; }
  const auto view = bytes.value().view();
  return QByteArray(reinterpret_cast<const char *>(view.data()), qsizetype(view.size()));
}
inline std::optional<QJsonValue> decodeMsgPack(const QByteArray &bytes) { // json-boundary: MsgPack test wire codec
  auto json = nodetool::runs::decodeMsgPack(
      std::span<const std::byte>(reinterpret_cast<const std::byte *>(bytes.constData()), std::size_t(bytes.size())));
  if (!json) { return std::nullopt; }
  const auto wrapped = QByteArray("[") + QByteArray::fromStdString(json.value()) + "]";
  const auto document = QJsonDocument::fromJson(wrapped); // json-boundary: MsgPack test wire codec
  if (!document.isArray() || document.array().size() != 1) { return std::nullopt; }
  return document.array().at(0);
}
} // namespace nodetool::node_editor
