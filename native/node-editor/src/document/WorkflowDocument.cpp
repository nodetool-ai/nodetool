#include "properties/CodeInference.h"
#include "WorkflowDocument.h"
#include "OptimisticWorkflowSession.h"
#include "ChildPorts.h"
#include "ConnectionTypes.h"
#include "properties/PropertyFields.h"
#include <QCollator>
#include <QJsonDocument> // json-boundary: JSON file parsing
#include <QJsonParseError> // json-boundary: JSON file parsing
#include <QLocale>
#include <QPointF>
#include <QRegularExpression>
#include <QSet>
#include <QSizeF>
#include <QUndoCommand>
#include <QUuid>
#include <immer/flex_vector_transient.hpp>
#include <algorithm>
#include <cmath>
#include <limits>

namespace nodetool::node_editor {
namespace {
QString newId() { return QUuid::createUuid().toString(QUuid::Id128); }
EditResult success() { return {true, {}, {}}; }
EditResult failure(const QString& error) { return {false, error, {}}; }

constexpr auto groupType = "nodetool.workflows.base_node.Group";
constexpr auto commentType = "nodetool.workflows.base_node.Comment";

schema::Graph emptyGraph() {
    schema::Graph g;
    g.omittedFields_.set();
    g.setOmitted(schema::Graph::Field::Nodes, false);
    g.setOmitted(schema::Graph::Field::Edges, false);
    return g;
}

schema::GraphNode makeNode(const QString& id, const QString& type) {
    schema::GraphNode n;
    n.omittedFields_.set();
    return n.withId(id).withType(type);
}

schema::GraphEdge makeEdge(const QString& id, const QString& source, const QString& sourceHandle,
                           const QString& target, const QString& targetHandle,
                           std::optional<QString> edgeType = std::nullopt) {
    schema::GraphEdge e;
    e.omittedFields_.set();
    e = e.withSource(source).withSourceHandle(sourceHandle).withTarget(target).withTargetHandle(targetHandle);
    e.id = schema::Nullable<QString>{id};
    e.edge_type = std::move(edgeType);
    return e;
}

schema::GraphLink makeLink(const QString& id, const QString& source, const QString& target) {
    schema::GraphLink l;
    l.omittedFields_.set();
    return l.withId(id).withSource(source).withTarget(target);
}

QString edgeIdOf(const schema::GraphEdge& edge) {
    return edge.idOr();
}

QString parentIdOf(const schema::GraphNode& node) {
    return node.parent_idOr();
}

int indexOfNode(const schema::Rows<schema::GraphNode>& nodes, const QString& id) {
    for (size_t i = 0; i < nodes.size(); ++i) {
        if (nodes[i].get().id == id) { return static_cast<int>(i); }
    }
    return -1;
}

int indexOfEdge(const schema::Rows<schema::GraphEdge>& edges, const QString& id) {
    for (size_t i = 0; i < edges.size(); ++i) {
        if (edgeIdOf(edges[i].get()) == id) { return static_cast<int>(i); }
    }
    return -1;
}

int indexOfLink(const schema::List<schema::GraphLink>& links, const QString& id) {
    for (size_t i = 0; i < links.size(); ++i) {
        if (links[i].id == id) { return static_cast<int>(i); }
    }
    return -1;
}

bool isGroup(const schema::GraphNode& node) {
    return node.type == groupType || node.type == QLatin1String("nodetool.workflows.Group");
}

bool isComment(const schema::GraphNode& node) {
    return node.type == commentType || node.type == QLatin1String("nodetool.workflows.Comment");
}

QPointF positionOf(const schema::GraphNode& node) {
    if (!node.ui_properties.has_value() || !node.ui_properties->value.has_value()) { return {}; }
    const auto& ui = node.ui_properties->value->get();
    if (!ui.position.has_value()) { return {}; }
    const auto& pos = ui.position->get();
    return {pos.xOr(0.0), pos.yOr(0.0)};
}

bool hasMalformedUiProperties(const schema::GraphNode& node) {
    return node.extras.contains(QLatin1String("ui_properties"));
}

bool editableGeometry(const schema::GraphNode& node) {
    if (hasMalformedUiProperties(node)) { return false; }
    if (!node.ui_properties.has_value() || !node.ui_properties->value.has_value()) { return true; }
    const auto& ui = node.ui_properties->value->get();
    const auto posExtra = ui.extras.constFind(QLatin1String("position"));
    return posExtra == ui.extras.cend() || posExtra->isNull();
}

schema::GraphNodeUiProperties readUiProperties(const schema::GraphNode& node) {
    if (node.ui_properties.has_value() && node.ui_properties->value.has_value()) {
        return node.ui_properties->value->get();
    }
    return {};
}

void writeUiProperties(schema::GraphNode& node, schema::GraphNodeUiProperties ui) {
    node.extras.remove(QLatin1String("ui_properties"));
    node.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
        schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
}

void setPosition(schema::GraphNode& node, const QPointF& position) {
    auto ui = readUiProperties(node);
    ui.extras.remove(QLatin1String("position"));
    schema::GraphNodePosition pos;
    if (ui.position.has_value()) {
        pos = ui.position->get();
    } else {
        pos.omittedFields_.set();
    }
    pos = pos.withX(position.x()).withY(position.y());
    ui.position = schema::Box<schema::GraphNodePosition>{std::move(pos)};
    writeUiProperties(node, std::move(ui));
}

// Iterative memoization handles deep imported hierarchies without recursion or
// repeatedly walking each node's ancestors. validate() has rejected cycles.
QHash<QString, QPointF> absolutePositions(const schema::Rows<schema::GraphNode>& nodes,
                                          const QHash<QString, QPointF>& targets = {}) {
    QHash<QString, schema::Box<schema::GraphNode>> byId;
    QHash<QString, QPointF> absolute;
    for (const auto& box : nodes) {
        byId.insert(box.get().id, box);
    }
    for (auto it = byId.cbegin(); it != byId.cend(); ++it) {
        QStringList path;
        auto current = it.key();
        while (byId.contains(current) && !absolute.contains(current)) {
            path.append(current);
            current = parentIdOf(byId.value(current).get());
        }
        auto position = absolute.value(current);
        while (!path.isEmpty()) {
            const auto id = path.takeLast();
            const auto targetIt = targets.constFind(id);
            if (targetIt != targets.cend()) {
                position = *targetIt;
            } else {
                position += positionOf(byId.value(id).get());
            }
            absolute.insert(id, position);
        }
    }
    return absolute;
}

bool validRawTypeJson(const QJsonValue& value, int depth = 0) { // json-boundary: validates untrusted JSON type metadata
    if (!value.isObject() || depth > 128) { return false; }
    const auto type = value.toObject();
    if (!type.value("type").isString() || type.value("type").toString().isEmpty()) { return false; }
    if (type.contains("optional") && !type.value("optional").isBool()) { return false; }
    if (type.contains("type_name") && !type.value("type_name").isNull() && !type.value("type_name").isString()) { return false; }
    if (type.contains("values") && !type.value("values").isNull()) {
        if (!type.value("values").isArray()) { return false; }
        for (const auto& v : type.value("values").toArray()) { if (!v.isString() && !v.isDouble()) { return false; } }
    }
    if (type.contains("type_args")) {
        if (!type.value("type_args").isArray()) { return false; }
        for (const auto& v : type.value("type_args").toArray()) { if (!validRawTypeJson(v, depth + 1)) { return false; } }
    }
    return true;
}

bool validType(const schema::PropertyTypeMetadata& type, int depth = 0) {
    if (depth > 128 || !type.has(schema::PropertyTypeMetadata::Field::Type) || type.type.isEmpty()) { return false; }
    if (type.extras.contains(QLatin1String("type")) || type.extras.contains(QLatin1String("optional"))
        || type.extras.contains(QLatin1String("type_name")) || type.extras.contains(QLatin1String("values"))
        || type.extras.contains(QLatin1String("type_args"))) {
        return false;
    }
    if (type.values.has_value() && type.values->value.has_value()) {
        for (const auto& item : *type.values->value) {
            if (std::holds_alternative<QJsonValue>(item)) { return false; } // json-boundary: reject unparsed variant fallback
        }
    }
    if (type.type_args.has_value()) {
        for (const auto& arg : *type.type_args) {
            if (!arg.get() || !validType(*arg.get(), depth + 1)) { return false; }
        }
    }
    return true;
}

QString validateRawWorkflowJson(const QJsonObject& workflow) { // json-boundary: validates raw untrusted workflow JSON before decoding
    if (!workflow.value("graph").isObject()) { return QStringLiteral("Workflow graph must be an object"); }
    const auto graph = workflow.value("graph").toObject();
    if (!graph.value("nodes").isArray() || !graph.value("edges").isArray()) { return QStringLiteral("Graph nodes and edges must be arrays"); }
    QSet<QString> ids;
    for (const auto& value : graph.value("nodes").toArray()) {
        const auto node = value.toObject();
        const auto id = node.value("id").toString();
        if (!value.isObject() || id.isEmpty() || ids.contains(id) || !node.value("type").isString()) { return QStringLiteral("Invalid or duplicate node ID/type"); }
        if (node.contains("dynamic_outputs")) {
            if (!node.value("dynamic_outputs").isObject()) { return QStringLiteral("Dynamic outputs must be an object"); }
            const auto outputs = node.value("dynamic_outputs").toObject();
            for (auto it = outputs.begin(); it != outputs.end(); ++it) { if (!validRawTypeJson(it.value())) { return QStringLiteral("Invalid dynamic output type metadata"); } }
        }
        ids.insert(id);
    }
    const auto checkConnections = [&](const QString& field, bool ports) -> QString {
        if (graph.contains(field) && !graph.value(field).isArray()) { return field + QStringLiteral(" must be an array"); }
        QSet<QString> edgeIds;
        for (const auto& value : graph.value(field).toArray()) {
            const auto edge = value.toObject();
            const auto id = edge.value("id").toString();
            if (!value.isObject() || !ids.contains(edge.value("source").toString()) || !ids.contains(edge.value("target").toString())) { return QStringLiteral("Invalid ") + field + QStringLiteral(" endpoint"); }
            if (field == QLatin1String("links")) {
                if (id.isEmpty()) { return QStringLiteral("Link requires a nonempty ID"); }
                for (const auto& member : {QStringLiteral("label"), QStringLiteral("kind")}) {
                    const auto entry = edge.value(member);
                    if (!entry.isUndefined() && !entry.isNull() && !entry.isString()) { return QStringLiteral("Link label and kind must be strings or null"); }
                }
            }
            if (!id.isEmpty() && edgeIds.contains(id)) { return QStringLiteral("Duplicate ") + field + QStringLiteral(" ID"); }
            edgeIds.insert(id);
            if (ports && (!edge.value("sourceHandle").isString() || !edge.value("targetHandle").isString())) { return QStringLiteral("Edge requires named ports"); }
        }
        return {};
    };
    if (auto error = checkConnections(QStringLiteral("edges"), true); !error.isEmpty()) { return error; }
    if (auto error = checkConnections(QStringLiteral("links"), false); !error.isEmpty()) { return error; }
    QHash<QString, QString> parents;
    for (const auto& value : graph.value("nodes").toArray()) {
        const auto node = value.toObject();
        const auto parent = node.value("parent_id").toString();
        if (!parent.isEmpty() && !ids.contains(parent)) { return QStringLiteral("Missing parent node"); }
        parents.insert(node.value("id").toString(), parent);
    }
    QSet<QString> complete;
    for (const auto& id : ids) {
        QSet<QString> path;
        auto current = id;
        while (!current.isEmpty() && !complete.contains(current)) {
            if (path.contains(current)) { return QStringLiteral("Cyclic node parents"); }
            path.insert(current);
            current = parents.value(current);
        }
        complete.unite(path);
    }
    return {};
}

QString validateTypedGraph(const schema::Graph& graph) {
    if (!graph.has(schema::Graph::Field::Nodes) || !graph.has(schema::Graph::Field::Edges)
        || graph.extras.contains(QLatin1String("nodes")) || graph.extras.contains(QLatin1String("edges"))) {
        return QStringLiteral("Graph nodes and edges must be arrays");
    }
    if (graph.extras.contains(QLatin1String("links"))) {
        return QStringLiteral("links must be an array");
    }
    QSet<QString> ids;
    for (const auto& box : graph.nodes) {
        const auto& node = box.get();
        if (!node.has(schema::GraphNode::Field::Id) || node.id.isEmpty() || ids.contains(node.id)
            || !node.has(schema::GraphNode::Field::Type)) {
            return QStringLiteral("Invalid or duplicate node ID/type");
        }
        if (node.extras.contains(QLatin1String("dynamic_outputs"))) {
            const auto& raw = node.extras.value(QLatin1String("dynamic_outputs"));
            return raw.isObject() ? QStringLiteral("Invalid dynamic output type metadata")
                                  : QStringLiteral("Dynamic outputs must be an object");
        }
        if (const auto& outputs = node.dynamic_outputs(); outputs.has_value()) {
            for (const auto& [name, type] : *outputs) {
                Q_UNUSED(name);
                if (!validType(type)) { return QStringLiteral("Invalid dynamic output type metadata"); }
            }
        }
        ids.insert(node.id);
    }
    {
        QSet<QString> edgeIds;
        for (const auto& box : graph.edges) {
            const auto& edge = box.get();
            const auto id = edgeIdOf(edge);
            if (!edge.has(schema::GraphEdge::Field::Source) || !edge.has(schema::GraphEdge::Field::Target)
                || !ids.contains(edge.source) || !ids.contains(edge.target)) {
                return QStringLiteral("Invalid edges endpoint");
            }
            if (!id.isEmpty() && edgeIds.contains(id)) { return QStringLiteral("Duplicate edges ID"); }
            edgeIds.insert(id);
            if (!edge.has(schema::GraphEdge::Field::SourceHandle) || !edge.has(schema::GraphEdge::Field::TargetHandle)) {
                return QStringLiteral("Edge requires named ports");
            }
        }
    }
    if (graph.links.has_value()) {
        QSet<QString> linkIds;
        for (const auto& link : *graph.links) {
            if (!link.has(schema::GraphLink::Field::Source) || !link.has(schema::GraphLink::Field::Target)
                || !ids.contains(link.source) || !ids.contains(link.target)) {
                return QStringLiteral("Invalid links endpoint");
            }
            if (!link.has(schema::GraphLink::Field::Id) || link.id.isEmpty()) {
                return QStringLiteral("Link requires a nonempty ID");
            }
            if (link.extras.contains(QLatin1String("label")) || link.extras.contains(QLatin1String("kind"))) {
                return QStringLiteral("Link label and kind must be strings or null");
            }
            if (linkIds.contains(link.id)) { return QStringLiteral("Duplicate links ID"); }
            linkIds.insert(link.id);
        }
    }
    QHash<QString, QString> parents;
    for (const auto& box : graph.nodes) {
        const auto& node = box.get();
        const auto parent = parentIdOf(node);
        if (!parent.isEmpty() && !ids.contains(parent)) { return QStringLiteral("Missing parent node"); }
        parents.insert(node.id, parent);
    }
    QSet<QString> complete;
    for (const auto& id : ids) {
        QSet<QString> path;
        auto current = id;
        while (!current.isEmpty() && !complete.contains(current)) {
            if (path.contains(current)) { return QStringLiteral("Cyclic node parents"); }
            path.insert(current);
            current = parents.value(current);
        }
        complete.unite(path);
    }
    return {};
}

bool loopFeedback(const schema::GraphNode& node, const QString& handle) {
    return node.type == QLatin1String("nodetool.control.Loop")
        && (handle == QLatin1String("next") || handle == QLatin1String("condition"));
}

schema::GraphNode withVisibleCodePortsTyped(const schema::GraphNode& node) {
    return withVisibleCodePorts(node);
}

schema::GraphNode withInferredCodePortsTyped(const schema::GraphNode& node, schema::Rows<schema::GraphEdge>& edges) {
    return withInferredCodePorts(node, edges);
}

std::optional<schema::PropertyTypeMetadata> portType(const schema::GraphNode& rawNode, const QString& handle, bool output,
                                                     const QHash<QString, schema::NodeMetadata>& metadata) {
    const auto node = withChildPorts(withVisibleCodePortsTyped(rawNode), metadata);
    if (handle.isEmpty()) { return std::nullopt; }
    const auto metaIt = metadata.constFind(node.type);
    if (metaIt == metadata.cend()) { return std::nullopt; }
    if (output) {
        if (metaIt->outputs.has_value()) {
            for (const auto& slot : *metaIt->outputs) {
                if (slot.name == handle) { return slot.type; }
            }
        }
        if (const auto& dynOut = node.dynamic_outputs(); dynOut.has_value()) {
            const auto found = dynOut->find(handle);
            if (found != dynOut->end()) { return found->second; }
        }
        return std::nullopt;
    }
    if (metaIt->properties.has_value()) {
        for (const auto& prop : *metaIt->properties) {
            if (prop.name == handle) { return prop.type; }
        }
    }
    if (const auto& dynIn = node.dynamic_inputs(); dynIn.has_value()) {
        const auto found = dynIn->find(handle);
        if (found != dynIn->end()) { return normalizedDynamicPortTypeTyped(found->second); }
    }
    if (const auto& dynProps = node.dynamic_properties(); dynProps.has_value() && dynProps->toObject().contains(handle)) {
        const bool inOutputs = node.dynamic_outputs().has_value() && node.dynamic_outputs()->contains(handle);
        if (node.type == QLatin1String("nodetool.code.Code") || !inOutputs) {
            schema::PropertyTypeMetadata anyType;
            anyType.omittedFields_.set();
            return anyType.withType(QStringLiteral("any"));
        }
    }
    return std::nullopt;
}

bool emptyModelProperty(const QJsonValue& value) { // json-boundary: dynamic node property value check
    if (value.isUndefined() || value.isNull()) { return true; }
    if (value.isBool()) { return !value.toBool(); }
    if (value.isDouble()) { return value.toDouble() == 0; }
    if (value.isString()) { return value.toString().isEmpty(); }
    if (!value.isObject()) { return false; }
    const auto model = value.toObject();
    return model.value("provider") == QLatin1String("empty")
        || model.value("provider") == QLatin1String("")
        || model.value("id") == QLatin1String("");
}

schema::GraphNode withPropertyDefaults(schema::GraphNode node, const QJsonObject& defaults) { // json-boundary: dynamic node property map
    if (node.id.isEmpty() && node.type.isEmpty()) { return node; }
    if (node.data.has_value() && !node.data->isObject()) { return node; }
    auto data = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: dynamic node property map
    bool changed = false;
    for (auto property = defaults.cbegin(); property != defaults.cend(); ++property) {
        if (emptyModelProperty(data.value(property.key())) && !emptyModelProperty(property.value())) {
            data.insert(property.key(), property.value());
            changed = true;
        }
    }
    if (changed) { node.data = QJsonValue{data}; } // json-boundary: dynamic node property map
    return node;
}

void applyGraphDefaults(schema::Graph& graph, const QHash<QString, QJsonObject>& defaults) { // json-boundary: dynamic node property defaults map
    auto t = graph.nodes.transient();
    for (size_t i = 0; i < graph.nodes.size(); ++i) {
        const auto& node = graph.nodes[i].get();
        const auto found = defaults.constFind(node.id);
        if (found != defaults.cend()) {
            auto updated = withPropertyDefaults(node, *found);
            if (updated != node) {
                t.set(i, schema::Box<schema::GraphNode>{std::move(updated)});
            }
        }
    }
    graph.nodes = t.persistent();
}

schema::GraphNode endpointDefinition(schema::GraphNode node) {
    node.ui_properties.reset();
    node.extras.remove(QLatin1String("ui_properties"));
    node.parent_id.reset();
    node.extras.remove(QLatin1String("parent_id"));
    return node;
}

bool isControlEdge(const schema::GraphEdge& edge) {
    return edge.edge_typeOr() == QLatin1String("control")
        || edge.sourceHandle == QLatin1String("__control__")
        || edge.targetHandle == QLatin1String("__control__");
}

QString validateEdgeEndpoints(const QHash<QString, schema::Box<schema::GraphNode>>& byId,
                              const schema::GraphEdge& edge,
                              const QHash<QString, schema::NodeMetadata>& metadata) {
    const auto srcIt = byId.constFind(edge.source);
    const auto tgtIt = byId.constFind(edge.target);
    if (srcIt == byId.cend() || tgtIt == byId.cend()) { return QStringLiteral("Unknown connection endpoint"); }
    const bool control = isControlEdge(edge);
    if (control) {
        if (edge.edge_typeOr() != QLatin1String("control")
            || edge.sourceHandle != QLatin1String("__control__")
            || edge.targetHandle != QLatin1String("__control__")
            || !srcIt->get().type.startsWith(QLatin1String("nodetool.agents."))) {
            return QStringLiteral("Invalid Agent control connection");
        }
    } else {
        if ((edge.edge_type.has_value() && *edge.edge_type != QLatin1String("data"))
            || edge.extras.contains(QLatin1String("edge_type"))) {
            return QStringLiteral("Unsupported edge type");
        }
        const auto output = portType(srcIt->get(), edge.sourceHandle, true, metadata);
        const auto input = portType(tgtIt->get(), edge.targetHandle, false, metadata);
        if (!output.has_value() || !input.has_value() || !validType(*output) || !validType(*input)) {
            return QStringLiteral("Unknown port or unavailable type metadata");
        }
        if (!connectionTypesCompatible(*output, *input)) { return QStringLiteral("Incompatible port types"); }
    }
    if (edge.source == edge.target) { return QStringLiteral("Self connections are unsupported"); }
    return {};
}

QString validateNewEdge(const schema::Rows<schema::GraphNode>& nodes,
                        const schema::Rows<schema::GraphEdge>& edges,
                        const schema::GraphEdge& edge,
                        const QHash<QString, schema::NodeMetadata>& metadata) {
    QHash<QString, schema::Box<schema::GraphNode>> byId;
    for (const auto& box : nodes) { byId.insert(box.get().id, box); }
    if (const auto error = validateEdgeEndpoints(byId, edge, metadata); !error.isEmpty()) { return error; }
    const bool control = isControlEdge(edge);
    if (!control && loopFeedback(byId.value(edge.target).get(), edge.targetHandle)) { return {}; }
    QHash<QString, QStringList> adjacency;
    for (const auto& box : edges) {
        const auto& e = box.get();
        const auto tgtIt = byId.constFind(e.target);
        if (tgtIt == byId.cend() || !loopFeedback(tgtIt->get(), e.targetHandle)) {
            adjacency[e.source].append(e.target);
        }
    }
    QStringList pending{edge.target};
    QSet<QString> visited;
    while (!pending.isEmpty()) {
        const auto id = pending.takeLast();
        if (id == edge.source) { return QStringLiteral("Connection creates a cycle"); }
        if (visited.contains(id)) { continue; }
        visited.insert(id);
        pending.append(adjacency.value(id));
    }
    return {};
}

// NodeStore.addEdge: a list input of one concrete type collects every wire that
// lands on it. Any other handle keeps only the newest. Web isCollectType
// excludes list[any], bare lists and unions. Control handles are separate.
bool collectsEdges(const schema::GraphNode* targetNode, const schema::GraphEdge& edge,
                   const QHash<QString, schema::NodeMetadata>& metadata) {
    if (isControlEdge(edge)) { return true; }
    if (!targetNode) { return true; }
    const auto input = portType(*targetNode, edge.targetHandle, false, metadata);
    if (!input.has_value() || input->type != QLatin1String("list") || !input->type_args.has_value()
        || input->type_args->size() != 1) {
        return false;
    }
    return input->type_args->front().get() && input->type_args->front().get()->type != QLatin1String("any");
}

bool collectsEdges(const schema::Rows<schema::GraphNode>& nodes, const schema::GraphEdge& edge,
                   const QHash<QString, schema::NodeMetadata>& metadata) {
    if (isControlEdge(edge)) { return true; }
    const auto targetIndex = indexOfNode(nodes, edge.target);
    return targetIndex < 0 ? true : collectsEdges(&nodes[static_cast<size_t>(targetIndex)].get(), edge, metadata);
}

QString connectionKey(const schema::GraphEdge& edge) {
    return edge.source + QChar(0) + edge.target + QChar(0) + edge.sourceHandle + QChar(0) + edge.targetHandle;
}

// A single SCC pass answers every pasted edge's cycle query, including paths
// through preserved imported edges. Feedback inputs do not form cycle paths.
QHash<QString, int> connectionComponents(const QHash<QString, schema::Box<schema::GraphNode>>& nodes,
                                         const schema::Rows<schema::GraphEdge>& edges) {
    QHash<QString, QStringList> forward, reverse;
    for (const auto& box : edges) {
        const auto& edge = box.get();
        const auto tgtIt = nodes.constFind(edge.target);
        if (tgtIt != nodes.cend() && loopFeedback(tgtIt->get(), edge.targetHandle)) { continue; }
        forward[edge.source].append(edge.target);
        reverse[edge.target].append(edge.source);
    }
    QSet<QString> visited;
    QStringList order;
    struct Frame { QString id; qsizetype next = 0; };
    for (auto node = nodes.cbegin(); node != nodes.cend(); ++node) {
        if (visited.contains(node.key())) { continue; }
        std::vector<Frame> stack{{node.key()}};
        visited.insert(node.key());
        while (!stack.empty()) {
            auto& frame = stack.back();
            const auto adjacent = forward.constFind(frame.id);
            if (adjacent != forward.cend() && frame.next < adjacent->size()) {
                const auto next = adjacent->at(frame.next++);
                if (!visited.contains(next)) { visited.insert(next); stack.push_back({next}); }
            } else { order.append(frame.id); stack.pop_back(); }
        }
    }
    QHash<QString, int> components;
    int component = 0;
    while (!order.isEmpty()) {
        const auto root = order.takeLast();
        if (components.contains(root)) { continue; }
        QStringList pending{root};
        components.insert(root, component);
        while (!pending.isEmpty()) {
            const auto id = pending.takeLast();
            for (const auto& next : reverse.value(id)) {
                if (!components.contains(next)) { components.insert(next, component); pending.append(next); }
            }
        }
        ++component;
    }
    return components;
}

QString validatePastedEdges(const schema::Graph& graph, const schema::Graph& fragment,
                            const QHash<QString, schema::NodeMetadata>& metadata) {
    QHash<QString, schema::GraphNode> originalNodes;
    QHash<QString, schema::Box<schema::GraphNode>> pastedNodes;
    for (const auto& box : graph.nodes) {
        originalNodes.insert(box.get().id, endpointDefinition(box.get()));
    }
    QSet<QString> unchanged;
    for (const auto& box : fragment.nodes) {
        const auto& node = box.get();
        pastedNodes.insert(node.id, box);
        const auto origIt = originalNodes.constFind(node.id);
        if (origIt != originalNodes.cend() && *origIt == endpointDefinition(node)) { unchanged.insert(node.id); }
    }
    QHash<QString, QList<schema::GraphEdge>> originalEdgesByKey;
    for (const auto& box : graph.edges) {
        originalEdgesByKey[connectionKey(box.get())].append(box.get());
    }
    QHash<QString, int> duplicates;
    for (const auto& box : fragment.edges) { ++duplicates[connectionKey(box.get())]; }
    const auto components = connectionComponents(pastedNodes, fragment.edges);
    for (const auto& box : fragment.edges) {
        const auto& edge = box.get();
        const auto key = connectionKey(edge);
        if (unchanged.contains(edge.source) && unchanged.contains(edge.target)
            && originalEdgesByKey.value(key).contains(edge)) {
            continue;
        }
        if (duplicates.value(key) > 1) { return QStringLiteral("Duplicate pasted connection"); }
        if (const auto error = validateEdgeEndpoints(pastedNodes, edge, metadata); !error.isEmpty()) { return error; }
        if (!loopFeedback(pastedNodes.value(edge.target).get(), edge.targetHandle)
            && components.value(edge.source) == components.value(edge.target)) {
            return QStringLiteral("Connection creates a cycle");
        }
    }
    return {};
}

// NodeStore.addEdge: a wire into a property that the card does not show adds it to
// `exposed_inputs`, so its handle stays after a disconnect. Metadata handles,
// dynamic slots and the control handle have their own surfaces.
bool exposeConnectedInput(schema::GraphNode& node, const QString& handle,
                          const QHash<QString, schema::NodeMetadata>& metadata) {
    const auto defIt = metadata.constFind(node.type);
    if (defIt == metadata.cend() || handle.isEmpty() || handle == QLatin1String("__control__")) { return false; }
    const auto& definition = *defIt;
    const auto containsStr = [&](const std::optional<std::vector<QString>>& list) {
        return list.has_value() && std::find(list->begin(), list->end(), handle) != list->end();
    };
    if (containsStr(definition.inline_fields) || containsStr(definition.input_fields)) { return false; }
    if ((node.dynamic_properties().has_value() && node.dynamic_properties()->toObject().contains(handle))
        || (node.dynamic_inputs().has_value() && node.dynamic_inputs()->contains(handle))) {
        return false;
    }
    bool declared = false;
    if (definition.properties.has_value()) {
        for (const auto& prop : *definition.properties) {
            if (prop.name == handle) { declared = true; break; }
        }
    }
    if (!declared) { return false; }
    auto ui = readUiProperties(node);
    std::vector<QString> exposed;
    if (ui.exposed_inputs.has_value() && ui.exposed_inputs->value.has_value()) {
        exposed = *ui.exposed_inputs->value;
    }
    if (std::find(exposed.begin(), exposed.end(), handle) != exposed.end()) { return false; }
    exposed.push_back(handle);
    ui.exposed_inputs = schema::Nullable<std::vector<QString>>{std::move(exposed)};
    writeUiProperties(node, std::move(ui));
    return true;
}

QString slotTypeKey(const schema::PropertyTypeMetadata& candidate) {
    if (candidate.type == QLatin1String("list") && candidate.type_args.has_value() && candidate.type_args->size() == 1
        && candidate.type_args->front().get()) {
        return QStringLiteral("list[") + candidate.type_args->front().get()->type + QStringLiteral("]");
    }
    return candidate.type;
}

EditResult editGraph(schema::Graph& graph, const QJsonObject& command, // json-boundary: JSON command dispatch
                     const QHash<QString, schema::NodeMetadata>& metadata, int depth = 0) {
    if (depth > 64) { return failure(QStringLiteral("Command nesting limit exceeded")); }
    const auto op = command.value("op").toString();
    if (op == QLatin1String("batch")) {
        if (!command.value("commands").isArray()) { return failure(QStringLiteral("Batch requires commands")); }
        EditResult result = success();
        for (const auto& child : command.value("commands").toArray()) {
            if (!child.isObject()) { return failure(QStringLiteral("Invalid batch command")); }
            auto applied = editGraph(graph, child.toObject(), metadata, depth + 1);
            if (!applied) { return applied; }
            for (auto it = applied.idMap.begin(); it != applied.idMap.end(); ++it) { result.idMap.insert(it.key(), it.value()); }
        }
        return result;
    }
    if (op == QLatin1String("replaceGraph")) {
        const QJsonObject wrapped{{"graph", command.value("graph")}}; // json-boundary: validates raw replacement graph
        if (const auto error = validateRawWorkflowJson(wrapped); !error.isEmpty()) { return failure(error); }
        graph = schema::Graph::fromJson(command.value("graph").toObject());
        return success();
    }
    auto nodes = graph.nodes;
    auto edges = graph.edges;
    auto links = graph.links.value_or(schema::List<schema::GraphLink>{});
    bool keepLinks = graph.links.has_value();
    EditResult result = success();
    const auto id = command.value("id").toString();

    if (op == QLatin1String("addNode")) {
        auto rawNode = command.value("node").toObject();
        if (rawNode.value("id").toString().isEmpty()) { rawNode.insert(QStringLiteral("id"), newId()); }
        auto node = schema::GraphNode::fromJson(rawNode);
        if (indexOfNode(nodes, node.id) >= 0) { return failure(QStringLiteral("Node ID already exists")); }
        nodes = nodes.push_back(schema::Box<schema::GraphNode>{std::move(node)});
    } else if (op == QLatin1String("groupNodes") || op == QLatin1String("ungroupNodes") || op == QLatin1String("detachNodes")) {
        QHash<QString, int> indices;
        for (size_t i = 0; i < nodes.size(); ++i) { indices.insert(nodes[i].get().id, static_cast<int>(i)); }
        QSet<QString> selected;
        for (const auto& value : command.value("ids").toArray()) {
            if (!value.isString() || !indices.contains(value.toString())) { return failure(QStringLiteral("Unknown node ID")); }
            selected.insert(value.toString());
        }
        if (selected.isEmpty()) { return failure(QStringLiteral("Select at least one node")); }
        const auto absolute = absolutePositions(nodes);
        if (op == QLatin1String("groupNodes")) {
            if (command.contains("sizes") && !command.value("sizes").isObject()) { return failure(QStringLiteral("Group sizes must be an object")); }
            QHash<QString, QSizeF> measuredSizes;
            const auto sizes = command.value("sizes").toObject();
            const auto validDouble = [](const QJsonValue& dimension) { // json-boundary: command dimension validation
                return dimension.isDouble() && std::isfinite(dimension.toDouble()) && dimension.toDouble() > 0;
            };
            for (auto it = sizes.begin(); it != sizes.end(); ++it) {
                const auto size = it.value().toObject();
                if (!indices.contains(it.key()) || !validDouble(size.value("width")) || !validDouble(size.value("height"))) {
                    return failure(QStringLiteral("Group sizes require known nodes and finite positive dimensions"));
                }
                measuredSizes.insert(it.key(), QSizeF(size.value("width").toDouble(), size.value("height").toDouble()));
            }
            // Keep only selected roots. An already selected ancestor carries its
            // descendants, even when that ancestor is several levels above.
            QHash<QString, bool> beneathSelection;
            for (const auto& selectedId : selected) {
                QStringList path;
                auto current = parentIdOf(nodes[static_cast<size_t>(indices.value(selectedId))].get());
                while (!current.isEmpty() && !selected.contains(current) && !beneathSelection.contains(current)) {
                    path.append(current);
                    current = parentIdOf(nodes[static_cast<size_t>(indices.value(current))].get());
                }
                const bool beneath = selected.contains(current) || beneathSelection.value(current);
                for (const auto& ancestor : path) { beneathSelection.insert(ancestor, beneath); }
                beneathSelection.insert(selectedId, beneath);
            }
            QSet<QString> roots;
            constexpr auto infinity = std::numeric_limits<double>::infinity();
            double left = infinity, top = infinity, right = -infinity, bottom = -infinity;
            const auto validTypedDim = [](const std::optional<schema::Nullable<double>>& d) {
                return d.has_value() && d->value.has_value() && std::isfinite(*d->value) && *d->value > 0;
            };
            for (const auto& selectedId : selected) {
                if (beneathSelection.value(selectedId)) { continue; }
                const auto& node = nodes[static_cast<size_t>(indices.value(selectedId))].get();
                if (!editableGeometry(node)) { return failure(QStringLiteral("Unsupported node geometry")); }
                roots.insert(selectedId);
                const auto position = absolute.value(selectedId);
                const auto ui = readUiProperties(node);
                const bool comment = isComment(node);
                // The host supplies rendered card bounds, including dynamic
                // properties. Headless callers use authored dimensions or the
                // same fallback footprint as native layout.
                const auto measuredIt = measuredSizes.constFind(selectedId);
                const auto width = measuredIt != measuredSizes.cend() ? measuredIt->width()
                    : validTypedDim(ui.width) ? *ui.width->value : isGroup(node) ? 400.0 : comment ? 300.0 : 280.0;
                const auto height = measuredIt != measuredSizes.cend() ? measuredIt->height()
                    : validTypedDim(ui.height) ? *ui.height->value : isGroup(node) ? 300.0 : comment ? 160.0 : 100.0;
                left = std::min(left, position.x());
                top = std::min(top, position.y());
                right = std::max(right, position.x() + width + 40);
                bottom = std::max(bottom, position.y() + height + 50);
            }
            const auto groupId = id.isEmpty() ? newId() : id;
            if (indices.contains(groupId)) { return failure(QStringLiteral("Node ID already exists")); }
            const auto title = command.value("title").toString(QStringLiteral("Group"));
            auto group = makeNode(groupId, QString::fromLatin1(groupType));
            group.data = QJsonValue{QJsonObject{{"headline", title}}}; // json-boundary: dynamic node property map
            schema::GraphNodeUiProperties groupUi;
            groupUi.title = schema::Nullable<QString>{title};
            groupUi.width = schema::Nullable<double>{std::max(right - left + 40, 200.0)};
            groupUi.height = schema::Nullable<double>{std::max(bottom - top + 40, 200.0)};
            writeUiProperties(group, std::move(groupUi));
            const QPointF origin(left - 20, top - 50);
            setPosition(group, origin);
            schema::Rows<schema::GraphNode> updated;
            {
                auto t = updated.transient();
                t.push_back(schema::Box<schema::GraphNode>{std::move(group)});
                for (const auto& box : nodes) {
                    const auto& existing = box.get();
                    if (roots.contains(existing.id)) {
                        auto moved = existing;
                        moved.parent_id = schema::Nullable<QString>{groupId};
                        moved.extras.remove(QLatin1String("parent_id"));
                        setPosition(moved, absolute.value(existing.id) - origin);
                        t.push_back(schema::Box<schema::GraphNode>{std::move(moved)});
                    } else {
                        t.push_back(box);
                    }
                }
                updated = t.persistent();
            }
            nodes = std::move(updated);
            result.idMap.insert(QStringLiteral("group"), groupId);
        } else if (op == QLatin1String("detachNodes")) {
            auto t = nodes.transient();
            for (size_t i = 0; i < nodes.size(); ++i) {
                const auto& existing = nodes[i].get();
                if (selected.contains(existing.id) && !parentIdOf(existing).isEmpty()) {
                    if (!editableGeometry(existing)) { return failure(QStringLiteral("Unsupported node geometry")); }
                    auto moved = existing;
                    moved.parent_id.reset();
                    moved.extras.remove(QLatin1String("parent_id"));
                    setPosition(moved, absolute.value(existing.id));
                    t.set(i, schema::Box<schema::GraphNode>{std::move(moved)});
                }
            }
            nodes = t.persistent();
        } else {
            for (const auto& selectedId : selected) {
                if (!isGroup(nodes[static_cast<size_t>(indices.value(selectedId))].get())) {
                    return failure(QStringLiteral("Ungroup requires group nodes"));
                }
            }
            // Resolve promoted parents once per removed frame, including chains
            // of selected nested frames, to keep the operation linear.
            QHash<QString, QString> promotedParents;
            for (const auto& selectedId : selected) {
                QStringList path;
                auto current = selectedId;
                while (selected.contains(current) && !promotedParents.contains(current)) {
                    path.append(current);
                    current = parentIdOf(nodes[static_cast<size_t>(indices.value(current))].get());
                }
                const auto parent = promotedParents.contains(current) ? promotedParents.value(current) : current;
                for (const auto& frame : path) { promotedParents.insert(frame, parent); }
            }
            schema::Rows<schema::GraphNode> updated;
            {
                auto t = updated.transient();
                for (const auto& box : nodes) {
                    const auto& existing = box.get();
                    if (selected.contains(existing.id)) { continue; }
                    const auto oldParent = parentIdOf(existing);
                    if (selected.contains(oldParent)) {
                        if (!editableGeometry(existing)) { return failure(QStringLiteral("Unsupported node geometry")); }
                        auto promoted = existing;
                        const auto parent = promotedParents.value(oldParent);
                        promoted.extras.remove(QLatin1String("parent_id"));
                        if (parent.isEmpty()) { promoted.parent_id.reset(); }
                        else { promoted.parent_id = schema::Nullable<QString>{parent}; }
                        setPosition(promoted, absolute.value(existing.id) - absolute.value(parent));
                        t.push_back(schema::Box<schema::GraphNode>{std::move(promoted)});
                    } else {
                        t.push_back(box);
                    }
                }
                updated = t.persistent();
            }
            nodes = std::move(updated);
            // A frame may carry imported links. Remove only connections whose
            // endpoint was the removed frame, preserving all child wires.
            {
                schema::Rows<schema::GraphEdge> keptEdges;
                auto t = keptEdges.transient();
                for (const auto& box : edges) {
                    if (!selected.contains(box.get().source) && !selected.contains(box.get().target)) { t.push_back(box); }
                }
                edges = t.persistent();
            }
            {
                schema::List<schema::GraphLink> keptLinks;
                auto t = keptLinks.transient();
                for (const auto& link : links) {
                    if (!selected.contains(link.source) && !selected.contains(link.target)) { t.push_back(link); }
                }
                links = t.persistent();
            }
        }
    } else if (op == QLatin1String("renameNode") || op == QLatin1String("setComment")
               || op == QLatin1String("setCommentColor") || op == QLatin1String("setGroupColor")) {
        const auto index = indexOfNode(nodes, id);
        if (index < 0) { return failure(QStringLiteral("Unknown node ID")); }
        auto node = nodes[static_cast<size_t>(index)].get();
        const bool usesUi = op == QLatin1String("renameNode") && !isGroup(node);
        if (usesUi) {
            if (hasMalformedUiProperties(node)) { return failure(QStringLiteral("Unsupported node container")); }
            if (!command.value("title").isString()) { return failure(QStringLiteral("Title must be a string")); }
            auto ui = readUiProperties(node);
            ui.title = schema::Nullable<QString>{command.value("title").toString()};
            ui.extras.remove(QLatin1String("title"));
            writeUiProperties(node, std::move(ui));
        } else {
            if (node.data.has_value() && !node.data->isObject() && !node.data->isNull()) {
                return failure(QStringLiteral("Unsupported node container"));
            }
            auto data = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: dynamic node property map
            if (op == QLatin1String("renameNode")) {
                if (!command.value("title").isString()) { return failure(QStringLiteral("Title must be a string")); }
                data.insert(QStringLiteral("headline"), command.value("title"));
            } else if (op == QLatin1String("setCommentColor") || op == QLatin1String("setGroupColor")) {
                if (op == QLatin1String("setGroupColor") ? !isGroup(node) : !isComment(node)) {
                    return failure(QStringLiteral("Select an authored node"));
                }
                const auto value = command.value("value");
                if (!value.isNull() && (!value.isString() || !QRegularExpression(QStringLiteral("^#[0-9a-fA-F]{6}$")).match(value.toString()).hasMatch())) {
                    return failure(QStringLiteral("Invalid comment color"));
                }
                data.insert(op == QLatin1String("setGroupColor") ? QStringLiteral("group_color") : QStringLiteral("comment_color"), value);
            } else {
                if (!isComment(node)) { return failure(QStringLiteral("Select a comment node")); }
                const auto value = command.value("value");
                if (!value.isString() && !(value.isObject() && value.toObject().value("root").isObject())) {
                    return failure(QStringLiteral("Comment must be markdown or Lexical JSON"));
                }
                data.insert(QStringLiteral("comment"), value);
            }
            node.data = QJsonValue{data}; // json-boundary: dynamic node property map
        }
        nodes = nodes.set(static_cast<size_t>(index), schema::Box<schema::GraphNode>{std::move(node)});
    } else if (op == QLatin1String("addLink") || op == QLatin1String("linkNodes")) {
        auto rawLink = command.value("link").toObject();
        if (op == QLatin1String("linkNodes")) {
            const auto ids = command.value("ids").toArray();
            if (ids.size() != 2 || !ids[0].isString() || !ids[1].isString() || ids[0] == ids[1]) {
                return failure(QStringLiteral("Link requires exactly two different selected nodes"));
            }
            const auto first = indexOfNode(nodes, ids[0].toString()), second = indexOfNode(nodes, ids[1].toString());
            if (first < 0 || second < 0) { return failure(QStringLiteral("Unknown node ID")); }
            auto source = nodes[static_cast<size_t>(first)].get();
            auto target = nodes[static_cast<size_t>(second)].get();
            const auto a = positionOf(source), b = positionOf(target);
            const QCollator collator(QLocale(QLocale::English, QLocale::UnitedStates));
            if (a.x() > b.x() || (a.x() == b.x() && (a.y() > b.y() || (a.y() == b.y() && collator.compare(source.id, target.id) > 0)))) {
                std::swap(source, target);
            }
            rawLink.insert(QStringLiteral("source"), source.id);
            rawLink.insert(QStringLiteral("target"), target.id);
            if (command.contains("id")) { rawLink.insert(QStringLiteral("id"), command.value("id")); }
            for (const auto& field : {QStringLiteral("label"), QStringLiteral("kind")}) {
                if (command.contains(field)) { rawLink.insert(field, command.value(field)); }
            }
        }
        if (rawLink.contains("id") && !rawLink.value("id").isString()) { return failure(QStringLiteral("Link ID must be a string")); }
        const auto source = rawLink.value("source").toString(), target = rawLink.value("target").toString();
        if (source.isEmpty() || target.isEmpty() || source == target || indexOfNode(nodes, source) < 0 || indexOfNode(nodes, target) < 0) {
            return failure(QStringLiteral("Link requires two existing different nodes"));
        }
        for (const auto& field : {QStringLiteral("label"), QStringLiteral("kind")}) {
            const auto value = rawLink.value(field);
            if (!value.isUndefined() && !value.isNull() && !value.isString()) {
                return failure(QStringLiteral("Link label and kind must be strings or null"));
            }
            if (value.isUndefined()) { rawLink.insert(field, QJsonValue::Null); } // json-boundary: JSON command null normalization
        }
        auto link = schema::GraphLink::fromJson(rawLink);
        const auto normalizedKind = [](const schema::GraphLink& l) -> std::optional<QString> {
            return (l.kind.has_value() && l.kind->value.has_value()) ? l.kind->value : std::nullopt;
        };
        for (const auto& existing : links) {
            if (existing.source == link.source && existing.target == link.target
                && normalizedKind(existing) == normalizedKind(link)) {
                result.idMap.insert(QStringLiteral("link"), existing.id);
                return result;
            }
        }
        if (link.id.isEmpty()) { link = link.withId(newId()); }
        if (indexOfLink(links, link.id) >= 0) { return failure(QStringLiteral("Link ID already exists")); }
        result.idMap.insert(QStringLiteral("link"), link.id);
        links = links.push_back(std::move(link));
        keepLinks = true;
    } else if (op == QLatin1String("removeLink")) {
        auto index = indexOfLink(links, id);
        if (index < 0 && id.size() == 12
            && std::all_of(id.cbegin(), id.cend(), [](QChar c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); })) {
            for (size_t i = 0; i < links.size(); ++i) {
                if (!links[i].id.startsWith(id)) { continue; }
                if (index >= 0) { return failure(QStringLiteral("Ambiguous link ID prefix")); }
                index = static_cast<int>(i);
            }
        }
        if (id.isEmpty() || index < 0) { return failure(QStringLiteral("Unknown link ID")); }
        links = links.erase(static_cast<size_t>(index));
    } else if (op == QLatin1String("insertReroute")) {
        const auto edgeIndex = indexOfEdge(edges, id);
        if (id.isEmpty() || edgeIndex < 0) { return failure(QStringLiteral("Unknown data edge ID")); }
        const auto position = command.value("position").toObject();
        if (!position.value("x").isDouble() || !position.value("y").isDouble()
            || !std::isfinite(position.value("x").toDouble()) || !std::isfinite(position.value("y").toDouble())) {
            return failure(QStringLiteral("Reroute requires a finite canvas position"));
        }
        const auto& original = edges[static_cast<size_t>(edgeIndex)].get();
        if (isControlEdge(original)
            || original.extras.value(QLatin1String("type")) == QLatin1String("control")
            || original.extras.value(QLatin1String("data")).toObject().value(QLatin1String("edge_type")) == QLatin1String("control")) {
            return failure(QStringLiteral("Reroutes cannot split control edges"));
        }
        const auto rerouteType = QStringLiteral("nodetool.control.Reroute");
        const auto defIt = metadata.constFind(rerouteType);
        auto reroute = makeNode(newId(), rerouteType);
        const auto input = portType(reroute, QStringLiteral("input_value"), false, metadata);
        const auto output = portType(reroute, QStringLiteral("output"), true, metadata);
        if (!input.has_value() || !output.has_value() || !validType(*input) || !validType(*output)
            || input->type != QLatin1String("any") || output->type != QLatin1String("any")) {
            return failure(QStringLiteral("Load canonical Reroute metadata before inserting it"));
        }
        schema::Rows<schema::GraphEdge> remaining;
        {
            auto t = remaining.transient();
            for (size_t i = 0; i < edges.size(); ++i) {
                if (static_cast<int>(i) != edgeIndex) { t.push_back(edges[i]); }
            }
            remaining = t.persistent();
        }
        // Validate the saved endpoint contract before introducing an `any`
        // passthrough, which must not make an invalid saved edge appear valid.
        if (const auto error = validateNewEdge(nodes, remaining, original, metadata); !error.isEmpty()) { return failure(error); }
        QJsonObject defaults; // json-boundary: dynamic node property defaults map
        if (defIt != metadata.cend() && defIt->properties.has_value()) {
            for (const auto& property : *defIt->properties) {
                if (property.default_.has_value()) { defaults.insert(property.name, *property.default_); }
            }
        }
        reroute.data = QJsonValue{defaults}; // json-boundary: dynamic node property map
        setPosition(reroute, QPointF(position.value("x").toDouble(), position.value("y").toDouble()));
        const auto rerouteId = reroute.id;
        auto upstream = makeEdge(newId(), original.source, original.sourceHandle,
                                 rerouteId, QStringLiteral("input_value"), QStringLiteral("data"));
        auto downstream = original;
        downstream = downstream.withSource(rerouteId).withSourceHandle(QStringLiteral("output"));
        nodes = nodes.push_back(schema::Box<schema::GraphNode>{std::move(reroute)});
        if (const auto error = validateNewEdge(nodes, remaining, upstream, metadata); !error.isEmpty()) { return failure(error); }
        remaining = remaining.push_back(schema::Box<schema::GraphEdge>{upstream});
        if (const auto error = validateNewEdge(nodes, remaining, downstream, metadata); !error.isEmpty()) { return failure(error); }
        const auto upstreamId = edgeIdOf(upstream);
        schema::Rows<schema::GraphEdge> updated;
        {
            auto t = updated.transient();
            for (size_t i = 0; i < edges.size(); ++i) {
                if (static_cast<int>(i) == edgeIndex) {
                    t.push_back(schema::Box<schema::GraphEdge>{std::move(upstream)});
                    t.push_back(schema::Box<schema::GraphEdge>{std::move(downstream)});
                } else {
                    t.push_back(edges[i]);
                }
            }
            updated = t.persistent();
        }
        edges = std::move(updated);
        result.idMap.insert(QStringLiteral("reroute"), rerouteId);
        result.idMap.insert(QStringLiteral("upstreamEdge"), upstreamId);
    } else if (op == QLatin1String("reconnectEdge")) {
        const auto index = indexOfEdge(edges, id);
        if (id.isEmpty() || index < 0) { return failure(QStringLiteral("Unknown edge ID")); }
        if (!command.value("connection").isObject()) { return failure(QStringLiteral("Reconnect requires a connection")); }
        const auto connection = command.value("connection").toObject();
        const auto sourceVal = connection.value("source");
        const auto targetVal = connection.value("target");
        const auto sourceHandleVal = connection.value("sourceHandle");
        const auto targetHandleVal = connection.value("targetHandle");
        if (!sourceVal.isString() || sourceVal.toString().isEmpty()
            || !targetVal.isString() || targetVal.toString().isEmpty()
            || !sourceHandleVal.isString() || sourceHandleVal.toString().isEmpty()
            || !targetHandleVal.isString() || targetHandleVal.toString().isEmpty()) {
            return failure(QStringLiteral("Reconnect requires existing endpoints and named ports"));
        }
        auto edge = edges[static_cast<size_t>(index)].get();
        const bool unchanged = edge.source == sourceVal.toString() && edge.target == targetVal.toString()
            && edge.sourceHandle == sourceHandleVal.toString() && edge.targetHandle == targetHandleVal.toString();
        // Returning to the original endpoint remains a successful no-op even
        // when metadata is unavailable for an imported node type.
        if (unchanged) { return success(); }
        edge = edge.withSource(sourceVal.toString())
                   .withTarget(targetVal.toString())
                   .withSourceHandle(sourceHandleVal.toString())
                   .withTargetHandle(targetHandleVal.toString());
        const auto targetIndex = indexOfNode(nodes, edge.target);
        const bool collect = targetIndex >= 0 && collectsEdges(nodes, edge, metadata) && !isControlEdge(edge);
        QSet<size_t> replaced;
        schema::Rows<schema::GraphEdge> remaining;
        {
            auto t = remaining.transient();
            for (size_t i = 0; i < edges.size(); ++i) {
                if (static_cast<int>(i) == index) { continue; }
                const auto& existing = edges[i].get();
                if (!collect && existing.target == edge.target && existing.targetHandle == edge.targetHandle) {
                    replaced.insert(i);
                    continue;
                }
                if (existing.source == edge.source && existing.target == edge.target
                    && existing.sourceHandle == edge.sourceHandle && existing.targetHandle == edge.targetHandle) {
                    return failure(QStringLiteral("Connection already exists"));
                }
                t.push_back(edges[i]);
            }
            remaining = t.persistent();
        }
        if (const auto error = validateNewEdge(nodes, remaining, edge, metadata); !error.isEmpty()) { return failure(error); }
        schema::Rows<schema::GraphEdge> updated;
        {
            auto t = updated.transient();
            for (size_t i = 0; i < edges.size(); ++i) {
                if (static_cast<int>(i) == index) { t.push_back(schema::Box<schema::GraphEdge>{std::move(edge)}); }
                else if (!replaced.contains(i)) { t.push_back(edges[i]); }
            }
            updated = t.persistent();
        }
        edges = std::move(updated);
    } else if (op == QLatin1String("addEdge")) {
        auto rawEdge = command.value("edge").toObject();
        if (rawEdge.value("id").toString().isEmpty()) { rawEdge.insert(QStringLiteral("id"), newId()); }
        auto edge = schema::GraphEdge::fromJson(rawEdge);
        if (indexOfEdge(edges, edgeIdOf(edge)) >= 0) { return failure(QStringLiteral("Edge ID already exists")); }
        for (const auto& box : edges) {
            const auto& existing = box.get();
            if (existing.source == edge.source && existing.target == edge.target
                && existing.sourceHandle == edge.sourceHandle && existing.targetHandle == edge.targetHandle) {
                return failure(QStringLiteral("Connection already exists"));
            }
        }
        if (edge.source == edge.target) { return failure(QStringLiteral("Self connections are unsupported")); }
        // The newest wire into a single-value input replaces the one already there.
        if (!collectsEdges(nodes, edge, metadata)) {
            schema::Rows<schema::GraphEdge> kept;
            auto t = kept.transient();
            for (const auto& box : edges) {
                const auto& existing = box.get();
                if (existing.target == edge.target && existing.targetHandle == edge.targetHandle) { continue; }
                t.push_back(box);
            }
            edges = t.persistent();
        }
        if (const auto error = validateNewEdge(nodes, edges, edge, metadata); !error.isEmpty()) { return failure(error); }
        const auto targetId = edge.target;
        const auto targetHandle = edge.targetHandle;
        edges = edges.push_back(schema::Box<schema::GraphEdge>{std::move(edge)});
        const auto targetIdx = indexOfNode(nodes, targetId);
        if (targetIdx >= 0) {
            auto target = nodes[static_cast<size_t>(targetIdx)].get();
            if (exposeConnectedInput(target, targetHandle, metadata)) {
                nodes = nodes.set(static_cast<size_t>(targetIdx), schema::Box<schema::GraphNode>{std::move(target)});
            }
        }
    } else if (op == QLatin1String("removeEdge")) {
        const auto index = indexOfEdge(edges, id);
        if (id.isEmpty() || index < 0) { return failure(QStringLiteral("Unknown edge ID")); }
        edges = edges.erase(static_cast<size_t>(index));
    } else if (op == QLatin1String("removeNodes") || op == QLatin1String("setDisabled")) {
        QHash<QString, schema::Box<schema::GraphNode>> byId;
        for (const auto& box : nodes) { byId.insert(box.get().id, box); }
        QSet<QString> selected;
        for (const auto& value : command.value("ids").toArray()) {
            if (!value.isString() || !byId.contains(value.toString())) { return failure(QStringLiteral("Unknown node ID")); }
            selected.insert(value.toString());
        }
        if (selected.isEmpty()) { return failure(QStringLiteral("Select at least one node")); }
        QHash<QString, QStringList> children;
        for (const auto& box : nodes) { children[parentIdOf(box.get())].append(box.get().id); }
        if (op == QLatin1String("removeNodes")) {
            // Deleting a group deletes descendants, without flattening relative positions.
            auto pending = selected.values();
            while (!pending.isEmpty()) {
                const auto parent = pending.takeLast();
                for (const auto& child : children.value(parent)) {
                    if (!selected.contains(child)) { selected.insert(child); pending.append(child); }
                }
            }
            {
                schema::Rows<schema::GraphNode> kept;
                auto t = kept.transient();
                for (const auto& box : nodes) { if (!selected.contains(box.get().id)) { t.push_back(box); } }
                nodes = t.persistent();
            }
            {
                schema::Rows<schema::GraphEdge> kept;
                auto t = kept.transient();
                for (const auto& box : edges) {
                    if (!selected.contains(box.get().source) && !selected.contains(box.get().target)) { t.push_back(box); }
                }
                edges = t.persistent();
            }
            {
                schema::List<schema::GraphLink> kept;
                auto t = kept.transient();
                for (const auto& link : links) {
                    if (!selected.contains(link.source) && !selected.contains(link.target)) { t.push_back(link); }
                }
                links = t.persistent();
            }
        } else {
            if (!command.value("disabled").isBool()) { return failure(QStringLiteral("Disabled must be boolean")); }
            const bool disabled = command.value("disabled").toBool();
            // A frame is an authoring aid, not an execution bypass. Apply the
            // explicit state to its runnable descendants in one undo step.
            QStringList pending;
            for (const auto& selectedId : selected) {
                if (isGroup(byId.value(selectedId).get())) { pending.append(selectedId); }
            }
            QSet<QString> expanded;
            while (!pending.isEmpty()) {
                const auto parent = pending.takeLast();
                if (expanded.contains(parent)) { continue; }
                expanded.insert(parent);
                for (const auto& child : children.value(parent)) {
                    selected.insert(child);
                    if (isGroup(byId.value(child).get())) { pending.append(child); }
                }
            }
            auto t = nodes.transient();
            for (size_t i = 0; i < nodes.size(); ++i) {
                const auto& existing = nodes[i].get();
                if (selected.contains(existing.id) && !isGroup(existing) && !isComment(existing)) {
                    if (hasMalformedUiProperties(existing)) { return failure(QStringLiteral("Unsupported UI properties")); }
                    auto updated = existing;
                    auto ui = readUiProperties(updated);
                    ui.bypassed = schema::Nullable<bool>{disabled};
                    ui.extras.remove(QLatin1String("bypassed"));
                    writeUiProperties(updated, std::move(ui));
                    t.set(i, schema::Box<schema::GraphNode>{std::move(updated)});
                }
            }
            nodes = t.persistent();
        }
    } else if (op == QLatin1String("moveNodes")) {
        if (!command.value("positions").isObject()) { return failure(QStringLiteral("Positions must be an object")); }
        const auto rawPositions = command.value("positions").toObject();
        const auto space = command.value("space").toString(QStringLiteral("relative"));
        if (space != QLatin1String("relative") && space != QLatin1String("absolute")) {
            return failure(QStringLiteral("Unknown position space"));
        }
        QHash<QString, int> indices;
        for (size_t i = 0; i < nodes.size(); ++i) { indices.insert(nodes[i].get().id, static_cast<int>(i)); }
        QHash<QString, QPointF> targets;
        for (auto it = rawPositions.begin(); it != rawPositions.end(); ++it) {
            const auto position = it.value().toObject();
            if (!indices.contains(it.key()) || !position.value("x").isDouble() || !position.value("y").isDouble()
                || !std::isfinite(position.value("x").toDouble()) || !std::isfinite(position.value("y").toDouble())) {
                return failure(QStringLiteral("Invalid node position"));
            }
            targets.insert(it.key(), QPointF(position.value("x").toDouble(), position.value("y").toDouble()));
        }
        const auto absolute = space == QLatin1String("absolute") ? absolutePositions(nodes, targets) : QHash<QString, QPointF>{};
        auto t = nodes.transient();
        for (auto it = targets.cbegin(); it != targets.cend(); ++it) {
            const auto index = indices.value(it.key(), -1);
            const auto& existing = nodes[static_cast<size_t>(index)].get();
            if (hasMalformedUiProperties(existing)) { return failure(QStringLiteral("Unsupported UI properties")); }
            if (!editableGeometry(existing)) { return failure(QStringLiteral("Unsupported node geometry")); }
            auto target = it.value();
            if (space == QLatin1String("absolute")) { target -= absolute.value(parentIdOf(existing)); }
            auto moved = existing;
            setPosition(moved, target);
            t.set(static_cast<size_t>(index), schema::Box<schema::GraphNode>{std::move(moved)});
        }
        nodes = t.persistent();
    } else if (op == QLatin1String("addDynamicInput") || op == QLatin1String("renameDynamicInput") || op == QLatin1String("removeDynamicInput")
               || op == QLatin1String("addDynamicOutput") || op == QLatin1String("renameDynamicOutput") || op == QLatin1String("removeDynamicOutput")) {
        const auto index = indexOfNode(nodes, id);
        if (index < 0) { return failure(QStringLiteral("Unknown node ID")); }
        auto n = nodes[static_cast<size_t>(index)].get();
        const bool output = op.endsWith(QLatin1String("Output"));
        const bool adding = op.startsWith(QLatin1String("add"));
        const bool renaming = op.startsWith(QLatin1String("rename"));
        const auto defIt = metadata.constFind(n.type);
        const bool supported = defIt != metadata.cend()
            && (output ? defIt->supports_dynamic_outputsOr(false) : defIt->supports_dynamic_inputsOr(false));
        if (!supported) {
            return failure(QStringLiteral("Node metadata does not support editing these dynamic ports"));
        }
        const auto field = output ? QStringLiteral("dynamic_outputs") : QStringLiteral("dynamic_inputs");
        if (n.extras.contains(field)) {
            return failure(n.extras.value(field).isObject()
                               ? QStringLiteral("Unsupported dynamic port declaration")
                               : QStringLiteral("Unsupported dynamic port container"));
        }
        if (n.dynamic_properties().has_value() && !n.dynamic_properties()->isObject()) {
            return failure(QStringLiteral("Unsupported dynamic port container"));
        }
        auto dynInputs = n.dynamic_inputs().value_or(schema::Map<schema::GraphNodeDynamicInputsValue>{});
        auto dynOutputs = n.dynamic_outputs().value_or(schema::Map<schema::PropertyTypeMetadata>{});
        auto values = n.dynamic_properties().has_value() ? n.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: dynamic property values map
        if (output) {
            for (const auto& [k, type] : dynOutputs) {
                Q_UNUSED(k);
                if (!validType(type)) { return failure(QStringLiteral("Unsupported dynamic port declaration")); }
            }
        } else {
            for (const auto& [k, slot] : dynInputs) {
                Q_UNUSED(k);
                if (!validType(normalizedDynamicPortTypeTyped(slot))) {
                    return failure(QStringLiteral("Unsupported dynamic port declaration"));
                }
            }
        }
        const auto name = command.value("name").toString();
        const auto newName = renaming ? command.value("newName").toString() : name;
        const auto validName = [](const QString& candidate) {
            if (candidate.isEmpty() || candidate.front().isDigit() || candidate != candidate.trimmed() || candidate.startsWith(QLatin1String("__"))
                || candidate == QLatin1String("prototype") || candidate == QLatin1String("constructor")) { return false; }
            for (const auto character : candidate) { if (character.category() == QChar::Other_Control) { return false; } }
            return true;
        };
        if (!validName(name) || !validName(newName)) { return failure(QStringLiteral("Invalid or reserved port name")); }
        const auto exists = [&](const QString& candidate) {
            return output ? dynOutputs.contains(candidate) : (dynInputs.contains(candidate) || values.contains(candidate));
        };
        const auto staticTaken = [&](const QString& candidate) {
            if (output) {
                if (defIt->outputs.has_value()) {
                    for (const auto& port : *defIt->outputs) { if (port.name == candidate) { return true; } }
                }
            } else {
                if (defIt->properties.has_value()) {
                    for (const auto& port : *defIt->properties) { if (port.name == candidate) { return true; } }
                }
            }
            return false;
        };
        if (!adding && (!exists(name) || staticTaken(name))) { return failure(QStringLiteral("Unknown dynamic port")); }
        if ((adding || (renaming && name != newName)) && (exists(newName) || staticTaken(newName))) {
            return failure(QStringLiteral("Port name already exists"));
        }
        if (adding) {
            const auto rawType = command.value("type");
            if ((output || command.contains("type")) && (!validRawTypeJson(rawType) || rawType.toObject().value("type").toString().isEmpty())) {
                return failure(QStringLiteral("Invalid dynamic port type metadata"));
            }
            const auto typedType = command.contains("type")
                ? schema::PropertyTypeMetadata::fromJson(rawType.toObject())
                : schema::PropertyTypeMetadata{};
            if (!output && command.contains("type")) {
                const bool hasAllowed = defIt->allowed_dynamic_slot_types.has_value() && !defIt->allowed_dynamic_slot_types->empty();
                bool permitted = !hasAllowed;
                if (hasAllowed) {
                    const auto wantKey = slotTypeKey(typedType);
                    for (const auto& candidate : *defIt->allowed_dynamic_slot_types) {
                        if (slotTypeKey(candidate) == wantKey) { permitted = true; break; }
                    }
                }
                if (!permitted) { return failure(QStringLiteral("Dynamic input type is not allowed by node metadata")); }
            }
            if (output) {
                dynOutputs.insert_or_assign(name, typedType);
            } else {
                QJsonValue value = QString(); // json-boundary: dynamic property seed value
                if (command.contains("type")) {
                    schema::DynamicSlotMetadata slot;
                    slot.omittedFields_.set();
                    slot = slot.withType(typedType);
                    dynInputs.insert_or_assign(name, schema::GraphNodeDynamicInputsValue{std::move(slot)});
                    const auto& kind = typedType.type;
                    if (kind == QLatin1String("int") || kind == QLatin1String("float") || kind == QLatin1String("number")) { value = 0; }
                    else if (kind == QLatin1String("bool")) { value = false; }
                    else if (kind == QLatin1String("list")) { value = QJsonArray{}; } // json-boundary: dynamic property seed value
                    else if (kind == QLatin1String("dict")) { value = QJsonObject{}; } // json-boundary: dynamic property seed value
                    else if (kind != QLatin1String("str") && kind != QLatin1String("text") && kind != QLatin1String("any")) { value = QJsonValue::Null; } // json-boundary: dynamic property seed value
                }
                if (command.contains("value")) {
                    value = command.value("value");
                    const auto error = validatePropertyValue(
                        QJsonObject{{"type", command.contains("type") ? rawType : QJsonValue(QJsonObject{{"type", "any"}})}}, value); // json-boundary: PropertyFields validator bridge
                    if (!error.isEmpty()) { return failure(error); }
                }
                values.insert(name, value);
            }
        } else if (renaming) {
            if (name == newName) { return success(); }
            if (output) {
                if (auto it = dynOutputs.find(name); it != dynOutputs.end()) {
                    auto moved = std::move(it->second);
                    dynOutputs.erase(it);
                    dynOutputs.insert_or_assign(newName, std::move(moved));
                }
            } else {
                if (auto it = dynInputs.find(name); it != dynInputs.end()) {
                    auto moved = std::move(it->second);
                    dynInputs.erase(it);
                    dynInputs.insert_or_assign(newName, std::move(moved));
                }
                if (values.contains(name)) { values.insert(newName, values.take(name)); }
            }
        } else {
            if (output) { dynOutputs.erase(name); }
            else {
                dynInputs.erase(name);
                values.remove(name);
            }
        }
        if (output && n.extras.contains(QLatin1String("dynamic_output_correlation"))) {
            return failure(QStringLiteral("Unsupported dynamic output correlation"));
        }
        n.editCold([&](auto& cold) {
            if (output) {
                cold.dynamic_outputs = std::move(dynOutputs);
                if (cold.dynamic_output_correlation.has_value() && !adding) {
                    if (auto it = cold.dynamic_output_correlation->find(name); it != cold.dynamic_output_correlation->end()) {
                        auto entry = std::move(it->second);
                        cold.dynamic_output_correlation->erase(it);
                        if (renaming) { cold.dynamic_output_correlation->insert_or_assign(newName, std::move(entry)); }
                    }
                }
            } else {
                cold.dynamic_inputs = std::move(dynInputs);
                cold.dynamic_properties = QJsonValue{values}; // json-boundary: dynamic property values map
            }
        });
        nodes = nodes.set(static_cast<size_t>(index), schema::Box<schema::GraphNode>{std::move(n)});
        if (!adding) {
            schema::Rows<schema::GraphEdge> updated;
            auto t = updated.transient();
            for (const auto& box : edges) {
                const auto& edge = box.get();
                const bool match = output
                    ? (edge.source == id && edge.sourceHandle == name)
                    : (edge.target == id && edge.targetHandle == name);
                if (match) {
                    if (!renaming) { continue; }
                    auto renamedEdge = output ? edge.withSourceHandle(newName) : edge.withTargetHandle(newName);
                    t.push_back(schema::Box<schema::GraphEdge>{std::move(renamedEdge)});
                } else {
                    t.push_back(box);
                }
            }
            edges = t.persistent();
        }
    } else if (op == QLatin1String("setDynamicInputType")) {
        // The web type chip (DynamicSlotTypePicker.tsx, useDynamicProperty.ts
        // handleUpdatePropertyType) keeps a value that still fits the new type
        // and reseeds one that does not.
        const auto index = indexOfNode(nodes, id);
        if (index < 0) { return failure(QStringLiteral("Unknown node ID")); }
        auto n = nodes[static_cast<size_t>(index)].get();
        const auto defIt = metadata.constFind(n.type);
        if (defIt == metadata.cend() || !defIt->supports_dynamic_inputsOr(false)) {
            return failure(QStringLiteral("Node metadata does not support editing these dynamic ports"));
        }
        const auto data = n.data.has_value() ? n.data->toObject() : QJsonObject{}; // json-boundary: dynamic node property map
        if (n.type.startsWith(QLatin1String("fal.")) || n.type.startsWith(QLatin1String("kie."))
            || n.type.startsWith(QLatin1String("replicate.")) || n.type.startsWith(QLatin1String("comfy."))
            || n.type == QLatin1String("nodetool.workflows.workflow_node.Workflow")
            || n.type == QLatin1String("nodetool.workflows.subgraph.Subgraph")
            || data.contains(QLatin1String("endpoint_id")) || data.contains(QLatin1String("model_id"))) {
            return failure(QStringLiteral("This node's schema sets its input types"));
        }
        if (n.extras.contains(QLatin1String("dynamic_inputs"))
            || (n.dynamic_properties().has_value() && !n.dynamic_properties()->isObject())) {
            return failure(QStringLiteral("Unsupported dynamic port container"));
        }
        const auto name = command.value("name").toString();
        auto dynInputs = n.dynamic_inputs().value_or(schema::Map<schema::GraphNodeDynamicInputsValue>{});
        auto values = n.dynamic_properties().has_value() ? n.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: dynamic property values map
        if (name.isEmpty() || (!dynInputs.contains(name) && !values.contains(name))) {
            return failure(QStringLiteral("Unknown dynamic port"));
        }
        if (defIt->properties.has_value()) {
            for (const auto& port : *defIt->properties) {
                if (port.name == name) { return failure(QStringLiteral("Unknown dynamic port")); }
            }
        }
        for (const auto& box : edges) {
            if (box.get().target == id && box.get().targetHandle == name) {
                return failure(QStringLiteral("Disconnect the input before changing its type"));
            }
        }
        const auto rawType = command.value("type");
        if (!validRawTypeJson(rawType) || rawType.toObject().value("type").toString().isEmpty()) {
            return failure(QStringLiteral("Invalid dynamic port type metadata"));
        }
        const auto typedType = schema::PropertyTypeMetadata::fromJson(rawType.toObject());
        const bool hasAllowed = defIt->allowed_dynamic_slot_types.has_value() && !defIt->allowed_dynamic_slot_types->empty();
        bool permitted = !hasAllowed;
        if (hasAllowed) {
            const auto wantKey = slotTypeKey(typedType);
            for (const auto& candidate : *defIt->allowed_dynamic_slot_types) {
                if (slotTypeKey(candidate) == wantKey) { permitted = true; break; }
            }
        }
        if (!permitted) { return failure(QStringLiteral("Dynamic input type is not allowed by node metadata")); }
        schema::DynamicSlotMetadata slot;
        if (auto it = dynInputs.find(name); it != dynInputs.end()) {
            if (const auto* existing = std::get_if<schema::DynamicSlotMetadata>(&it->second)) {
                slot = *existing;
            } else {
                slot.omittedFields_.set();
            }
        } else {
            slot.omittedFields_.set();
        }
        slot = slot.withType(typedType);
        dynInputs.insert_or_assign(name, schema::GraphNodeDynamicInputsValue{std::move(slot)});
        const auto previous = values.value(name);
        const bool keep = values.contains(name)
            && validatePropertyValue(QJsonObject{{"type", rawType}}, previous).isEmpty(); // json-boundary: PropertyFields validator bridge
        if (!keep) {
            const auto& kind = typedType.type;
            QJsonValue seeded = QJsonValue::Null; // json-boundary: dynamic property seed value
            if (kind == QLatin1String("str") || kind == QLatin1String("text") || kind == QLatin1String("any")) { seeded = QString(); }
            else if (kind == QLatin1String("int") || kind == QLatin1String("float") || kind == QLatin1String("number")) { seeded = 0; }
            else if (kind == QLatin1String("bool")) { seeded = false; }
            else if (kind == QLatin1String("list")) { seeded = QJsonArray{}; } // json-boundary: dynamic property seed value
            else if (kind == QLatin1String("dict")) { seeded = QJsonObject{}; } // json-boundary: dynamic property seed value
            values.insert(name, seeded);
        }
        n.editCold([&](auto& cold) {
            cold.dynamic_inputs = std::move(dynInputs);
            cold.dynamic_properties = QJsonValue{values}; // json-boundary: dynamic property values map
        });
        nodes = nodes.set(static_cast<size_t>(index), schema::Box<schema::GraphNode>{std::move(n)});
    } else if (op == QLatin1String("setChildGraph") || op == QLatin1String("setChildSnapshot")) {
        const auto index = indexOfNode(nodes, id);
        if (index < 0) { return failure(QStringLiteral("Child owner no longer exists")); }
        const auto previous = withChildPorts(nodes[static_cast<size_t>(index)].get(), {});
        auto n = nodes[static_cast<size_t>(index)].get();
        const auto key = childGraphKey(n);
        if (key.isEmpty() || !command["graph"].isObject()) { return failure(QStringLiteral("Unsupported child graph")); }
        if (op == QLatin1String("setChildSnapshot") && !command["snapshot"].isObject()) {
            return failure(QStringLiteral("Child snapshot must be an object"));
        }
        auto data = n.data.has_value() ? n.data->toObject() : QJsonObject{}; // json-boundary: dynamic node property map
        if (op == QLatin1String("setChildSnapshot")) { data[key] = command["snapshot"]; }
        else if (key == QLatin1String("graph")) { data[key] = command["graph"]; }
        else { auto snapshot = data[key].toObject(); snapshot["graph"] = command["graph"]; data[key] = snapshot; }
        n.data = QJsonValue{data}; // json-boundary: dynamic node property map
        n = withChildPorts(n, metadata);
        removeStaleChildEdges(previous, n, edges);
        nodes = nodes.set(static_cast<size_t>(index), schema::Box<schema::GraphNode>{std::move(n)});
    } else if (op == QLatin1String("patchChatData")) {
        const auto index = indexOfNode(nodes, id);
        if (index < 0) { return failure(QStringLiteral("Unknown node ID")); }
        if (!command["data"].isObject()) { return failure(QStringLiteral("Data must be an object")); }
        // Chat data patches carry mixed UI/property/overlay fields from the chat wire boundary.
        auto rawNode = nodes[static_cast<size_t>(index)].get().toJson(); // json-boundary: chat tool patch boundary
        const auto patch = command["data"].toObject();
        auto ui = rawNode["ui_properties"].toObject();
        auto properties = rawNode["data"].toObject();
        auto overlay = rawNode["chat_data"].toObject();
        const QSet<QString> uiFields{"title",       "color",       "collapsed",           "bypassed",
                                     "model_id",    "endpoint_id", "selected_generation", "selected_generations",
                                     "setupStepId", "selectable"};
        for (auto it = patch.begin(); it != patch.end(); ++it) {
            if (it.key() == QLatin1String("properties")) {
                if (!it.value().isObject()) { return failure(QStringLiteral("Properties must be an object")); }
                const auto values = it.value().toObject();
                for (auto value = values.begin(); value != values.end(); ++value) { properties[value.key()] = value.value(); }
            } else if (it.key() == QLatin1String("dynamic_properties") || it.key() == QLatin1String("dynamic_inputs")
                       || it.key() == QLatin1String("dynamic_outputs")) {
                if (!it.value().isObject()) { return failure(QStringLiteral("Port declarations must be objects")); }
                rawNode[it.key()] = it.value();
            } else if (uiFields.contains(it.key())) {
                ui[it.key() == QLatin1String("setupStepId") ? QStringLiteral("setup_step_id") : it.key()] = it.value();
            } else {
                overlay[it.key()] = it.value();
            }
        }
        rawNode["data"] = properties;
        rawNode["ui_properties"] = ui;
        if (!overlay.isEmpty()) { rawNode["chat_data"] = overlay; }
        auto typed = withInferredCodePortsTyped(schema::GraphNode::fromJson(rawNode), edges);
        nodes = nodes.set(static_cast<size_t>(index), schema::Box<schema::GraphNode>{std::move(typed)});
    } else if (op == QLatin1String("setProperty") || op == QLatin1String("removeProperty") || op == QLatin1String("setNodeField")) {
        const auto index = indexOfNode(nodes, id);
        if (index < 0) { return failure(QStringLiteral("Unknown node ID")); }
        auto n = nodes[static_cast<size_t>(index)].get();
        if (op == QLatin1String("setProperty") || op == QLatin1String("removeProperty")) {
            if (isChildNode(n)) { n = withChildPorts(n, metadata); }
            const auto name = command.value("name").toString();
            if (name.isEmpty() || (op == QLatin1String("setProperty") && !command.contains("value"))) {
                return failure(QStringLiteral("Property requires name and value"));
            }
            const auto defIt = metadata.constFind(n.type);
            const auto rawMeta = defIt != metadata.cend() ? defIt->toJson() : QJsonObject{}; // json-boundary: PropertyFields bridge until Slice 7
            QJsonArray rawEdges; // json-boundary: PropertyFields bridge until Slice 7
            for (const auto& box : edges) { rawEdges.append(box.get().toJson()); }
            const auto rows = propertyFields(n.toJson(), rawMeta, rawEdges);
            QVariantMap row;
            for (const auto& v : rows) { if (v.toMap().value("name").toString() == name) { row = v.toMap(); break; } }
            if (row.isEmpty() || !row.value("editable").toBool()) { return failure(QStringLiteral("Property is connected or unsupported")); }
            const auto storage = row.value("storage").toString();
            if (command.contains("storage") && command.value("storage").toString() != storage) {
                return failure(QStringLiteral("Incorrect property storage"));
            }
            QJsonObject declaration; // json-boundary: PropertyFields validator bridge
            if (storage == QLatin1String("data")) {
                if (defIt != metadata.cend() && defIt->properties.has_value()) {
                    for (const auto& prop : *defIt->properties) {
                        if (prop.name == name) { declaration = prop.toJson(); break; }
                    }
                }
            } else {
                if (const auto& dynIn = n.dynamic_inputs(); dynIn.has_value()) {
                    if (auto found = dynIn->find(name); found != dynIn->end()) {
                        const auto raw = schema::toJson_GraphNodeDynamicInputsValue(found->second);
                        declaration = raw.isString() ? QJsonObject{{"type", QJsonObject{{"type", raw}}}} : raw.toObject(); // json-boundary: PropertyFields validator bridge
                    }
                }
            }
            if (op == QLatin1String("setProperty")) {
                const auto error = validatePropertyValue(declaration, command.value("value"));
                if (!error.isEmpty()) { return failure(error); }
            } else if (declaration.value("required").toBool() && !declaration.contains("default")) {
                return failure(QStringLiteral("Required property has no default"));
            }
            const bool isDataStorage = storage == QLatin1String("data");
            const auto& existingSlot = isDataStorage ? n.data : n.dynamic_properties();
            if (existingSlot.has_value() && !existingSlot->isObject()) {
                return failure(QStringLiteral("Unsupported property container"));
            }
            auto container = existingSlot.has_value() ? existingSlot->toObject() : QJsonObject{}; // json-boundary: dynamic node property map
            if (op == QLatin1String("removeProperty")) { container.remove(name); }
            else { container.insert(name, command.value("value")); }
            if (isDataStorage) {
                n.data = QJsonValue{container}; // json-boundary: dynamic node property map
                if (name == QLatin1String("code")) { n = withInferredCodePortsTyped(n, edges); }
            } else {
                n.editCold([&](auto& cold) { cold.dynamic_properties = QJsonValue{container}; }); // json-boundary: dynamic property values map
            }
        } else {
            const auto field = command.value("field").toString();
            const QSet<QString> allowed{"dynamic_properties", "dynamic_inputs", "dynamic_outputs",
                                        "dynamic_output_correlation", "ui_properties", "parent_id"};
            if (!allowed.contains(field) || !command.contains("value")) { return failure(QStringLiteral("Unsupported node field")); }
            const auto value = command.value("value");
            if (field == QLatin1String("parent_id")) {
                if (!value.isNull() && !value.isString()) { return failure(QStringLiteral("Parent ID must be a string or null")); }
            } else if (!value.isObject()) {
                return failure(QStringLiteral("Node field must be an object"));
            }
            if (field == QLatin1String("dynamic_properties")) {
                const auto previous = n.dynamic_properties().has_value() ? n.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: dynamic property values map
                const auto next = value.toObject();
                QSet<QString> keys;
                for (auto it = previous.begin(); it != previous.end(); ++it) { keys.insert(it.key()); }
                for (auto it = next.begin(); it != next.end(); ++it) { keys.insert(it.key()); }
                auto scratch = graph;
                scratch.nodes = nodes;
                scratch.edges = edges;
                for (const auto& key : keys) {
                    if (previous.contains(key) == next.contains(key) && previous.value(key) == next.value(key)) { continue; }
                    QJsonObject nested{{"op", next.contains(key) ? "setProperty" : "removeProperty"}, {"id", id}, {"name", key}, {"storage", field}}; // json-boundary: nested JSON command validation
                    if (next.contains(key)) { nested.insert(QStringLiteral("value"), next.value(key)); }
                    const auto checked = editGraph(scratch, nested, metadata, depth + 1);
                    if (!checked) { return checked; }
                }
            }
            auto rawNode = n.toJson(); // json-boundary: generic node field update
            rawNode.insert(field, value);
            n = schema::GraphNode::fromJson(rawNode);
        }
        nodes = nodes.set(static_cast<size_t>(index), schema::Box<schema::GraphNode>{std::move(n)});
    } else if (op == QLatin1String("paste")) {
        const auto rawFragment = command.value("fragment").toObject();
        const QJsonObject wrapped{{"graph", rawFragment}}; // json-boundary: validates raw clipboard fragment
        if (const auto error = validateRawWorkflowJson(wrapped); !error.isEmpty()) { return failure(error); }
        const auto fragment = schema::Graph::fromJson(rawFragment);
        if (const auto error = validatePastedEdges(graph, fragment, metadata); !error.isEmpty()) { return failure(error); }
        QHash<QString, QString> mappedIds;
        for (const auto& box : fragment.nodes) {
            const auto fresh = newId();
            mappedIds.insert(box.get().id, fresh);
            result.idMap.insert(box.get().id, fresh);
        }
        const auto offset = command.value("offset").toObject();
        const auto dx = offset.value("x").toDouble(32);
        const auto dy = offset.value("y").toDouble(32);
        {
            auto t = nodes.transient();
            for (const auto& box : fragment.nodes) {
                auto n = box.get();
                n = n.withId(mappedIds.value(n.id));
                const auto parent = parentIdOf(n);
                if (!parent.isEmpty()) {
                    n.parent_id = schema::Nullable<QString>{mappedIds.value(parent)};
                    n.extras.remove(QLatin1String("parent_id"));
                } else {
                    if (hasMalformedUiProperties(n)) { return failure(QStringLiteral("Unsupported pasted geometry")); }
                    const auto pos = positionOf(n);
                    setPosition(n, QPointF(pos.x() + dx, pos.y() + dy));
                }
                t.push_back(schema::Box<schema::GraphNode>{std::move(n)});
            }
            nodes = t.persistent();
        }
        {
            auto t = edges.transient();
            for (const auto& box : fragment.edges) {
                auto e = box.get();
                e.id = schema::Nullable<QString>{newId()};
                e.extras.remove(QLatin1String("id"));
                e = e.withSource(mappedIds.value(e.source)).withTarget(mappedIds.value(e.target));
                t.push_back(schema::Box<schema::GraphEdge>{std::move(e)});
            }
            edges = t.persistent();
        }
        if (fragment.links.has_value() && !fragment.links->empty()) {
            auto t = links.transient();
            for (const auto& link : *fragment.links) {
                auto remapped = link.withId(newId())
                                    .withSource(mappedIds.value(link.source))
                                    .withTarget(mappedIds.value(link.target));
                t.push_back(std::move(remapped));
            }
            links = t.persistent();
            keepLinks = true;
        }
    } else {
        return failure(QStringLiteral("Unsupported command: ") + op);
    }

    graph.nodes = std::move(nodes);
    graph.edges = std::move(edges);
    if (keepLinks || !links.empty()) { graph.links = std::move(links); }
    if (const auto error = validateTypedGraph(graph); !error.isEmpty()) { return failure(error); }
    return result;
}
} // namespace

class DocumentEdit final : public QUndoCommand {
public:
    DocumentEdit(WorkflowDocument& document, schema::Graph before, schema::Graph after, const QString& label)
        : QUndoCommand(label), document_(document), before_(std::move(before)), after_(std::move(after)) {}
    void applyDefaults(const QHash<QString, QJsonObject>& defaults) { // json-boundary: dynamic node property defaults map
        applyGraphDefaults(before_, defaults);
        applyGraphDefaults(after_, defaults);
    }
    void undo() override { document_.restoreGraph(before_); }
    void redo() override { document_.restoreGraph(after_); }
private:
    WorkflowDocument& document_;
    schema::Graph before_;
    schema::Graph after_;
};

class NodeDeltaEdit final : public QUndoCommand {
public:
    using NodeMap = QHash<QString, std::optional<schema::Box<schema::GraphNode>>>;
    NodeDeltaEdit(WorkflowDocument& document, NodeMap before, NodeMap after, const QString& label)
        : QUndoCommand(label), document_(document), before_(std::move(before)), after_(std::move(after)) {}
    void applyDefaults(const QHash<QString, QJsonObject>& defaults) { // json-boundary: dynamic node property defaults map
        const auto patch = [&defaults](NodeMap& map) {
            for (auto it = map.begin(); it != map.end(); ++it) {
                if (!it.value().has_value()) { continue; }
                const auto found = defaults.constFind(it.key());
                if (found != defaults.cend()) {
                    it.value() = schema::Box<schema::GraphNode>{withPropertyDefaults(it.value()->get(), *found)};
                }
            }
        };
        patch(before_);
        patch(after_);
    }
    void undo() override { apply(before_, after_); }
    void redo() override { apply(after_, before_); }
private:
    void apply(const NodeMap& values, const NodeMap& other) {
        for (auto it = other.cbegin(); it != other.cend(); ++it) {
            const auto found = values.constFind(it.key());
            document_.writeNode(it.key(), found == values.cend() ? std::nullopt : *found);
        }
        for (auto it = values.cbegin(); it != values.cend(); ++it) {
            if (!other.contains(it.key())) {
                document_.writeNode(it.key(), it.value());
            }
        }
        emit document_.changed();
    }
    WorkflowDocument& document_;
    NodeMap before_;
    NodeMap after_;
};

class EdgeDeltaEdit final : public QUndoCommand {
public:
    EdgeDeltaEdit(WorkflowDocument& document, schema::Box<schema::GraphEdge> edge, const QString& label)
        : QUndoCommand(label), document_(document), edge_(std::move(edge)) {}
    void undo() override {
        document_.popEdge();
        emit document_.changed();
    }
    void redo() override {
        document_.appendEdge(edge_);
        emit document_.changed();
    }
private:
    WorkflowDocument& document_;
    schema::Box<schema::GraphEdge> edge_;
};

void WorkflowDocument::appendEdge(const schema::Box<schema::GraphEdge>& value) {
    const auto idx = static_cast<qsizetype>(edgeValues_.size());
    const auto id = edgeIdOf(value.get());
    if (!id.isEmpty()) {
        edgeIndices_.insert(id, idx);
    }
    outgoing_[value.get().source].append(idx);
    edgeValues_.push_back(value);
    if (!graphDirty_ && workflow_.graph.has_value() && workflow_.graph->value.has_value()) {
        auto g = workflow_.graph->value->get();
        g.edges = g.edges.push_back(value);
        workflow_.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{std::move(g)}};
    } else {
        graphDirty_ = true;
    }
}

void WorkflowDocument::popEdge() {
    const auto edge = edgeValues_.back();
    outgoing_[edge.get().source].removeLast();
    const auto id = edgeIdOf(edge.get());
    if (!id.isEmpty()) {
        edgeIndices_.remove(id);
    }
    edgeValues_.pop_back();
    if (!graphDirty_ && workflow_.graph.has_value() && workflow_.graph->value.has_value()
        && !workflow_.graph->value->get().edges.empty()) {
        auto g = workflow_.graph->value->get();
        g.edges = g.edges.take(g.edges.size() - 1);
        workflow_.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{std::move(g)}};
    } else {
        graphDirty_ = true;
    }
}

void WorkflowDocument::rebuildGraph() {
    graphDirty_ = true;
    nodeValues_.clear();
    nodeIndices_.clear();
    legacyNodeCount_ = 0;
    edgeValues_.clear();
    edgeIndices_.clear();
    outgoing_.clear();
    if (workflow_.graph.has_value() && workflow_.graph->value.has_value()) {
        const auto& g = workflow_.graph->value->get();
        nodeValues_.reserve(g.nodes.size());
        for (const auto& box : g.nodes) {
            const auto& node = box.get();
            if (node.type == QLatin1String("group") || node.type == QLatin1String("comment")) {
                ++legacyNodeCount_;
            }
            nodeIndices_.insert(node.id, static_cast<qsizetype>(nodeValues_.size()));
            nodeValues_.push_back(box);
        }
        edgeValues_.reserve(g.edges.size());
        for (const auto& box : g.edges) {
            appendEdge(box);
        }
    }
    graphDirty_ = false;
}

void WorkflowDocument::flushGraph() const {
    if (!graphDirty_) { return; }
    auto g = (workflow_.graph.has_value() && workflow_.graph->value.has_value())
        ? workflow_.graph->value->get()
        : emptyGraph();
    g.nodes = schema::Rows<schema::GraphNode>(nodeValues_.begin(), nodeValues_.end());
    g.edges = schema::Rows<schema::GraphEdge>(edgeValues_.begin(), edgeValues_.end());
    workflow_.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{std::move(g)}};
    graphDirty_ = false;
}

void WorkflowDocument::writeNode(const QString& id, const std::optional<schema::Box<schema::GraphNode>>& value) {
    const auto isLegacy = [](const schema::GraphNode& node) {
        return node.type == QLatin1String("group") || node.type == QLatin1String("comment");
    };
    const auto found = nodeIndices_.constFind(id);
    if (!value.has_value()) {
        if (found == nodeIndices_.cend()) { return; }
        const auto index = *found;
        if (isLegacy(nodeValues_[static_cast<size_t>(index)].get())) { --legacyNodeCount_; }
        nodeValues_.erase(nodeValues_.begin() + index);
        nodeIndices_.remove(id);
        for (qsizetype i = index; i < nodeCount(); ++i) {
            nodeIndices_[nodeValues_[static_cast<size_t>(i)].get().id] = i;
        }
        graphDirty_ = true;
        return;
    }
    if (found == nodeIndices_.cend()) {
        if (isLegacy(value->get())) { ++legacyNodeCount_; }
        nodeIndices_.insert(id, static_cast<qsizetype>(nodeValues_.size()));
        nodeValues_.push_back(*value);
        if (!graphDirty_ && workflow_.graph.has_value() && workflow_.graph->value.has_value()) {
            auto g = workflow_.graph->value->get();
            g.nodes = g.nodes.push_back(*value);
            workflow_.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{std::move(g)}};
        } else {
            graphDirty_ = true;
        }
    } else {
        const auto idx = static_cast<size_t>(*found);
        const bool wasLegacy = isLegacy(nodeValues_[idx].get());
        const bool nowLegacy = isLegacy(value->get());
        if (wasLegacy != nowLegacy) { legacyNodeCount_ += nowLegacy ? 1 : -1; }
        nodeValues_[idx] = *value;
        if (!graphDirty_ && workflow_.graph.has_value() && workflow_.graph->value.has_value()
            && idx < workflow_.graph->value->get().nodes.size()) {
            auto g = workflow_.graph->value->get();
            g.nodes = g.nodes.set(idx, *value);
            workflow_.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{std::move(g)}};
        } else {
            graphDirty_ = true;
        }
    }
}

WorkflowDocument::WorkflowDocument(QObject* parent) : QObject(parent) {
    workflow_.omittedFields_.set();
    workflow_.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{emptyGraph()}};
}

void WorkflowDocument::setTypedNodeMetadata(QHash<QString, schema::NodeMetadata> metadata) {
    metadata_ = std::move(metadata);
}

void WorkflowDocument::setNodeMetadata(const QJsonArray& metadata) { // json-boundary: legacy JSON facade
    metadata_.clear();
    for (const auto& value : metadata) {
        const auto entry = schema::NodeMetadata::fromJson(value.toObject());
        if (!entry.node_type.isEmpty()) { metadata_.insert(entry.node_type, entry); }
    }
}

void WorkflowDocument::applyPropertyDefaults(const QHash<QString, QJsonObject>& defaults) { // json-boundary: dynamic node property defaults map
    if (isReadOnly()) { return; }
    bool anyChanged = false;
    for (auto values = defaults.cbegin(); values != defaults.cend(); ++values) {
        const auto* current = typedNode(values.key());
        if (!current) { continue; }
        auto updated = withPropertyDefaults(*current, values.value());
        if (updated != *current) {
            writeNode(values.key(), schema::Box<schema::GraphNode>{std::move(updated)});
            anyChanged = true;
        }
    }
    // Defaults are document initialization. Normalize existing history rather
    // than replaying defaults during undo, so later explicit clears stay clear.
    for (int i = 0; i < undo_.count(); ++i) {
        auto* command = const_cast<QUndoCommand*>(undo_.command(i));
        if (auto* edit = dynamic_cast<DocumentEdit*>(command)) { edit->applyDefaults(defaults); }
        else if (auto* edit = dynamic_cast<NodeDeltaEdit*>(command)) { edit->applyDefaults(defaults); }
    }
    if (anyChanged) {
        undo_.resetClean();
        emit changed();
    }
}

EditResult WorkflowDocument::loadTyped(const schema::WorkflowResponse& workflow) {
    if (!workflow.graph.has_value() || !workflow.graph->value.has_value()) {
        return failure(QStringLiteral("Workflow graph must be an object"));
    }
    const auto error = validateTypedGraph(workflow.graph->value->get());
    undo_.clear();
    readOnlySnapshot_.reset();
    workflow_ = workflow;
    rebuildGraph();
    readOnlyReason_ = error;
    emit replaced();
    emit changed();
    return success();
}

EditResult WorkflowDocument::load(const QJsonObject& workflow) { // json-boundary: JSON workflow boundary
    const auto error = validateRawWorkflowJson(workflow);
    if (!workflow.value("graph").isObject()) { return failure(error); }
    undo_.clear();
    workflow_ = schema::WorkflowResponse::fromJson(workflow);
    rebuildGraph();
    readOnlyReason_ = error;
    if (!error.isEmpty()) { readOnlySnapshot_ = workflow; }
    else { readOnlySnapshot_.reset(); }
    emit replaced();
    emit changed();
    return success();
}

EditResult WorkflowDocument::loadJson(const QByteArray& json) {
    QJsonParseError error; // json-boundary: JSON file parsing
    const auto parsed = QJsonDocument::fromJson(json, &error); // json-boundary: JSON file parsing
    if (error.error != QJsonParseError::NoError || !parsed.isObject()) { // json-boundary: JSON file parsing
        return failure(QStringLiteral("Invalid workflow JSON: ") + error.errorString());
    }
    return load(parsed.object());
}

const schema::WorkflowResponse& WorkflowDocument::typedSnapshot() const {
    flushGraph();
    return workflow_;
}

const schema::Graph& WorkflowDocument::typedGraph() const {
    flushGraph();
    static const schema::Graph kEmpty = emptyGraph();
    if (workflow_.graph.has_value() && workflow_.graph->value.has_value()) {
        return workflow_.graph->value->get();
    }
    return kEmpty;
}

const schema::GraphNode* WorkflowDocument::typedNode(const QString& id) const {
    const auto found = nodeIndices_.constFind(id);
    return found == nodeIndices_.cend() ? nullptr : &nodeValues_[static_cast<size_t>(*found)].get();
}

QJsonObject WorkflowDocument::snapshot() const { // json-boundary: JSON workflow boundary
    if (readOnlySnapshot_.has_value()) { return *readOnlySnapshot_; }
    return typedSnapshot().toJson();
}

QJsonObject WorkflowDocument::graph() const { // json-boundary: legacy JSON facade
    if (readOnlySnapshot_.has_value()) { return readOnlySnapshot_->value("graph").toObject(); }
    return typedGraph().toJson();
}

QJsonArray WorkflowDocument::nodes() const { // json-boundary: legacy JSON facade
    if (readOnlySnapshot_.has_value()) { return readOnlySnapshot_->value("graph").toObject().value("nodes").toArray(); }
    QJsonArray out; // json-boundary: legacy JSON facade
    for (const auto& box : nodeValues_) { out.append(box.get().toJson()); }
    return out;
}

QJsonArray WorkflowDocument::edges() const { // json-boundary: legacy JSON facade
    if (readOnlySnapshot_.has_value()) { return readOnlySnapshot_->value("graph").toObject().value("edges").toArray(); }
    QJsonArray out; // json-boundary: legacy JSON facade
    for (const auto& box : edgeValues_) { out.append(box.get().toJson()); }
    return out;
}

QJsonObject WorkflowDocument::node(const QString& id) const { // json-boundary: legacy JSON facade
    const auto* found = typedNode(id);
    return found ? found->toJson() : QJsonObject{}; // json-boundary: legacy JSON facade
}

void WorkflowDocument::reconcileTypedMetadata(const schema::WorkflowResponse& workflow) {
    flushGraph();
    auto updated = workflow;
    updated.graph = workflow_.graph;
    if (updated == workflow_) { return; }
    workflow_ = std::move(updated);
    readOnlySnapshot_.reset();
    emit changed();
}

void WorkflowDocument::reconcileMetadata(const QJsonObject& workflow) { // json-boundary: JSON workflow boundary
    if (readOnlySnapshot_.has_value()) {
        auto updated = workflow;
        updated.insert(QStringLiteral("graph"), readOnlySnapshot_->value("graph"));
        if (updated == *readOnlySnapshot_) { return; }
        readOnlySnapshot_ = updated;
        workflow_ = schema::WorkflowResponse::fromJson(updated);
        emit changed();
        return;
    }
    reconcileTypedMetadata(schema::WorkflowResponse::fromJson(workflow));
}

void WorkflowDocument::restoreGraph(const schema::Graph& value) {
    // Undo belongs to the graph. Server identity and revisions outlive edits.
    workflow_.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{value}};
    rebuildGraph();
    emit changed();
}

EditResult WorkflowDocument::addNodeTyped(schema::GraphNode node, const QString& label) {
    if (isReadOnly()) { return failure(readOnlyReason_); }
    if (node.id.isEmpty()) { node = node.withId(newId()); }
    if (isLiveMode() && !applyingLiveDelta_) {
        const auto op = QJsonObject{{"op", "addNode"}, {"node", node.toJson()}}; // json-boundary: live op payload
        return applyCommand(op, label.isEmpty() ? QStringLiteral("addNode") : label);
    }
    if (nodeIndices_.contains(node.id)) { return failure(QStringLiteral("Node ID already exists")); }
    const auto parent = parentIdOf(node);
    if (!parent.isEmpty() && !nodeIndices_.contains(parent)) { return failure(QStringLiteral("Missing parent node")); }
    auto checked = node;
    checked.parent_id.reset();
    checked.extras.remove(QLatin1String("parent_id"));
    auto checkGraph = emptyGraph();
    checkGraph.nodes = checkGraph.nodes.push_back(schema::Box<schema::GraphNode>{std::move(checked)});
    if (const auto error = validateTypedGraph(checkGraph); !error.isEmpty()) { return failure(error); }
    const auto id = node.id;
    NodeDeltaEdit::NodeMap after;
    after.insert(id, schema::Box<schema::GraphNode>{std::move(node)});
    // native-rules #2: naked new, QUndoStack takes ownership of a raw QUndoCommand, no parent or smart pointer
    undo_.push(new NodeDeltaEdit(*this, {}, std::move(after), label.isEmpty() ? QStringLiteral("addNode") : label));
    return success();
}

EditResult WorkflowDocument::addEdgeTyped(schema::GraphEdge edge, const QString& label) {
    if (isReadOnly()) { return failure(readOnlyReason_); }
    const auto title = label.isEmpty() ? QStringLiteral("addEdge") : label;
    if (edgeIdOf(edge).isEmpty()) {
        edge.id = schema::Nullable<QString>{newId()};
        edge.extras.remove(QLatin1String("id"));
    }
    if (isLiveMode() && !applyingLiveDelta_) {
        const auto op = QJsonObject{{"op", "addEdge"}, {"edge", edge.toJson()}}; // json-boundary: live op payload
        return applyCommand(op, title);
    }
    if (edgeIndices_.contains(edgeIdOf(edge))) { return failure(QStringLiteral("Edge ID already exists")); }
    const auto* srcNode = typedNode(edge.source);
    const auto* tgtNode = typedNode(edge.target);
    if (!srcNode || !tgtNode) { return failure(QStringLiteral("Unknown connection endpoint")); }
    // A wire that exposes a hidden input also changes the node, so it takes the full graph edit path.
    if (auto exposed = *tgtNode; exposeConnectedInput(exposed, edge.targetHandle, metadata_)) {
        return applyCommand(QJsonObject{{"op", "batch"}, {"commands", QJsonArray{QJsonObject{{"op", "addEdge"}, {"edge", edge.toJson()}}}}}, title); // json-boundary: delegates multi-entity edit
    }
    // A wire that replaces the one into a single-value input also removes an edge.
    if (!collectsEdges(tgtNode, edge, metadata_)) {
        const auto newEdgeId = edgeIdOf(edge);
        for (const auto& box : edgeValues_) {
            const auto& existing = box.get();
            if (existing.target == edge.target && existing.targetHandle == edge.targetHandle
                && edgeIdOf(existing) != newEdgeId) {
                return applyCommand(QJsonObject{{"op", "batch"}, {"commands", QJsonArray{QJsonObject{{"op", "addEdge"}, {"edge", edge.toJson()}}}}}, title); // json-boundary: delegates multi-entity edit
            }
        }
    }
    for (const qsizetype existingIdx : outgoing_.value(edge.source)) {
        const auto& existing = edgeValues_[static_cast<size_t>(existingIdx)].get();
        if (existing.target == edge.target && existing.sourceHandle == edge.sourceHandle
            && existing.targetHandle == edge.targetHandle) {
            return failure(QStringLiteral("Connection already exists"));
        }
    }
    schema::Rows<schema::GraphNode> reachableNodes;
    schema::Rows<schema::GraphEdge> reachableEdges;
    {
        auto nt = reachableNodes.transient();
        auto et = reachableEdges.transient();
        nt.push_back(nodeValues_[static_cast<size_t>(nodeIndices_.value(edge.source))]);
        QStringList pending{edge.target};
        QSet<QString> visited{edge.source};
        while (!pending.isEmpty()) {
            const auto current = pending.takeLast();
            if (visited.contains(current)) { continue; }
            visited.insert(current);
            const auto idxIt = nodeIndices_.constFind(current);
            if (idxIt != nodeIndices_.cend()) {
                nt.push_back(nodeValues_[static_cast<size_t>(*idxIt)]);
            }
            for (const qsizetype edgeIdx : outgoing_.value(current)) {
                const auto& nextBox = edgeValues_[static_cast<size_t>(edgeIdx)];
                const auto& next = nextBox.get();
                const auto* destNode = typedNode(next.target);
                if (destNode && loopFeedback(*destNode, next.targetHandle)) { continue; }
                et.push_back(nextBox);
                pending.append(next.target);
            }
        }
        reachableNodes = nt.persistent();
        reachableEdges = et.persistent();
    }
    if (const auto error = validateNewEdge(reachableNodes, reachableEdges, edge, metadata_); !error.isEmpty()) {
        return failure(error);
    }
    if (!edge.has(schema::GraphEdge::Field::SourceHandle) || !edge.has(schema::GraphEdge::Field::TargetHandle)) {
        return failure(QStringLiteral("Edge requires named ports"));
    }
    // native-rules #2: naked new, QUndoStack takes ownership of a raw QUndoCommand, no parent or smart pointer
    undo_.push(new EdgeDeltaEdit(*this, schema::Box<schema::GraphEdge>{std::move(edge)}, title));
    return success();
}

EditResult WorkflowDocument::moveNodesTyped(const QHash<QString, QPointF>& positions, bool absolute, const QString& label) {
    if (isReadOnly()) { return failure(readOnlyReason_); }
    if (isLiveMode() && !applyingLiveDelta_) {
        QJsonObject rawPositions; // json-boundary: live op payload
        for (auto it = positions.cbegin(); it != positions.cend(); ++it) {
            if (!std::isfinite(it.value().x()) || !std::isfinite(it.value().y())) {
                return failure(QStringLiteral("Invalid node position"));
            }
            rawPositions.insert(it.key(), QJsonObject{{"x", it.value().x()}, {"y", it.value().y()}});
        }
        const QJsonObject cmd{{"op", "moveNodes"},
                              {"positions", rawPositions},
                              {"space", absolute ? QStringLiteral("absolute") : QStringLiteral("relative")}};
        return applyCommand(cmd, label.isEmpty() ? QStringLiteral("Move nodes") : label);
    }
    NodeDeltaEdit::NodeMap before;
    NodeDeltaEdit::NodeMap after;
    QHash<QString, QPointF> absCache;
    const auto parentPosition = [this, &positions, &absCache](QString id) {
        QStringList path;
        while (!id.isEmpty() && !absCache.contains(id)) {
            const auto posIt = positions.constFind(id);
            if (posIt != positions.cend()) {
                absCache.insert(id, *posIt);
                break;
            }
            path.append(id);
            const auto* n = typedNode(id);
            id = n ? parentIdOf(*n) : QString{};
        }
        auto result = absCache.value(id);
        while (!path.isEmpty()) {
            const auto current = path.takeLast();
            const auto* n = typedNode(current);
            if (n) { result += positionOf(*n); }
            absCache.insert(current, result);
        }
        return result;
    };
    for (auto it = positions.cbegin(); it != positions.cend(); ++it) {
        const auto* current = typedNode(it.key());
        if (!current || !std::isfinite(it.value().x()) || !std::isfinite(it.value().y())) {
            return failure(QStringLiteral("Invalid node position"));
        }
        if (hasMalformedUiProperties(*current)) { return failure(QStringLiteral("Unsupported UI properties")); }
        if (!editableGeometry(*current)) { return failure(QStringLiteral("Unsupported node geometry")); }
        const auto existingBox = nodeValues_[static_cast<size_t>(nodeIndices_.value(it.key()))];
        before.insert(it.key(), existingBox);
        auto target = it.value();
        if (absolute) { target -= parentPosition(parentIdOf(*current)); }
        auto moved = *current;
        setPosition(moved, target);
        after.insert(it.key(), schema::Box<schema::GraphNode>{std::move(moved)});
    }
    if (before != after) {
        // native-rules #2: naked new, QUndoStack takes ownership of a raw QUndoCommand, no parent or smart pointer
        undo_.push(new NodeDeltaEdit(*this, std::move(before), std::move(after),
                                     label.isEmpty() ? QStringLiteral("moveNodes") : label));
    }
    return success();
}

EditResult WorkflowDocument::applyCommand(const QJsonObject& command, const QString& label) { // json-boundary: JSON command boundary
    if (isReadOnly()) { return failure(readOnlyReason_); }
    const auto op = command.value("op").toString();
    const auto title = label.isEmpty() ? op : label;
        if (isLiveMode() && !applyingLiveDelta_) {
            OptimisticWorkflowSession* session = liveSession();
            if (!session) { return failure(QStringLiteral("Live session unavailable")); }
            QStringList touchedTypes;
        auto collectType = [&](const QJsonObject& nodeObj) {
            const QString t = nodeObj.value(QLatin1String("type")).toString();
            if (!t.isEmpty() && !touchedTypes.contains(t)) { touchedTypes.append(t); }
        };
        if (command.value(QLatin1String("node")).isObject()) {
            collectType(command.value(QLatin1String("node")).toObject());
        }
        if (command.value(QLatin1String("fragment")).isObject()) {
            for (const auto& v : command.value(QLatin1String("fragment")).toObject().value(QLatin1String("nodes")).toArray()) {
                if (v.isObject()) { collectType(v.toObject()); }
            }
        }
        std::string groupId;
        if (op == QLatin1String("setProperty")) {
            groupId = QStringLiteral("prop:%1:%2")
                          .arg(command.value(QLatin1String("id")).toString(),
                               command.value(QLatin1String("name")).toString())
                          .toStdString();
        } else if (op == QLatin1String("renameNode")) {
            groupId = QStringLiteral("rename:%1").arg(command.value(QLatin1String("id")).toString()).toStdString();
        } else if (op == QLatin1String("setComment")) {
            groupId = QStringLiteral("comment:%1").arg(command.value(QLatin1String("id")).toString()).toStdString();
        }
        const std::string contractsJson = buildNodeTypeContractsJson(touchedTypes);
        OptimisticEditResult liveRes;
        if (op == QLatin1String("batch")) {
            const auto cmds = command.value(QLatin1String("commands")).toArray();
            for (const auto& item : cmds) {
                if (item.isObject() && item.toObject().value(QLatin1String("node")).isObject()) {
                    collectType(item.toObject().value(QLatin1String("node")).toObject());
                }
            }
            const std::string batchContracts = buildNodeTypeContractsJson(touchedTypes);
            const QByteArray opsUtf8 = QJsonDocument(cmds).toJson(QJsonDocument::Compact); // json-boundary: live batch payload
            liveRes = session->submitBatch(
                std::string(opsUtf8.constData(), static_cast<std::size_t>(opsUtf8.size())),
                batchContracts, title.toStdString(), groupId);
        } else {
            const QByteArray opUtf8 = QJsonDocument(command).toJson(QJsonDocument::Compact); // json-boundary: live op payload
            liveRes = session->submitOp(
                std::string(opUtf8.constData(), static_cast<std::size_t>(opUtf8.size())),
                contractsJson, title.toStdString(), groupId);
        }
        if (!liveRes.ok) {
            return failure(QString::fromStdString(liveRes.errorMessage.empty() ? liveRes.errorCode : liveRes.errorMessage));
        }
        EditResult out = success();
        if (!liveRes.idMapJson.empty()) {
            const auto parsed = QJsonDocument::fromJson(QByteArray::fromStdString(liveRes.idMapJson)); // json-boundary: live idMap decode
            if (parsed.isObject()) { out.idMap = parsed.object(); }
        }
        return out;
    }
    if (op == QLatin1String("addNode")) {
        auto rawNode = command.value("node").toObject();
        if (rawNode.value("id").toString().isEmpty()) { rawNode.insert(QStringLiteral("id"), newId()); }
        auto checked = rawNode;
        checked.remove(QLatin1String("parent_id"));
        const auto rawErr = validateRawWorkflowJson(QJsonObject{{"graph", QJsonObject{{"nodes", QJsonArray{checked}}, {"edges", QJsonArray{}}}}}); // json-boundary: validates raw node JSON
        if (!rawErr.isEmpty()) { return failure(rawErr); }
        return addNodeTyped(schema::GraphNode::fromJson(rawNode), title);
    }
    if (op == QLatin1String("addEdge")) {
        auto rawEdge = command.value("edge").toObject();
        if (rawEdge.value("id").toString().isEmpty()) { rawEdge.insert(QStringLiteral("id"), newId()); }
        return addEdgeTyped(schema::GraphEdge::fromJson(rawEdge), title);
    }
    if (op == QLatin1String("moveNodes")) {
        if (!command.value("positions").isObject()) { return failure(QStringLiteral("Positions must be an object")); }
        const auto space = command.value("space").toString(QStringLiteral("relative"));
        if (space != QLatin1String("relative") && space != QLatin1String("absolute")) {
            return failure(QStringLiteral("Unknown position space"));
        }
        const auto rawPositions = command.value("positions").toObject();
        QHash<QString, QPointF> positions;
        for (auto it = rawPositions.begin(); it != rawPositions.end(); ++it) {
            const auto pos = it.value().toObject();
            if (!pos.value("x").isDouble() || !pos.value("y").isDouble()
                || !std::isfinite(pos.value("x").toDouble()) || !std::isfinite(pos.value("y").toDouble())) {
                return failure(QStringLiteral("Invalid node position"));
            }
            positions.insert(it.key(), QPointF(pos.value("x").toDouble(), pos.value("y").toDouble()));
        }
        return moveNodesTyped(positions, space == QLatin1String("absolute"), title);
    }
    const auto before = typedGraph();
    auto candidate = before;
    auto result = editGraph(candidate, command, metadata_);
    if (result && candidate != before) {
        // native-rules #2: naked new, QUndoStack takes ownership of a raw QUndoCommand, no parent or smart pointer
        undo_.push(new DocumentEdit(*this, before, std::move(candidate), title));
    }
    return result;
}

schema::Graph WorkflowDocument::copyTyped(const QStringList& ids) const {
    const auto& currentGraph = typedGraph();
    QSet<QString> selected(ids.begin(), ids.end());
    // Include descendants when copying a group.
    QHash<QString, QStringList> children;
    for (const auto& box : currentGraph.nodes) { children[parentIdOf(box.get())].append(box.get().id); }
    auto pending = selected.values();
    while (!pending.isEmpty()) {
        const auto parent = pending.takeLast();
        for (const auto& child : children.value(parent)) {
            if (!selected.contains(child)) { selected.insert(child); pending.append(child); }
        }
    }
    // Memoize absolute positions so nested selections cost O(nodes + ancestors).
    QHash<QString, schema::Box<schema::GraphNode>> byId;
    QHash<QString, QPointF> absolute;
    for (const auto& box : currentGraph.nodes) { byId.insert(box.get().id, box); }
    for (auto it = byId.cbegin(); it != byId.cend(); ++it) {
        QStringList path;
        QSet<QString> visiting;
        auto current = it.key();
        while (byId.contains(current) && !absolute.contains(current) && !visiting.contains(current)) {
            visiting.insert(current);
            path.append(current);
            current = parentIdOf(byId.value(current).get());
        }
        auto position = absolute.value(current);
        while (!path.isEmpty()) {
            const auto id = path.takeLast();
            position += positionOf(byId.value(id).get());
            absolute.insert(id, position);
        }
    }
    auto fragment = emptyGraph();
    {
        auto t = fragment.nodes.transient();
        for (const auto& box : currentGraph.nodes) {
            const auto& existing = box.get();
            if (!selected.contains(existing.id)) { continue; }
            auto n = existing;
            const auto parent = parentIdOf(n);
            if (!selected.contains(parent)) {
                if (!parent.isEmpty()) { setPosition(n, absolute.value(n.id)); }
                n.parent_id.reset();
                n.extras.remove(QLatin1String("parent_id"));
            }
            t.push_back(schema::Box<schema::GraphNode>{std::move(n)});
        }
        fragment.nodes = t.persistent();
    }
    {
        auto t = fragment.edges.transient();
        for (const auto& box : currentGraph.edges) {
            if (selected.contains(box.get().source) && selected.contains(box.get().target)) { t.push_back(box); }
        }
        fragment.edges = t.persistent();
    }
    {
        schema::List<schema::GraphLink> copiedLinks;
        if (currentGraph.links.has_value()) {
            auto t = copiedLinks.transient();
            for (const auto& link : *currentGraph.links) {
                if (selected.contains(link.source) && selected.contains(link.target)) { t.push_back(link); }
            }
            copiedLinks = t.persistent();
        }
        fragment.links = std::move(copiedLinks);
    }
    return fragment;
}

QJsonObject WorkflowDocument::copy(const QStringList& ids) const { // json-boundary: clipboard fragment boundary
    return copyTyped(ids).toJson();
}

EditResult WorkflowDocument::duplicate(const QStringList& ids) {
    return applyCommand(QJsonObject{{"op", "paste"}, {"fragment", copy(ids)}}, QStringLiteral("Duplicate nodes")); // json-boundary: delegates to paste command
}

void WorkflowDocument::setLiveSession(OptimisticWorkflowSession* session) noexcept {
    liveSession_ = session;
    liveSessionAlive_ = session ? session->lifetimeToken() : std::weak_ptr<const void>{};
}

OptimisticWorkflowSession* WorkflowDocument::liveSession() const noexcept {
    if (liveSession_ == nullptr || liveSessionAlive_.expired()) {
        return nullptr;
    }
    return liveSession_;
}

bool WorkflowDocument::isLiveMode() const noexcept {
    OptimisticWorkflowSession* session = liveSession();
    return session != nullptr && session->isOpen();
}

bool WorkflowDocument::canUndo() const noexcept {
    if (OptimisticWorkflowSession* session = liveSession(); session && session->isOpen()) {
        return session->canUndo();
    }
    return undo_.canUndo();
}

bool WorkflowDocument::canRedo() const noexcept {
    if (OptimisticWorkflowSession* session = liveSession(); session && session->isOpen()) {
        return session->canRedo();
    }
    return undo_.canRedo();
}

int WorkflowDocument::undoDepth() const noexcept {
    if (OptimisticWorkflowSession* session = liveSession(); session && session->isOpen()) {
        return session->undoDepth();
    }
    return undo_.index();
}

int WorkflowDocument::redoDepth() const noexcept {
    if (OptimisticWorkflowSession* session = liveSession(); session && session->isOpen()) {
        return session->redoDepth();
    }
    return undo_.count() - undo_.index();
}

void WorkflowDocument::undo() {
    if (OptimisticWorkflowSession* session = liveSession(); session && session->isOpen()) {
        (void)session->undo();
        return;
    }
    undo_.undo();
}

void WorkflowDocument::redo() {
    if (OptimisticWorkflowSession* session = liveSession(); session && session->isOpen()) {
        (void)session->redo();
        return;
    }
    undo_.redo();
}

std::string WorkflowDocument::buildNodeTypeContractsJson(const QStringList& nodeTypes) const {
    QSet<QString> wanted(nodeTypes.begin(), nodeTypes.end());
    for (const auto& box : nodeValues_) {
        if (!box.get().type.isEmpty()) { wanted.insert(box.get().type); }
    }
    QJsonObject contracts; // json-boundary: NodeTypeContract map for workflow core
    for (const auto& type : wanted) {
        const auto it = metadata_.constFind(type);
        if (it == metadata_.cend()) { continue; }
        const auto& meta = *it;
        QJsonObject c;
        QJsonArray props;
        if (meta.properties.has_value()) {
            for (const auto& p : *meta.properties) { props.append(p.toJson()); }
        }
        QJsonArray outputs;
        if (meta.outputs.has_value()) {
            for (const auto& o : *meta.outputs) { outputs.append(o.toJson()); }
        }
        c.insert(QStringLiteral("properties"), props);
        c.insert(QStringLiteral("outputs"), outputs);
        if (meta.inline_fields.has_value()) {
            QJsonArray arr;
            for (const auto& f : *meta.inline_fields) { arr.append(f); }
            c.insert(QStringLiteral("inline_fields"), arr);
        }
        if (meta.input_fields.has_value()) {
            QJsonArray arr;
            for (const auto& f : *meta.input_fields) { arr.append(f); }
            c.insert(QStringLiteral("input_fields"), arr);
        }
        c.insert(QStringLiteral("supports_dynamic_inputs"), meta.supports_dynamic_inputs.value_or(false));
        c.insert(QStringLiteral("supports_dynamic_outputs"), meta.supports_dynamic_outputs.value_or(false));
        if (meta.allowed_dynamic_slot_types.has_value()) {
            QJsonArray arr;
            for (const auto& t : *meta.allowed_dynamic_slot_types) { arr.append(t.toJson()); }
            c.insert(QStringLiteral("allowed_dynamic_slot_types"), arr);
        }
        contracts.insert(type, c);
    }
    const QByteArray bytes = QJsonDocument(contracts).toJson(QJsonDocument::Compact); // json-boundary: NodeTypeContract encode
    return std::string(bytes.constData(), static_cast<std::size_t>(bytes.size()));
}

EditResult WorkflowDocument::applyDeltaJson(std::string_view deltaJson) {
    if (deltaJson.empty()) { return success(); }
    QJsonParseError err{};
    const auto doc = QJsonDocument::fromJson(
        QByteArray(deltaJson.data(), static_cast<qsizetype>(deltaJson.size())), &err); // json-boundary: live workflow delta decode
    if (err.error != QJsonParseError::NoError || !doc.isObject()) {
        return failure(QStringLiteral("Invalid workflow delta JSON"));
    }
    const QJsonObject delta = doc.object();
    const bool prevGuard = applyingLiveDelta_;
    applyingLiveDelta_ = true;
    struct GuardReset {
        bool& flag;
        bool prev;
        GuardReset(bool& f, bool p) noexcept : flag(f), prev(p) {}
        GuardReset(const GuardReset&) = delete;
        GuardReset& operator=(const GuardReset&) = delete;
        GuardReset(GuardReset&&) = delete;
        GuardReset& operator=(GuardReset&&) = delete;
        ~GuardReset() { flag = prev; }
    } reset{applyingLiveDelta_, prevGuard};

    bool anyChanged = false;
    // Patch nodes in place by ID (preserves canvas viewport, selection, and drag overlays).
    if (const auto nodesVal = delta.value(QLatin1String("nodes")); nodesVal.isObject()) {
        const auto nodesObj = nodesVal.toObject();
        for (const auto& idVal : nodesObj.value(QLatin1String("removed")).toArray()) {
            const QString id = idVal.toString();
            if (!id.isEmpty() && nodeIndices_.contains(id)) {
                writeNode(id, std::nullopt);
                anyChanged = true;
            }
        }
        for (const auto& nodeVal : nodesObj.value(QLatin1String("upserted")).toArray()) {
            if (!nodeVal.isObject()) { continue; }
            auto typed = schema::GraphNode::fromJson(nodeVal.toObject());
            const QString nodeId = typed.id;
            if (nodeId.isEmpty()) { continue; }
            writeNode(nodeId, schema::Box<schema::GraphNode>{std::move(typed)});
            anyChanged = true;
        }
    }

    // Patch edges in place by ID.
    if (const auto edgesVal = delta.value(QLatin1String("edges")); edgesVal.isObject()) {
        const auto edgesObj = edgesVal.toObject();
        QSet<QString> removedIds;
        for (const auto& idVal : edgesObj.value(QLatin1String("removed")).toArray()) {
            const QString id = idVal.toString();
            if (!id.isEmpty()) { removedIds.insert(id); }
        }
        QHash<QString, schema::Box<schema::GraphEdge>> upserted;
        for (const auto& edgeVal : edgesObj.value(QLatin1String("upserted")).toArray()) {
            if (!edgeVal.isObject()) { continue; }
            auto typed = schema::GraphEdge::fromJson(edgeVal.toObject());
            const QString id = edgeIdOf(typed);
            if (!id.isEmpty()) { upserted.insert(id, schema::Box<schema::GraphEdge>{std::move(typed)}); }
        }
        if (!removedIds.isEmpty() || !upserted.isEmpty()) {
            std::vector<schema::Box<schema::GraphEdge>> nextEdges;
            nextEdges.reserve(edgeValues_.size() + static_cast<size_t>(upserted.size()));
            QSet<QString> seen;
            for (const auto& box : edgeValues_) {
                const QString id = edgeIdOf(box.get());
                if (removedIds.contains(id)) { anyChanged = true; continue; }
                const auto it = upserted.constFind(id);
                if (it != upserted.cend()) {
                    nextEdges.push_back(*it);
                    seen.insert(id);
                    anyChanged = true;
                } else {
                    nextEdges.push_back(box);
                }
            }
            for (auto it = upserted.cbegin(); it != upserted.cend(); ++it) {
                if (!seen.contains(it.key())) {
                    nextEdges.push_back(*it);
                    anyChanged = true;
                }
            }
            edgeValues_ = std::move(nextEdges);
            edgeIndices_.clear();
            outgoing_.clear();
            for (size_t i = 0; i < edgeValues_.size(); ++i) {
                const auto& e = edgeValues_[i].get();
                edgeIndices_.insert(edgeIdOf(e), static_cast<qsizetype>(i));
                outgoing_[e.source].append(static_cast<qsizetype>(i));
            }
            graphDirty_ = true;
        }
    }

    // Patch links in place by ID.
    if (const auto linksVal = delta.value(QLatin1String("links")); linksVal.isObject()) {
        const auto linksObj = linksVal.toObject();
        const auto removedArr = linksObj.value(QLatin1String("removed")).toArray();
        const auto upsertedArr = linksObj.value(QLatin1String("upserted")).toArray();
        if (!removedArr.isEmpty() || !upsertedArr.isEmpty()) {
            flushGraph();
            auto g = workflow_.graph.has_value() && workflow_.graph->value.has_value()
                         ? workflow_.graph->value->get()
                         : emptyGraph();
            QSet<QString> removedIds;
            for (const auto& v : removedArr) { removedIds.insert(v.toString()); }
            QHash<QString, schema::GraphLink> upserted;
            for (const auto& v : upsertedArr) {
                if (!v.isObject()) { continue; }
                auto link = schema::GraphLink::fromJson(v.toObject());
                if (!link.id.isEmpty()) { upserted.insert(link.id, std::move(link)); }
            }
            auto t = schema::List<schema::GraphLink>{}.transient();
            QSet<QString> seen;
            if (g.links.has_value()) {
                for (const auto& link : *g.links) {
                    if (removedIds.contains(link.id)) { anyChanged = true; continue; }
                    const auto it = upserted.constFind(link.id);
                    if (it != upserted.cend()) {
                        t.push_back(*it);
                        seen.insert(link.id);
                        anyChanged = true;
                    } else {
                        t.push_back(link);
                    }
                }
            }
            for (auto it = upserted.cbegin(); it != upserted.cend(); ++it) {
                if (!seen.contains(it.key())) {
                    t.push_back(*it);
                    anyChanged = true;
                }
            }
            g.links = t.persistent();
            workflow_.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{std::move(g)}};
        }
    }

    // Patch workflow metadata through serialized root so typed fields (tags, settings,
    // etc.) and unsets stay consistent without re-encoding the graph (CPP-155).
    if (const auto metaVal = delta.value(QLatin1String("meta")); metaVal.isObject()) {
        const auto metaObj = metaVal.toObject();
        const auto setObj = metaObj.value(QLatin1String("set")).toObject();
        const auto unsetArr = metaObj.value(QLatin1String("unset")).toArray();
        if (!setObj.isEmpty() || !unsetArr.isEmpty()) {
            auto savedGraph = std::exchange(workflow_.graph, std::nullopt);
            const bool savedGraphDirty = graphDirty_;
            QJsonObject root = workflow_.toJson();
            root.remove(QStringLiteral("graph"));
            for (auto it = setObj.begin(); it != setObj.end(); ++it) {
                root.insert(it.key(), it.value());
                anyChanged = true;
            }
            for (const auto& unsetVal : unsetArr) {
                const QString key = unsetVal.toString();
                if (!key.isEmpty()) {
                    root.remove(key);
                    anyChanged = true;
                }
            }
            workflow_ = schema::WorkflowResponse::fromJson(root);
            workflow_.graph = std::move(savedGraph);
            graphDirty_ = savedGraphDirty;
        }
    }

    if (anyChanged) {
        emit changed();
    }
    return success();
}
}
