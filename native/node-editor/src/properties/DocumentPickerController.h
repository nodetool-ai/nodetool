#pragma once
#include <QObject>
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
    // Lists documents with Rows::list. Without a host load() waits
    // while expectHost(true) holds and fails with "Connect to a server" otherwise.
    void setHost(const std::shared_ptr<EditorHost>& host);
    // The seam setHost uses. `base` builds targetUrl. Tests pass nodetool_rows_fake.
    void setRows(std::shared_ptr<nodetool::rows::Rows> rows, const QUrl& base);
    Q_INVOKABLE void cancel(const QString& key);
    // Fails every load that waits for a host, as when the host does not open.
    void failWaiting(const QString& message);
    // True while a host opens: a load without a host waits for it. Otherwise
    // it fails at once. false fails the waiting loads.
    void expectHost(bool coming);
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
    QHash<QString, quint64> epochs_;
    quint64 nextEpoch_ = 0;
    // Shared with the host. Null without one.
    std::shared_ptr<nodetool::rows::Rows> rows_;
    QUrl rowsBase_;
    // Owned. Delivers Rows completions on this object's thread.
    std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
    // One read per key. Declared after receiver_, so destroyed first. Cleared by cancel().
    QHash<QString, std::shared_ptr<nodetool::Task>> tasks_;
    // Loads asked for before the host arrives: key to kind. setRows runs them.
    QHash<QString, QString> pending_;
    bool hostComing_ = false;
};
}
