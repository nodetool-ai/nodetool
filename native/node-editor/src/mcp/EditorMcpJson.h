#pragma once

#include "nodetool/mcp/server.h"

#include <QByteArray>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>

// Conversions between Qt JSON values and the MCP core's nlohmann::json,
// through compact UTF-8 JSON text. Free functions, any thread.
namespace nodetool::node_editor::mcp {

inline nodetool::mcp::Json mcpJson(const QJsonDocument &document) {
    return nodetool::mcp::Json::parse(document.toJson(QJsonDocument::Compact).toStdString(), nullptr, false);
}
inline nodetool::mcp::Json mcpJson(const QJsonArray &array) { return mcpJson(QJsonDocument(array)); }
inline nodetool::mcp::Json mcpJson(const QJsonObject &object) { return mcpJson(QJsonDocument(object)); }

// An object as a QJsonObject. Any other value gives an empty object.
inline QJsonObject qJsonObject(const nodetool::mcp::Json &value) {
    if (!value.is_object()) {
        return {};
    }
    return QJsonDocument::fromJson(QByteArray::fromStdString(nodetool::mcp::dumpJson(value))).object();
}

}  // namespace nodetool::node_editor::mcp
