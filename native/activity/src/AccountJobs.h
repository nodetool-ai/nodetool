#pragma once
#include <QObject>
#include <QJsonArray> // json-boundary: legacy JSON facade for queue projection and tests
#include <QJsonObject> // json-boundary: tRPC wire values
#include <QSharedPointer>
#include <QTimer>
#include <QUrl>
#include <QJsonValue> // json-boundary: tRPC wire values
#include <QHash>
#include <QSet>
#include <QVariantMap>
#include <QVector>
#include <vector>
#include <functional>
#include <memory>

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

namespace nodetool::activity {
struct AccountJobRow {
    QString id;
    QString workflowId;
    QString name;
    QString status;
    QVariantMap fields;
    QJsonObject toJson() const; // json-boundary: legacy JSON facade
};
struct AccountJobAsset {
    QString id;
    QString name;
    QString contentType;
    QString getUrl;
    QString thumbUrl;
    QVariantMap toVariantMap() const;
    QJsonObject toJson() const; // json-boundary: legacy JSON facade
};
// One host of the tabs that share an AccountJobs cache. The functions hold
// the host weakly.
struct AccountJobsHost {
    // The host's Rows, or null once the host closed or signed out.
    std::function<std::shared_ptr<nodetool::rows::Rows>()> rows;
    // A tRPC mutation with no domain library yet (jobs.cancel of other runs).
    std::function<nodetool::Op<QJsonValue>(const QString &procedure, const QJsonObject &input)> mutate; // json-boundary: tRPC wire values
};
// One authenticated query cache shared by every tab using these credentials:
// the account's recent jobs and the outputs of each completed one.
//
// UI thread only.
class AccountJobs final : public QObject {
    Q_OBJECT
public:
    // One cache per server, token and user.
    static QSharedPointer<AccountJobs> acquire(const QUrl &base, const QString &token, const QString &user);
    AccountJobs();
    // A tRPC mutation with no domain library yet (jobs.cancel; Runs in A5).
    using Mutate = std::function<nodetool::Op<QJsonValue>(const QString &procedure, const QJsonObject &input)>; // json-boundary: tRPC wire values
    // Reads jobs, workflow names and outputs through the host's Rows. Each
    // call adds one host (one per tab). Reads and cancels use the newest live
    // one, and every live one is watched. Without a live host a refresh waits
    // for the next addHost and a cancel fails with "Connect to a server".
    void addHost(AccountJobsHost host);
    // addHost over `rows`, held weakly. Tests pass nodetool_rows_fake.
    void setRows(const std::shared_ptr<nodetool::rows::Rows> &rows, Mutate mutate);
    const QVector<AccountJobRow> &typedRows() const { return m_rows; }
    QVector<AccountJobAsset> typedOutputs(const QString &id) const { return m_outputs.value(id); }
    QJsonArray rows() const; // json-boundary: legacy JSON facade
    void refresh(bool staleOnly = false);
    // Fails a refresh that waits for a host, as when the host did not open.
    // Does nothing while another tab's host is live.
    void failWaiting(const QString &message);
    void cancel(const QString &id);
    bool stopping(const QString &id) const { return m_stopping.contains(id); }
    // The assets a completed job saved ({id, name, content_type, get_url,
    // thumb_url}), as the web JobItem's useJobAssets lists them. Empty until
    // loaded.
    QJsonArray outputs(const QString &id) const; // json-boundary: legacy JSON facade
    // Why the last jobs.list failed, or empty after a successful one.
    QString error() const { return m_error; }
signals:
    void changed();
    void cancelled(QString id, QString status);
    void errorOccurred(QString message);
private:
    void request(const QString &procedure, const QJsonObject &input, bool mutation, // json-boundary: tRPC wire values
                 std::function<void(QJsonObject, QString)> callback); // json-boundary: tRPC wire values
    void loadOutputs();
    QVector<AccountJobRow> m_rows;
    // A completed job's outputs do not change, so each job is listed once.
    QHash<QString, QVector<AccountJobAsset>> m_outputs;
    // Names of workflows whose jobs came without one, kept across refreshes.
    QHash<QString, QString> m_workflowNames;
    QSet<QString> m_namesRequested;
    QSet<QString> m_outputsRequested;
    QString m_error;
    QSet<QString> m_stopping;
    qint64 m_updated = 0;
    bool m_loading = false;
    bool m_again = false;
    // A refresh asked for without a host. The next setHost runs it.
    bool m_pending = false;
    // Watches Kind::Job on every live Rows, so job changes and resyncs from any
    // tab refresh the list. Drops the subscription of a Rows that expired.
    void watchJobs();
    std::shared_ptr<nodetool::rows::Rows> currentRows() const;
    // Coalesces watch events into one refresh.
    QTimer m_watchDebounce;
    // Host reads (A2). The live Rows of every tab, oldest first.
    std::function<std::vector<std::shared_ptr<nodetool::rows::Rows>>()> m_liveRows;
    Mutate m_mutate;
    // The hosts of the tabs using this cache, oldest first. Each holds its host weakly.
    std::vector<AccountJobsHost> m_hosts;
    // Owned. Delivers completions and watch events on this object's thread.
    std::shared_ptr<nodetool::qt::Receiver> m_receiver = nodetool::qt::Receiver::create(this);
    // Declared after m_receiver, so destroyed first.
    std::vector<nodetool::Task> m_tasks;
    // Declared after m_receiver, so dropped first.
    struct JobWatch {
        std::weak_ptr<nodetool::rows::Rows> rows;
        nodetool::Subscription subscription;
    };
    std::vector<JobWatch> m_jobWatches;
    // Data, error, and whether the request's own host was replaced or closed since
    // it was sent, as when the tab that opened it closes.
    using Delivered = std::function<void(QJsonObject, QString, bool)>; // json-boundary: tRPC wire values
    bool hostRequest(const QString &procedure, const QJsonObject &input, bool mutation, Delivered callback); // json-boundary: tRPC wire values
};
}
