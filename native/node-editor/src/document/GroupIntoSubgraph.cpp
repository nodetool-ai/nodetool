#include "GroupIntoSubgraph.h"
#include "ChildPorts.h"
#include <QHash>
#include <QSet>
#include <QUuid>
#include <immer/flex_vector_transient.hpp>

namespace nodetool::node_editor {
namespace {
QString newId() {
    return QUuid::createUuid().toString(QUuid::Id128);
}
}

schema::Graph groupIntoSubgraph(const schema::Graph &graph, const QStringList &ids,
                                const schema::GraphNode &subgraph) {
    QSet<QString> selected(ids.begin(), ids.end());
    QHash<QString, QStringList> children;
    for (const auto &box : graph.nodes) {
        const auto &node = box.get();
        children[node.parent_idOr()].append(node.id);
    }
    auto pending = selected.values();
    while (!pending.isEmpty()) {
        for (const auto &id : children.value(pending.takeLast())) {
            if (!selected.contains(id)) {
                selected.insert(id);
                pending.append(id);
            }
        }
    }
    QList<schema::Box<schema::GraphNode>> innerNodes;
    QList<schema::Box<schema::GraphNode>> outerNodes;
    double x = 0;
    double y = 0;
    for (const auto &box : graph.nodes) {
        const auto &node = box.get();
        if (selected.contains(node.id)) {
            const auto parent = node.parent_idOr();
            if (!parent.isEmpty() && !selected.contains(parent)) {
                auto moved = node;
                moved.parent_id.reset();
                moved.extras.remove(QLatin1String("parent_id"));
                innerNodes.append(schema::Box<schema::GraphNode>{std::move(moved)});
            } else {
                innerNodes.append(box);
            }
            if (node.ui_properties.has_value() && node.ui_properties->value.has_value()
                && node.ui_properties->value->get().position.has_value()) {
                const auto &pos = node.ui_properties->value->get().position->get();
                x += pos.x;
                y += pos.y;
            }
        } else {
            outerNodes.append(box);
        }
    }
    if (innerNodes.isEmpty()) { return graph; }
    const auto count = innerNodes.size();
    QList<schema::Box<schema::GraphEdge>> innerEdges;
    QList<schema::Box<schema::GraphEdge>> outerEdges;
    QHash<QString, QString> inputs;
    QHash<QString, QString> outputs;
    int inputCounter = 1;
    int outputCounter = 1;
    for (const auto &box : graph.edges) {
        auto edge = box.get();
        const bool sourceIn = selected.contains(edge.source);
        const bool targetIn = selected.contains(edge.target);
        if (sourceIn && targetIn) {
            innerEdges.append(box);
        } else if (sourceIn || targetIn) {
            const bool incoming = targetIn;
            const auto endpoint = incoming ? edge.target : edge.source;
            const auto rawHandle = incoming ? edge.targetHandle : edge.sourceHandle;
            const auto handle = incoming ? rawHandle : (rawHandle.isEmpty() ? QStringLiteral("output") : rawHandle);
            const auto key = endpoint + QLatin1Char(':') + handle;
            auto &ports = incoming ? inputs : outputs;
            auto &counter = incoming ? inputCounter : outputCounter;
            if (!ports.contains(key)) {
                const auto port = QString(incoming ? "in%1" : "out%1").arg(counter++);
                ports.insert(key, port);
                const auto boundaryId = newId();
                schema::GraphNodePosition pos;
                pos.x = incoming ? -200.0 : 400.0;
                pos.y = counter * 80.0;
                schema::GraphNodeUiProperties ui;
                ui.position = schema::Box<schema::GraphNodePosition>{std::move(pos)};
                schema::GraphNode bn;
                bn.omittedFields_.set();
                bn = bn.withId(boundaryId).withType(incoming ? QStringLiteral("nodetool.input.StringInput") : QStringLiteral("nodetool.output.Output"));
                bn.data = QJsonValue{QJsonObject{{"name", port}, {"value", incoming ? QJsonValue("") : QJsonValue(QJsonValue::Null)}, {"description", ""}}}; // json-boundary: dynamic boundary node data
                bn.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
                    schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
                innerNodes.append(schema::Box<schema::GraphNode>{std::move(bn)});

                schema::GraphEdge be;
                be.omittedFields_.set();
                be.id = schema::Nullable<QString>{newId()};
                be.edge_type = QStringLiteral("data");
                be = be.withSource(incoming ? boundaryId : endpoint)
                         .withSourceHandle(incoming ? QStringLiteral("output") : handle)
                         .withTarget(incoming ? endpoint : boundaryId)
                         .withTargetHandle(incoming ? handle : QStringLiteral("value"));
                innerEdges.append(schema::Box<schema::GraphEdge>{std::move(be)});
            }
            edge.id = schema::Nullable<QString>{newId()};
            if (incoming) {
                edge = edge.withTarget(subgraph.id).withTargetHandle(ports.value(key));
            } else {
                edge = edge.withSource(subgraph.id).withSourceHandle(ports.value(key));
            }
            outerEdges.append(schema::Box<schema::GraphEdge>{std::move(edge)});
        } else {
            outerEdges.append(box);
        }
    }
    schema::List<schema::GraphLink> innerLinks;
    schema::List<schema::GraphLink> outerLinks;
    if (graph.links.has_value()) {
        auto ti = innerLinks.transient();
        auto to = outerLinks.transient();
        for (const auto &link : *graph.links) {
            const bool sourceIn = selected.contains(link.source);
            const bool targetIn = selected.contains(link.target);
            if (sourceIn && targetIn) {
                ti.push_back(link);
            } else if (!sourceIn && !targetIn) {
                to.push_back(link);
            }
        }
        innerLinks = ti.persistent();
        outerLinks = to.persistent();
    }
    schema::Graph innerGraph;
    {
        auto tn = innerGraph.nodes.transient();
        for (const auto &box : innerNodes) { tn.push_back(box); }
        innerGraph.nodes = tn.persistent();
        auto te = innerGraph.edges.transient();
        for (const auto &box : innerEdges) { te.push_back(box); }
        innerGraph.edges = te.persistent();
        if (!innerLinks.empty()) {
            innerGraph.links = std::move(innerLinks);
        }
    }
    auto grouped = subgraph;
    auto data = grouped.data.has_value() ? grouped.data->toObject() : QJsonObject{}; // json-boundary: dynamic subgraph node data
    data[QLatin1String("graph")] = innerGraph.toJson();
    grouped.data = QJsonValue{data}; // json-boundary: dynamic subgraph node data
    schema::GraphNodePosition pos;
    pos.x = x / count;
    pos.y = y / count;
    schema::GraphNodeUiProperties ui = (grouped.ui_properties.has_value() && grouped.ui_properties->value.has_value())
        ? grouped.ui_properties->value->get()
        : schema::GraphNodeUiProperties{};
    ui.position = schema::Box<schema::GraphNodePosition>{std::move(pos)};
    grouped.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
        schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
    outerNodes.append(schema::Box<schema::GraphNode>{withChildPorts(grouped)});
    schema::Graph result = graph;
    {
        auto tn = result.nodes.transient();
        tn = schema::Rows<schema::GraphNode>{}.transient();
        for (const auto &box : outerNodes) { tn.push_back(box); }
        result.nodes = tn.persistent();
        auto te = schema::Rows<schema::GraphEdge>{}.transient();
        for (const auto &box : outerEdges) { te.push_back(box); }
        result.edges = te.persistent();
        if (graph.links.has_value()) {
            result.links = std::move(outerLinks);
        }
    }
    return result;
}

QJsonObject groupIntoSubgraph(const QJsonObject &graph, const QStringList &ids, // json-boundary: legacy JSON overload
                              const QJsonObject &subgraph) { // json-boundary: legacy JSON overload
    return groupIntoSubgraph(schema::Graph::fromJson(graph), ids, schema::GraphNode::fromJson(subgraph)).toJson();
}
}
