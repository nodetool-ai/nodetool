#pragma once
#include "PartialRunPlanner.h"
#include <QList>
#include <QObject>
#include <QVariantList>
#include <functional>
#include <memory>

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>
namespace nodetool::node_editor {
class EditorHost;
// Authenticated durable assets are execution data. Downloads never use the
// display/media preview cache or capped metadata.text.
class GenerationHistory final : public QObject {
  Q_OBJECT
  Q_PROPERTY(bool loading READ loading NOTIFY changed)
  Q_PROPERTY(QString error READ error NOTIFY changed)
  Q_PROPERTY(QVariantList rows READ rows NOTIFY changed)
public:
  explicit GenerationHistory(ExecutionGenerationStore *store, QObject *parent = nullptr);
  ~GenerationHistory() override;
  // Forgets the workflow and the error, as on a disconnect.
  void reset();
  // Lists the workflow's assets through the host's Rows and downloads text and
  // JSON outputs through EditorRpc::rest on the host's server, or through
  // EditorRpc::fetchExternal without credentials for another https:// origin,
  // such as a signed storage URL. Plain http:// on another origin is refused. A refresh asked for without a host runs when
  // the host arrives, with no error while it waits. A host of another account
  // clears the store.
  void setHost(const std::shared_ptr<EditorHost> &host);
  // Fails a list that waits for a host, as when the host did not open.
  void failWaiting(const QString &message);
  // True while a host opens: a refresh without a host waits for it. Otherwise
  // it fails at once. false fails a waiting refresh.
  void expectHost(bool coming);
  // A GET of a path on the host's server (`external` false), or of an absolute
  // URL on another origin without credentials (`external` true). Completes
  // with the 2xx body.
  using Download = std::function<nodetool::Op<QByteArray>(const QString &target, bool external)>;
  // The seam setHost uses, with the account the rows must belong to and the
  // server base that absolute download URLs must match. Tests pass
  // nodetool_rows_fake.
  void setRows(std::shared_ptr<nodetool::rows::Rows> rows, const QString &userId, Download download = {}, const QUrl &base = {});
  void setWorkflow(const schema::WorkflowResponse &snapshot);
  void setWorkflow(const QJsonObject &snapshot); // json-boundary: legacy workflow JSON bridge
  void selectNode(const QString &nodeId);
  Q_INVOKABLE void refresh();
  bool loading() const { return loading_; }
  QString error() const { return error_; }
  QVariantList rows() const;
  bool contains(const QString &nodeId, const QString &generationId) const;
  QJsonObject outputs(const QString &nodeId, const QString &generationId) const; // json-boundary: dynamic node output map
  void liveChanged();
signals:
  void changed();
private:
  struct PendingAsset {
    QString id;
    QString nodeId;
    QString workflowId;
    QString userId;
    QString jobId;
    QString contentType;
    QString name;
    QString createdAt;
    QString getUrl;
    bool offline = false;
    bool hasJsonMetadata = false;
    bool hasSize = false;
    double size = 0;
  };
  void cancel();
  void fail(const QString &message);
  void fetch(const QString &getUrl, quint64 epoch, std::function<void(QByteArray)> done);
  void accept(const QJsonArray &assets, bool more, quint64 epoch); // json-boundary: asset rows
  void hydrateNext(quint64 epoch);
  void finishAsset(const PendingAsset &asset, const QJsonObject &outputs, quint64 epoch); // json-boundary: dynamic node output map
  ExecutionGenerationStore *store_;
  QUrl base_;
  QString user_, workflow_, selectedNode_, error_, account_;
  Download download_;
  // Set by a refresh without a host. The host's arrival runs it.
  bool pending_refresh_ = false;
  bool hostComing_ = false;
  QSet<QString> nodeIds_;
  QList<PendingAsset> pending_;
  ExecutionGenerations hydrated_;
  quint64 epoch_ = 0;
  qsizetype bytes_ = 0;
  bool loading_ = false;
  // Shared with the host. Null without one.
  std::shared_ptr<nodetool::rows::Rows> rows_;
  // Owned. Delivers Rows completions on this object's thread.
  std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
  // The in-flight list read. Declared after receiver_, so destroyed first. Reset by cancel().
  nodetool::Task listTask_;
  // The in-flight download. Reset by cancel().
  nodetool::Task downloadTask_;
};
}
