#include "ChildSources.h"
#include <QCoreApplication>
#include <QJsonDocument> // json-boundary: JSON string decode/encode for app document and comfy prompt
#include <QSet>
#include <QVector>
#include <immer/flex_vector_transient.hpp>

namespace nodetool::node_editor {
namespace {
constexpr auto workflowNodeType = "nodetool.workflows.workflow_node.Workflow";

struct WorkflowRef {
    QString id;
    schema::Graph graph;
};

schema::Graph decodeNormalizedGraph(const QJsonObject &raw) { // json-boundary: decode nested workflow_json.graph
    auto normalized = raw;
    if (raw[QLatin1String("nodes")].isObject()) {
        QJsonArray nodes; // json-boundary: legacy object-keyed nodes map
        const auto object = raw[QLatin1String("nodes")].toObject();
        for (auto it = object.begin(); it != object.end(); ++it) { nodes.append(it.value()); }
        normalized.insert(QStringLiteral("nodes"), nodes);
    }
    return schema::Graph::fromJson(normalized);
}

// The workflows a graph's Workflow nodes run, with the copy each one stores.
QVector<WorkflowRef> workflowNodeRefs(const schema::Graph &graph) {
    QVector<WorkflowRef> refs;
    for (const auto &box : graph.nodes) {
        const auto &node = box.get();
        if (node.type != QLatin1String(workflowNodeType)) { continue; }
        auto data = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: dynamic node data map
        if (data[QLatin1String("properties")].isObject()) { data = data[QLatin1String("properties")].toObject(); }
        const auto json = data[QLatin1String("workflow_json")].toObject();
        auto id = data[QLatin1String("workflow_id")].toString();
        if (id.isEmpty()) { id = json[QLatin1String("id")].toString(); }
        if (!id.isEmpty()) {
            refs.append({id, decodeNormalizedGraph(json[QLatin1String("graph")].toObject())});
        }
    }
    return refs;
}
} // namespace

ComfyResolvedSchema ComfyResolvedSchema::fromJson(const QJsonObject &schema) { // json-boundary: decode /api/comfy/resolve-workflow
    ComfyResolvedSchema out;
    out.prompt = schema[QLatin1String("prompt")].toObject();
    out.dynamicInputs = schema[QLatin1String("dynamic_inputs")].toObject();
    out.dynamicProperties = schema[QLatin1String("dynamic_properties")].toObject();
    out.dynamicOutputs = schema[QLatin1String("dynamic_outputs")].toObject();
    out.appModeInputs = schema[QLatin1String("app_mode_inputs")].toBool();
    for (const auto &entry : schema[QLatin1String("available_params")].toArray()) {
        const auto param = entry.toObject();
        out.availableParams.append({param[QLatin1String("handle")].toString(),
                                    param[QLatin1String("type")].toString(),
                                    param[QLatin1String("label")].toString(),
                                    param[QLatin1String("default")]});
    }
    return out;
}

bool createsWorkflowCycle(const QString &hostId, const schema::WorkflowResponse &workflow,
                          const std::function<schema::Graph(const QString &)> &liveGraph) {
    if (workflow.id == hostId) { return true; }
    // Stored copies are finite trees. Each open workflow is expanded once.
    QSet<QString> expanded{workflow.id};
    QVector<schema::Graph> pending;
    if (workflow.graph.has_value() && workflow.graph->value.has_value()) {
        pending.append(workflow.graph->value->get());
    }
    while (!pending.isEmpty()) {
        const auto graph = pending.takeLast();
        for (const auto &ref : workflowNodeRefs(graph)) {
            if (ref.id == hostId) { return true; }
            pending.append(ref.graph);
            if (!expanded.contains(ref.id)) {
                expanded.insert(ref.id);
                if (liveGraph) { pending.append(liveGraph(ref.id)); }
            }
        }
    }
    return false;
}

bool createsWorkflowCycle(const QString &hostId, const QJsonObject &workflow, // json-boundary: legacy JSON overload
                          const std::function<QJsonObject(const QString &)> &liveGraph) { // json-boundary: legacy JSON overload
    auto typed = schema::WorkflowResponse::fromJson(workflow);
    if (workflow[QLatin1String("graph")].toObject()[QLatin1String("nodes")].isObject()) {
        typed.graph = schema::Nullable<schema::Box<schema::Graph>>{
            schema::Box<schema::Graph>{decodeNormalizedGraph(workflow[QLatin1String("graph")].toObject())}};
    }
    return createsWorkflowCycle(hostId, typed,
                                liveGraph ? std::function<schema::Graph(const QString &)>{[&](const QString &id) {
                                    return decodeNormalizedGraph(liveGraph(id));
                                }}
                                          : std::function<schema::Graph(const QString &)>{});
}

QJsonObject applicationOperation(const QJsonObject &document, const QString &storedOperationId) { // json-boundary: opaque app document payload
    QJsonObject first; // json-boundary: opaque app operation payload
    for (const auto &value : document["operations"].toArray()) {
        const auto operation = value.toObject();
        // workflowOperations in appNodeIO.ts keeps the operations that run a workflow.
        if (operation["workflowId"].toString().isEmpty()) { continue; }
        if (!storedOperationId.isEmpty() && operation["id"].toString() == storedOperationId) { return operation; }
        if (first.isEmpty()) { first = operation; }
    }
    return first;
}

QJsonObject applicationDocument(const QJsonObject &application) { // json-boundary: opaque app document decode
    const auto document = application["document"];
    if (document.isString()) { return QJsonDocument::fromJson(document.toString().toUtf8()).object(); } // json-boundary: JSON text decode
    return document.toObject();
}

QJsonObject applicationSnapshot(const QJsonObject &application, const QJsonObject &document, // json-boundary: opaque app_json snapshot
                                const QJsonObject &operation, const QJsonObject &workflowGraph) { // json-boundary: opaque app_json snapshot
    // The fields openChild stores, with the graph the node derives its ports from.
    return {{"name", application["name"]},
            {"operation_id", operation["id"]},
            {"workflow_id", operation["workflowId"]},
            {"input_bindings", operation["inputs"]},
            {"variables", document["variables"]},
            {"constants", QJsonObject{}}, // json-boundary: empty app_json constants
            {"graph", workflowGraph}};
}

QJsonObject comfySchemaCommand(const schema::GraphNode &node, const schema::Rows<schema::GraphEdge> &edges, // json-boundary: legacy batch command output
                               const ComfyResolvedSchema &schema, const QStringList &exposedHandles) {
    const auto &id = node.id;
    auto inputs = schema.dynamicInputs;
    auto values = schema.dynamicProperties;
    for (const auto &param : schema.availableParams) {
        if (!exposedHandles.contains(param.handle)) { continue; }
        // paramToDynInput in web/src/utils/comfyDynamicSchema.ts.
        inputs[param.handle] = QJsonObject{{"type", QJsonObject{{"type", param.type}, {"optional", true}, {"type_args", QJsonArray{}}}}, // json-boundary: dynamic ComfyUI slot schema
                                           {"description", param.label},
                                           {"default", param.defaultValue}};
        values[param.handle] = param.defaultValue;
    }
    // A value already edited on a slot that still exists is kept.
    const auto existing = node.dynamic_properties().has_value() ? node.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: dynamic property values map
    for (auto it = values.begin(); it != values.end(); ++it) {
        if (existing.contains(it.key())) { it.value() = existing.value(it.key()); }
    }
    const auto &outputs = schema.dynamicOutputs;
    QSet<QString> previousInputs, nextInputs;
    if (const auto &dynIn = node.dynamic_inputs(); dynIn.has_value()) {
        for (const auto &[k, _] : *dynIn) { previousInputs.insert(k); }
    }
    for (auto it = existing.begin(); it != existing.end(); ++it) { previousInputs.insert(it.key()); }
    for (auto it = inputs.begin(); it != inputs.end(); ++it) { nextInputs.insert(it.key()); }
    for (auto it = values.begin(); it != values.end(); ++it) { nextInputs.insert(it.key()); }
    QSet<QString> previousOutputs;
    if (const auto &dynOut = node.dynamic_outputs(); dynOut.has_value()) {
        for (const auto &[k, _] : *dynOut) { previousOutputs.insert(k); }
    }
    QJsonArray commands; // json-boundary: legacy batch command output
    // Edges on removed slots go first, while their handles still exist.
    for (const auto &box : edges) {
        const auto &edge = box.get();
        const bool staleInput = edge.target == id && previousInputs.contains(edge.targetHandle) && !nextInputs.contains(edge.targetHandle);
        const bool staleOutput = edge.source == id && previousOutputs.contains(edge.sourceHandle) && !outputs.contains(edge.sourceHandle);
        if (staleInput || staleOutput) {
            commands.append(QJsonObject{{"op", "removeEdge"}, {"id", edge.idOr()}}); // json-boundary: legacy batch command output
        }
    }
    commands.append(QJsonObject{{"op", "setProperty"}, {"id", id}, {"name", "workflow"}, // json-boundary: legacy batch command output
                                {"value", QString::fromUtf8(QJsonDocument(schema.prompt).toJson(QJsonDocument::Compact))}}); // json-boundary: encode ComfyUI prompt JSON
    // Each value is checked against its slot's declaration, so the old and new
    // declarations stand while the values change, then the old ones go.
    QJsonObject declared; // json-boundary: legacy batch command output
    if (const auto &dynIn = node.dynamic_inputs(); dynIn.has_value()) {
        for (const auto &[k, v] : *dynIn) { declared.insert(k, schema::toJson_GraphNodeDynamicInputsValue(v)); }
    }
    for (auto it = inputs.begin(); it != inputs.end(); ++it) { declared[it.key()] = it.value(); }
    commands.append(QJsonObject{{"op", "setNodeField"}, {"id", id}, {"field", "dynamic_inputs"}, {"value", declared}}); // json-boundary: legacy batch command output
    commands.append(QJsonObject{{"op", "setNodeField"}, {"id", id}, {"field", "dynamic_properties"}, {"value", values}}); // json-boundary: legacy batch command output
    commands.append(QJsonObject{{"op", "setNodeField"}, {"id", id}, {"field", "dynamic_inputs"}, {"value", inputs}}); // json-boundary: legacy batch command output
    commands.append(QJsonObject{{"op", "setNodeField"}, {"id", id}, {"field", "dynamic_outputs"}, {"value", outputs}}); // json-boundary: legacy batch command output
    return {{"op", "batch"}, {"commands", commands}};
}

QJsonObject comfySchemaCommand(const QJsonObject &node, const QJsonArray &edges, const QJsonObject &schema, // json-boundary: legacy JSON overload
                               const QStringList &exposedHandles) {
    schema::Rows<schema::GraphEdge> typedEdges;
    {
        auto t = typedEdges.transient();
        for (const auto &v : edges) { t.push_back(schema::Box<schema::GraphEdge>{schema::GraphEdge::fromJson(v.toObject())}); }
        typedEdges = t.persistent();
    }
    return comfySchemaCommand(schema::GraphNode::fromJson(node), typedEdges,
                              ComfyResolvedSchema::fromJson(schema), exposedHandles);
}

QString comfySchemaSummary(const ComfyResolvedSchema &schema) {
    const auto inputs = int(schema.dynamicInputs.size());
    const auto outputs = int(schema.dynamicOutputs.size());
    const auto nodes = int(schema.prompt.size());
    const auto tr = [](const char *text, int n) { return QCoreApplication::translate("ComfyWorkflowLoader", text, nullptr, n); };
    auto summary = (nodes == 1 ? tr("%n node", nodes) : tr("%n nodes", nodes));
    summary += QStringLiteral(" · ") + (inputs == 1 ? tr("%n typed input", inputs) : tr("%n typed inputs", inputs));
    if (schema.appModeInputs) { summary += QStringLiteral(" ") + QCoreApplication::translate("ComfyWorkflowLoader", "from App Mode"); }
    summary += QStringLiteral(" · ") + (outputs == 1 ? tr("%n output", outputs) : tr("%n outputs", outputs));
    return summary;
}

QString comfySchemaSummary(const QJsonObject &schema) { // json-boundary: legacy JSON overload
    return comfySchemaSummary(ComfyResolvedSchema::fromJson(schema));
}
} // namespace nodetool::node_editor
