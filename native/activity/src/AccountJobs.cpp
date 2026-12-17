#include "AccountJobs.h"
#include <QDateTime>
#include <QJsonDocument> // json-boundary: list query
#include <QJsonObject> // json-boundary: tRPC wire values
#include <QPointer>
#include <nodetool/protocol/generated/assets_codecs.h>
#include <nodetool/protocol/generated/jobs_codecs.h>
#include <nodetool/rows/typed.h>
#include <nlohmann/json.hpp>
#include <algorithm>
#include <utility>

namespace nodetool::activity {
namespace {
QJsonObject toQt(const nlohmann::json &value) { // json-boundary: protocol JSON to Qt JSON
    const auto text = value.dump();
    return QJsonDocument::fromJson(QByteArray(text.data(), static_cast<qsizetype>(text.size()))).object(); // json-boundary: protocol JSON to Qt JSON
}
// A decoded row page re-encoded in the server's wire field names.
template<class Page, class Items, class Encode>
nodetool::Result<QJsonArray> encodePage(nodetool::Result<Page> decoded, Items items, Encode encode) { // json-boundary: row page to wire JSON
    if (!decoded) { return decoded.error(); }
    QJsonArray out; // json-boundary: row page to wire JSON
    for (const auto &row : decoded.value().*items) { out.append(toQt(encode(row))); }
    return out;
}
template<class T> nodetool::Op<T> failedOp(nodetool::Error error) {
    nodetool::Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}
} // namespace
QJsonObject AccountJobRow::toJson() const { // json-boundary: legacy JSON facade
    auto obj = QJsonObject::fromVariantMap(fields); // json-boundary: legacy JSON facade
    obj.insert(QStringLiteral("id"), id);
    if (!workflowId.isEmpty()) { obj.insert(QStringLiteral("workflow_id"), workflowId); }
    if (!name.isEmpty()) { obj.insert(QStringLiteral("name"), name); }
    obj.insert(QStringLiteral("status"), status);
    return obj;
}
QVariantMap AccountJobAsset::toVariantMap() const {
    return {{QStringLiteral("id"), id}, {QStringLiteral("name"), name}, {QStringLiteral("content_type"), contentType},
            {QStringLiteral("get_url"), getUrl}, {QStringLiteral("thumb_url"), thumbUrl}};
}
QJsonObject AccountJobAsset::toJson() const { // json-boundary: legacy JSON facade
    return QJsonObject{{QStringLiteral("id"), id}, {QStringLiteral("name"), name}, {QStringLiteral("content_type"), contentType}, // json-boundary: legacy JSON facade
                       {QStringLiteral("get_url"), getUrl}, {QStringLiteral("thumb_url"), thumbUrl}};
}
QJsonArray AccountJobs::rows() const { // json-boundary: legacy JSON facade
    QJsonArray result; // json-boundary: legacy JSON facade
    for (const auto &row : m_rows) { result.append(row.toJson()); }
    return result;
}
QJsonArray AccountJobs::outputs(const QString &id) const { // json-boundary: legacy JSON facade
    QJsonArray result; // json-boundary: legacy JSON facade
    for (const auto &asset : m_outputs.value(id)) { result.append(asset.toJson()); }
    return result;
}
QSharedPointer<AccountJobs> AccountJobs::acquire(const QUrl &base, const QString &token, const QString &user) {
    // native-rules #14: function-static mutable cache of AccountJobs, shared across tabs
    static QHash<QString, QWeakPointer<AccountJobs>> caches;
    for (auto it = caches.begin(); it != caches.end();) {
        if (it.value().isNull()) {
            it = caches.erase(it);
        } else {
            ++it;
        }
    }
    const auto key = base.toString() + '\n' + user + '\n' + token;
    auto cache = caches.value(key).toStrongRef();
    if (!cache) {
        cache = QSharedPointer<AccountJobs>::create();
        caches.insert(key, cache.toWeakRef());
    }
    return cache;
}

AccountJobs::AccountJobs() {
    m_watchDebounce.setSingleShot(true);
    m_watchDebounce.setInterval(150);
    connect(&m_watchDebounce, &QTimer::timeout, this, [this] { refresh(); });
}
void AccountJobs::watchJobs() {
    // One subscription per live Rows, so every open tab's feed refreshes the
    // list. A tab that closes drops its own subscription only.
    const auto live = m_liveRows ? m_liveRows() : std::vector<std::shared_ptr<nodetool::rows::Rows>>{};
    std::erase_if(m_jobWatches, [&live](const JobWatch &watch) {
        const auto rows = watch.rows.lock();
        return !rows || std::find(live.begin(), live.end(), rows) == live.end();
    });
    for (const auto &rows : live) {
        const bool watched = std::any_of(m_jobWatches.begin(), m_jobWatches.end(), [&rows](const JobWatch &watch) { return watch.rows.lock() == rows; });
        if (watched) { continue; }
        auto subscription = rows->watch(nodetool::rows::Kind::Job, m_receiver, [self = QPointer(this)](const nodetool::rows::RowEvent &) {
            // Start only when idle, so a steady stream still refreshes within the interval.
            if (self && !self->m_watchDebounce.isActive()) { self->m_watchDebounce.start(); }
        });
        m_jobWatches.push_back(JobWatch{rows, std::move(subscription)});
    }
}
void AccountJobs::addHost(AccountJobsHost host) {
    if (!host.rows) { return; }
    // Every tab with these credentials opens its own host. Reads use the
    // newest one still open, so closing one tab keeps the cache working.
    std::erase_if(m_hosts, [](const AccountJobsHost &known) { return !known.rows(); });
    m_hosts.push_back(std::move(host));
    m_liveRows = [this]() {
        std::vector<std::shared_ptr<nodetool::rows::Rows>> result;
        for (const auto &known : m_hosts) {
            if (auto rows = known.rows()) { result.push_back(std::move(rows)); }
        }
        return result;
    };
    // Without any mutation a cancel fails at once with "Connect to a server first".
    const bool canMutate = std::any_of(m_hosts.begin(), m_hosts.end(), [](const AccountJobsHost &known) { return bool(known.mutate); });
    m_mutate = canMutate ? Mutate([this](const QString &procedure, const QJsonObject &input) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
        for (auto it = m_hosts.rbegin(); it != m_hosts.rend(); ++it) {
            if (it->rows() && it->mutate) { return it->mutate(procedure, input); }
        }
        return failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
    }) : Mutate{};
    watchJobs();
    if (std::exchange(m_pending, false)) { refresh(); }
}
void AccountJobs::setRows(const std::shared_ptr<nodetool::rows::Rows> &rows, Mutate mutate) {
    const std::weak_ptr<nodetool::rows::Rows> weak = rows;
    addHost({[weak] { return weak.lock(); }, std::move(mutate)});
}
std::shared_ptr<nodetool::rows::Rows> AccountJobs::currentRows() const {
    if (!m_liveRows) { return nullptr; }
    auto live = m_liveRows();
    return live.empty() ? nullptr : live.back();
}
bool AccountJobs::hostRequest(const QString &procedure, const QJsonObject &input, bool mutation, // json-boundary: tRPC wire values
                              Delivered callback) {
    const auto rows = currentRows();
    if (!rows) { return false; }
    const std::weak_ptr<nodetool::rows::Rows> served = rows;
    const auto deliver = [self = QPointer(this), callback, served](nodetool::Result<QJsonObject> data) { // json-boundary: tRPC wire values
        if (!self) { return; }
        if (!data) {
            const auto code = data.error().code;
            // Only a host replaced (or closed) since the request counts as lost. The
            // same host failing again reports the error instead of retrying at once.
            const auto now = self->currentRows();
            const bool lost = (code == nodetool::Errc::Cancelled || code == nodetool::Errc::SignedOut) &&
                              (!now || now != served.lock());
            callback({}, QString::fromStdString(data.error().message), lost);
            return;
        }
        callback(data.value(), {}, false);
    };
    if (mutation) {
        if (!m_mutate) { return false; }
        m_tasks.push_back(m_mutate(procedure, input).then(m_receiver, [deliver](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire values
            if (!data) { deliver(data.error()); return; }
            deliver(data.value().toObject());
        }));
    } else if (procedure == QLatin1String("jobs.list")) {
        nodetool::rows::ListOptions options;
        options.limit = static_cast<std::uint32_t>(input.value("limit").toInt(20));
        m_tasks.push_back(rows->listPage(nodetool::rows::Kind::Job, std::move(options)).then(m_receiver, [deliver](nodetool::Result<nodetool::rows::RowPage> page) {
            if (!page) { deliver(page.error()); return; }
            auto jobs = encodePage(nodetool::rows::decodeJobPage(page.value()), &nodetool::rows::JobPage::jobs,
                                   nodetool::protocol::jobs::toJson_JobResponse);
            if (!jobs) { deliver(jobs.error()); return; }
            deliver(QJsonObject{{"jobs", jobs.value()}});
        }));
    } else if (procedure == QLatin1String("assets.list")) {
        nodetool::rows::ListOptions options;
        options.rawQueryJson = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
        m_tasks.push_back(rows->listPage(nodetool::rows::Kind::Asset, std::move(options)).then(m_receiver, [deliver](nodetool::Result<nodetool::rows::RowPage> page) {
            if (!page) { deliver(page.error()); return; }
            auto assets = encodePage(nodetool::rows::decodeAssetPage(page.value()), &nodetool::rows::AssetPage::assets,
                                     nodetool::protocol::assets::toJson_AssetResponse);
            if (!assets) { deliver(assets.error()); return; }
            deliver(QJsonObject{{"assets", assets.value()}});
        }));
    } else if (procedure == QLatin1String("workflows.get")) {
        m_tasks.push_back(rows->get(nodetool::rows::Kind::Workflow, input.value("id").toString().toStdString()).then(m_receiver, [deliver](nodetool::Result<nodetool::Bytes> row) {
            if (!row) { deliver(row.error()); return; }
            auto workflow = nodetool::rows::decodeWorkflow(row.value());
            if (!workflow) { deliver(workflow.error()); return; }
            deliver(QJsonObject{{"name", QString::fromStdString(workflow.value().name)}});
        }));
    } else {
        return false;
    }
    // Finished tasks hold only their spent state. A pending task stays: dropping it cancels its delivery.
    std::erase_if(m_tasks, [](const nodetool::Task &task) { return !task.pending(); });
    return true;
}
void AccountJobs::request(const QString &procedure, const QJsonObject &input, bool mutation, // json-boundary: tRPC wire values
                          std::function<void(QJsonObject, QString)> callback) { // json-boundary: tRPC wire values
    const Delivered delivered = [callback](QJsonObject data, QString error, bool) { callback(std::move(data), std::move(error)); }; // json-boundary: tRPC wire values
    if (hostRequest(procedure, input, mutation, delivered)) { return; }
    callback({}, QStringLiteral("Connect to a server first"));
}
void AccountJobs::failWaiting(const QString &message) {
    // The cache is shared by every tab with these credentials. One tab's failed
    // host leaves the work to another tab's live host.
    if (currentRows()) { return; }
    if (!std::exchange(m_pending, false)) { return; }
    m_error = message;
    emit changed();
}
void AccountJobs::refresh(bool staleOnly) {
    if (staleOnly && m_updated > 0 && QDateTime::currentMSecsSinceEpoch() - m_updated < 10000) {
        return;
    }
    if (m_loading) {
        m_again |= !staleOnly;
        return;
    }
    const auto rows = currentRows();
    if (!rows) {
        m_pending = true;
        return;
    }
    watchJobs();
    m_loading = true;
    (void)hostRequest("jobs.list", {{"limit", 20}}, false, [this](QJsonObject data, QString error, bool hostLost) { // json-boundary: tRPC wire values
        m_loading = false;
        if (!error.isEmpty() && hostLost) {
            refresh();
            return;
        }
        if (!error.isEmpty() && error != m_error) {
            m_error = error;
            emit changed();
        }
        if (error.isEmpty()) {
            m_rows.clear();
            // A refresh replaces the rows, so names fetched before fill in again
            // and only workflows not asked about yet are fetched.
            QSet<QString> workflows;
            for (const auto &entry : data["jobs"].toArray()) {
                const auto obj = entry.toObject();
                AccountJobRow row{obj["id"].toString(), obj["workflow_id"].toString(), obj["name"].toString(),
                                  obj["status"].toString(), obj.toVariantMap()};
                if (row.name.isEmpty()) {
                    if (m_workflowNames.contains(row.workflowId)) {
                        row.name = m_workflowNames.value(row.workflowId);
                        row.fields.insert(QStringLiteral("name"), row.name);
                    } else if (!row.workflowId.isEmpty() && !m_namesRequested.contains(row.workflowId)) {
                        workflows.insert(row.workflowId);
                    }
                }
                m_rows.append(std::move(row));
            }
            m_error.clear();
            m_updated = QDateTime::currentMSecsSinceEpoch();
            emit changed();
            loadOutputs();
            for (const auto &id : workflows) {
                m_namesRequested.insert(id);
                request("workflows.get", {{"id", id}}, false, [this, id](QJsonObject workflow, QString error) { // json-boundary: tRPC wire values
                    if (!error.isEmpty()) {
                        // A later refresh asks again.
                        m_namesRequested.remove(id);
                        return;
                    }
                    const auto name = workflow["name"].toString("Untitled");
                    m_workflowNames.insert(id, name);
                    for (auto &row : m_rows) {
                        if (row.workflowId == id && row.name.isEmpty()) {
                            row.name = name;
                            row.fields.insert(QStringLiteral("name"), name);
                        }
                    }
                    emit changed();
                });
            }
        }
        if (std::exchange(m_again, false)) {
            refresh();
        }
    });
}
void AccountJobs::loadOutputs() {
    for (const auto &row : std::as_const(m_rows)) {
        if (row.id.isEmpty() || row.status != "completed" || m_outputsRequested.contains(row.id)) {
            continue;
        }
        const auto id = row.id;
        m_outputsRequested.insert(id);
        request("assets.list", {{"job_id", id}}, false, [this, id](QJsonObject data, QString error) { // json-boundary: tRPC wire values
            if (!error.isEmpty()) {
                // A later refresh asks again.
                m_outputsRequested.remove(id);
                return;
            }
            QVector<AccountJobAsset> outputs;
            for (const auto &value : data["assets"].toArray()) {
                const auto asset = value.toObject();
                if (asset["content_type"].toString() == "folder") {
                    continue;
                }
                outputs.append({asset["id"].toString(), asset["name"].toString(), asset["content_type"].toString(),
                                asset["get_url"].toString(), asset["thumb_url"].toString()});
            }
            m_outputs.insert(id, outputs);
            if (!outputs.isEmpty()) {
                emit changed();
            }
        });
    }
}
void AccountJobs::cancel(const QString &id) {
    if (m_stopping.contains(id)) {
        return;
    }
    m_stopping.insert(id);
    emit changed();
    request("jobs.cancel", {{"id", id}}, true, [this, id](QJsonObject data, QString error) { // json-boundary: tRPC wire values
        m_stopping.remove(id);
        if (!error.isEmpty()) {
            emit errorOccurred("Could not cancel job: " + error);
        } else {
            const auto status = data["status"].toString();
            emit cancelled(id, status);
            for (auto &row : m_rows) {
                if (row.id == id) {
                    row.status = status;
                    row.fields.insert(QStringLiteral("status"), status);
                }
            }
        }
        emit changed();
        refresh();
    });
}
}
