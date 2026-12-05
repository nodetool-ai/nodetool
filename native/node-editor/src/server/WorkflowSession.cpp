#include "WorkflowSession.h"
#include "../media/LocalMediaStore.h"
#include <QCoreApplication>
#include "../document/WorkflowMerge.h"
#include <QJsonArray> // json-boundary: wire JSON array handling
#include <QDateTime>
#include <QBuffer>
#include <QDir>
#include <QImage>
#include <QFileInfo>
#include <QJsonDocument> // json-boundary: HTTP/GraphRunner JSON wire codec
#include <QNetworkCookieJar>
#include <QNetworkReply>
#include <QPointer>
#include "../host/EditorHost.h"
#include <nodetool/session/session.h>
#include <nodetool/net/egress.h>
#include <nodetool/qt/receiver.h>
#include <QRegularExpression>
#include <QSet>
#include <QTimer>
#include <QUrlQuery>
#include <algorithm>
#include <utility>
#include <QUuid>
#include "nodetool/account/qt/ServerToken.h"
namespace nodetool::node_editor {
namespace {
// UI thread only. Store encoded clip bytes before bounded output previews see them.
QJsonValue storeLocalClips(const QJsonValue &value, const QString &run) { // json-boundary: dynamic runner output payload
  if (value.isArray()) {
    QJsonArray items; // json-boundary: dynamic runner output payload
    for (const auto &item : value.toArray()) { items.append(storeLocalClips(item, run)); }
    return items;
  }
  if (!value.isObject()) { return value; }
  auto object = value.toObject();
  if (object.value("type") == "audio" && object.value("data").isString()) {
    const auto bytes = QByteArray::fromBase64(object.value("data").toString().toLatin1(), QByteArray::AbortOnBase64DecodingErrors);
    if (!bytes.isEmpty()) {
      object["uri"] = LocalMediaStore::instance().addClip(run, bytes, object.value("content_type").toString(object.value("mime_type").toString()));
      object.remove("data");
      object.remove("asset_id");
      return object;
    }
  }
  for (auto it = object.begin(); it != object.end(); ++it) { it.value() = storeLocalClips(it.value(), run); }
  return object;
}
// A local-media:// entry the store no longer holds because its run was dropped.
bool holdsReleasedLocalMedia(const QJsonValue &value) { // json-boundary: dynamic generation output payload
  if (value.isArray()) {
    for (const auto &item : value.toArray()) { if (holdsReleasedLocalMedia(item)) { return true; } }
    return false;
  }
  if (!value.isObject()) { return false; }
  const auto object = value.toObject();
  const auto uri = object["uri"].toString();
  if (LocalMediaStore::isLocalMedia(uri)) { return !LocalMediaStore::instance().contains(uri); }
  for (const auto &item : object) { if (holdsReleasedLocalMedia(item)) { return true; } }
  return false;
}
// The runner reads inline bytes rather than process-local locators. Images
// encode as PNG. Clips keep their original encoded bytes.
QJsonValue inlineLocalMedia(const QJsonValue &value) { // json-boundary: runner wire media inlining
  if (value.isArray()) {
    QJsonArray items; // json-boundary: runner wire media inlining
    for (const auto &item : value.toArray()) { items.append(inlineLocalMedia(item)); }
    return items;
  }
  if (!value.isObject()) { return value; }
  auto object = value.toObject();
  const auto uri = object.value("uri").toString();
  if (LocalMediaStore::isLocalMedia(uri)) {
    const auto clip = LocalMediaStore::instance().clip(uri);
    if (!clip.isNull()) {
      object.remove("uri");
      object["data"] = QString::fromLatin1(clip.bytes.toBase64());
      object["content_type"] = clip.contentType;
      return object;
    }
    const auto image = LocalMediaStore::instance().image(uri);
    if (image.isNull()) { return value; }
    const QImage pixels(image.rgba->data(), int(image.width), int(image.height), int(image.width) * 4, QImage::Format_RGBA8888);
    QByteArray png;
    QBuffer buffer(&png);
    buffer.open(QIODevice::WriteOnly);
    // Quality 100 stores the pixels without compression, the fastest encode.
    pixels.save(&buffer, "PNG", 100);
    object.remove("uri");
    object["mimeType"] = "image/png";
    object["data"] = QString::fromLatin1(png.toBase64());
    object["width"] = double(image.width);
    object["height"] = double(image.height);
    return object;
  }
  for (auto it = object.begin(); it != object.end(); ++it) { it.value() = inlineLocalMedia(it.value()); }
  return object;
}

QHash<QString, schema::NodeMetadata> indexMetadataJson(const QJsonArray &metadata) { // json-boundary: legacy metadata JSON decode
  QHash<QString, schema::NodeMetadata> indexed;
  for (const auto &entry : metadata) {
    auto meta = schema::NodeMetadata::fromJson(entry.toObject());
    if (!meta.node_type.isEmpty()) { indexed.insert(meta.node_type, std::move(meta)); }
  }
  return indexed;
}

bool isNodeBypassed(const schema::GraphNode &node) {
  return node.ui_properties.has_value() && node.ui_properties->value.has_value() &&
         node.ui_properties->value->get().bypassedOr(false);
}
} // namespace
void WorkflowSession::setGuestBundlePath(const QString &path) { RunController::setGuestBundlePath(path); }
size_t WorkflowSession::finishLocalRunJobs(std::chrono::steady_clock::time_point deadline) {
  return RunController::finishLocalRunJobs(deadline);
}
bool WorkflowSession::localRunnerReady() const { return m_runs.localReady(); }
QString WorkflowSession::runProjectTyped(const schema::WorkflowResponse &snapshot) const {
  const auto id = snapshot.project_id().value_or(QString{});
  return id.isEmpty() ? m_openProject : id;
}
QString WorkflowSession::runProject(const QJsonObject &snapshot) const { // json-boundary: legacy JSON overload
  const auto id = snapshot.value("project_id").toString();
  return id.isEmpty() ? m_openProject : id;
}
bool WorkflowSession::runsLocallyTyped(const schema::GraphNode &node) const {
  return runsLocally(node.toJson());
}
bool WorkflowSession::runsLocally(const QJsonObject &node) const { // json-boundary: run admission check
  const QJsonObject graph{{"nodes", QJsonArray{node}}, {"edges", QJsonArray{}}}; // json-boundary: run admission check
  return m_runs.admitsLocally(QJsonDocument(graph).toJson(QJsonDocument::Compact), runProject(workflow())); // json-boundary: run admission check
}
WorkflowSession::WorkflowSession(QObject *parent)
    : QObject(parent), m_hostReceiver(nodetool::qt::Receiver::create(this)), m_history(&m_generations, this),
      m_runs(this), m_network(this) {
  m_store.setAutosaveDelay(750);
  m_store.setSnapshotSource([this] { return workflow(); });
  // The merge keeps the draft's side of a contested unit and lists it for review.
  // A document that refuses the merged graph gets the whole-workflow review.
  m_store.setMerge([this](const QJsonObject &base, const QJsonObject &local, const QJsonObject &remote, // json-boundary: workflow snapshots
                          const QList<MergeOpTouch> &ops) -> std::optional<QJsonObject> {
    const auto result = mergeWorkflowSnapshotsTyped(schema::WorkflowResponse::fromJson(base), schema::WorkflowResponse::fromJson(local),
                                                    schema::WorkflowResponse::fromJson(remote), ops);
    auto merged = result.snapshot.toJson();
    QVariantList conflicts;
    for (const auto &conflict : result.conflicts) {
      conflicts.append(QVariantMap{{"kind", conflict.kind}, {"id", conflict.id}, {"label", conflict.label},
                                   {"reason", conflict.reason}, {"remoteDeleted", conflict.external.isNull()}});
    }
    const auto graph = merged["graph"].toObject();
    if (m_graphApplier && graph != local["graph"].toObject() && !m_graphApplier(graph)) { return std::nullopt; }
    m_heldConflicts = conflicts;
    return merged;
  });
  connect(&m_store, &WorkflowStore::opened, this, &WorkflowSession::storeOpened);
  connect(&m_store, &WorkflowStore::changed, this, &WorkflowSession::syncStore);
  connect(&m_store, &WorkflowStore::merged, this, &WorkflowSession::storeMerged);
  connect(&m_store, &WorkflowStore::saved, this, [this] { syncStore(); emit saved(m_id); });
  connect(&m_store, &WorkflowStore::conflict, this, [this] { syncStore(); emit saveConflict(m_id); });
  connect(&m_store, &WorkflowStore::failed, this, &WorkflowSession::errorOccurred);
  connect(&m_runs, &RunController::localReadyChanged, this, &WorkflowSession::stateChanged);
  connect(&m_runs, &RunController::linkChanged, this, &WorkflowSession::linkChanged);
  connect(&m_runs, &RunController::retryScheduled, this, &WorkflowSession::reconnectScheduled);
  connect(&m_runs, &RunController::serverMessage, this, &WorkflowSession::serverMessage);
  connect(&m_runs, &RunController::runMessage, this, [this](const QString &jobId, QJsonObject message, bool local) { // json-boundary: run message
    if (local) {
      receiveLocal(jobId, std::move(message));
    } else {
      ingestRunEvent(std::move(message));
    }
  });
  connect(&m_runs, &RunController::startFailed, this, [this](const QString &jobId, const QString &message) {
    auto &runs = m_runs.runs();
    if (runs.contains(jobId) && !runs[jobId].terminal) {
      runs[jobId].uncertain = !m_runs.inProcess(jobId);
      runs[jobId].hasUncertain = true;
      if (m_runs.inProcess(jobId)) {
        runs[jobId].terminal = true;
        runs[jobId].status = QStringLiteral("failed");
        runs[jobId].error = message;
        runs[jobId].hasError = true;
      }
    }
    emit errorOccurred(message);
    emit stateChanged();
  });
  connect(&m_history, &GenerationHistory::changed, this, &WorkflowSession::generationsChanged);
}
WorkflowSession::~WorkflowSession() = default;
QString WorkflowSession::connectionState() const {
  if (connected()) {
    return QStringLiteral("connected");
  }
  if (m_base.isEmpty()) {
    return QStringLiteral("idle");
  }
  using nodetool::runs::LinkState;
  if (!m_runs.hasServer()) {
    return m_hostOpen.pending() ? QStringLiteral("connecting") : QStringLiteral("offline");
  }
  return m_retrying || m_runs.link() == LinkState::Connecting ? QStringLiteral("connecting") : QStringLiteral("offline");
}
QString WorkflowSession::connectionDetail() const {
  if (!m_hostError.isEmpty()) {
    return m_hostError;
  }
  if (connected() || m_base.isEmpty()) {
    return {};
  }
  if (m_gaveUp) {
    return QStringLiteral("Connection failed");
  }
  return m_reconnectAttempt > 0 ? QString::fromUtf8("Reconnecting\u2026 (attempt %1)").arg(m_reconnectAttempt) : QString{};
}
// The run socket's state changed. The server backend follows handleClose and
// shouldReconnect in web/src/lib/websocket/WebSocketManager.ts.
void WorkflowSession::linkChanged() {
  using nodetool::runs::LinkState;
  const auto link = m_runs.link();
  m_retrying = false;
  if (link == LinkState::Ready) {
    m_reconnectAttempt = 0;
    m_gaveUp = false;
    emit stateChanged();
    // The host's open already listed the jobs. A reopened socket may have missed changes.
    if (std::exchange(m_linkWasUp, true) && m_accountJobs) {
      m_accountJobs->refresh(true);
    }
    return;
  }
  if (!m_systemStats.isEmpty()) {
    m_systemStats.clear();
    emit systemStatsChanged();
  }
  if (link == LinkState::Reconnecting) {
    // A failed retry shows as the status bar's attempt count. Panels such as Versions show
    // the last session error, so only a first connect that never opened and giving up report one.
    if (m_runs.attempt() == 1 && m_reconnectAttempt == 0 && !m_runs.everReady()) {
      emit errorOccurred(QStringLiteral("Connection failed"));
    }
    m_reconnectAttempt = m_runs.attempt();
  } else if (link == LinkState::Down && m_runs.hasServer() && !m_gaveUp) {
    m_gaveUp = true;
    if (m_runs.attempt() > 0) {
      emit errorOccurred(QStringLiteral("Connection failed"));
    }
  }
  emit stateChanged();
}
void WorkflowSession::setSnapshotProvider(std::function<QJsonObject()> provider) { // json-boundary: persisted workflow wire snapshot
    m_snapshotProvider = std::move(provider);
}
QJsonObject WorkflowSession::workflow() const { // json-boundary: persisted workflow wire snapshot
    if (m_snapshotProvider && m_snapshotEdit != m_edit) {
        m_workflow = m_snapshotProvider();
        m_snapshotEdit = m_edit;
    }
    return m_workflow;
}
void WorkflowSession::documentChanged() {
    ++m_edit;
    m_dirty = true;
    if (!m_conflictPending) { m_autosaveState = "unsaved"; }
    m_store.markEdited();
    // Presentation may wait for the next turn. The edit counter and dirty
    // state above, and every workflow() read, already reflect this edit.
    if (!m_documentNotificationPending) {
        m_documentNotificationPending = true;
        QTimer::singleShot(0, this, &WorkflowSession::flushDocumentNotification);
    }
}
void WorkflowSession::flushDocumentNotification() {
    if (!m_documentNotificationPending) {
        return;
    }
    m_documentNotificationPending = false;
    emit workflowChanged();
    emit stateChanged();
}
QString WorkflowSession::jobsError() const {
    return m_accountJobs ? m_accountJobs->error() : QString();
}
QVariantList WorkflowSession::queue() const {
    QVariantList result;
    QSet<QString> seen;
    auto append = [&](const QString &id, QVariantMap row) {
        row.insert(QStringLiteral("jobId"), id);
        row.insert(QStringLiteral("editedSinceError"),
                   row.contains(QStringLiteral("edit")) &&
                       row.value(QStringLiteral("edit")).toDouble() != static_cast<double>(m_edit));
        const auto status = row.value(QStringLiteral("status")).toString();
        row.insert(QStringLiteral("terminal"),
                   QStringList{"cancelled", "completed", "failed", "timed_out"}.contains(status));
        row.insert(QStringLiteral("stopping"), m_accountJobs && m_accountJobs->stopping(id));
        if (m_accountJobs && status == QLatin1String("completed")) {
            QVariantList assets;
            for (const auto &asset : m_accountJobs->typedOutputs(id)) {
                assets.append(asset.toVariantMap());
            }
            row.insert(QStringLiteral("outputAssets"), assets);
        }
        row.insert(QStringLiteral("local"), m_runs.runs().contains(id));
        if (row.value(QStringLiteral("name")).toString().isEmpty()) {
            const auto current = workflow();
            row.insert(QStringLiteral("name"),
                       row.value(QStringLiteral("workflow_id")).toString() == current["id"].toString()
                           ? current["name"].toString(QStringLiteral("Untitled"))
                           : QStringLiteral("Untitled"));
        }
        result.append(std::move(row));
        seen.insert(id);
    };
    if (m_accountJobs) {
        for (const auto &accountRow : m_accountJobs->typedRows()) {
            auto row = accountRow.fields;
            const auto &id = accountRow.id;
            if (m_runs.runs().contains(id)) {
                const auto &live = m_runs.runs().value(id);
                row.insert(QStringLiteral("status"), live.status);
                if (live.hasQueuePosition) { row.insert(QStringLiteral("queue_position"), live.queuePosition); }
                if (live.hasError) { row.insert(QStringLiteral("error"), live.error); }
                if (live.hasUncertain) { row.insert(QStringLiteral("uncertain"), live.uncertain); }
                row.insert(QStringLiteral("order"), static_cast<double>(live.order));
                row.insert(QStringLiteral("edit"), static_cast<double>(live.edit));
                if (!row.contains(QStringLiteral("started_at")) || row.value(QStringLiteral("started_at")).isNull()) {
                    row.insert(QStringLiteral("started_at"), live.startedAt);
                }
            }
            append(id, std::move(row));
        }
    }
    QStringList local = m_runs.runs().keys();
    std::sort(local.begin(), local.end(), [this](const QString &a, const QString &b) {
        return m_runs.runs().value(a).order > m_runs.runs().value(b).order;
    });
    for (const auto &id : local) {
        if (!seen.contains(id)) {
            const auto &run = m_runs.runs().value(id);
            QVariantMap row;
            row.insert(QStringLiteral("workflow_id"), run.workflowId);
            row.insert(QStringLiteral("last_seq"), run.lastSeq);
            row.insert(QStringLiteral("status"), run.status);
            row.insert(QStringLiteral("name"), run.name);
            row.insert(QStringLiteral("edit"), static_cast<double>(run.edit));
            row.insert(QStringLiteral("started_at"), run.startedAt);
            row.insert(QStringLiteral("order"), static_cast<double>(run.order));
            if (run.hasQueuePosition) { row.insert(QStringLiteral("queue_position"), run.queuePosition); }
            if (run.hasError) { row.insert(QStringLiteral("error"), run.error); }
            if (run.hasUncertain) { row.insert(QStringLiteral("uncertain"), run.uncertain); }
            append(id, std::move(row));
        }
    }
    return result;
}

void WorkflowSession::disconnectFromServer() {
    if (m_accountJobs) {
        disconnect(m_accountJobs.data(), nullptr, this, nullptr);
        m_accountJobs.clear();
    }
  // A replaced host signs out: its in-flight and later requests fail. The
  // deleter retires it on a helper thread.
  m_hostOpen = nodetool::Task{};
  m_hostError.clear();
  const bool hadHost = m_host != nullptr;
  if (m_host) {
    m_host->revoke();
    m_host.reset();
    m_history.setHost(nullptr);
  }
  if (hadHost && !m_reconnecting) {
    emit hostChanged(nullptr);
  }
  m_pendingOpen.clear();
  m_saveWhenHost = false;
  m_store.detach();
  m_store.setDocuments(nullptr);
  m_mergeConflicts.clear();
  m_heldConflicts.clear();
  m_conflictPending = false;
  m_remoteWorkflow = {};
  m_autosaveState = "saved";
  m_history.reset();
  m_history.expectHost(false);
  m_generations.clear();
  m_runMetadata = {};
  ++m_epoch;
  // Closing on purpose is not a drop. The host's deleter shuts its run socket down.
  m_gaveUp = false;
  m_reconnectAttempt = 0;
  for (auto *r : m_network.findChildren<QNetworkReply *>()) {
    r->abort();
  }
  m_network.clearAccessCache();
  m_network.setCookieJar(new QNetworkCookieJar(&m_network));
  m_token.clear();
  m_base = QUrl{};
  m_userId.clear();
  // In-process runs do not depend on the server connection.
  m_runs.setServer(nullptr);
  m_linkWasUp = false;
  ++m_edit;
  m_workflow = {};
  // A host retains its local document across credential changes. Standalone
  // sessions have no document provider and keep the empty snapshot.
  if (!m_snapshotProvider) {
    m_snapshotEdit = m_edit;
  }
  m_catalog = {};
  m_id.clear();
  m_revision.clear();
  m_dirty = false;
  m_saving = false;
  if (!m_systemStats.isEmpty()) {
    m_systemStats.clear();
    emit systemStatsChanged();
  }
  if (!m_reconnecting) {
    emit credentialsChanged({}, {}, {});
  }
  emit workflowChanged();
  emit catalogChanged();
  emit stateChanged();
}
void WorkflowSession::connectToServer(const QUrl &base, const QString &token,
                                      const QString &userId) {
  if ((base.scheme() != "http" && base.scheme() != "https") ||
      base.host().isEmpty() || !base.userInfo().isEmpty() ||
      !base.query().isEmpty() || !base.fragment().isEmpty()) {
    emit errorOccurred("Enter an HTTP or HTTPS server URL without credentials, "
                       "query or fragment");
    return;
  }
  // The same loopback test as ServerSession, so both refuse the same servers.
  if (base.scheme() == "http" && !token.isEmpty() &&
      !nodetool::net::isLoopbackIpLiteral(base.host().toStdString())) {
    disconnectFromServer();
    // The host policy refuses a token over remote plain http://. The status
    // bar detail keeps the reason in view until the next connect.
    m_hostError = QStringLiteral("A sign-in token needs https:// for a remote server");
    emit stateChanged();
    emit errorOccurred(m_hostError);
    return;
  }
  // A reconnect reports one change. Tabs share credentials, so an intermediate
  // empty report would disconnect the other tabs.
  m_reconnecting = true;
  disconnectFromServer();
  m_reconnecting = false;
  m_base = base;
  m_token = token;
  m_userId = userId;
    const auto accountEpoch = m_epoch;
    m_accountJobs = AccountJobs::acquire(m_base, m_token, m_userId);
    connect(m_accountJobs.data(), &AccountJobs::changed, this, [this, accountEpoch] {
        if (accountEpoch != m_epoch) {
            return;
        }
        for (const auto &row : m_accountJobs->typedRows()) {
            if (m_runs.runs().contains(row.id) && row.status == QLatin1String("cancelled")) {
                m_runs.runs()[row.id].status = QStringLiteral("cancelled");
                m_runs.runs()[row.id].terminal = true;
            }
        }
        emit stateChanged();
    });
    connect(m_accountJobs.data(), &AccountJobs::cancelled, this, [this, accountEpoch](QString id, QString status) {
        if (accountEpoch != m_epoch) {
            return;
        }
        if (m_runs.runs().contains(id)) {
            m_runs.runs()[id].status = status;
            m_runs.runs()[id].terminal = QStringList{"cancelled", "failed", "completed"}.contains(status);
            emit stateChanged();
        }
    });
    connect(m_accountJobs.data(), &AccountJobs::errorOccurred, this, &WorkflowSession::errorOccurred);
    m_accountJobs->refresh(true);
  emit credentialsChanged(m_base, m_token, m_userId);
  openHost();
  loadCatalog();
}
void WorkflowSession::openHost() {
  // The host opens for https://, for loopback http:// and for a remote http://
  // server without a token. A token over remote plain http:// stays refused,
  // and the status bar shows why.
  m_hostError.clear();
  m_history.expectHost(true);
  const auto epoch = m_epoch;
  QPointer<WorkflowSession> self(this);
  // The host's run socket carries the session's resource_change feed: the tab keeps one /ws.
  EditorHost::RemoteOptions options;
  options.baseUrl = m_base;
  options.token = m_token;
  options.userId = m_userId;
  options.runSocket = true;
  options.runPolicy = m_runs.policy();
  m_hostOpen = EditorHost::openAsync(std::move(options))
                   .then(m_hostReceiver, [self, epoch](nodetool::Result<std::shared_ptr<EditorHost>> opened) {
                     if (!self || self->m_epoch != epoch) {
                       return;
                     }
                     if (!opened) {
                       qWarning("EditorHost did not open: %s", opened.error().message.c_str());
                       self->m_hostError = QStringLiteral("Server connection failed: %1")
                                               .arg(QString::fromStdString(opened.error().message));
                       emit self->stateChanged();
                       emit self->errorOccurred(self->m_hostError);
                       self->m_history.failWaiting(self->m_hostError);
                       self->m_pendingOpen.clear();
                       self->m_saveWhenHost = false;
                       if (self->m_accountJobs) { self->m_accountJobs->failWaiting(self->m_hostError); }
                       emit self->hostFailed(self->m_hostError);
                       return;
                     }
                     self->m_host = std::move(opened).value();
                     self->m_history.setHost(self->m_host);
                     self->m_store.setDocuments(self->m_host->documents());
                     if (std::exchange(self->m_saveWhenHost, false)) { self->save(); }
                     if (!self->m_pendingOpen.isEmpty()) {
                       // The edit count from the original request decides whether the load still applies.
                       self->m_opening = true;
                       self->m_store.open(std::exchange(self->m_pendingOpen, QString{}));
                     }
                     self->m_runs.setServer(self->m_host->runs());
                     self->m_runs.setOpenProject(self->m_openProject);
                     if (self->m_accountJobs) { self->m_accountJobs->setHost(self->m_host); }
                     emit self->hostChanged(self->m_host);
                   });
}
void WorkflowSession::request(const QByteArray &method, const QString &path,
                              const QJsonObject &body, Callback cb) { // json-boundary: REST/tRPC HTTP wire boundary
  if (m_base.isEmpty()) {
    cb({}, 0, "Connect to a server first");
    return;
  }
  QNetworkRequest req(m_base.resolved(QUrl(path)));
  req.setTransferTimeout(30000);
  req.setAttribute(QNetworkRequest::RedirectPolicyAttribute,
                   QNetworkRequest::ManualRedirectPolicy);
  nodetool::account::qt::attachServerToken(req, m_base, m_token);
  req.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
  auto *reply = m_network.sendCustomRequest(
      req, method,
      method == "GET" ? QByteArray{}
                      : QJsonDocument(body).toJson(QJsonDocument::Compact)); // json-boundary: REST/tRPC HTTP wire codec
  const auto epoch = m_epoch;
  connect(reply, &QNetworkReply::readyRead, this, [reply] {
    if (reply->bytesAvailable() > 32 * 1024 * 1024) {
      reply->abort();
    }
  });
  connect(
      reply, &QNetworkReply::finished, this,
      [this, reply, epoch, cb = std::move(cb)] {
        const auto bytes = reply->readAll();
        const auto status =
            reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const auto networkError = reply->error();
        reply->deleteLater();
        if (epoch != m_epoch) {
          return;
        }
        QJsonParseError parse; // json-boundary: REST/tRPC HTTP wire codec
        auto doc = QJsonDocument::fromJson(bytes, &parse); // json-boundary: REST/tRPC HTTP wire codec
        if (networkError != QNetworkReply::NoError || status < 200 ||
            status >= 300) {
          cb({}, status, QString("Request failed (HTTP %1)").arg(status));
          return;
        }
        if (bytes.size() > 32 * 1024 * 1024 ||
            parse.error != QJsonParseError::NoError || // json-boundary: REST/tRPC HTTP wire codec
            (!doc.isObject() && !doc.isArray())) {
          cb({}, status, "Invalid or oversized JSON response");
          return;
        }
        cb(doc.isArray() ? QJsonObject{{"nodes", doc.array()}} : doc.object(), // json-boundary: REST/tRPC HTTP wire decode
           status, {});
      });
}
void WorkflowSession::listGenerations(std::function<void(QJsonArray, QString)> done) { // json-boundary: tRPC generations.list wire response
  if (m_base.isEmpty()) {
    done({}, QStringLiteral("Connect to a server to load generations."));
    return;
  }
  // GENERATION_HISTORY_LIMIT finished generations plus room for running ones.
  QUrlQuery query;
  query.addQueryItem("input", QString::fromUtf8(QJsonDocument(QJsonObject{{"limit", 100}}).toJson(QJsonDocument::Compact))); // json-boundary: tRPC HTTP wire codec
  request("GET", "/trpc/generations.list?" + query.toString(QUrl::FullyEncoded), {},
          [done = std::move(done)](QJsonObject response, int, QString error) { // json-boundary: tRPC HTTP wire decode
            auto data = response["result"].toObject()["data"].toObject();
            if (data["json"].isObject()) { data = data["json"].toObject(); }
            if (error.isEmpty() && !data["generations"].isArray()) { error = QStringLiteral("Invalid generations response"); }
            done(data["generations"].toArray(), error);
          });
}
void WorkflowSession::preflightCost(std::function<void(QJsonObject, QString)> done) { // json-boundary: REST preflight wire response
  if (!serverBound()) {
    done({}, QStringLiteral("Save the workflow to the server first"));
    return;
  }
  const QJsonObject body{{"workflow_id", m_id}, {"workspace_id", QJsonValue::Null}, // json-boundary: REST preflight wire request
                         {"workflow_etag", QJsonValue::Null}, {"interface_version", 1}, // json-boundary: REST preflight wire request
                         {"level", "static"}, {"inputs", QJsonObject{}}}; // json-boundary: REST preflight wire request
  request("POST", "/api/sdk/v1/preflight", body,
          [done = std::move(done)](QJsonObject summary, int, QString error) { // json-boundary: REST preflight wire response
            done(summary["cost"].toObject(), error);
          });
}
void WorkflowSession::providerCredits(const QString &provider, std::function<void(QJsonObject, QString)> done) { // json-boundary: REST provider credits wire response
  request("GET", "/api/" + provider + "/credits", {}, [done = std::move(done)](QJsonObject response, int status, QString error) { // json-boundary: REST provider credits wire response
    done(response, status == 204 ? QStringLiteral("No API key") : error);
  });
}
void WorkflowSession::falPricingEstimate(const QString &endpointId, std::function<void(QJsonObject, QString)> done) { // json-boundary: REST fal pricing wire response
  const QJsonObject body{{"endpoint_id", endpointId}, {"estimate_type", "historical_api_price"}, {"call_quantity", 1}}; // json-boundary: REST fal pricing wire request
  request("POST", "/api/fal/pricing/estimate", body, [done = std::move(done)](QJsonObject response, int status, QString error) { // json-boundary: REST fal pricing wire response
    done(response, status == 204 ? QStringLiteral("No estimate") : error);
  });
}
void WorkflowSession::loadCatalog() {
  request("GET", "/api/nodes/metadata?fields=full", {},
          [this](QJsonObject o, int, QString error) { // json-boundary: REST catalog wire response
            if (!error.isEmpty()) {
              emit errorOccurred(error);
              return;
            }
            m_catalog = o;
            emit catalogChanged();
          });
}
void WorkflowSession::openWorkflow(const QString &id) {
  // Documents comes with the host. A load asked for before it opens runs then.
  if (!m_host) {
    if (m_base.isEmpty() || (!m_hostOpen.pending() && !m_hostError.isEmpty())) {
      emit errorOccurred(m_hostError.isEmpty() ? QStringLiteral("Connect to a server first") : m_hostError);
      return;
    }
    m_pendingOpen = id;
    m_openEdit = m_edit;
    return;
  }
  m_pendingOpen.clear();
  m_opening = true;
  m_openEdit = m_edit;
  m_store.open(id);
}
void WorkflowSession::storeOpened() {
  // An edit made while the load was in flight keeps the local document unbound.
  if (std::exchange(m_opening, false) && m_openEdit != m_edit) {
    m_store.detach();
    return;
  }
  // A load or a reload of the server copy replaces the local document.
  m_workflow = m_store.snapshot();
  ++m_edit;
  m_snapshotEdit = m_edit;
  m_mergeConflicts.clear();
  syncStore();
  m_dirty = false;
  m_history.setWorkflow(schema::WorkflowResponse::fromJson(m_workflow));
  m_history.refresh();
  emit workflowOpened();
  emit workflowChanged();
  emit stateChanged();
}
void WorkflowSession::syncStore() {
  const bool bound = !m_store.id().isEmpty();
  if (bound) {
    if (m_id != m_store.id() || m_revision != m_store.revision()) {
      workflow();
      m_id = m_store.id();
      m_revision = m_store.revision();
      m_workflow.insert("id", m_id);
      m_workflow.insert("updated_at", m_revision);
      emit workflowChanged();
    }
    m_dirty = m_store.dirty();
  }
  m_saving = m_store.saving();
  const auto state = m_store.state();
  m_conflictPending = state == QLatin1String("conflict") || state == QLatin1String("deleted");
  m_remoteWorkflow = m_conflictPending ? m_store.remote() : QJsonObject{};
  if (!m_conflictPending) { m_mergeConflicts.clear(); }
  m_autosaveState = state;
  emit stateChanged();
}
void WorkflowSession::storeMerged(const QJsonObject &snapshot) { // json-boundary: merged workflow snapshot
  // The applied edit already holds the graph. Root members and the revision live here.
  auto merged = snapshot;
  if (m_graphApplier) { merged["graph"] = workflow()["graph"]; }
  m_workflow = merged;
  ++m_edit;
  m_snapshotEdit = m_edit;
  m_dirty = true;
  if (!m_heldConflicts.isEmpty()) {
    m_mergeConflicts = std::exchange(m_heldConflicts, {});
    m_store.holdConflict();
  }
  emit workflowChanged();
}
void WorkflowSession::acknowledgeRestoredVersion(const QJsonObject &response) { // json-boundary: tRPC restore wire response
  if (response["id"].toString() != m_id || response["updated_at"].toString().isEmpty()) {
    return;
  }
  m_store.acknowledge(response);
  syncStore();
}
void WorkflowSession::setSnapshot(const QJsonObject &snapshot) { // json-boundary: persisted workflow wire snapshot
  if (snapshot == m_workflow && m_snapshotEdit == m_edit) {
    return;
  }
  if (snapshot.value("id") != m_workflow.value("id")) {
    // Another document: the server binding ends.
    m_store.detach();
    m_id.clear();
    m_revision.clear();
  }
  m_workflow = snapshot;
  ++m_edit;
  m_snapshotEdit = m_edit;
  m_dirty = true;
  m_autosaveState = m_conflictPending ? m_autosaveState : QStringLiteral("unsaved");
  m_store.markEdited();
  syncStore();
  emit workflowChanged();
}
void WorkflowSession::save() {
  if (m_saving) {
    return;
  }
  if (remoteLoading()) {
    emit errorOccurred("Wait for the remote workflow comparison before saving");
    return;
  }
  if (m_id.isEmpty()) {
    // Documents comes with the host. A save asked for before it opens runs then.
    if (!m_host && m_hostOpen.pending()) {
      m_saveWhenHost = true;
      return;
    }
    m_store.create(workflow());
    return;
  }
  if (m_revision.isEmpty() || workflow()["id"].toString() != m_id) {
    emit errorOccurred("Reload the workflow revision before saving");
    return;
  }
  m_store.save();
}
void WorkflowSession::detachServerWorkflow() {
  m_pendingOpen.clear();
  m_store.detach();
  m_id.clear();
  m_revision.clear();
  syncStore();
  m_autosaveState = m_dirty ? "unsaved" : "saved";
  emit stateChanged();
}
void WorkflowSession::setAutosaveEnabled(bool enabled) {
  m_store.setAutosaveEnabled(enabled);
  emit stateChanged();
}
void WorkflowSession::flushAutosave() { m_store.flush(); }
void WorkflowSession::checkpointBeforeRun(std::function<void(bool)> done) {
  // Mirrors handleRun in web/src/hooks/useFloatingToolbarActions.ts: a forced "checkpoint"
  // autosave described "Before execution", skipped for an empty graph, awaited before the run.
  if (!serverBound() || m_conflictPending) {
    done(true);
    return;
  }
  m_store.checkpoint(std::move(done));
}
void WorkflowSession::refreshRemoteWorkflow() {
  if (!m_id.isEmpty()) { m_store.compare(); }
}
void WorkflowSession::reloadRemoteWorkflow() { m_store.reloadRemote(); }
void WorkflowSession::keepLocalWorkflow() { m_store.keepLocal(); }
void WorkflowSession::setOpenProject(const QString &projectKey) {
  if (projectKey == m_openProject) { return; }
  m_openProject = projectKey;
  m_runs.setOpenProject(projectKey);
}
void WorkflowSession::setTypedNodeMetadata(const QVector<schema::NodeMetadata> &metadata) {
  m_runMetadata.clear();
  for (const auto &meta : metadata) {
    if (!meta.node_type.isEmpty()) { m_runMetadata.insert(meta.node_type, meta); }
  }
}
void WorkflowSession::setNodeMetadata(const QJsonArray &metadata) { // json-boundary: legacy JSON overload
  m_runMetadata = indexMetadataJson(metadata);
}
QString WorkflowSession::runSelectedTyped(const schema::WorkflowResponse &snapshot,
                                          const QStringList &nodeIds,
                                          const QHash<QString, schema::NodeMetadata> &metadata,
                                          const QJsonObject &params) { // json-boundary: dynamic run params map
  return planAndSubmitTyped(snapshot, nodeIds, metadata, params, false, false);
}
QString WorkflowSession::runSelected(const QJsonObject &snapshot, // json-boundary: legacy JSON overload
                                     const QStringList &nodeIds,
                                     const QJsonArray &metadata, // json-boundary: legacy JSON overload
                                     const QJsonObject &params) { // json-boundary: dynamic run params map
  return planAndSubmitTyped(schema::WorkflowResponse::fromJson(snapshot), nodeIds,
                            indexMetadataJson(metadata), params, false, false);
}
QString WorkflowSession::runPreviewTyped(const schema::WorkflowResponse &snapshot, const QStringList &nodeIds,
                                         const QHash<QString, schema::NodeMetadata> &metadata, bool localOnly) {
  return planAndSubmitTyped(snapshot, nodeIds, metadata, {}, true, localOnly);
}
QString WorkflowSession::runPreview(const QJsonObject &snapshot, const QStringList &nodeIds, // json-boundary: legacy JSON overload
                                    const QJsonArray &metadata, bool localOnly) { // json-boundary: legacy JSON overload
  return planAndSubmitTyped(schema::WorkflowResponse::fromJson(snapshot), nodeIds,
                            indexMetadataJson(metadata), {}, true, localOnly);
}
QString WorkflowSession::planAndSubmitTyped(const schema::WorkflowResponse &snapshot, const QStringList &nodeIds,
                                            const QHash<QString, schema::NodeMetadata> &metadata,
                                            const QJsonObject &params, bool preview, bool localOnly) { // json-boundary: dynamic run params map
  if (localOnly && !localRunnerReady()) { return {}; }
  m_history.setWorkflow(snapshot);
  if (m_history.loading()) {
    if (!localOnly) { emit errorOccurred("Generation history is loading. Run the selection when loading finishes."); }
    return {};
  }
  auto generations = m_generations.generations(snapshot.id);
  for (auto &history : generations) {
    history.removeIf([](const ExecutionGeneration &entry) { return holdsReleasedLocalMedia(entry.outputs); });
  }
  PartialRunPlanner planner(snapshot, metadata, std::move(generations), QDateTime::currentMSecsSinceEpoch());
  planner.setPreview(preview);
  auto plan = planner.plan(nodeIds);
  if (!plan.ok) {
    if (!localOnly) { m_lastPlan = plan; emit errorOccurred(plan.error); }
    return {};
  }
  plan.snapshot = inlineLocalMedia(plan.snapshot).toObject();
  const auto id = submitRunJson(plan.snapshot, params, snapshot, metadata, plan.executed, localOnly);
  if (!id.isEmpty() || !localOnly) { m_lastPlan = std::move(plan); }
  return id;
}
QString WorkflowSession::runTyped(const schema::WorkflowResponse &snapshot, const QJsonObject &params) { // json-boundary: dynamic run params map
  m_lastPlan = {};
  if (!snapshot.graph.has_value() || !snapshot.graph->value.has_value()) {
    emit errorOccurred("Workflow requires a graph with nodes and edges");
    return {};
  }
  QStringList executed;
  for (const auto &nodeBox : snapshot.graph->value->get().nodes) {
    const auto &node = nodeBox.get();
    if (!isNodeBypassed(node)) { executed.append(node.id); }
  }
  return submitRunTyped(snapshot, params, snapshot, m_runMetadata, executed);
}
QString WorkflowSession::run(const QJsonObject &snapshot, const QJsonObject &params) { // json-boundary: legacy JSON overload
  m_lastPlan = {};
  const auto graph = snapshot["graph"].toObject();
  if (!graph["nodes"].isArray() || !graph["edges"].isArray()) {
    emit errorOccurred("Workflow requires a graph with nodes and edges");
    return {};
  }
  const auto typed = schema::WorkflowResponse::fromJson(snapshot);
  QStringList executed;
  if (typed.graph.has_value() && typed.graph->value.has_value()) {
    for (const auto &nodeBox : typed.graph->value->get().nodes) {
      if (!isNodeBypassed(nodeBox.get())) { executed.append(nodeBox.get().id); }
    }
  }
  return submitRunJson(snapshot, params, typed, m_runMetadata, executed);
}
QString WorkflowSession::submitRunTyped(const schema::WorkflowResponse &snapshot, const QJsonObject &params, // json-boundary: dynamic run params map
                                        const schema::WorkflowResponse &fullSnapshot,
                                        const QHash<QString, schema::NodeMetadata> &metadata,
                                        const QStringList &executed, bool localOnly) {
  return submitRunJson(snapshot.toJson(), params, fullSnapshot, metadata, executed, localOnly);
}
QString WorkflowSession::submitRunJson(const QJsonObject &snapshot, const QJsonObject &params, // json-boundary: run submission payload
                                       const schema::WorkflowResponse &fullSnapshot,
                                       const QHash<QString, schema::NodeMetadata> &metadata,
                                       const QStringList &executed, bool localOnly) {
  for (const auto &run : std::as_const(m_runs.runs())) {
    if (run.uncertain) {
      if (!localOnly) { emit errorOccurred("Reconcile disconnected runs before submitting another run"); }
      return {};
    }
  }
  const auto graph = snapshot["graph"].toObject();
  if (!graph["nodes"].isArray() || !graph["edges"].isArray()) {
    emit errorOccurred("Workflow requires a graph with nodes and edges");
    return {};
  }
  const auto workflowJson = QJsonDocument(snapshot).toJson(QJsonDocument::Compact); // json-boundary: run backend JSON wire codec
  // The runner writes into Personal's folder. A workflow of another project
  // runs on the server, whose project resolver gives the run that project's folder.
  const auto project = runProjectTyped(fullSnapshot);
  const bool personal = isPersonalProject(project);
  const bool inProcess = m_runs.admitsLocally(workflowJson, project);
  if (localOnly && !inProcess) { return {}; }
  if (!inProcess && !connected()) {
    const bool runnable = m_runs.runnerSupports(workflowJson);
    emit errorOccurred(!runnable  ? tr("Connect before running")
                       : !personal ? tr("Connect to the server to run workflows of a project. Local runs write only to Personal's folder.")
                                   : tr("Connect to the server to run this workflow. It uses assets that are not on this computer."));
    return {};
  }
  const auto retained = queue();
  qsizetype finished = 0;
  for (const auto &entry : retained) if (entry.toMap()["terminal"].toBool()) ++finished;
  // queue() lists the newest run first. Drop the oldest finished runs.
  for (auto it = retained.crbegin(); it != retained.crend(); ++it) {
    const auto &entry = *it;
    if (finished <= 20) break;
    if (entry.toMap()["terminal"].toBool()) {
      m_runs.forget(entry.toMap()["jobId"].toString());
      --finished;
    }
  }
  const auto id = QUuid::createUuid().toString(QUuid::Id128);
  nodetool::runs::RunRequest request;
  request.workflowId = snapshot["id"].toString().toStdString();
  // A request with a graph names its project itself, because the server
  // reads the workflow row only for a request without one.
  request.projectId = personal ? std::string{} : project.toStdString();
  request.graph = nodetool::runs::bytesOf(workflowJson.toStdString());
  request.params = nodetool::runs::bytesOf(QJsonDocument(params).toJson(QJsonDocument::Compact).toStdString()); // json-boundary: run backend JSON wire codec
  RunController::TrackedRun tracked;
  tracked.workflowId = snapshot["id"].toString();
  tracked.name = snapshot["name"].toString();
  tracked.status = QStringLiteral("starting");
  tracked.edit = m_edit;
  tracked.order = m_runs.nextOrder();
  m_generations.submitted(id, fullSnapshot, metadata, executed);
  m_runs.start(id, inProcess, std::move(request), std::move(tracked));
  if (m_accountJobs && !inProcess) {
    m_accountJobs->refresh();
  }
  emit runSubmitted(id);
  emit stateChanged();
  return id;
}
void WorkflowSession::stop(const QString &id) {
  if (!m_runs.runs().contains(id)) {
    emit errorOccurred("Unknown job ID");
    return;
  }
  if (!m_runs.inProcess(id) && !connected()) {
    emit errorOccurred("Connect before sending a run command");
    return;
  }
  m_runs.stop(id);
}
bool WorkflowSession::updateNodeProperties(const QString &id, const QString &nodeId, const QJsonObject &properties) { // json-boundary: dynamic node property patch
  if (properties.isEmpty()) { return false; }
  return m_runs.updateNode(id, nodeId, QJsonDocument(properties).toJson(QJsonDocument::Compact)); // json-boundary: run backend JSON wire codec
}
void WorkflowSession::cancelJob(const QString &id) {
  // An in-process run stops in process. Server jobs, this tab's included, go
  // through jobs.cancel, so the queue shows Stopping until the server answers.
  if (!id.isEmpty() && m_runs.inProcess(id)) {
    m_runs.stop(id);
    return;
  }
  if (!m_accountJobs || id.isEmpty()) {
    emit errorOccurred("Connect before cancelling a job");
    return;
  }
  m_accountJobs->cancel(id);
}
void WorkflowSession::reconnectTransport() {
  if (m_base.isEmpty()) {
    emit errorOccurred("Connect to a server first");
    return;
  }
  using nodetool::runs::LinkState;
  if (!m_runs.hasServer() || connected() || m_runs.link() == LinkState::Connecting) {
    return;
  }
  // The web's retryNow counts the attempt it starts, so the next failure waits the second rung.
  // A session that gave up starts from the first.
  m_reconnectAttempt = m_gaveUp ? 0 : 1;
  m_gaveUp = false;
  m_retrying = true;
  m_runs.reconnectNow();
  emit stateChanged();
}
void WorkflowSession::reconnectRuns() {
  // Every open of the run socket also asks for the runs still in flight.
  if (connected()) {
    m_runs.resumeRuns();
  } else if (!m_base.isEmpty()) {
    reconnectTransport();
  }
}
void WorkflowSession::serverMessage(const QJsonObject &event) { // json-boundary: run socket message without a job
  const auto type = event.value("type").toString();
  if (type == QLatin1String("prediction")) {
    emit predictionReceived(event);
    return;
  }
  if (type == QLatin1String("system_stats")) {
    m_systemStats = event.value("stats").toObject().toVariantMap();
    emit systemStatsChanged();
    return;
  }
  if (type == QLatin1String("resource_change")) {
    // The server backend already handed it to the host session's change feed.
    const auto resourceType = event.value("resource_type").toString();
    const auto resource = event.value("resource").toObject();
    if (resourceType == QLatin1String("workspacefile")) {
      emit workspaceFilesChanged(resource.value("id").toString());
    } else if (resourceType == QLatin1String("documentfile")) {
      emit documentFileChanged(resource);
    }
  }
}
void WorkflowSession::receiveLocal(const QString &jobId, QJsonObject event) { // json-boundary: local run event
  ingestRunEvent(storeLocalClips(event, jobId).toObject());
}
void WorkflowSession::ingestRunEvent(QJsonObject event) { // json-boundary: MsgPack/local run event wire decode
  if (event.value("type") == "error" && event.value("node_id").toString().isEmpty() && !event.value("job_id").toString().isEmpty()) {
    event["type"] = "job_update";
    event["status"] = "failed";
    if (event.value("error").toString().isEmpty()) event["error"] = event.value("message");
  }
  // Read through a const object: QJsonObject::operator[] inserts missing keys,
  // and an inserted null job_seq reads as an invalid sequence downstream.
  const QJsonObject message = std::move(event); // json-boundary: run event wire decode
  const auto id = message["job_id"].toString();
  const auto type = message["type"].toString();
  switch (m_runs.track(message)) {
  case RunController::Track::Untracked:
    if (m_accountJobs && (type == "job_update" || type == "job_resumed")) {
      m_accountJobs->refresh();
    }
    return;
  case RunController::Track::Duplicate:
  case RunController::Track::Late:
    return;
  case RunController::Track::Lost:
    if (m_accountJobs) {
      m_accountJobs->refresh();
    }
    emit errorOccurred(m_runs.runs().value(id).error.toString());
    emit stateChanged();
    emit runEvent(id, message);
    return;
  case RunController::Track::AwaitingReplay:
    emit stateChanged();
    break;
  case RunController::Track::Lifecycle:
    if (m_accountJobs && !m_runs.inProcess(id)) {
      m_accountJobs->refresh();
    }
    emit stateChanged();
    break;
  case RunController::Track::Progress:
    break;
  }
  m_generations.ingest(id, message, QDateTime::currentMSecsSinceEpoch());
  if (type == "generation_complete") { m_history.liveChanged(); }
  emit runEvent(id, message);
}
} // namespace nodetool::node_editor
