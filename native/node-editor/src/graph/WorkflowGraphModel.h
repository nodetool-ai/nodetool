#pragma once
#include <QHash>
#include <QJsonArray> // json-boundary: legacy JSON facade and document command payloads
#include <QJsonObject> // json-boundary: legacy JSON facade and document command payloads
#include <QPointF>
#include <QRectF>
#include "CardBodies.h"
#include "NodeLayout.h"
#include "CardMedia.h"
#include "RerouteTypes.h"
#include "../model/generated/NodeEditorSchema.h"
#include <optional>
#include <unordered_map>
#include <QSize>
#include <QPointer>
#include <QImage>
#include <QSet>
#include <QElapsedTimer>
#include <QTimer>
#include "../run/NodeRuntimeModel.h"
#include "../run/UntakenBranch.h"
#include "../run/ValidationIssues.h"
#include <qtnodes/AbstractGraphModel.hpp>
#include <functional>
namespace nodetool {
// Presentation only. The host commits through WorkflowDocument, then projects
// its snapshot. A projection of the same workflow, catalog and read-only state
// diffs against the previous one and emits the fine-grained QtNodes signals,
// so unchanged node items and their cached layouts survive. Other projections
// emit modelReset(). UI thread only.
class WorkflowGraphModel final : public QtNodes::AbstractGraphModel {
  Q_OBJECT
public:
  explicit WorkflowGraphModel(QObject *parent = nullptr);
  void projectTyped(const node_editor::schema::Graph &graph, const QString &workflowId = {},
                    const QVector<node_editor::schema::NodeMetadata> &catalog = {}, bool readOnly = false);
  void projectTyped(const node_editor::schema::WorkflowResponse &snapshot,
                    const QVector<node_editor::schema::NodeMetadata> &catalog = {}, bool readOnly = false);
  void project(const QJsonObject &snapshot, const QJsonArray &catalog = {}, // json-boundary: legacy JSON projection facade
               bool readOnly = false);
  // The next projection resets the scene, as for a replaced document.
  void resetOnNextProjection() { projected_ = false; }
  std::function<bool(const QJsonObject &)> commit; // json-boundary: document command dispatch
  std::function<bool(const QJsonObject &)> validateConnection; // json-boundary: edge validation bridge
  void setRuntimeModel(node_editor::NodeRuntimeModel *runtime);
  node_editor::NodeRuntimeState runtimeState(QtNodes::NodeId id) const;
  bool runtimeConnected() const;
  node_editor::EdgeRuntimeState runtimeEdgeState(QtNodes::ConnectionId id) const;
  // The web's flow animation: the edge reported message_sent or its source node
  // is starting or running. Control edges never animate.
  bool runtimeWireFlowing(QtNodes::ConnectionId id) const;
  // An Agent control edge (ControlEdge.tsx): drawn amber and dashed from the bottom of
  // the controller to the top of the controlled node.
  bool isControlWire(QtNodes::ConnectionId id) const;
  // Canonical ports and connections survive even when their body renders no handle.
  bool portVisible(QtNodes::NodeId id, QtNodes::PortType side, QtNodes::PortIndex index) const;
  bool wireVisible(QtNodes::ConnectionId id) const;
  int stackingOrder(QtNodes::NodeId id) const { return stackingOrder_.value(id); }
  const QHash<QtNodes::NodeId, int> &stackingOrder() const { return stackingOrder_; }
  QHash<QtNodes::NodeId, QPointF> nodePositions() const { return positions_; }
  const QSet<QtNodes::NodeId> &groupIds() const { return groupIds_; }
  // Items an If or Switch left unexecuted in the selected run, from edge updates.
  node_editor::UntakenBranch untakenBranch() const;
  void setRuntimePreview(const QString &nodeId, const QImage &image);
  QImage runtimePreview(QtNodes::NodeId id) const;
  // Writes the media ratio a hand-set size is for into ui, so the size holds
  // until the card shows media of another ratio.
  void markHandSized(QtNodes::NodeId id, QJsonObject &ui) const; // json-boundary: legacy JSON facade
  void markHandSizedTyped(QtNodes::NodeId id, node_editor::schema::GraphNodeUiProperties &ui) const;
  QString parentResourceId(QtNodes::NodeId id) const;
  const node_editor::schema::GraphNode *typedNode(QtNodes::NodeId id) const;
  const node_editor::schema::NodeMetadata *typedMetadata(QtNodes::NodeId id) const;
  const node_editor::schema::Rows<node_editor::schema::GraphEdge> &typedEdges() const { return edges_; }
  QVector<PortDescriptor> typedPorts(QtNodes::NodeId id, QtNodes::PortType type) const;
  node_editor::schema::GraphNodeUiProperties typedUiProperties(QtNodes::NodeId id) const;
  std::optional<node_editor::schema::GraphEdge> typedEdge(QtNodes::ConnectionId id) const;
  std::optional<node_editor::schema::GraphEdge> typedEdgeRecord(QtNodes::ConnectionId id) const;
  QString portName(QtNodes::NodeId id, QtNodes::PortType side, QtNodes::PortIndex index) const;
  node_editor::schema::PropertyTypeMetadata portTypeMetadata(QtNodes::NodeId id, QtNodes::PortType side, QtNodes::PortIndex index) const;
  bool portIsCollect(QtNodes::NodeId id, QtNodes::PortType side, QtNodes::PortIndex index) const;
  bool portIsControl(QtNodes::NodeId id, QtNodes::PortType side, QtNodes::PortIndex index) const;
  // A status alone changes no card size. The web shows no status text on a card.
  bool hasRuntimeOutput(QtNodes::NodeId id) const;
  // The image value leaving a node's output handle: its run result, or the
  // value an Image constant or Image input holds. Null when none is known.
  QJsonValue upstreamImage(const QString &node, const QString &handle) const; // json-boundary: dynamic media ref / runtime output value
  // Whether the card shows its running ring. A change between running and idle
  // shows once it holds for runningDelayMs, so a burst of short preview runs
  // does not flicker the ring.
  bool runningShown(QtNodes::NodeId id) const { return runningShown_.contains(resourceId(id)); }
  static constexpr int runningDelayMs = 300;
  void setCanvasMediaNodes(const QSet<QString> &nodes);
  // Nodes currently running inside the active realtime LiveSession (WP20).
  void setLiveNodes(const QSet<QString> &nodes);
  bool isLiveNode(QtNodes::NodeId id) const { return liveNodes_.contains(resourceId(id)); }
  // Playback clock from LiveSessionState for live music cards (e.g. StepSequencer playhead).
  void setLivePlaybackClock(bool playing, double streamSeconds);
  bool livePlaying() const { return livePlaying_; }
  double liveStreamSeconds() const { return liveStreamSeconds_; }
  // Lightweight live cable telemetry keyed by (sourceNodeResourceId, sourceHandle).
  // Updates dirty only edge items and live wire pills — never triggers card layouts.
  struct LiveEdgeValue {
    enum class Kind : quint8 { Control = 0, Audio = 1 };
    Kind kind = Kind::Control;
    float value = 0.0f;
    float peak = 0.0f;
    float rms = 0.0f;
    bool operator==(const LiveEdgeValue &) const = default;
  };
  void setLiveWireValues(const QHash<QPair<QString, QString>, LiveEdgeValue> &values);
  void clearLiveWireValues();
  bool hasLiveWireValues() const { return !liveWireValues_.isEmpty(); }
  std::optional<LiveEdgeValue> liveEdgeValue(QtNodes::ConnectionId id) const;
  QString edgeSourceHandle(QtNodes::ConnectionId id) const;
  QString edgeTargetHandle(QtNodes::ConnectionId id) const;
  // The secrets the account has set. Until `known`, no card warns about a
  // missing key, as useApiKeyValidation waits for the credential check.
  // The node keyboard navigation has reached (web NodeFocusStore): drawn with
  // a dashed warning edge and a "Focused" badge. History keeps the last 20.
  QString focusedNode() const { return focusedNode_; }
  void setFocusedNode(const QString &resourceId);
  // Steps back to the previously focused node. False when there is none.
  bool focusBack();
  qsizetype focusHistorySize() const { return focusHistory_.size(); }
  // The handle of the focused node that Tab has reached (web HandleTooltip's
  // tabIndex=0 wrapper). Enter opens the keyboard connection picker for it.
  // A focus change to another node clears it.
  struct FocusedHandle { QtNodes::PortType side = QtNodes::PortType::None; QString name; };
  const FocusedHandle &focusedHandle() const { return focusedHandle_; }
  void setFocusedHandle(QtNodes::PortType side, const QString &name);
  // Moves the handle focus to the next (or previous) visible handle of the
  // focused node: inputs top to bottom, then outputs. False at either end,
  // which clears the handle focus, as Tab leaves the node's handles.
  bool focusNextHandle(bool backwards);
  // `secretKeys` lists every secret the server knows, configured or not.
  void setConfiguredSecrets(const QStringList &keys, bool known, const QStringList &secretKeys = {});
  // Active preflight validation issues keyed by node id (from job_update.validation_issues).
  void setValidationIssues(const QVector<node_editor::FieldValidationIssue> &issues);
  void clearValidationIssues();
  void clearNodeValidationIssue(const QString &nodeId, const QString &property = {});
  QVector<node_editor::FieldValidationIssue> nodeValidationIssues(const QString &nodeId) const {
    return validationIssues_.value(nodeId);
  }
  // Thumbnails and load states of the media values cards show, from CardMediaLoader.
  void setCardMedia(const QString &nodeId, const QString &property, int index, const CardMediaItem &item);
  void clearCardMedia();
  QRectF canvasPlaybackRect(QtNodes::NodeId id) const;
  // Card-local result bounds used by the raster/text painter, before image
  // aspect fitting. Empty for invalid, collapsed, group, comment or reroute nodes.
  QRectF canvasResultRect(QtNodes::NodeId id) const;
  // Card layouts built since construction; unchanged cards reuse theirs.
  quint64 layoutBuildCount() const { return layoutBuilds_; }
signals:
  void projectionAboutToChange();
  // Emitted after every projection, after modelReset() or the incremental signals.
  void projectionChanged();
  // The shown run changed as a whole: a run switch, a reset, a connection or a
  // terminal status. Listeners refresh every card.
  void runtimeChanged();
  // One node's run state changed. Its card is already invalidated through nodeUpdated.
  void runtimeNodeChanged(QtNodes::NodeId id);
  // One wire's run state changed: its flow, status or item counter.
  void runtimeEdgeChanged(QtNodes::ConnectionId id);
  // Live session stream clock or play/pause state changed (for StepSequencer playhead repaint).
  void liveClockChanged();
  // Live cable signal values changed (dirties wire items and live cable pills only).
  void liveWireValuesChanged();
public:
  QString resourceId(QtNodes::NodeId id) const;
  QtNodes::NodeFlags nodeFlags(QtNodes::NodeId) const override {
    return readOnly_ ? QtNodes::NodeFlag::Locked : QtNodes::NodeFlag::NoFlags;
  }
  // Geometry and row content of the node card, rebuilt when the document changes.
  const NodeLayout &layout(QtNodes::NodeId id) const;
  QJsonObject metadata(QtNodes::NodeId id) const; // json-boundary: legacy JSON facade
  bool isGroup(QtNodes::NodeId id) const;
  bool isComment(QtNodes::NodeId id) const;
  bool isReroute(QtNodes::NodeId id) const;
  QString rerouteHandleType(QtNodes::NodeId id) const;
  QString effectiveSourceType(QtNodes::NodeId id, QtNodes::PortIndex port) const;
  QColor wirePortColor(QtNodes::ConnectionId id, QtNodes::PortType side) const;
  int depth(QtNodes::NodeId id) const { return depths_.value(id); }
  QJsonObject nodeSnapshot(QtNodes::NodeId id) const; // json-boundary: legacy JSON facade
  QJsonArray edgeSnapshot() const; // json-boundary: legacy JSON facade
  QVariantMap inlineDescriptor(QtNodes::NodeId id, const QString &name) const;
  QRectF inlineFieldRect(QtNodes::NodeId id, const QString &name) const;
  // The Resize Image lock links width and height. Like the web's lock it is view
  // state: it stores the aspect ratio at the moment it closes and never enters
  // the document.
  bool dimensionsLinked(QtNodes::NodeId id) const { return dimensionLinks_.contains(resourceId(id)); }
  void setDimensionsLinked(QtNodes::NodeId id, bool linked);
  // The Before/After and Mask preview tabs are view state too, as the web
  // bodies' useState, and never enter the document or undo.
  void setPreviewTab(QtNodes::NodeId id, const QString &tab);
  // Opens or closes one item of a List Generator card. View state, not part of the document.
  void toggleListItem(QtNodes::NodeId id, int index);
  // The command that writes a property, with the linked other dimension in the
  // same batch so one undo step reverts both.
  QJsonObject propertyCommand(QtNodes::NodeId id, const QString &name, const QJsonValue &value) const; // json-boundary: document command payload
  // DataframeProperty.tsx's Add column: appends the first free "Column N" as a string column.
  QJsonObject addDataframeColumnCommand(QtNodes::NodeId id, const QString &name) const; // json-boundary: document command payload
  // The edge batch a Crop body control makes (see isCropControl), empty when
  // the crop stays the same.
  QJsonObject cropControlCommand(QtNodes::NodeId id, const QString &name, const QVariant &value) const; // json-boundary: document command payload
  // Applies a Crop or Painter body control (see isCardControl). A Crop
  // aspect becomes the body tab and changed edges commit as one step. A
  // Painter control changes the card's tool state.
  void setCardControl(QtNodes::NodeId id, const QString &name, const QVariant &value);
  PainterView painterView(QtNodes::NodeId id) const;
  // PainterBody's tool buttons: "painterTool" with "brush" or "eraser",
  // "painterUndo", "painterRedo" and "painterClear".
  void painterAction(QtNodes::NodeId id, const QString &action, const QString &value = {});
  // LayerRow and Add another layer: compositorAdd, compositorVisible and
  // compositorDelete, each one undo step.
  void compositorAction(QtNodes::NodeId id, const QString &action, int index);
  // Lays a finished stroke, drawn at full alpha on a canvas-sized image, on
  // the mask and writes mask_data as one undo step.
  void finishPaintStroke(QtNodes::NodeId id, const QImage &stroke);
  // The media drop zone row under a card-local point, or -1.
  int dropZoneAt(QtNodes::NodeId id, const QPointF &point) const;
  bool readOnly() const { return readOnly_; }
  QJsonObject uiProperties(QtNodes::NodeId id) const { return typedUiProperties(id).toJson(); } // json-boundary: legacy JSON facade
  QVector<QtNodes::NodeId> descendants(QtNodes::NodeId id) const;
  void moveDescendants(const QHash<QtNodes::NodeId, QPointF> &before);
  QJsonValue comment(QtNodes::NodeId id) const; // json-boundary: comment markdown or Lexical JSON payload
  bool bypassed(QtNodes::NodeId id) const;
  bool collapsed(QtNodes::NodeId id) const;
  using QtNodes::AbstractGraphModel::portData;
  QtNodes::NodeId newNodeId() override;
  std::unordered_set<QtNodes::NodeId> allNodeIds() const override;
  std::unordered_set<QtNodes::ConnectionId>
      allConnectionIds(QtNodes::NodeId) const override;
  std::unordered_set<QtNodes::ConnectionId>
      connections(QtNodes::NodeId, QtNodes::PortType,
                  QtNodes::PortIndex) const override;
  bool connectionExists(QtNodes::ConnectionId) const override;
  QtNodes::NodeId addNode(QString const type = {}) override;
  bool connectionPossible(QtNodes::ConnectionId) const override;
  void addConnection(QtNodes::ConnectionId) override;
  bool nodeExists(QtNodes::NodeId) const override;
  QVariant nodeData(QtNodes::NodeId, QtNodes::NodeRole) const override;
  bool setNodeData(QtNodes::NodeId, QtNodes::NodeRole, QVariant) override;
  QVariant portData(QtNodes::NodeId, QtNodes::PortType, QtNodes::PortIndex,
                    QtNodes::PortRole) const override;
  bool setPortData(QtNodes::NodeId, QtNodes::PortType, QtNodes::PortIndex,
                   QVariant const &, QtNodes::PortRole) override {
    return false;
  }
  bool deleteConnection(QtNodes::ConnectionId) override;
  bool deleteNode(QtNodes::NodeId) override;
  QJsonObject edge(QtNodes::ConnectionId) const; // json-boundary: legacy JSON facade
  QJsonArray ports(QtNodes::NodeId, QtNodes::PortType) const; // json-boundary: legacy JSON facade

private:
  QHash<QtNodes::NodeId, int> stackingOrder_;
  QSet<QtNodes::NodeId> groupIds_;
  void deriveProjection(const node_editor::schema::Rows<node_editor::schema::GraphNode> &rawNodes);
  void invalidateNode(QtNodes::NodeId id);
  QHash<QtNodes::NodeId, node_editor::schema::Box<node_editor::schema::GraphNode>> nodes_;
  QHash<QString, QtNodes::NodeId> ids_;
  node_editor::schema::Rows<node_editor::schema::GraphEdge> edges_;
  QVector<node_editor::schema::NodeMetadata> catalog_;
  QHash<QString, node_editor::schema::NodeMetadata> catalogMap_;
  // Catalog positions by node type, so card queries skip a scan of thousands of entries.
  QHash<QString, int> catalogIndex_;
  const node_editor::schema::NodeMetadata *catalogEntry(const QString &type) const;
  // Edges that touch each resource id, which its ports and layout read.
  QHash<QString, QVector<node_editor::schema::GraphEdge>> incident_;
  QString workflowId_;
  bool projected_ = false;
  mutable quint64 layoutBuilds_ = 0;
  mutable QHash<QtNodes::NodeId, QVector<PortDescriptor>> inputs_, outputs_;
  mutable QHash<QtNodes::NodeId, NodeLayout> layouts_;
  QHash<QtNodes::NodeId, std::unordered_set<QtNodes::ConnectionId>> adjacency_;
  QPointer<node_editor::NodeRuntimeModel> runtime_;
  QHash<QString, QImage> previews_;
  QHash<QString, ImageHistogram> histograms_;
  QHash<QString, PainterView> painters_;
  // Each Painter's mask_data and its decoded image, so a layout decodes once.
  mutable QHash<QString, std::pair<QString, QImage>> paintMasks_;
  QImage paintMask(const QString &resource, const QJsonObject &data) const; // json-boundary: dynamic node data map
  void writePaintMask(QtNodes::NodeId id, const QString &mask, const QImage &image);
  QSet<QString> canvasMediaNodes_;
  QSet<QString> liveNodes_;
  bool livePlaying_ = false;
  double liveStreamSeconds_ = 0.0;
  QHash<QPair<QString, QString>, LiveEdgeValue> liveWireValues_;
  QSet<QString> configuredSecrets_;
  bool secretsKnown_ = false;
  QSet<QString> secretKeys_;
  QString focusedNode_;
  QStringList focusHistory_;
  FocusedHandle focusedHandle_;
  // How many input nodes carry each name, for InputNodeNameWarning.tsx.
  QHash<QString, int> inputNames_;
  QHash<QString, QVector<node_editor::FieldValidationIssue>> validationIssues_;
  CardMediaStore cardMedia_;
  // The width / height ratio of the media a card shows, or 0 when it shows none
  // or its size is not known yet.
  double mediaRatio(QtNodes::NodeId id) const;
  // A hand-set card height holds while the card shows the media it was set for.
  bool authoredHeightApplies(QtNodes::NodeId id, const node_editor::schema::GraphNodeUiProperties &ui) const;
  // The media ratio a saved card height without a fit key was first seen with.
  mutable QHash<QtNodes::NodeId, double> legacyMediaFit_;
  // Rebuilds the cards that show the image leaving this node.
  void refreshSourceReaders(const QString &node);
  void refreshRuntimeNode(const QString &id);
  void trackRunning(const QString &id);
  void settleRunning();
  QSet<QString> runningShown_;
  // The nodes whose live running state differs from the shown one, with the
  // runningClock_ time of the change.
  QHash<QString, qint64> runningSince_;
  QElapsedTimer runningClock_;
  // A member. It fires when the earliest pending change has held.
  QTimer runningTimer_;
  QHash<QString, double> dimensionLinks_;
  QHash<QString, QString> previewTabs_;
  QHash<QString, QSet<int>> expandedListItems_;
  // Names Set Variable nodes publish, read by the Prompt and Get Variable bodies.
  QStringList graphVariables_;
  QHash<QtNodes::NodeId, QPointF> positions_;
  QHash<QtNodes::NodeId, int> depths_;
  QHash<QtNodes::NodeId, QVector<QtNodes::NodeId>> children_;
  ForwardDisplayTypes displayTypes_;
  std::unordered_map<QtNodes::ConnectionId, node_editor::schema::GraphEdge> edgeByConnection_;
  bool readOnly_ = false;
  QtNodes::NodeId next_ = 0;
};
} // namespace nodetool
