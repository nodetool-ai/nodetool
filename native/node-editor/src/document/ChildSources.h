#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QJsonArray>  // json-boundary: legacy JSON overloads
#include <QJsonObject> // json-boundary: legacy JSON overloads and opaque app/comfy payloads
#include <QList>
#include <QString>
#include <QStringList>
#include <functional>

namespace nodetool::node_editor {
struct ComfyAvailableParam {
    QString handle;
    QString type;
    QString label;
    QJsonValue defaultValue; // json-boundary: dynamic comfy parameter default
};

struct ComfyResolvedSchema {
    QJsonObject prompt;            // json-boundary: opaque ComfyUI workflow prompt JSON
    QJsonObject dynamicInputs;     // json-boundary: dynamic ComfyUI input schema map
    QJsonObject dynamicProperties; // json-boundary: dynamic ComfyUI property defaults
    QJsonObject dynamicOutputs;    // json-boundary: dynamic ComfyUI output schema map
    QList<ComfyAvailableParam> availableParams;
    bool appModeInputs = false;

    static ComfyResolvedSchema fromJson(const QJsonObject &schema); // json-boundary: decode /api/comfy/resolve-workflow
};

// Whether running workflow from a Workflow node in hostId would reach hostId
// again, as createsWorkflowCycle in WorkflowLoader.helpers.ts. Follows each
// nested Workflow node through its stored copy and, for workflows open in a
// tab, through liveGraph, which returns an empty graph for a closed one.
bool createsWorkflowCycle(const QString &hostId, const schema::WorkflowResponse &workflow,
                          const std::function<schema::Graph(const QString &)> &liveGraph);
bool createsWorkflowCycle(const QString &hostId, const QJsonObject &workflow, // json-boundary: legacy JSON overload
                          const std::function<QJsonObject(const QString &)> &liveGraph); // json-boundary: legacy JSON overload

// The operation an App node runs: the stored operation when the app still has
// it, else the app's first workflow operation, as AppLoader.tsx picks it.
// Empty when the document has no workflow operation.
QJsonObject applicationOperation(const QJsonObject &document, const QString &storedOperationId); // json-boundary: opaque app document payload

// The application's document object. The server sends it as an object or as JSON text.
QJsonObject applicationDocument(const QJsonObject &application); // json-boundary: opaque app document decode

// The app_json copy an App node stores for application and its operation,
// with the operation's workflow graph.
QJsonObject applicationSnapshot(const QJsonObject &application, const QJsonObject &document, // json-boundary: opaque app_json snapshot
                                const QJsonObject &operation, const QJsonObject &workflowGraph); // json-boundary: opaque app_json snapshot
// The batch that loads a resolved ComfyUI workflow into a Run ComfyUI Workflow
// node, as ComfyWorkflowLoader's handleApply and replaceDynamicSlots: the
// prompt as the workflow property, the derived slots plus each exposed
// parameter, the values already typed into slots that remain, and the removal
// of edges on dynamic handles the new slots no longer declare. schema is the
// /api/comfy/resolve-workflow answer.
QJsonObject comfySchemaCommand(const schema::GraphNode &node, const schema::Rows<schema::GraphEdge> &edges, // json-boundary: legacy batch command output
                               const ComfyResolvedSchema &schema, const QStringList &exposedHandles);
QJsonObject comfySchemaCommand(const QJsonObject &node, const QJsonArray &edges, const QJsonObject &schema, // json-boundary: legacy JSON overload
                               const QStringList &exposedHandles);
// The dialog's summary line, as ComfyWorkflowLoader's summary.
QString comfySchemaSummary(const ComfyResolvedSchema &schema);
QString comfySchemaSummary(const QJsonObject &schema); // json-boundary: legacy JSON overload
} // namespace nodetool::node_editor
