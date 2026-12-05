#pragma once
#include <QObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QPointer>
#include <QVariantList>
#include <QJsonArray> // json-boundary: document rows

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

#include <memory>

namespace nodetool::node_editor {
class EditorHost;
class DocumentPickerController final : public QObject {
    Q_OBJECT
public:
    explicit DocumentPickerController(QObject* parent = nullptr);
    // Server without a host: the legacy HTTP path. Removed in A8.
    Q_INVOKABLE void configure(const QUrl& origin, const QString& token, const QString& user);
    // Lists documents with Rows::list while a host is set. Null returns to configure()'s path.
    void setHost(const std::shared_ptr<EditorHost>& host);
    // The seam setHost uses. `base` builds targetUrl. Tests pass nodetool_rows_fake.
    void setRows(std::shared_ptr<nodetool::rows::Rows> rows, const QUrl& base);
    Q_INVOKABLE void cancel(const QString& key);
    Q_INVOKABLE void load(const QString& key, const QString& kind);
    Q_INVOKABLE QUrl targetUrl(const QString& kind, const QString& id) const;
    Q_INVOKABLE bool open(const QString& kind, const QString& id);
signals:
    void cleared();
    void listed(QString key, QVariantList rows);
    void failed(QString key, QString message);
private:
    void request(const QString& key, const QString& kind);
    void accept(const QString& key, const QJsonArray& rows); // json-boundary: document rows
    QNetworkAccessManager network_;
    QUrl origin_;
    QString token_;
    QString user_;
    QHash<QString, QPointer<QNetworkReply>> replies_;
    QHash<QString, quint64> epochs_;
    quint64 nextEpoch_ = 0;
    // Shared with the host. Null without one.
    std::shared_ptr<nodetool::rows::Rows> rows_;
    QUrl rowsBase_;
    // Owned. Delivers Rows completions on this object's thread.
    std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
    // One read per key. Declared after receiver_, so destroyed first. Cleared by cancel().
    QHash<QString, std::shared_ptr<nodetool::Task>> tasks_;
};
}
