#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QHash>
#include <QJsonArray> // json-boundary: legacy JSON facade
#include <QJsonObject> // json-boundary: legacy JSON facade
#include <QObject>
#include <QPointF>
#include <QStringList>
#include <QUndoStack>
#include <memory>
#include <optional>
#include <vector>

namespace nodetool::node_editor {
class OptimisticWorkflowSession;
struct EditResult {
    bool ok = false;
    QString error;
    QJsonObject idMap; // json-boundary: command result ID map
    explicit operator bool() const { return ok; }
};

// Canonical protocol document, never QtNodes scene JSON. Unknown members are retained.
// Commands: batch(commands), addNode(node), addEdge(edge), removeNodes(ids),
// addLink(link), linkNodes(ids: exactly two[,id,label,kind]), removeLink(id),
// insertReroute(id,position:{x,y}) returns idMap.reroute/idMap.upstreamEdge,
// reconnectEdge(id,connection: {source,target,sourceHandle,targetHandle}),
// removeEdge(id), moveNodes(positions: {id: {x,y}}), setProperty(id,name,value),
// setDisabled(ids,disabled) expands groups to runnable descendants, setNodeField(id,field,value), paste(fragment,offset).
// groupNodes(ids[,id,title,sizes: {id: {width,height}}]) returns idMap.group, ungroupNodes(ids) removes
// frames and promotes children, detachNodes(ids) keeps frames. Group sizes are
// measured finite positive dimensions used only for bounds. renameNode(id,title)
// writes group data.headline or ordinary ui_properties.title. setComment(id,value)
// accepts markdown or Lexical JSON. moveNodes uses relative coordinates unless
// space:"absolute" is supplied. Imported nested groups remain supported.
// addDynamicInput(id,name[,type,value]), addDynamicOutput(id,name,type),
// renameDynamicInput/Output(id,name,newName), removeDynamicInput/Output(id,name).
// Thread affinity: UI / main thread only.
class WorkflowDocument final : public QObject {
    Q_OBJECT
public:
    explicit WorkflowDocument(QObject* parent = nullptr);

    // Typed domain API.
    void setTypedNodeMetadata(QHash<QString, schema::NodeMetadata> metadata);
    [[nodiscard]] const QHash<QString, schema::NodeMetadata>& typedMetadata() const { return metadata_; }
    [[nodiscard]] EditResult loadTyped(const schema::WorkflowResponse& workflow);
    void reconcileTypedMetadata(const schema::WorkflowResponse& workflow);
    [[nodiscard]] const schema::WorkflowResponse& typedSnapshot() const;
    [[nodiscard]] const QString& workflowId() const { return workflow_.id; }
    [[nodiscard]] const QString& workflowName() const { return workflow_.name; }
    [[nodiscard]] QString projectId() const { return workflow_.project_id().value_or(QString{}); }
    [[nodiscard]] const schema::Graph& typedGraph() const;
    [[nodiscard]] const std::vector<schema::Box<schema::GraphNode>>& typedNodes() const { return nodeValues_; }
    [[nodiscard]] const std::vector<schema::Box<schema::GraphEdge>>& typedEdges() const { return edgeValues_; }
    [[nodiscard]] const schema::GraphNode* typedNode(const QString& id) const;
    [[nodiscard]] schema::Graph copyTyped(const QStringList& ids) const;
    [[nodiscard]] EditResult moveNodesTyped(const QHash<QString, QPointF>& positions, bool absolute = false, const QString& label = {});
    [[nodiscard]] EditResult addNodeTyped(schema::GraphNode node, const QString& label = {});
    [[nodiscard]] EditResult addEdgeTyped(schema::GraphEdge edge, const QString& label = {});

    // Canonical NodeMetadata entries (node_type, properties, outputs). Session state,
    // outside undo. Missing metadata refuses new connections, preserving imports.
    void setNodeMetadata(const QJsonArray& metadata); // json-boundary: legacy JSON facade
    void applyPropertyDefaults(const QHash<QString, QJsonObject>& defaults); // json-boundary: opaque property default values
    [[nodiscard]] EditResult load(const QJsonObject& workflow); // json-boundary: JSON workflow boundary
    void reconcileMetadata(const QJsonObject& workflow); // json-boundary: JSON workflow boundary
    [[nodiscard]] EditResult loadJson(const QByteArray& json);
    [[nodiscard]] QJsonObject snapshot() const; // json-boundary: JSON workflow boundary
    [[nodiscard]] qsizetype nodeCount() const { return static_cast<qsizetype>(nodeValues_.size()); }
    [[nodiscard]] bool hasLegacyNodes() const { return legacyNodeCount_ > 0; }
    [[nodiscard]] QJsonObject graph() const; // json-boundary: legacy JSON facade
    [[nodiscard]] QJsonArray nodes() const; // json-boundary: legacy JSON facade
    [[nodiscard]] QJsonArray edges() const; // json-boundary: legacy JSON facade
    [[nodiscard]] QJsonObject node(const QString& id) const; // json-boundary: legacy JSON facade
    [[nodiscard]] QJsonObject copy(const QStringList& ids) const; // json-boundary: clipboard fragment boundary
    [[nodiscard]] EditResult applyCommand(const QJsonObject& command, const QString& label = {}); // json-boundary: JSON command boundary
    [[nodiscard]] EditResult duplicate(const QStringList& ids);
    [[nodiscard]] bool isReadOnly() const { return !readOnlyReason_.isEmpty(); }
    [[nodiscard]] QString readOnlyReason() const { return readOnlyReason_; }
    QUndoStack* undoStack() { return &undo_; }
    const QUndoStack* undoStack() const { return &undo_; }

    // Live-op mode (D4 §3): binds an in-process OptimisticWorkflowSession when
    // the active Documents backend advertises supportsLiveOps(). Offline --file
    // scratch mode and NODETOOL_DAEMON=0 hosts leave this null and keep QUndoStack.
    // Guarded by a weak lifetime token so a destroyed session is never dereferenced (CPP-156).
    void setLiveSession(OptimisticWorkflowSession* session) noexcept;
    [[nodiscard]] OptimisticWorkflowSession* liveSession() const noexcept;
    [[nodiscard]] bool isLiveMode() const noexcept;
    [[nodiscard]] bool canUndo() const noexcept;
    [[nodiscard]] bool canRedo() const noexcept;
    [[nodiscard]] int undoDepth() const noexcept;
    [[nodiscard]] int redoDepth() const noexcept;
    [[nodiscard]] EditResult applyDeltaJson(std::string_view deltaJson);
    [[nodiscard]] std::string buildNodeTypeContractsJson(const QStringList& nodeTypes = {}) const;
public slots:
    void undo();
    void redo();
signals:
    void replaced();
    void changed();
private:
    friend class DocumentEdit;
    friend class NodeDeltaEdit;
    friend class EdgeDeltaEdit;
    void appendEdge(const schema::Box<schema::GraphEdge>& value);
    void popEdge();
    void rebuildGraph();
    void flushGraph() const;
    void writeNode(const QString& id, const std::optional<schema::Box<schema::GraphNode>>& value);
    void restoreGraph(const schema::Graph& value);
    mutable schema::WorkflowResponse workflow_;
    std::vector<schema::Box<schema::GraphNode>> nodeValues_;
    std::vector<schema::Box<schema::GraphEdge>> edgeValues_;
    QHash<QString, qsizetype> edgeIndices_;
    QHash<QString, QList<qsizetype>> outgoing_;
    QHash<QString, qsizetype> nodeIndices_;
    qsizetype legacyNodeCount_ = 0;
    // Graph projection into workflow_.graph is materialized lazily on snapshot reads.
    mutable bool graphDirty_ = false;
    QHash<QString, schema::NodeMetadata> metadata_;
    std::optional<QJsonObject> readOnlySnapshot_; // json-boundary: preserves malformed read-only import verbatim
    QString readOnlyReason_;
    QUndoStack undo_;
    // Non-owning pointer guarded by liveSessionAlive_; UI thread only (CPP-156).
    OptimisticWorkflowSession* liveSession_ = nullptr;
    std::weak_ptr<const void> liveSessionAlive_;
    bool applyingLiveDelta_ = false;
};
}
