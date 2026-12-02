#pragma once
#include <QHash>
#include <QJsonArray> // json-boundary: legacy previewValue JSON bridge
#include <QJsonValue> // json-boundary: dynamic preview output value
#include <QList>
#include <QNetworkAccessManager>
#include <QObject>
#include <QSet>
#include <QUrl>
#include <optional>

namespace nodetool::node_editor {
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
  void configure(const QUrl &origin, const QString &token, const QString &userId);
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
  QNetworkAccessManager network_;
  QUrl origin_;
  QString token_, user_, workflow_;
  quint64 epoch_ = 0;
  QHash<QString, Wire> previews_;
  QHash<QString, QList<SavedAsset>> assets_;
  QSet<QString> requested_;
};
}
