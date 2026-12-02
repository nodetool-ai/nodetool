#pragma once
#include <QHash>
#include <QJsonObject> // json-boundary: dynamic node result/outputs and wire event ingest
#include <QObject>
#include <QSet>
#include <QString>
#include <optional>

namespace nodetool::node_editor {
// Whether a job or node status means the run has ended. Shared by the runtime
// model, the session and the editor window so they settle on the same statuses.
bool isTerminalRunStatus(const QString &status);

struct EdgeRuntimeState {
  QString status;
  std::optional<double> counter;
  bool isEmpty() const { return status.isEmpty() && !counter.has_value(); }
  int counterInt() const { return counter ? static_cast<int>(*counter) : 0; }
  bool operator==(const EdgeRuntimeState &) const = default;
};

struct NodeRuntimeState {
  QString status;
  QString error;
  QString text;
  QString notice;
  std::optional<double> progress;
  std::optional<double> total;
  std::optional<double> progressStarted;
  std::optional<bool> done;
  bool truncated = false;
  // Dynamic node output maps keyed by output handle (opaque wire values).
  std::optional<QJsonObject> result;   // json-boundary: dynamic node output map
  std::optional<QJsonObject> outputs;  // json-boundary: dynamic streamed output map

  bool isEmpty() const {
    return status.isEmpty() && error.isEmpty() && text.isEmpty() && notice.isEmpty()
        && !progress.has_value() && !total.has_value() && !progressStarted.has_value()
        && !done.has_value() && !truncated && !result.has_value() && !outputs.has_value();
  }
  bool operator==(const NodeRuntimeState &) const = default;
};

// UI thread only.
class NodeRuntimeModel final : public QObject {
  Q_OBJECT
public:
  explicit NodeRuntimeModel(QObject *parent = nullptr);
  QString selectedRunId() const { return selected_; }
  NodeRuntimeState nodeState(const QString &nodeId) const;
  // One node's state in the given run, shown or not. Empty for an unknown run or node.
  NodeRuntimeState runNodeState(const QString &jobId, const QString &nodeId) const;
  EdgeRuntimeState edgeState(const QString &edgeId) const;
  bool connected() const { return connected_; }
public slots:
  void beginRun(QString jobId);
  // An unknown or empty ID selects no run.
  void selectRun(QString jobId);
  // Forgets every run, for a server change.
  void reset();
  void ingest(QString jobId, QJsonObject event); // json-boundary: wire run event
  void setConnected(bool connected);
signals:
  void nodeChanged(QString nodeId);
  void projectionChanged();
  // One edge's state changed in the shown run. Edge states never change a card's
  // layout, so this does not project the run again.
  void edgeChanged(QString edgeId);
private:
  struct Run {
    QHash<QString, NodeRuntimeState> nodes;
    QHash<QString, EdgeRuntimeState> edges;
    // Nodes whose outputs came from the previous run and have no output of this one yet.
    QSet<QString> held;
    double sequence = 0;
    bool terminal = false;
    bool truncated = false;
    QString terminalStatus;
  };
  QHash<QString, Run> runs_;
  QList<QString> order_;
  QString selected_;
  bool connected_ = true;
};
}
