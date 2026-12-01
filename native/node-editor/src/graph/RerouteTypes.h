#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QHash>
#include <QJsonArray> // json-boundary: legacy JSON overload bridge
#include <QString>

namespace nodetool {
struct ForwardDisplayTypes {
  QHash<QString, QString> sources;
  QHash<QString, QString> rerouteHandles;
};
QString displayPortKey(const QString &node, const QString &handle);
bool forwardDisplayInput(const QString &type, const QString &handle);
ForwardDisplayTypes resolveForwardDisplayTypes(
    const node_editor::schema::Rows<node_editor::schema::GraphNode> &nodes,
    const node_editor::schema::Rows<node_editor::schema::GraphEdge> &edges,
    const QHash<QString, node_editor::schema::NodeMetadata> &definitions);
ForwardDisplayTypes resolveForwardDisplayTypes(const QJsonArray &nodes, // json-boundary: legacy JSON overload
                                               const QJsonArray &edges, // json-boundary: legacy JSON overload
                                               const QJsonArray &catalog); // json-boundary: legacy JSON overload
}
