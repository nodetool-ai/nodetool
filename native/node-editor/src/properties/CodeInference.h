#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QJsonArray> // json-boundary: legacy JSON overload
#include <QJsonObject> // json-boundary: legacy JSON overload

namespace nodetool::node_editor {
schema::GraphNode withVisibleCodePorts(schema::GraphNode node);
schema::GraphNode withInferredCodePorts(schema::GraphNode node,
                                        const schema::Rows<schema::GraphEdge>& edges = {});

QJsonObject withVisibleCodePorts(QJsonObject node); // json-boundary: legacy JSON overload
QJsonObject withInferredCodePorts(QJsonObject node, const QJsonArray& edges = {}); // json-boundary: legacy JSON overload
}
