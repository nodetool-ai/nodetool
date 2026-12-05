#include "AccountJobs.h"
#include <QDateTime>
#include <QJsonDocument> // json-boundary: tRPC HTTP wire codec
#include <QJsonObject> // json-boundary: tRPC HTTP wire boundary
#include <QNetworkReply>
#include <QPointer>
#include "../host/EditorHost.h"
#include "../host/RowJson.h"
#include <nodetool/rows/typed.h>
#include <QUrlQuery>
#include <utility>
#include "nodetool/account/qt/ServerToken.h"

namespace nodetool::node_editor {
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
        cache = QSharedPointer<AccountJobs>::create(base, token);
        caches.insert(key, cache.toWeakRef());
    }
    return cache;
}
AccountJobs::AccountJobs(QUrl base, QString token)
    : m_network(this), m_base(std::move(base)), m_token(std::move(token)) {}

void AccountJobs::setHost(const std::shared_ptr<EditorHost> &host) {
    if (!host) { return; }
    std::weak_ptr<EditorHost> weak = host;
    m_rowsSource = [weak]() -> std::shared_ptr<nodetool::rows::Rows> {
        auto live = weak.lock();
        return live && !live->revoked() ? live->rows() : nullptr;
    };
    m_mutate = [weak](const QString &procedure, const QJsonObject &input) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
        auto live = weak.lock();
        if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
        return live->rpc().mutate(procedure, input);
    };
    // No Rows::watch(Job) yet: the change feed opens a second /ws socket, which
    // the single-socket wire fakes cannot tell from the run socket. The run
    // socket's job messages keep driving refresh() until A5 moves it.
}
void AccountJobs::setRows(std::shared_ptr<nodetool::rows::Rows> rows, Mutate mutate) {
    m_rowsSource = [rows] { return rows; };
    m_mutate = std::move(mutate);
}
bool AccountJobs::hostRequest(const QString &procedure, const QJsonObject &input, bool mutation, // json-boundary: tRPC wire values
                              std::function<void(QJsonObject, QString)> &callback) { // json-boundary: tRPC wire values
    const auto rows = m_rowsSource ? m_rowsSource() : nullptr;
    if (!rows) { return false; }
    const auto deliver = [self = QPointer(this), callback](nodetool::Result<QJsonObject> data) { // json-boundary: tRPC wire values
        if (!self) { return; }
        if (!data) { callback({}, QString::fromStdString(data.error().message)); return; }
        callback(data.value(), {});
    };
    if (mutation) {
        m_tasks.push_back(m_mutate(procedure, input).then(m_receiver, [deliver](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire values
            if (!data) { deliver(data.error()); return; }
            deliver(data.value().toObject());
        }));
    } else if (procedure == QLatin1String("jobs.list")) {
        nodetool::rows::ListOptions options;
        options.limit = static_cast<std::uint32_t>(input.value("limit").toInt(20));
        m_tasks.push_back(rows->listPage(nodetool::rows::Kind::Job, std::move(options)).then(m_receiver, [deliver](nodetool::Result<nodetool::rows::RowPage> page) {
            if (!page) { deliver(page.error()); return; }
            auto jobs = rowjson::jobs(page.value());
            if (!jobs) { deliver(jobs.error()); return; }
            deliver(QJsonObject{{"jobs", jobs.value()}});
        }));
    } else if (procedure == QLatin1String("assets.list")) {
        nodetool::rows::ListOptions options;
        options.rawQueryJson = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
        m_tasks.push_back(rows->listPage(nodetool::rows::Kind::Asset, std::move(options)).then(m_receiver, [deliver](nodetool::Result<nodetool::rows::RowPage> page) {
            if (!page) { deliver(page.error()); return; }
            auto assets = rowjson::assets(page.value());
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
    // Finished tasks hold only their spent state; drop them as the list grows.
    if (m_tasks.size() > 64) { m_tasks.erase(m_tasks.begin(), m_tasks.end() - 32); }
    return true;
}
void AccountJobs::request(const QString &procedure, const QJsonObject &input, bool mutation, // json-boundary: tRPC HTTP wire boundary
                          std::function<void(QJsonObject, QString)> callback) { // json-boundary: tRPC HTTP wire boundary
    if (hostRequest(procedure, input, mutation, callback)) { return; }
    auto url = m_base.resolved(QUrl("/trpc/" + procedure));
    const auto bytes = QJsonDocument(input).toJson(QJsonDocument::Compact); // json-boundary: tRPC HTTP wire codec
    if (!mutation) {
        QUrlQuery query;
        query.addQueryItem("input", QString::fromUtf8(bytes));
        url.setQuery(query);
    }
    QNetworkRequest request(url);
    request.setTransferTimeout(30000);
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    nodetool::account::qt::attachServerToken(request, m_base, m_token);
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    auto reply = mutation ? m_network.post(request, bytes) : m_network.get(request);
    connect(reply, &QNetworkReply::finished, this, [reply, callback = std::move(callback)] {
        const auto bytes = reply->readAll();
        const auto envelope = QJsonDocument::fromJson(bytes).object(); // json-boundary: tRPC HTTP wire codec
        auto data = envelope["result"].toObject()["data"].toObject();
        if (data["json"].isObject()) {
            data = data["json"].toObject();
        }
        QString error;
        if (reply->error() != QNetworkReply::NoError || envelope.contains("error") || !envelope.contains("result") || bytes.size() > 32 * 1024 * 1024) {
            error = envelope["error"].toObject()["message"].toString(reply->errorString());
        }
        reply->deleteLater();
        callback(data, error);
    });
}
void AccountJobs::refresh(bool staleOnly) {
    if (staleOnly && m_updated > 0 && QDateTime::currentMSecsSinceEpoch() - m_updated < 10000) {
        return;
    }
    if (m_loading) {
        m_again |= !staleOnly;
        return;
    }
    m_loading = true;
    request("jobs.list", {{"limit", 20}}, false, [this](QJsonObject data, QString error) { // json-boundary: tRPC HTTP wire boundary
        m_loading = false;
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
                request("workflows.get", {{"id", id}}, false, [this, id](QJsonObject workflow, QString error) { // json-boundary: tRPC HTTP wire boundary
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
        request("assets.list", {{"job_id", id}}, false, [this, id](QJsonObject data, QString error) { // json-boundary: tRPC HTTP wire boundary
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
    request("jobs.cancel", {{"id", id}}, true, [this, id](QJsonObject data, QString error) { // json-boundary: tRPC HTTP wire boundary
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
