#pragma once
#include <QHash>
#include <QJsonArray> // json-boundary: legacy previewValue JSON bridge
#include <QJsonValue> // json-boundary: dynamic preview output value
#include <QList>
#include <QNetworkAccessManager>
#include <QObject>
#include <QSet>
#include <QUrl>
#include <memory>
#include <optional>
#include <vector>

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

namespace nodetool::node_editor {
class EditorHost;
// Saved assets of a Preview source's last job, so a Preview keeps its value after a reload
// (web useNodeResultHistory lastJobAssets and assetsToPreviewValue).
class PreviewSourceAssets final : public QObject {
  Q_OBJECT
public:
  struct Wire { QString source; QString handle; };
  struct SavedAsset {
    QString id;
    QString nodeId;
    QString workflowId;
    QString jobId;
    QString contentType;
    QString name;
    QString createdAt;
    QString outputName;
    QString text;
    std::optional<QJsonValue> json; // json-boundary: opaque json asset metadata
  };
  explicit PreviewSourceAssets(QObject *parent = nullptr);
  // Server without a host (no token+HTTPS, see EditorHost): the legacy HTTP path. Removed in A8.
  void configure(const QUrl &origin, const QString &token, const QString &userId);
  // Reads through the host's Rows while one is set. Null returns to configure()'s path.
  void setHost(const std::shared_ptr<EditorHost> &host);
  // The Rows seam setHost uses. Tests pass nodetool_rows_fake.
  void setRows(std::shared_ptr<nodetool::rows::Rows> rows);
  // Lists the saved assets of each wired source once per workflow and source node.
  void request(const QString &workflowId, const QHash<QString, Wire> &previews);
  // The value each Preview shows, keyed by Preview node id. Previews without saved assets are absent.
  QHash<QString, QJsonValue> values() const; // json-boundary: dynamic preview output values
  // The assets of the most recent job, narrowed to one output handle when the assets name their handles.
  static QJsonValue previewValue(const QList<SavedAsset> &assets, const QString &outputName); // json-boundary: dynamic preview output value
  static QJsonValue previewValue(const QJsonArray &assets, const QString &outputName); // json-boundary: legacy JSON assets bridge
signals:
  void changed();
private:
  void fetch(const QString &source, quint64 epoch);
  void fetchRows(const QString &source, quint64 epoch);
  void apply(const QString &source, const QJsonArray &assets); // json-boundary: asset rows
  QNetworkAccessManager network_;
  QUrl origin_;
  QString token_, user_, workflow_;
  quint64 epoch_ = 0;
  QHash<QString, Wire> previews_;
  QHash<QString, QList<SavedAsset>> assets_;
  QSet<QString> requested_;
  // Shared with the host. Null without one.
  std::shared_ptr<nodetool::rows::Rows> rows_;
  // Owned. Delivers Rows completions on this object's thread.
  std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
  // One per in-flight read. Declared after receiver_, so destroyed first. Cleared on host or workflow change.
  std::vector<nodetool::Task> tasks_;
};
}
