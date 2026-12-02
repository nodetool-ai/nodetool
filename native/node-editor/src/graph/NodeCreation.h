#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QJsonArray> // json-boundary: legacy JSON overload
#include <QJsonObject> // json-boundary: dynamic defaultModels / property overrides
#include <QPointF>
#include <QString>

namespace nodetool {
struct NodeCreationOptions {
  QString id;
  bool paletteStarters = false;
  QString receivingName;
  bool useMetadataStyle = false;
  QJsonObject defaultModels; // json-boundary: dynamic default model map
};
// Produces a canonical typed node. Callers submit addNode in their atomic gesture.
node_editor::schema::GraphNode createNativeNodeTyped(const node_editor::schema::NodeMetadata &metadata, QPointF position,
                                                     const node_editor::schema::Rows<node_editor::schema::GraphNode> &existingNodes,
                                                     const QJsonObject &overrides = {}, // json-boundary: dynamic property overrides
                                                     const NodeCreationOptions &options = {});
QJsonObject createNativeNode(const QJsonObject &metadata, QPointF position, // json-boundary: legacy JSON overload
                             const QJsonArray &existingNodes, // json-boundary: legacy JSON overload
                             const QJsonObject &overrides = {}, // json-boundary: dynamic property overrides
                             const NodeCreationOptions &options = {});
}
