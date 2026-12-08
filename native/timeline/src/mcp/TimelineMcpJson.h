#pragma once

#include "nodetool/mcp/server.h"

#include <QByteArray>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QVariantMap>

// Conversions between the editor's Qt JSON values and the MCP core's JSON,
// through compact JSON text. Free functions, any thread.
namespace nt::mcp {

inline nodetool::mcp::Json mcpJson(const QJsonDocument& document) {
    return nodetool::mcp::Json::parse(document.toJson(QJsonDocument::Compact).toStdString(), nullptr, false);
}
inline nodetool::mcp::Json mcpJson(const QJsonArray& array) { return mcpJson(QJsonDocument(array)); }
inline nodetool::mcp::Json mcpJson(const QVariantMap& map) { return mcpJson(QJsonDocument(QJsonObject::fromVariantMap(map))); }

// An object as a QVariantMap. Any other value gives an empty map.
inline QVariantMap variantMap(const nodetool::mcp::Json& value) {
    if (!value.is_object()) return {};
    return QJsonDocument::fromJson(QByteArray::fromStdString(nodetool::mcp::dumpJson(value))).object().toVariantMap();
}

}  // namespace nt::mcp
