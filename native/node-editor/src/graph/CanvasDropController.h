#pragma once
#include "../properties/AssetPickerController.h"
#include "../model/generated/NodeEditorSchema.h"
#include <QHash>
#include <QJsonArray> // json-boundary: legacy catalog facade
#include "../host/HostCall.h"
#include <nodetool/qt/receiver.h>
#include <QPointer>
#include <QPointF>
#include <QVariantList>
#include <functional>
#include <map>
class QMimeData;
namespace nodetool {
class CanvasSurface;
class WorkflowGraphModel;
// Drops of files, assets and project files on the canvas. Uploads go
// through AssetPickerController, the asset and file lookups (assets.get,
// assets.list, projects.documentByFile) and text downloads through the
// host's EditorRpc (A6 of docs/plans/native-apps/node-editor-migration.md).
//
// UI thread only. Replies arrive through receiver_.
class CanvasDropController final : public QObject {
  Q_OBJECT
  Q_PROPERTY(QVariantList transfers READ transfers NOTIFY changed)
public:
  CanvasDropController(WorkflowGraphModel &, CanvasSurface &, QObject *parent = nullptr);
  ~CanvasDropController() override;
  QVariantList transfers() const;
  // Every call goes through the host's EditorRpc. Null makes drops that
  // need a server fail. A transfer in flight keeps the host it started on.
  void setHost(const std::shared_ptr<node_editor::EditorHost> &host);
  // A text download from an origin other than the server: no credentials.
  using FetchCall = std::function<nodetool::Op<QByteArray>(const QString &url, qsizetype maxBytes)>;
  void setTypedCatalog(QHash<QString, node_editor::schema::NodeMetadata> metadata);
  void setCatalog(const QJsonArray &metadata); // json-boundary: legacy JSON facade
  void setWorkflowId(const QString &serverWorkflowId);
  std::function<bool(const QJsonObject &)> applyCommand; // json-boundary: document command callback
  std::function<QJsonObject(const QJsonObject &, const QPointF &, const QJsonObject &)> createNode; // json-boundary: node creation callback
  // A click on a card's media drop zone asks for a file of that kind, as the
  // web dropzone input does. Returns a local path, or empty when cancelled.
  std::function<QString(const QString &kind)> chooseFile;
public slots:
  void cancel(const QString &key);
  void retry(const QString &key);
  void cancelAll();
signals:
  void changed();
  void errorOccurred(QString message);
  // A drop the target refuses, such as a file of another kind on a document constant.
  void warningOccurred(QString message);
  void nodeCreated(QString id);
  void workflowFileDropped(QString path);
  // The Copy action of a loaded image on a card.
  void copyRequested(QString node, QString property);
protected:
  bool eventFilter(QObject *, QEvent *) override;
private:
  struct Transfer {
    QString key, name, kind, assetId, state, error;
    // A drop on a card's media drop zone sets that property instead of adding a node.
    QString targetNode, targetProperty, targetKind;
    QUrl file;
    // A file dragged from the project Files panel, found by its workspace path.
    QString projectId, projectPath, directoryId;
    QPointF position;
    QJsonValue value; // json-boundary: opaque dropped property value (text/dataframe/media ref)
    bool hasValue = false;
    qint64 sent = 0, total = 0;
    quint64 serial = 0;
  };
  WorkflowGraphModel &model_;
  CanvasSurface &canvas_;
  node_editor::AssetPickerController uploader_;
  // The host's calls and server origin. Null and empty without a host.
  node_editor::TrpcCall trpc_;
  node_editor::RestCall rest_;
  FetchCall fetch_;
  QUrl origin_;
  QString workflow_;
  QHash<QString, node_editor::schema::NodeMetadata> catalog_;
  QHash<QString, Transfer> transfers_;
  QStringList order_;
  std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
  // The call in flight per transfer. Declared after receiver_, so destroyed first.
  std::map<QString, nodetool::Task> replies_;
  // Runs `op` for transfer `key` at `serial`. `done` runs while the transfer is current.
  template<class T> void track(const QString &key, quint64 serial, nodetool::Op<T> op, std::function<void(nodetool::Result<T>)> done);
  quint64 epoch_ = 0, nextSerial_ = 0;
  void fail(const QString &, const QString &);
  void start(const QString &);
  void fetchAsset(const QString &);
  // Finds the asset of a Files panel file, then fetches it as a dropped asset.
  void lookupProjectFile(const QString &);
  // Resolves a Files panel document file to its row and adds its constant node.
  void lookupDocumentFile(const QString &);
  void downloadText(const QString &, const QUrl &);
  void finish(const QString &, const QJsonValue &); // json-boundary: opaque dropped property value
  // Appends a dropped asset to a Collection card's items.
  void finishCollection(const QString &key, const Transfer &row);
  bool accepts(const QMimeData *) const;
  // The node, property and media type of the drop zone under a viewport point.
  QStringList dropZone(const QPoint &viewportPosition) const;
  // The drop zone a click acts on, with "pick" or "copy" as its fourth entry.
  QStringList clickZone(const QPoint &viewportPosition) const;
  void drop(const QMimeData *, const QPointF &, const QStringList &zone);
  // Asks for a file for the drop zone clicked at a viewport point, then uploads it as a drop.
  void pickFile(const QStringList &zone, const QPoint &viewportPosition);
  QStringList pressZone_;
  QPoint pressPoint_;
};
}
