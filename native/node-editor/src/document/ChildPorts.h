#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QHash>
#include <QJsonArray>  // json-boundary: legacy JSON overloads
#include <QJsonObject> // json-boundary: legacy JSON overloads

namespace nodetool::node_editor {
QString childGraphKey(const schema::GraphNode &node);
bool isChildNode(const schema::GraphNode &node);
schema::Graph childGraph(const schema::GraphNode &node);
bool isComfyGraph(const schema::Graph &graph);
schema::Graph exposeComfyInterface(const schema::Graph &graph);
schema::GraphNode withChildPorts(const schema::GraphNode &node,
                                 const QHash<QString, schema::NodeMetadata> &metadata = {});
void removeStaleChildEdges(const schema::GraphNode &previous, const schema::GraphNode &next,
                           schema::Rows<schema::GraphEdge> &edges);

// Legacy JSON bridges delegating to the typed core above.
bool isChildNode(const QJsonObject &node); // json-boundary: legacy JSON overload
QString childGraphKey(const QJsonObject &node); // json-boundary: legacy JSON overload
QJsonObject childGraph(const QJsonObject &node); // json-boundary: legacy JSON overload
// The graph with the Input and Output nodes the server derives for a stored
// Comfy graph (exposeComfyInterface in packages/protocol/src/comfy-graph.ts).
// Any other graph is returned unchanged.
QJsonObject exposeComfyInterface(const QJsonObject &graph); // json-boundary: legacy JSON overload
// True when the graph holds ComfyUI nodes and, besides annotations, only
// Input and Output nodes (isComfyGraph in comfy-graph.ts). Such a graph runs
// as one Comfy job, so a subgraph surface edits it as a Comfy workflow.
bool isComfyGraph(const QJsonObject &graph); // json-boundary: legacy JSON overload
QJsonObject withChildPorts(const QJsonObject &node, // json-boundary: legacy JSON overload
                           const QJsonArray &metadata = {}); // json-boundary: legacy JSON overload
void removeStaleChildEdges(const QJsonObject &previous, const QJsonObject &next, // json-boundary: legacy JSON overload
                           QJsonArray &edges); // json-boundary: legacy JSON overload
} // namespace nodetool::node_editor
