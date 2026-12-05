#pragma once
#include <QObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QPointer>
#include <QVariantList>
#include <QJsonArray> // json-boundary: asset rows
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
 // Server without a host: the legacy HTTP path. Removed in A8.
 Q_INVOKABLE void configure(const QUrl& origin, const QString& token, const QString& userId);
 // tRPC query for reads with no Rows procedure (assets.search). EditorRpc::query in production.
 using Query = std::function<nodetool::Op<QJsonValue>(const QString& procedure, const QJsonValue& input)>;
 // While a host is set, browsing reads Rows::listPage(Asset), text search goes to
 // assets.search and describe reads Rows::get. Uploads keep configure()'s client.
 void setHost(const std::shared_ptr<EditorHost>& host);
 // The seam setHost uses. `base` resolves relative thumbnail URLs. Tests pass nodetool_rows_fake.
 void setRows(std::shared_ptr<nodetool::rows::Rows> rows, Query query, const QUrl& base);
 Q_INVOKABLE void search(const QString& key, const QString& kind, const QString& text, const QString& cursor = {});
 Q_INVOKABLE void upload(const QString& key, const QString& kind, const QUrl& file, const QString& workflowId = {});
 Q_INVOKABLE void cancel(const QString& key);
    Q_INVOKABLE void describe(const QString& key, const QString& id);
signals:
    void described(QString key, QVariantMap asset);
 void cleared();
 void listed(QString key, QVariantList assets, QString nextCursor);
 void uploaded(QString key, QVariantMap reference);
 void progress(QString key, qint64 sent, qint64 total);
 void failed(QString key, QString message);
private:
 QNetworkRequest request(const QUrl& url) const;
 bool ready(const QString& key, const QString& kind);
 quint64 begin(const QString& key);
 bool current(const QString& key, quint64 serial) const;
 void emitListed(const QString& key, const QString& kind, const QJsonArray& assets, const QString& next);
 void searchRows(const QString& key, quint64 serial, const QString& kind, const QString& text, const QString& cursor);
 void describeRows(const QString& key, quint64 serial, const QString& id);
 QNetworkAccessManager m_network;
 QUrl m_origin;
 QString m_token, m_user;
 QHash<QString, QPointer<QNetworkReply>> m_replies;
 QHash<QString, quint64> m_serials;
 quint64 m_next = 0;
 // Shared with the host. Null without one.
 std::shared_ptr<nodetool::rows::Rows> m_rows;
 Query m_query;
 QUrl m_rowsBase;
 // Owned. Delivers completions on this object's thread.
 std::shared_ptr<nodetool::qt::Receiver> m_receiver = nodetool::qt::Receiver::create(this);
 // One read per key. Declared after m_receiver, so destroyed first. Cleared by cancel().
 QHash<QString, std::shared_ptr<nodetool::Task>> m_tasks;
};
}
