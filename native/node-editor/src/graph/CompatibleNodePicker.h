#pragma once

#include <memory>
#include <optional>
#include <vector>
#include <QObject>
#include <QPointer>
#include <QJsonArray> // json-boundary: legacy catalog facade and command batch
#include <QJsonObject> // json-boundary: document command payload and dynamic property overrides
#include <QPointF>
#include <QHash>
#include <QVariantList>
#include <QVector>
#include <qtnodes/Definitions.hpp>
#include "CatalogSearch.h"
#include "model/generated/NodeEditorSchema.h"
#include <functional>
class QQmlEngine;
namespace nodetool {
class CanvasOverlay;
class QuickCanvas;
class WorkflowGraphModel;
class EditorSceneApi;
// A loose-wire choice produces one canonical add-node/add-edge document batch.
// UI thread only.
class CompatibleNodePicker final : public QObject {
  Q_OBJECT
  Q_PROPERTY(QVariantList rows READ rows NOTIFY changed)
  // The web wire-drop menus' fixed rows (OutputContextMenu.tsx, InputContextMenu.tsx).
  // They show only while the query is empty, above the ranked rows.
  Q_PROPERTY(QVariantList fixedRows READ fixedRows NOTIFY changed)
  Q_PROPERTY(QString query READ query NOTIFY changed)
  Q_PROPERTY(QString title READ title NOTIFY changed)
  Q_PROPERTY(bool active READ active NOTIFY changed)
  Q_PROPERTY(int generation READ generation NOTIFY changed)
  // A dynamic output's menu also deletes it (web OutputContextMenu.tsx:93-124, :622-630).
  Q_PROPERTY(bool canDeleteOutput READ canDeleteOutput NOTIFY changed)
  // Opened from a focused handle rather than a dropped wire.
  Q_PROPERTY(bool keyboard READ keyboard NOTIFY changed)
public:
  CompatibleNodePicker(WorkflowGraphModel &model, EditorSceneApi &scene,
                       QuickCanvas &canvas, QQmlEngine *engine,
                       QObject *parent = nullptr);
  ~CompatibleNodePicker() override;
  void setTypedCatalog(std::vector<node_editor::schema::NodeMetadata> catalog);
  void setCatalog(const QJsonArray &catalog); // json-boundary: legacy JSON facade
  QVariantList rows() const;
  QVariantList fixedRows() const;
  QString query() const { return query_; }
  QString title() const;
  int generation() const { return generation_; }
  void choose(const QString &key) { choose(key, generation_); }
  bool active() const { return active_; }
  bool keyboard() const { return keyboard_; }
  bool canDeleteOutput() const;
  // Create `type` beside `source`'s output and wire the output into `targetPort` as one document step.
  bool addConnected(QtNodes::NodeId source, const QString &outputName, const QString &type, const QString &targetPort);
  std::function<bool(const QJsonObject &)> applyCommand; // json-boundary: document command callback
  // The recent node types, most recent first. The loose-wire list ranks them first.
  std::function<QStringList()> recentTypes;
public slots:
  void open(QtNodes::NodeId node, QtNodes::PortType port,
            QtNodes::PortIndex index, const QPointF &position);
  void openBody(QtNodes::NodeId node, QtNodes::PortType port,
                QtNodes::PortIndex index, QtNodes::NodeId target,
                const QPointF &position);
  // KeyboardConnectionPicker.tsx: the handle's compatible ports on the nodes
  // already in the graph, then the catalog's nodes, and Disconnect when the
  // handle has wires. Opened with Enter on a Tab-focused handle.
  void openKeyboard(QtNodes::NodeId node, QtNodes::PortType port,
                    QtNodes::PortIndex index, const QPointF &position);
  void setQuery(const QString &query);
  void choose(const QString &key, int generation);
  void search(const QString &query, int generation);
  void dismiss(int generation);
  void deleteOutput(int generation);
  void cancel();
signals:
  void changed();
  void nodeCreated(const QString &id);
  // An AI row created a Code node wired to the handle. The host opens the chat with `draft`
  // (web useCodeGenFromHandle.ts opens the Code assistant dialog instead).
  void codeRequested(const QString &id, const QString &draft);
protected:
  bool eventFilter(QObject *object, QEvent *event) override;
private:
  WorkflowGraphModel &model_;
  EditorSceneApi &scene_;
  QuickCanvas &canvas_;
  QPointer<QQmlEngine> engine_;
  std::unique_ptr<CanvasOverlay> widget_;
  std::vector<node_editor::schema::NodeMetadata> catalog_;
  // One row with its search text folded once, and the node fields the ranking reads.
  struct Candidate { QVariantMap row; QString text, label; CatalogSearchNode node; };
  QVector<Candidate> candidates_;
  // The catalog rows for each direction and port type. setCatalog clears it.
  QHash<QString, QVector<Candidate>> compatibleCache_;
  // rows() for the current query. Cleared when the query or the candidates change.
  mutable QVariantList rowsCache_;
  mutable bool rowsValid_ = false;
  // The loose-wire list ranks as the web ConnectableNodes.tsx does (rankSearchNodes).
  mutable CatalogRanker ranker_;
  QString query_, resource_, handle_;
  QtNodes::NodeId node_ = QtNodes::InvalidNodeId;
  QtNodes::PortType port_ = QtNodes::PortType::None;
  QtNodes::PortIndex index_ = 0;
  node_editor::schema::PropertyTypeMetadata type_;
  QPointF position_;
  bool active_ = false;
  int generation_ = 0;
  QtNodes::NodeId body_ = QtNodes::InvalidNodeId;
  QString bodyResource_;
  // The keyboard picker's rows for ports of nodes already in the graph.
  bool keyboard_ = false;
  QVector<Candidate> existing_;
  QVector<Candidate> existingCandidates() const;
  QStringList connectedEdges() const;
  // One fixed row: the node it creates, the port that takes the wire, and its presets.
  struct FixedAction {
    QString key, label, type, port, receivingName;
    QJsonObject overrides; // json-boundary: dynamic node property overrides
    bool replaceTarget = false, destructive = false;
    // Transform output / Create value with AI: a Code node with one slot typed from the handle.
    bool code = false;
  };
  QVector<FixedAction> fixed_;
  const node_editor::schema::NodeMetadata *metadataFor(const QString &type) const;
  void buildFixed();
  bool initialize(QtNodes::NodeId node, QtNodes::PortType port,
                  QtNodes::PortIndex index, const QPointF &position);
  void showWidget();
  static void addCandidate(QVector<Candidate> &into, QVariantMap row);
  QVector<Candidate> catalogCandidates() const;
  void applyBody(const QString &port, const QJsonArray &prefix = {}, // json-boundary: document command batch prefix
                 const std::optional<node_editor::schema::PropertyTypeMetadata> &sourceTypeOverride = std::nullopt,
                 bool newDynamicInput = false);
  bool current() const;
  // `receivingName` names a new node that declares `name`. `replaceTarget` first removes
  // the edges into `resource`'s input `handle`, as the web input menu does.
  QJsonObject connectCommand(const node_editor::schema::NodeMetadata &metadata, bool forward, const QString &resource, // json-boundary: document command batch output
                             const QString &handle, const QString &port, const QPointF &position, QString &id,
                             const QJsonObject &overrides = {}, const QString &receivingName = {}, // json-boundary: dynamic property overrides
                             bool replaceTarget = false, const QJsonObject &dynamic = {}) const; // json-boundary: dynamic slot overrides
  // The Code node, its seeded slot and the wire for an AI row (useCodeGenFromHandle.ts).
  bool chooseCode(const node_editor::schema::NodeMetadata &metadata);
  bool owns(QObject *object) const;
  void positionWidget();
};
}
