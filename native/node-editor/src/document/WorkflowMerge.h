#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QJsonArray>  // json-boundary: legacy JSON merge bridge
#include <QJsonObject> // json-boundary: legacy JSON merge bridge
#include <QList>
#include <QString>

namespace nodetool::node_editor {
// One remote value the local draft refused, as web/src/stores/documentMerge.ts
// reports it. kind is "node", "edge" or "document". reason is "edited",
// "deleted", "dangling" or "replaced". external is null for a remote delete.
struct GraphMergeConflict {
    QString kind;
    QString id;
    QString label;
    QString reason;
    QJsonValue external; // json-boundary: conflict diff payload
    QJsonValue local;    // json-boundary: conflict diff payload
};

struct MergeOpTouch {
    QString tool;
    QString nodeId;
    QString edgeId;
};

struct TypedGraphMergeResult {
    schema::Graph graph;
    QList<GraphMergeConflict> conflicts;
};

struct TypedSnapshotMergeResult {
    schema::WorkflowResponse snapshot;
    QList<GraphMergeConflict> conflicts;
};

struct GraphMergeResult {
    QJsonObject graph; // json-boundary: legacy JSON merge output
    QList<GraphMergeConflict> conflicts;
};

// Typed three-way merge over immutable schema::Graph / schema::WorkflowResponse.
[[nodiscard]] TypedGraphMergeResult mergeWorkflowGraphsTyped(const schema::Graph& base,
                                                             const schema::Graph& local,
                                                             const schema::Graph& remote,
                                                             const QList<MergeOpTouch>& ops);

[[nodiscard]] TypedSnapshotMergeResult mergeWorkflowSnapshotsTyped(const schema::WorkflowResponse& base,
                                                                   const schema::WorkflowResponse& local,
                                                                   const schema::WorkflowResponse& remote,
                                                                   const QList<MergeOpTouch>& ops);

// Three-way merge of persisted graphs, matching mergeWorkflowDocuments in
// web/src/stores/workflowMerge.ts. Nodes and edges merge by ID. A node's
// position, its data group and its remaining fields merge separately. Where
// both sides changed a slot the local draft wins, and the remote value is a
// conflict only when an op touched that unit. Empty ops mean a whole-document
// replacement: the local graph is kept with one "replaced" conflict.
// Unknown members survive from whichever side won their slot.
[[nodiscard]] GraphMergeResult mergeWorkflowGraphs(const QJsonObject& base, const QJsonObject& local, // json-boundary: legacy JSON merge bridge
                                                   const QJsonObject& remote, const QJsonArray& ops); // json-boundary: legacy JSON merge bridge

// Merges workflow snapshots. The graph merges as above. Other root members
// merge per key, with the local draft winning a contest. The result carries the
// remote revision (updated_at and etag).
[[nodiscard]] GraphMergeResult mergeWorkflowSnapshots(const QJsonObject& base, const QJsonObject& local, // json-boundary: legacy JSON merge bridge
                                                      const QJsonObject& remote, const QJsonArray& ops); // json-boundary: legacy JSON merge bridge
} // namespace nodetool::node_editor
