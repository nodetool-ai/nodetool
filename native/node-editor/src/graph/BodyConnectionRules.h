#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QJsonArray> // json-boundary: document command batch payload
#include <QJsonObject> // json-boundary: legacy JSON overload and document command payload
#include <QVector>
#include <optional>
#include <qtnodes/Definitions.hpp>

namespace nodetool {
class WorkflowGraphModel;

struct TypedBodyPort {
  QString name;
  node_editor::schema::PropertyTypeMetadata type;
};
struct BodyPort {
  QString name;
  QJsonObject type; // json-boundary: legacy JSON overload
};

QVector<TypedBodyPort> typedBodyPorts(const node_editor::schema::GraphNode &node,
                                      const node_editor::schema::NodeMetadata &metadata, bool output);
QVector<BodyPort> bodyPorts(const QJsonObject &node, const QJsonObject &metadata, bool output); // json-boundary: legacy JSON overload
bool schemaOnlyInputs(const QString &type);
QString dynamicBodyPortName(const node_editor::schema::GraphNode &origin,
                            const node_editor::schema::GraphNode &body,
                            const node_editor::schema::NodeMetadata &metadata, bool output);
QString dynamicBodyPortName(const QJsonObject &origin, const QJsonObject &body, // json-boundary: legacy JSON overload
                            const QJsonObject &metadata, bool output); // json-boundary: legacy JSON overload
QJsonObject bodyConnectionCommand(const WorkflowGraphModel &model, // json-boundary: document command batch payload
    QtNodes::NodeId source, const QString &sourceHandle,
    QtNodes::NodeId target, const QString &targetHandle,
    QJsonArray prefix = {}, // json-boundary: document command batch payload
    const std::optional<node_editor::schema::PropertyTypeMetadata> &sourceTypeOverride = std::nullopt,
    bool newDynamicInput = false);
}
