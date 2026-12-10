#include "WorkflowMerge.h"
#include <QHash>
#include <QSet>
#include <algorithm>
#include <immer/flex_vector_transient.hpp>
#include <optional>
#include <utility>

// Port of mergeByUnits (web/src/stores/documentMerge.ts) with the workflow
// adapter (web/src/stores/workflowMerge.ts) and mergeGraphLinks
// (packages/protocol/src/graph-links.ts). The web merges ReactFlow nodes, whose
// `data` bundles the graph node's properties, dynamic slots and the display
// fields of ui_properties. The same grouping is applied to persisted nodes here.
namespace nodetool::node_editor {
namespace {
const QStringList dataNodeKeys{"data", "dynamic_properties", "dynamic_outputs", "dynamic_inputs",
                               "dynamic_output_correlation"};
// graphNodeToReactFlowNode copies these ui_properties into ReactFlow node data.
const QStringList dataUiKeys{"title", "color", "collapsed", "bypassed", "selectable", "model_id", "endpoint_id",
                             "selected_generation", "selected_generations", "setup_step_id", "exposed_inputs",
                             "exposed_inputs_labeled", "exposed_inputs_hidden"};

QString edgeKey(const schema::GraphEdge& edge) {
    const auto id = edge.idOr();
    if (!id.isEmpty()) { return id; }
    // Persisted edges carry IDs. A legacy edge without one is keyed by its connection.
    return edge.source + QLatin1Char('\n') + edge.sourceHandle + QLatin1Char('\n')
        + edge.target + QLatin1Char('\n') + edge.targetHandle;
}
QString nodeKey(const schema::GraphNode& node) { return node.id; }

QString edgeLabel(const schema::GraphEdge& edge) {
    return edge.source + QStringLiteral(" → ") + edge.target;
}
QString nodeLabel(const schema::GraphNode& node) {
    if (node.ui_properties.has_value() && node.ui_properties->value.has_value()) {
        const auto title = node.ui_properties->value->get().titleOr();
        if (!title.isEmpty()) { return title; }
    }
    return node.id;
}

template <typename T>
struct Slot {
    T value;
    bool contested = false;
};

// resolveSlot: a slot the draft never touched resolves to the remote value.
template <typename T>
Slot<T> resolveSlot(const T& base, const T& local, const T& remote) {
    if (local == remote) { return {local, false}; }
    if (local == base) { return {remote, false}; }
    if (remote == base) { return {local, false}; }
    return {local, true};
}

struct NodeParts {
    QJsonValue position = QJsonValue(QJsonValue::Undefined); // json-boundary: dynamic slot comparison
    QJsonObject data;                                        // json-boundary: dynamic slot comparison
    QJsonObject rest;                                        // json-boundary: dynamic slot comparison
};

NodeParts splitNode(const schema::GraphNode& typed) {
    const auto node = typed.toJson();
    NodeParts parts;
    parts.rest = node;
    for (const auto& key : dataNodeKeys) {
        if (node.contains(key)) {
            parts.data.insert(key, node.value(key));
            parts.rest.remove(key);
        }
    }
    if (node.value(QLatin1String("ui_properties")).isObject()) {
        auto ui = node.value(QLatin1String("ui_properties")).toObject();
        if (ui.contains(QLatin1String("position"))) {
            parts.position = ui.value(QLatin1String("position"));
            ui.remove(QLatin1String("position"));
        }
        QJsonObject display; // json-boundary: ui_properties display group
        for (const auto& key : dataUiKeys) {
            if (ui.contains(key)) {
                display.insert(key, ui.value(key));
                ui.remove(key);
            }
        }
        if (!display.isEmpty()) { parts.data.insert(QStringLiteral("ui_properties"), display); }
        parts.rest.insert(QStringLiteral("ui_properties"), ui);
    }
    return parts;
}

schema::GraphNode joinNode(const QJsonValue& position, const QJsonObject& data, const QJsonObject& rest) { // json-boundary: reconstruct merged node with extras
    auto node = rest;
    for (auto it = data.begin(); it != data.end(); ++it) {
        if (it.key() != QLatin1String("ui_properties")) { node.insert(it.key(), it.value()); }
    }
    const auto display = data.value(QLatin1String("ui_properties")).toObject();
    if (node.value(QLatin1String("ui_properties")).isObject() || !display.isEmpty() || !position.isUndefined()) {
        auto ui = node.value(QLatin1String("ui_properties")).toObject();
        for (auto it = display.begin(); it != display.end(); ++it) { ui.insert(it.key(), it.value()); }
        if (!position.isUndefined()) { ui.insert(QStringLiteral("position"), position); }
        node.insert(QStringLiteral("ui_properties"), ui);
    }
    return schema::GraphNode::fromJson(node);
}

Slot<schema::GraphNode> mergeNodeUnit(const schema::GraphNode& base,
                                      const schema::GraphNode& local,
                                      const schema::GraphNode& remote) {
    const auto b = splitNode(base), l = splitNode(local), r = splitNode(remote);
    const auto rest = resolveSlot(b.rest, l.rest, r.rest);
    const auto position = resolveSlot(b.position, l.position, r.position);
    const auto data = resolveSlot(b.data, l.data, r.data);
    return {joinNode(position.value, data.value, rest.value),
            rest.contested || position.contested || data.contested};
}

Slot<schema::GraphEdge> mergeEdgeUnit(const schema::GraphEdge& base,
                                      const schema::GraphEdge& local,
                                      const schema::GraphEdge& remote) {
    return resolveSlot(base, local, remote);
}

// The units each op touched (workflowMergeAdapter.unitsTouchedByOp).
struct Touches {
    QHash<QString, QSet<QString>> units;
    bool attributed = false;
    bool operator()(const QString& kind, const QString& id) const {
        // Ops no rule attributed merge by diff: every contested slot counts.
        return !attributed || units.value(kind).contains(id);
    }
};

QList<MergeOpTouch> decodeOps(const QJsonArray& ops) { // json-boundary: decode wire merge op log
    QList<MergeOpTouch> out;
    out.reserve(ops.size());
    const auto text = [](const QJsonObject& input, const char* key) { // json-boundary: decode wire merge op input
        const auto value = input.value(QLatin1String(key));
        return value.isString() ? value.toString() : QString{};
    };
    for (const auto& value : ops) {
        const auto op = value.toObject();
        const auto tool = op.value(QLatin1String("tool")).toString();
        const auto input = op.value(QLatin1String("input")).toObject();
        QString nodeId;
        for (const auto* key : {"id", "node_id", "source_node_id"}) {
            if (nodeId.isEmpty()) { nodeId = text(input, key); }
        }
        auto edgeId = text(input, "edge_id");
        if (edgeId.isEmpty()) { edgeId = text(input, "id"); }
        out.append({tool, nodeId, edgeId});
    }
    return out;
}

Touches touchesFor(const QList<MergeOpTouch>& ops) {
    Touches touches;
    const auto add = [&](const QString& kind, const QString& id) {
        touches.units[kind].insert(id);
        touches.attributed = true;
    };
    for (const auto& op : ops) {
        if (op.tool == QLatin1String("ui_add_node") || op.tool == QLatin1String("ui_delete_node")
            || op.tool == QLatin1String("ui_update_node_data") || op.tool == QLatin1String("ui_set_node_title")
            || op.tool == QLatin1String("ui_move_node")) {
            if (!op.nodeId.isEmpty()) { add(QStringLiteral("node"), op.nodeId); }
        } else if (op.tool == QLatin1String("ui_connect_nodes")) {
            // A new edge has no stable ID yet. The web attributes it to a synthetic one.
            add(QStringLiteral("edge"), op.edgeId.isEmpty() ? QStringLiteral("__new_edge__") : op.edgeId);
        } else if (op.tool == QLatin1String("ui_delete_edge")) {
            const auto edge = op.edgeId.isEmpty() ? op.nodeId : op.edgeId;
            if (!edge.isEmpty()) { add(QStringLiteral("edge"), edge); }
        }
    }
    return touches;
}

// mergeCollection: order follows the local draft, with remote-only units
// inserted at their remote index.
template <typename Unit, typename KeyFn, typename LabelFn, typename MergeFn>
schema::Rows<Unit> mergeRows(const QString& kind, KeyFn keyOf, LabelFn labelOf, MergeFn mergeUnitFn,
                             const schema::Rows<Unit>& baseUnits, const schema::Rows<Unit>& localUnits,
                             const schema::Rows<Unit>& remoteUnits, const Touches& touches,
                             QList<GraphMergeConflict>& conflicts) {
    struct Entry {
        schema::Box<Unit> box;
        qsizetype index = 0;
    };
    QHash<QString, Entry> base, remote;
    for (std::size_t i = 0; i < baseUnits.size(); ++i) {
        base.insert(keyOf(baseUnits[i].get()), {baseUnits[i], static_cast<qsizetype>(i)});
    }
    for (std::size_t i = 0; i < remoteUnits.size(); ++i) {
        remote.insert(keyOf(remoteUnits[i].get()), {remoteUnits[i], static_cast<qsizetype>(i)});
    }
    const auto addConflict = [&](const QString& id, const Unit& labelSource, const QJsonValue& external, // json-boundary: conflict diff payload
                                 const QString& reason, const QJsonValue& local) { // json-boundary: conflict diff payload
        conflicts.append({kind, id, labelOf(labelSource), reason, external, local});
    };
    QList<schema::Box<Unit>> result;
    QSet<QString> placed;
    for (const auto& localBox : localUnits) {
        const auto& local = localBox.get();
        const auto id = keyOf(local);
        const auto b = base.constFind(id);
        const auto r = remote.constFind(id);
        const bool localChanged = b == base.cend() || !(b->box.get() == local);
        if (r == remote.cend()) {
            if (b == base.cend()) {
                result.append(localBox); // Created locally. The server has never seen it.
                placed.insert(id);
                continue;
            }
            if (!localChanged) { continue; } // Remote delete of an untouched unit.
            if (touches(kind, id)) { addConflict(id, local, QJsonValue::Null, QStringLiteral("deleted"), local.toJson()); } // json-boundary: conflict diff payload
            result.append(localBox);
            placed.insert(id);
            continue;
        }
        if (b == base.cend()) {
            // Created on both sides. The local copy wins.
            if (!(local == r->box.get()) && touches(kind, id)) {
                addConflict(id, local, r->box.get().toJson(), QStringLiteral("edited"), local.toJson());
            }
            result.append(localBox);
            placed.insert(id);
            continue;
        }
        const bool remoteChanged = !(b->box.get() == r->box.get());
        if (!localChanged || !remoteChanged) {
            result.append(localChanged ? localBox : r->box);
            placed.insert(id);
            continue;
        }
        // Both sides changed it. Uncontested fields merge. A unit no op touched keeps
        // the local value silently.
        auto merged = mergeUnitFn(b->box.get(), local, r->box.get());
        result.append(schema::Box<Unit>{std::move(merged.value)});
        placed.insert(id);
        if (merged.contested && touches(kind, id)) {
            addConflict(id, local, r->box.get().toJson(), QStringLiteral("edited"), local.toJson());
        }
    }
    for (const auto& remoteBox : remoteUnits) {
        const auto& unit = remoteBox.get();
        const auto id = keyOf(unit);
        if (placed.contains(id)) { continue; }
        const auto b = base.constFind(id);
        if (b != base.cend()) {
            // Deleted locally. The deletion wins over a remote edit.
            if (!(b->box.get() == unit) && touches(kind, id)) {
                addConflict(id, unit, unit.toJson(), QStringLiteral("deleted"), QJsonValue(QJsonValue::Undefined)); // json-boundary: conflict diff payload
            }
            continue;
        }
        result.insert(std::min(remote.value(id).index, result.size()), remoteBox);
        placed.insert(id);
    }
    schema::Rows<Unit> rows;
    auto t = rows.transient();
    for (const auto& box : result) { t.push_back(box); }
    return t.persistent();
}

QSet<QString> linkIds(const std::optional<schema::List<schema::GraphLink>>& links) {
    QSet<QString> ids;
    if (!links.has_value()) { return ids; }
    for (const auto& link : *links) { ids.insert(link.id); }
    return ids;
}
// mergeGraphLinks: local links survive unless the remote deleted one the base
// had. Remote additions follow.
schema::List<schema::GraphLink> mergeLinks(const std::optional<schema::List<schema::GraphLink>>& base,
                                           const std::optional<schema::List<schema::GraphLink>>& local,
                                           const std::optional<schema::List<schema::GraphLink>>& remote) {
    const auto baseIds = linkIds(base), remoteIds = linkIds(remote), localIds = linkIds(local);
    schema::List<schema::GraphLink> merged;
    auto t = merged.transient();
    if (local.has_value()) {
        for (const auto& link : *local) {
            if (!baseIds.contains(link.id) || remoteIds.contains(link.id)) { t.push_back(link); }
        }
    }
    if (remote.has_value()) {
        for (const auto& link : *remote) {
            if (!baseIds.contains(link.id) && !localIds.contains(link.id)) { t.push_back(link); }
        }
    }
    return t.persistent();
}

// Root members outside the merge units merge per key. The local draft wins a contest.
QJsonObject mergeRootMembers(QJsonObject merged, const QJsonObject& base, const QJsonObject& local, // json-boundary: arbitrary root extras merge
                             const QJsonObject& remote, const QSet<QString>& skipped) { // json-boundary: arbitrary root extras merge
    QSet<QString> keys;
    for (const auto* side : {&base, &local, &remote}) {
        for (auto it = side->begin(); it != side->end(); ++it) { keys.insert(it.key()); }
    }
    for (const auto& key : keys) {
        if (skipped.contains(key)) { continue; }
        const auto slot = resolveSlot(base.value(key), local.value(key), remote.value(key));
        if (slot.value.isUndefined()) {
            merged.remove(key);
        } else {
            merged.insert(key, slot.value);
        }
    }
    return merged;
}
} // namespace

TypedGraphMergeResult mergeWorkflowGraphsTyped(const schema::Graph& base, const schema::Graph& local,
                                               const schema::Graph& remote, const QList<MergeOpTouch>& ops) {
    // A write with no ops (another client's autosave, a restore) replaces the document.
    if (ops.isEmpty()) {
        return {local, {{QStringLiteral("document"), QStringLiteral("document"), QStringLiteral("document"),
                         QStringLiteral("replaced"), remote.toJson(), local.toJson()}}};
    }
    const auto touches = touchesFor(ops);
    QList<GraphMergeConflict> conflicts;
    const auto edges = mergeRows(QStringLiteral("edge"), edgeKey, edgeLabel, mergeEdgeUnit,
                                 base.edges, local.edges, remote.edges, touches, conflicts);
    const auto nodes = mergeRows(QStringLiteral("node"), nodeKey, nodeLabel, mergeNodeUnit,
                                 base.nodes, local.nodes, remote.nodes, touches, conflicts);
    // Clear parent_id on surviving nodes whose parent group was deleted.
    QSet<QString> nodeIds;
    for (const auto& box : nodes) { nodeIds.insert(box.get().id); }
    schema::Rows<schema::GraphNode> cleanedNodes;
    {
        auto t = cleanedNodes.transient();
        for (const auto& box : nodes) {
            const auto& node = box.get();
            const auto parent = node.parent_idOr();
            if (!parent.isEmpty() && !nodeIds.contains(parent)) {
                auto updated = node;
                updated.parent_id.reset();
                updated.extras.remove(QLatin1String("parent_id"));
                t.push_back(schema::Box<schema::GraphNode>{std::move(updated)});
            } else {
                t.push_back(box);
            }
        }
        cleanedNodes = t.persistent();
    }
    // An edge whose endpoint no longer exists is dropped and listed.
    schema::Rows<schema::GraphEdge> connected;
    {
        auto t = connected.transient();
        for (const auto& box : edges) {
            const auto& edge = box.get();
            if (nodeIds.contains(edge.source) && nodeIds.contains(edge.target)) {
                t.push_back(box);
            } else {
                conflicts.append({QStringLiteral("edge"), edgeKey(edge), edgeLabel(edge), QStringLiteral("dangling"),
                                  QJsonValue::Null, QJsonValue(QJsonValue::Undefined)}); // json-boundary: conflict diff payload
            }
        }
        connected = t.persistent();
    }
    schema::Graph merged;
    merged.extras = mergeRootMembers(local.extras, base.extras, local.extras, remote.extras,
                                     {QStringLiteral("nodes"), QStringLiteral("edges"), QStringLiteral("links")});
    merged.nodes = std::move(cleanedNodes);
    merged.edges = std::move(connected);
    const auto mergedLinks = mergeLinks(base.links, local.links, remote.links);
    schema::List<schema::GraphLink> connectedLinks;
    {
        auto t = connectedLinks.transient();
        for (const auto& link : mergedLinks) {
            if (nodeIds.contains(link.source) && nodeIds.contains(link.target)) {
                t.push_back(link);
            }
        }
        connectedLinks = t.persistent();
    }
    if (!connectedLinks.empty() || local.links.has_value()) {
        merged.links = std::move(connectedLinks);
    } else {
        merged.links.reset();
    }
    return {std::move(merged), std::move(conflicts)};
}

TypedSnapshotMergeResult mergeWorkflowSnapshotsTyped(const schema::WorkflowResponse& base,
                                                     const schema::WorkflowResponse& local,
                                                     const schema::WorkflowResponse& remote,
                                                     const QList<MergeOpTouch>& ops) {
    if (ops.isEmpty()) {
        return {local, {{QStringLiteral("document"), QStringLiteral("document"), QStringLiteral("document"),
                         QStringLiteral("replaced"), remote.toJson(), local.toJson()}}};
    }
    const auto graphOf = [](const schema::WorkflowResponse& w) -> schema::Graph {
        return (w.graph.has_value() && w.graph->value.has_value()) ? w.graph->value->get() : schema::Graph{};
    };
    auto graphResult = mergeWorkflowGraphsTyped(graphOf(base), graphOf(local), graphOf(remote), ops);
    const auto baseJson = base.toJson(), localJson = local.toJson(), remoteJson = remote.toJson();
    auto mergedJson = mergeRootMembers(localJson, baseJson, localJson, remoteJson,
                                       {QStringLiteral("graph"), QStringLiteral("updated_at"), QStringLiteral("etag")});
    for (const auto* key : {"updated_at", "etag"}) {
        if (remoteJson.contains(QLatin1String(key))) {
            mergedJson.insert(QLatin1String(key), remoteJson.value(QLatin1String(key)));
        } else {
            mergedJson.remove(QLatin1String(key));
        }
    }
    auto merged = schema::WorkflowResponse::fromJson(mergedJson);
    merged.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{std::move(graphResult.graph)}};
    return {std::move(merged), std::move(graphResult.conflicts)};
}

GraphMergeResult mergeWorkflowGraphs(const QJsonObject& base, const QJsonObject& local, // json-boundary: legacy JSON merge bridge
                                     const QJsonObject& remote, const QJsonArray& ops) { // json-boundary: legacy JSON merge bridge
    if (ops.isEmpty()) {
        return {local, {{QStringLiteral("document"), QStringLiteral("document"), QStringLiteral("document"),
                         QStringLiteral("replaced"), remote, local}}};
    }
    auto result = mergeWorkflowGraphsTyped(schema::Graph::fromJson(base),
                                           schema::Graph::fromJson(local),
                                           schema::Graph::fromJson(remote),
                                           decodeOps(ops));
    return {result.graph.toJson(), std::move(result.conflicts)};
}

GraphMergeResult mergeWorkflowSnapshots(const QJsonObject& base, const QJsonObject& local, // json-boundary: legacy JSON merge bridge
                                        const QJsonObject& remote, const QJsonArray& ops) { // json-boundary: legacy JSON merge bridge
    if (ops.isEmpty()) {
        return {local, {{QStringLiteral("document"), QStringLiteral("document"), QStringLiteral("document"),
                         QStringLiteral("replaced"), remote, local}}};
    }
    auto result = mergeWorkflowSnapshotsTyped(schema::WorkflowResponse::fromJson(base),
                                              schema::WorkflowResponse::fromJson(local),
                                              schema::WorkflowResponse::fromJson(remote),
                                              decodeOps(ops));
    return {result.snapshot.toJson(), std::move(result.conflicts)};
}
} // namespace nodetool::node_editor
