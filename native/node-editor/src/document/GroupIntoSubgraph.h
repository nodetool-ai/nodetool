#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QJsonObject> // json-boundary: legacy JSON overload
#include <QStringList>

namespace nodetool::node_editor {
// Rewrites the graph without dropping extension fields on existing records.
schema::Graph groupIntoSubgraph(const schema::Graph &graph, const QStringList &ids,
                                const schema::GraphNode &subgraph);

QJsonObject groupIntoSubgraph(const QJsonObject &graph, const QStringList &ids, // json-boundary: legacy JSON overload
                              const QJsonObject &subgraph); // json-boundary: legacy JSON overload
}
