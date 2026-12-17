#pragma once
#include <QObject>
#include <QPointer>
#include <QSet>
#include <QVariantList>
#include <QJsonArray> // json-boundary: asset rows
#include <QJsonObject> // json-boundary: REST multipart metadata
#include <QJsonValue> // json-boundary: tRPC query values

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

#include <functional>
#include <memory>
namespace nodetool::node_editor {
class EditorHost;
class AssetPickerController final : public QObject {
 Q_OBJECT
public:
 explicit AssetPickerController(QObject* parent = nullptr);
 // tRPC query for reads with no Rows procedure (assets.search). EditorRpc::query in production.
 using Query = std::function<nodetool::Op<QJsonValue>(const QString& procedure, const QJsonValue& input)>;
 // A multipart POST of a local file to /api/assets. EditorRpc::upload in production.
 using Upload = std::function<nodetool::Op<QByteArray>(const QString& filePath, const QJsonObject& json)>; // json-boundary: REST multipart metadata
 // Browsing reads Rows::listPage(Asset), text search goes to assets.search,
 // browsing any asset or document searches the library with an empty query,
 // describe reads Rows::get and uploads go to EditorRpc::upload, which reports
 // no progress. Without a host a call waits while expectHost(true) holds and
 // fails with "Connect to a server" otherwise.
 void setHost(const std::shared_ptr<EditorHost>& host);
 // The seam setHost uses. `base` resolves relative thumbnail URLs. Tests pass nodetool_rows_fake.
 void setRows(std::shared_ptr<nodetool::rows::Rows> rows, Query query, const QUrl& base, Upload upload = {});
 // Fails every search and describe that waits for a host, as when the host does not open.
 void failWaiting(const QString& message);
 // True while a host opens: a search or describe without a host waits for it.
 // Otherwise it fails at once. false fails the waiting calls.
 void expectHost(bool coming);
 Q_INVOKABLE void search(const QString& key, const QString& kind, const QString& text, const QString& cursor = {});
 Q_INVOKABLE void upload(const QString& key, const QString& kind, const QUrl& file, const QString& workflowId = {});
 Q_INVOKABLE void cancel(const QString& key);
    Q_INVOKABLE void describe(const QString& key, const QString& id);
signals:
    void described(QString key, QVariantMap asset);
 void cleared();
 void listed(QString key, QVariantList assets, QString nextCursor);
 void uploaded(QString key, QVariantMap reference);
 // Not emitted: EditorRpc::upload reports no progress. Kept for the QML pickers.
 void progress(QString key, qint64 sent, qint64 total);
 void failed(QString key, QString message);
private:
 bool ready(const QString& key, const QString& kind);
 quint64 begin(const QString& key);
 bool current(const QString& key, quint64 serial) const;
 void wait(const QString& key, std::function<void()> retry);
 void emitListed(const QString& key, const QString& kind, const QJsonArray& assets, const QString& next);
 void searchRows(const QString& key, quint64 serial, const QString& kind, const QString& text, const QString& cursor,
                 std::shared_ptr<QSet<QString>> seenCursors = {});
 void describeRows(const QString& key, quint64 serial, const QString& id);
 QString m_user;
 QHash<QString, quint64> m_serials;
 quint64 m_next = 0;
 // Shared with the host. Null without one.
 std::shared_ptr<nodetool::rows::Rows> m_rows;
 Query m_query;
 Upload m_upload;
 QUrl m_rowsBase;
 // Owned. Delivers completions on this object's thread.
 std::shared_ptr<nodetool::qt::Receiver> m_receiver = nodetool::qt::Receiver::create(this);
 // One read per key. Declared after m_receiver, so destroyed first. Cleared by cancel().
 QHash<QString, std::shared_ptr<nodetool::Task>> m_tasks;
 // Searches and describes asked for before the host arrives, by key. setRows runs them.
 QHash<QString, std::function<void()>> m_pending;
 bool m_hostComing = false;
};
}
