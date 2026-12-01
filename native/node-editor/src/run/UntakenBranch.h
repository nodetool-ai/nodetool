#pragma once
#include "NodeRuntimeModel.h"
#include "model/generated/NodeEditorSchema.h"
#include <immer/flex_vector_transient.hpp>
#include <QHash>
#include <QJsonArray>  // json-boundary: legacy JSON edge array overload
#include <QJsonObject> // json-boundary: legacy JSON edge array overload
#include <QSet>
#include <QString>
#include <functional>

namespace nodetool::node_editor {
// Which part of the graph a run will not execute because an If or Switch took
// the other branch. Ports web/src/utils/untakenBranches.ts. A branch node's
// untaken output reaches `completed` on its outgoing edges without ever
// carrying a message. Those edges are dead, and a node whose data inputs are all
// dead is dead too. A node with one live input still runs.
struct UntakenBranch {
    QSet<QString> nodeIds;
    QSet<QString> edgeIds;
    bool empty() const { return nodeIds.isEmpty() && edgeIds.isEmpty(); }
    bool operator==(const UntakenBranch &) const = default;
};

inline bool isBranchNodeType(const QString &type) {
    return type == QLatin1String("nodetool.control.If") || type == QLatin1String("nodetool.control.Switch");
}

// nodeTypes maps node ID to type for the nodes on the canvas. edgeState returns
// the focused run's {status, counter} for an edge, or an empty state before it
// reports one.
inline UntakenBranch findUntakenBranch(const QHash<QString, QString> &nodeTypes,
                                       const schema::Rows<schema::GraphEdge> &edges,
                                       const std::function<EdgeRuntimeState(const QString &)> &edgeState) {
    const auto isControl = [](const schema::GraphEdge &edge) {
        if (edge.edge_typeOr() == QLatin1String("control")) { return true; }
        if (edge.extras.value(QLatin1String("type")) == QLatin1String("control")) { return true; }
        return edge.extras.value(QLatin1String("data")).toObject().value(QLatin1String("edge_type")) == QLatin1String("control");
    };
    QSet<QString> deadEdges;
    QHash<QString, QVector<schema::Box<schema::GraphEdge>>> outgoing;
    QHash<QString, int> incomingCount, deadIncomingCount;
    QVector<QString> queue;
    for (const auto &box : edges) {
        const auto &edge = box.get();
        if (isControl(edge)) { continue; }
        outgoing[edge.source].append(box);
        ++incomingCount[edge.target];
    }
    const auto markDead = [&](const schema::GraphEdge &edge) {
        const auto id = edge.idOr();
        if (deadEdges.contains(id)) { return; }
        deadEdges.insert(id);
        if (++deadIncomingCount[edge.target] == incomingCount.value(edge.target)) { queue.append(edge.target); }
    };
    for (const auto &box : edges) {
        const auto &edge = box.get();
        if (isControl(edge) || !isBranchNodeType(nodeTypes.value(edge.source))) { continue; }
        const auto state = edgeState(edge.idOr());
        if (state.status == QLatin1String("completed") && state.counter.value_or(0.0) == 0.0) { markDead(edge); }
    }
    QSet<QString> deadNodes;
    for (qsizetype i = 0; i < queue.size(); ++i) {
        const auto nodeId = queue[i];
        if (deadNodes.contains(nodeId) || !nodeTypes.contains(nodeId)) { continue; }
        deadNodes.insert(nodeId);
        for (const auto &box : outgoing.value(nodeId)) { markDead(box.get()); }
    }
    return {deadNodes, deadEdges};
}

inline UntakenBranch findUntakenBranch(const QHash<QString, QString> &nodeTypes,
                                       const QJsonArray &edges, // json-boundary: legacy JSON edge array overload
                                       const std::function<EdgeRuntimeState(const QString &)> &edgeState) {
    schema::Rows<schema::GraphEdge> typed;
    auto transient = typed.transient();
    for (const auto &value : edges) {
        transient.push_back(schema::Box<schema::GraphEdge>{schema::GraphEdge::fromJson(value.toObject())});
    }
    return findUntakenBranch(nodeTypes, transient.persistent(), edgeState);
}
}
