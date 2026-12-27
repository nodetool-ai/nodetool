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
#include <QPointer>
#include "../host/EditorHost.h"
#include "../host/RowJson.h"
#include <nodetool/app_host/services.h>
#include <nodetool/session/session.h>
#include <nodetool/net/egress.h>
#include <nodetool/qt/receiver.h>
#include <QRegularExpression>
#include <QSet>
#include <QTimer>
#include <QUrlQuery>
#include <algorithm>
#include <optional>
#include <stop_token>
#include <utility>
#include <QUuid>
namespace nodetool::node_editor {
namespace {
// The account jobs cache's view of a host: its Rows and EditorRpc mutations,
// held weakly. A revoked host reads as closed.
nodetool::activity::AccountJobsHost accountJobsHost(const std::shared_ptr<EditorHost> &host) {
  const std::weak_ptr<EditorHost> weak = host;
  return {[weak]() -> std::shared_ptr<nodetool::rows::Rows> {
            auto live = weak.lock();
            return live && !live->revoked() ? live->rows() : nullptr;
          },
          [weak, call = trpcCall(host)](const QString &procedure, const QJsonObject &input) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC/daemon wire values
            if (auto live = weak.lock(); live && !live->revoked() && hasDaemon(live) && procedure == QLatin1String("jobs.cancel")) {
              return daemonCallJson(live, procedure, input);
            }
            return call(procedure, input, true);
          }};
}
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
void WorkflowSession::setDataDir(const QString &path) { RunController::setDataDir(path); }
size_t WorkflowSession::finishLocalRunJobs(std::chrono::steady_clock::time_point deadline) {
  return RunController::finishLocalRunJobs(deadline);
}
bool WorkflowSession::localRunnerReady() const { return m_runs.localReady(); }
std::shared_ptr<gr::GraphRunner> WorkflowSession::localGraphRunner() const { return m_runs.runner(); }
bool WorkflowSession::allowsProjectLocally(const schema::WorkflowResponse &snapshot, QString *reason) const {
  const QString project = runProjectTyped(snapshot);
  if (m_runs.allowsProjectLocally(project)) {
    return true;
  }
  if (reason) {
    *reason = tr("Live sessions require Personal or a local project folder.");
  }
  return false;
}
bool WorkflowSession::admitsLiveLocally(const schema::WorkflowResponse &snapshot, QString *reason) const {
  const schema::Graph emptyGraph;
  const schema::Graph &graph =
      (snapshot.graph.has_value() && snapshot.graph->value.has_value()) ? snapshot.graph->value->get() : emptyGraph;
  return m_runs.admitsLiveLocally(graph, runProjectTyped(snapshot), reason);
}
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
      m_runs(this) {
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
  connect(&m_store, &WorkflowStore::liveDelta, this,
          [this](const QJsonObject &optimisticSnapshot, const QByteArray &deltaJson, bool fullReplace) {
            if (!optimisticSnapshot.isEmpty()) {
              m_workflow = optimisticSnapshot;
              const QString snapId = optimisticSnapshot.value(QStringLiteral("id")).toString();
              if (!snapId.isEmpty()) { m_id = snapId; }
              const QString snapRev = optimisticSnapshot.value(QStringLiteral("updated_at")).toString();
              if (!snapRev.isEmpty()) { m_revision = snapRev; }
              ++m_edit;
              m_snapshotEdit = m_edit;
            }
            emit liveDelta(optimisticSnapshot, deltaJson, fullReplace);
          });
  connect(&m_store, &WorkflowStore::changed, this, &WorkflowSession::syncStore);
  connect(&m_store, &WorkflowStore::merged, this, &WorkflowSession::storeMerged);
  connect(&m_store, &WorkflowStore::saved, this, [this] { syncStore(); emit saved(m_id); });
  connect(&m_store, &WorkflowStore::conflict, this, [this] { syncStore(); emit saveConflict(m_id); });
  connect(&m_store, &WorkflowStore::failed, this, &WorkflowSession::errorOccurred);
  // A failed open keeps the bound workflow, so a later reload is not an open.
  connect(&m_store, &WorkflowStore::openFailed, this, [this] { m_opening = false; });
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
  connect(&m_catalogSource, &CatalogSource::loadedTyped, this, [this](QVector<schema::NodeMetadata> catalog) {
    m_typedCatalog = std::move(catalog);
    emit catalogChanged();
  });
  connect(&m_catalogSource, &CatalogSource::failed, this, &WorkflowSession::errorOccurred);
}
QJsonObject WorkflowSession::catalog() const { // json-boundary: legacy REST catalog wire facade
  if (m_typedCatalog.isEmpty()) { return {}; }
  QJsonArray nodes;
  for (const auto &entry : m_typedCatalog) { nodes.append(entry.toJson()); }
  return QJsonObject{{"nodes", std::move(nodes)}};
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
  m_readOnlyLoad = nodetool::Task{};
  m_opening = false;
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
  m_saveAsWhenHost.clear();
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
  m_activity.reset();
  m_catalogSource.reset();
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
  m_typedCatalog.clear();
  m_id.clear();
  m_revision.clear();
  m_dirty = false;
  m_saving = false;
  if (!m_systemStats.isEmpty()) {
    m_systemStats.clear();
    emit systemStatsChanged();
  }
  if (!m_reconnecting) {
    emit serverChanged();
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
  m_localPending = false;
  m_base = base;
  m_token = token;
  m_userId = userId;
    const auto accountEpoch = m_epoch;
    m_accountJobs = nodetool::activity::AccountJobs::acquire(m_base, m_token, m_userId);
    connect(m_accountJobs.data(), &nodetool::activity::AccountJobs::changed, this, [this, accountEpoch] {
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
    connect(m_accountJobs.data(), &nodetool::activity::AccountJobs::cancelled, this, [this, accountEpoch](QString id, QString status) {
        if (accountEpoch != m_epoch) {
            return;
        }
        if (m_runs.runs().contains(id)) {
            m_runs.runs()[id].status = status;
            m_runs.runs()[id].terminal = QStringList{"cancelled", "failed", "completed"}.contains(status);
            emit stateChanged();
        }
    });
    connect(m_accountJobs.data(), &nodetool::activity::AccountJobs::errorOccurred, this, &WorkflowSession::errorOccurred);
    m_accountJobs->refresh(true);
  emit serverChanged();
  openHost();
  loadCatalog();
}
void WorkflowSession::openHost() {
  // The host opens for https://, for loopback http:// and for a remote http://
  // server without a token. A token over remote plain http:// stays refused,
  // and the status bar shows why.
  m_hostError.clear();
  m_history.expectHost(true);
  m_activity.expectHost(true);
  m_catalogSource.expectHost(true);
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
                       self->m_activity.failWaiting(self->m_hostError);
                       self->m_catalogSource.failWaiting(self->m_hostError);
                       self->m_pendingOpen.clear();
                       self->m_saveWhenHost = false;
                       self->m_saveAsWhenHost.clear();
                       if (self->m_accountJobs) { self->m_accountJobs->failWaiting(self->m_hostError); }
                       emit self->hostFailed(self->m_hostError);
                       return;
                     }
                     self->m_host = std::move(opened).value();
                     self->m_history.setHost(self->m_host);
                     self->m_activity.setCalls(trpcCall(self->m_host), restCall(self->m_host));
                     self->m_catalogSource.setRest(restCall(self->m_host));
                     self->m_store.setDocuments(self->m_host->documents());
                     if (!self->m_saveAsWhenHost.isEmpty()) { self->saveAs(std::exchange(self->m_saveAsWhenHost, QString{})); }
                     else if (std::exchange(self->m_saveWhenHost, false)) { self->save(); }
                     if (!self->m_pendingOpen.isEmpty()) {
                       // The edit count from the original request decides whether the load still applies.
                       self->m_opening = true;
                       self->m_store.open(std::exchange(self->m_pendingOpen, QString{}));
                     }
                     self->m_runs.setServer(self->m_host->runs());
                     self->m_runs.setOpenProject(self->m_openProject);
                     if (self->m_accountJobs) { self->m_accountJobs->addHost(accountJobsHost(self->m_host)); }
                     emit self->hostChanged(self->m_host);
                   });
}
void WorkflowSession::listGenerations(std::function<void(QJsonArray, QString)> done) { // json-boundary: tRPC generations.list wire response
  m_activity.listGenerations(std::move(done));
}
void WorkflowSession::preflightCost(std::function<void(QJsonObject, QString)> done) { // json-boundary: REST preflight wire response
  if (!serverBound()) {
    done({}, QStringLiteral("Save the workflow to the server first"));
    return;
  }
  m_activity.preflightCost(m_id, std::move(done));
}
void WorkflowSession::providerCredits(const QString &provider, std::function<void(QJsonObject, QString)> done) { // json-boundary: REST provider credits wire response
  m_activity.providerCredits(provider, std::move(done));
}
void WorkflowSession::falPricingEstimate(const QString &endpointId, std::function<void(QJsonObject, QString)> done) { // json-boundary: REST fal pricing wire response
  m_activity.falPricingEstimate(endpointId, std::move(done));
}
namespace {
QString derivedGenerationStatus(const QJsonObject &row) { // json-boundary: daemon prediction row decode
  const auto status = row.value(QLatin1String("status")).toString();
  if (status == QLatin1String("interrupted")) { return status; }
  if (row.value(QLatin1String("lifecycle_owner")).toString() != QLatin1String("durable")) {
    static const QStringList kPublic{QStringLiteral("pending"), QStringLiteral("running"), QStringLiteral("recovering"),
                                     QStringLiteral("completed"), QStringLiteral("failed"), QStringLiteral("cancelled"),
                                     QStringLiteral("needs_attention"), QStringLiteral("interrupted")};
    return kPublic.contains(status) ? status : QStringLiteral("pending");
  }
  const auto provider = row.value(QLatin1String("provider_status")).toString();
  const auto output = row.value(QLatin1String("output_status")).toString();
  const auto attachment = row.value(QLatin1String("attachment_status")).toString();
  const auto submission = row.value(QLatin1String("submission_status")).toString();
  if (output == QLatin1String("ready") &&
      (provider == QLatin1String("failed") || provider == QLatin1String("cancelled") || status == QLatin1String("failed"))) {
    return QStringLiteral("needs_attention");
  }
  if (provider == QLatin1String("succeeded") && output == QLatin1String("ready")) { return QStringLiteral("completed"); }
  if (provider == QLatin1String("cancelled")) { return QStringLiteral("cancelled"); }
  if (status == QLatin1String("cancelled")) { return provider == QLatin1String("succeeded") ? QStringLiteral("recovering") : QStringLiteral("cancelled"); }
  if (status == QLatin1String("failed") || provider == QLatin1String("failed")) { return QStringLiteral("failed"); }
  if (output == QLatin1String("unavailable") || output == QLatin1String("retrying") ||
      (attachment == QLatin1String("retrying") && output == QLatin1String("pending")) ||
      submission == QLatin1String("submission_unknown")) {
    return QStringLiteral("needs_attention");
  }
  if (status == QLatin1String("needs_attention")) { return status; }
  if (status == QLatin1String("completed") || provider == QLatin1String("succeeded")) { return QStringLiteral("recovering"); }
  if (provider == QLatin1String("running") || provider == QLatin1String("queued") || submission == QLatin1String("submitted")) {
    return QStringLiteral("running");
  }
  return row.value(QLatin1String("cancel_requested_at")).toString().isEmpty() ? QStringLiteral("pending") : QStringLiteral("running");
}

TrpcCall daemonActivityTrpc(const std::shared_ptr<EditorHost> &host) {
  if (!hasDaemon(host)) { return {}; }
  std::weak_ptr<EditorHost> weak = host;
  return [weak](const QString &procedure, const QJsonValue &input, bool /*mutation*/) -> nodetool::Op<QJsonValue> { // json-boundary: daemon generations wire adapter
    auto live = weak.lock();
    if (!live) {
      return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
    }
    if (procedure != QLatin1String("generations.list")) {
      return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "unsupported local activity call", {}});
    }
    const int limit = qBound(1, input.toObject().value(QLatin1String("limit")).toInt(100), 1000);
    const QJsonObject params{
        {"kind", QStringLiteral("prediction")},
        {"order", QJsonArray{QJsonObject{{"column", QStringLiteral("created_at")}, {"direction", QStringLiteral("desc")}}}},
        {"limit", limit},
        {"columns", QJsonArray{QStringLiteral("id"), QStringLiteral("status"), QStringLiteral("lifecycle_owner"),
                               QStringLiteral("submission_status"), QStringLiteral("provider_status"), QStringLiteral("output_status"),
                               QStringLiteral("attachment_status"), QStringLiteral("cancel_requested_at"), QStringLiteral("provider"),
                               QStringLiteral("model"), QStringLiteral("capability"), QStringLiteral("workflow_id"),
                               QStringLiteral("asset_ids"), QStringLiteral("parameters"), QStringLiteral("created_at"),
                               QStringLiteral("started_at"), QStringLiteral("completed_at"), QStringLiteral("error")}},
    };
    nodetool::Completion<QJsonValue> completion;
    auto op = completion.operation();
    auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
    auto call = daemonCallJson(live, QStringLiteral("rows.list"), params)
                    .forward([completion, stopCall](nodetool::Result<QJsonValue> reply) mutable {
                      if (!reply) { completion.complete(reply.error()); return; }
                      const auto rows = reply.value().toObject().value(QLatin1String("rows")).toArray();
                      QJsonArray generations;
                      for (const auto &entry : rows) {
                        const auto row = entry.toObject();
                        const auto paramsObj = row.value(QLatin1String("parameters")).toObject();
                        const auto started = row.value(QLatin1String("started_at")).toString();
                        const auto created = row.value(QLatin1String("created_at")).toString();
                        QJsonObject gen{
                            {"generation_id", row.value(QLatin1String("id")).toString()},
                            {"status", derivedGenerationStatus(row)},
                            {"capability", row.value(QLatin1String("capability")).toString()},
                            {"provider", row.value(QLatin1String("provider")).toString()},
                            {"model", row.value(QLatin1String("model")).toString()},
                            {"prompt", paramsObj.value(QLatin1String("prompt")).toString()},
                            {"workflow_id", row.value(QLatin1String("workflow_id")).toString()},
                            {"asset_ids", row.value(QLatin1String("asset_ids")).toArray()},
                            {"generation_error", row.value(QLatin1String("error")).toString()},
                            {"started_at", started.isEmpty() ? created : started},
                            {"completed_at", row.value(QLatin1String("completed_at")).toString()},
                        };
                        generations.append(std::move(gen));
                      }
                      completion.complete(QJsonValue(QJsonObject{{"generations", std::move(generations)}})); // json-boundary: tRPC wire response
                    });
    stopCall->emplace(completion.stopToken(), std::function<void()>([call] {
      if (auto state = call.lock()) { state->cancel(false); }
    }));
    return op;
  };
}

// Routes GET /api/<provider>/credits to AppHost::services()->providers()->providerCredits()
// in local/daemon mode so FAL/KIE price chips show live balances.
RestCall daemonActivityRest(const std::shared_ptr<EditorHost> &host) {
  std::weak_ptr<EditorHost> weak = host;
  return [weak](const QByteArray &method, const QString &path, const QByteArray &) -> nodetool::Op<QByteArray> {
    auto live = weak.lock();
    if (!live) { return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
    if (method == "GET" && path.startsWith(QLatin1String("/api/")) && path.endsWith(QLatin1String("/credits"))) {
      const QString wanted = path.mid(5, path.size() - 5 - 8).toLower();
      const auto providers = live->app().services() ? live->app().services()->providers() : nullptr;
      if (!providers) {
        return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Unsupported, "provider service unavailable", {}});
      }
      nodetool::Completion<QByteArray> completion;
      auto op = completion.operation();
      auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
      auto call = providers->providerCredits().forward(
          [completion, stopCall, wanted](nodetool::Result<std::vector<nodetool::app::ProviderCredit>> credits) mutable {
            if (!credits) { completion.complete(credits.error()); return; }
            auto matchesProvider = [&](const std::string &id) {
              const QString lower = QString::fromStdString(id).toLower();
              return lower == wanted || lower == wanted + QLatin1String("_ai") || lower.startsWith(wanted + QLatin1Char('_'));
            };
            for (const auto &entry : credits.value()) {
              if (!matchesProvider(entry.id)) { continue; }
              if (entry.credit && entry.credit->remaining.has_value()) {
                QJsonObject out; // json-boundary: REST credits response
                if (wanted == QLatin1String("kie")) {
                  out.insert(QStringLiteral("credit_balance"), *entry.credit->remaining);
                } else {
                  out.insert(QStringLiteral("credit_balance"),
                             QJsonObject{{"amount", *entry.credit->remaining},
                                         {"currency", entry.credit->currency.empty()
                                                          ? QStringLiteral("USD")
                                                          : QString::fromStdString(entry.credit->currency)}}); // json-boundary: REST credits response
                }
                completion.complete(QJsonDocument(out).toJson(QJsonDocument::Compact)); // json-boundary: REST credits response
                return;
              }
              QJsonObject out{{"unavailable", true},
                              {"detail", entry.credit && !entry.credit->summary.empty()
                                             ? QString::fromStdString(entry.credit->summary)
                                             : QStringLiteral("Credits unavailable")}}; // json-boundary: REST credits response
              completion.complete(QJsonDocument(out).toJson(QJsonDocument::Compact)); // json-boundary: REST credits response
              return;
            }
            QJsonObject out{{"unavailable", true}, {"detail", QStringLiteral("No API key")}}; // json-boundary: REST credits response
            completion.complete(QJsonDocument(out).toJson(QJsonDocument::Compact)); // json-boundary: REST credits response
          });
      stopCall->emplace(completion.stopToken(), std::function<void()>([call] {
        if (auto state = call.lock()) { state->cancel(false); }
      }));
      return op;
    }
    return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Unsupported, "not available in local mode", {}});
  };
}
} // namespace

void WorkflowSession::setLocalHost(std::shared_ptr<EditorHost> host) {
  if (!host || !m_base.isEmpty()) { return; }
  m_localPending = false;
  m_host = std::move(host);
  m_hostError.clear();
  m_runs.setLocalHost(m_host);
  m_history.setHost(m_host);
  m_activity.setCalls(daemonActivityTrpc(m_host), daemonActivityRest(m_host));
  if (!m_accountJobs && m_host->rows()) {
    const auto accountEpoch = m_epoch;
    m_accountJobs = nodetool::activity::AccountJobs::acquire(QUrl(QStringLiteral("local://daemon")), {}, m_host->userId());
    connect(m_accountJobs.data(), &nodetool::activity::AccountJobs::changed, this, [this, accountEpoch] {
      if (accountEpoch != m_epoch) { return; }
      emit stateChanged();
    });
    m_accountJobs->addHost(accountJobsHost(m_host));
    m_accountJobs->refresh(true);
  }
  m_catalogSource.expectHost(false);
  m_catalogSource.setRest({});
  if (!m_host->readOnly()) { m_store.setDocuments(m_host->documents()); }
  if (!m_pendingOpen.isEmpty()) {
    // The edit count from the original request decides whether the load still applies.
    const auto edit = m_openEdit;
    openWorkflow(std::exchange(m_pendingOpen, QString{}));
    m_openEdit = edit;
  }
  if (!m_saveAsWhenHost.isEmpty()) { saveAs(std::exchange(m_saveAsWhenHost, QString{})); }
  else if (std::exchange(m_saveWhenHost, false)) { save(); }
  if (!hasCatalog()) {
    loadCatalog();
  }
  emit stateChanged();
}
void WorkflowSession::expectLocalHost() {
  if (m_host || !m_base.isEmpty()) { return; }
  m_localPending = true;
}
void WorkflowSession::failLocalHost(const QString &message) {
  if (!std::exchange(m_localPending, false)) { return; }
  m_saveWhenHost = false;
  m_saveAsWhenHost.clear();
  if (!std::exchange(m_pendingOpen, QString{}).isEmpty()) { emit errorOccurred(message); }
}
void WorkflowSession::openReadOnly(const QString &id) {
  auto rows = m_host ? m_host->rows() : nullptr;
  if (!rows) { emit errorOccurred(QStringLiteral("The local data folder is not open")); return; }
  const auto edit = m_edit;
  const auto epoch = m_epoch;
  m_readOnlyLoad = rows->loadDocument(nodetool::rows::DocumentKind::Workflow, id.toStdString())
      .then(m_hostReceiver, [self = QPointer(this), edit, epoch](nodetool::Result<nodetool::Bytes> loaded) {
        // A host change or an edit made while the load ran keeps the current document, and its failure is stale.
        if (!self || self->m_epoch != epoch || self->m_edit != edit) { return; }
        if (!loaded) { emit self->errorOccurred(QString::fromStdString(loaded.error().message)); return; }
        const auto view = loaded.value().view();
        auto object = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), qsizetype(view.size()))).object(); // json-boundary: workflow row
        if (object["workflow"].isObject()) { object = object["workflow"].toObject(); }
        if (object.isEmpty()) { emit self->errorOccurred(QStringLiteral("Invalid workflow row")); return; }
        self->m_workflow = object;
        ++self->m_edit;
        self->m_snapshotEdit = self->m_edit;
        self->m_dirty = false;
        emit self->workflowOpened();
        emit self->workflowChanged();
        emit self->stateChanged();
      });
}
void WorkflowSession::loadCatalog() {
  // A chosen server whose host did not open has no catalog. Without a server
  // the guest's node type snapshot gives one (A7d).
  if (!m_base.isEmpty() && !m_host && !m_hostOpen.pending()) {
    emit errorOccurred(m_hostError.isEmpty() ? QStringLiteral("Connect to a server first") : m_hostError);
    return;
  }
  m_catalogSource.loadTyped();
}
void WorkflowSession::openWorkflow(const QString &id) {
  // Documents comes with the host. A load asked for before it opens runs then.
  if (!m_host) {
    if (m_localPending && m_base.isEmpty()) {
      m_pendingOpen = id;
      m_openEdit = m_edit;
      return;
    }
    if (m_base.isEmpty() || (!m_hostOpen.pending() && !m_hostError.isEmpty())) {
      emit errorOccurred(m_hostError.isEmpty() ? QStringLiteral("Connect to a server first") : m_hostError);
      return;
    }
    m_pendingOpen = id;
    m_openEdit = m_edit;
    return;
  }
  if (m_host->readOnly()) {
    openReadOnly(id);
    return;
  }
  m_pendingOpen.clear();
  m_opening = true;
  m_openEdit = m_edit;
  m_store.open(id);
}
void WorkflowSession::storeOpened() {
  // An edit made while the load was in flight keeps the local document unbound (CPP-79).
  if (std::exchange(m_opening, false) && m_openEdit != m_edit) {
    const QString prevId = m_id;
    const QString prevRev = m_revision;
    const bool prevDirty = m_dirty;
    m_store.detach();
    m_id = prevId;
    m_revision = prevRev;
    m_dirty = prevDirty;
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
    const bool idChanged = m_id != m_store.id();
    if (idChanged || m_revision != m_store.revision()) {
      workflow();
      m_id = m_store.id();
      m_revision = m_store.revision();
      m_workflow.insert("id", m_id);
      m_workflow.insert("updated_at", m_revision);
      const auto stored = m_store.snapshot();
      const bool adoptStored = idChanged && !m_store.dirty();
      if ((adoptStored || m_workflow.value("name").toString().isEmpty()) && !stored.value("name").toString().isEmpty()) {
        m_workflow.insert("name", stored.value("name"));
      }
      if ((adoptStored || m_workflow.value("project_id").toString().isEmpty()) && !stored.value("project_id").toString().isEmpty()) {
        m_workflow.insert("project_id", stored.value("project_id"));
      }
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
  if (m_host && m_host->readOnly()) {
    emit errorOccurred(m_host->writerLockError());
    return;
  }
  if (remoteLoading()) {
    emit errorOccurred("Wait for the remote workflow comparison before saving");
    return;
  }
  if (m_id.isEmpty()) {
    // Documents comes with the host. A save asked for before it opens runs then.
    if (!m_host && (m_hostOpen.pending() || m_localPending)) {
      m_saveWhenHost = true;
      return;
    }
    auto body = workflow();
    if (body.value("project_id").toString().isEmpty()) {
      if (!m_openProject.isEmpty()) {
        body.insert("project_id", m_openProject);
      } else if (m_host && !m_host->userId().isEmpty()) {
        body.insert("project_id", QStringLiteral("personal:") + m_host->userId());
      }
    }
    m_store.create(body);
    return;
  }
  if (m_revision.isEmpty() || workflow()["id"].toString() != m_id) {
    emit errorOccurred("Reload the workflow revision before saving");
    return;
  }
  m_store.save();
}
void WorkflowSession::saveAs(const QString &name) {
  if (m_saving) {
    return;
  }
  if (m_host && m_host->readOnly()) {
    emit errorOccurred(m_host->writerLockError());
    return;
  }
  const auto trimmed = name.trimmed();
  if (trimmed.isEmpty()) {
    emit errorOccurred(tr("Enter a workflow name"));
    return;
  }
  if (!m_host && (m_hostOpen.pending() || m_localPending)) {
    m_saveAsWhenHost = trimmed;
    return;
  }
  auto body = workflow();
  body.insert("name", trimmed);
  if (body.value("project_id").toString().isEmpty()) {
    if (!m_openProject.isEmpty()) {
      body.insert("project_id", m_openProject);
    } else if (m_host && !m_host->userId().isEmpty()) {
      body.insert("project_id", QStringLiteral("personal:") + m_host->userId());
    }
  }
  m_store.create(body);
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
  QString manualTriggerId;
  for (const auto &nodeBox : snapshot.graph->value->get().nodes) {
    const auto &node = nodeBox.get();
    if (!isNodeBypassed(node)) {
      executed.append(node.id);
      if (manualTriggerId.isEmpty() && node.type == QLatin1String("nodetool.triggers.ManualTrigger")) {
        manualTriggerId = node.id;
      }
    }
  }
  QJsonObject triggerEvent; // json-boundary: trigger_event payload
  if (!manualTriggerId.isEmpty()) {
    triggerEvent = QJsonObject{{QStringLiteral("node_id"), manualTriggerId}, {QStringLiteral("payload"), QJsonObject{}}};
  }
  return submitRunTyped(snapshot, params, snapshot, m_runMetadata, executed, false, triggerEvent);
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
  QString manualTriggerId;
  if (typed.graph.has_value() && typed.graph->value.has_value()) {
    for (const auto &nodeBox : typed.graph->value->get().nodes) {
      if (!isNodeBypassed(nodeBox.get())) {
        executed.append(nodeBox.get().id);
        if (manualTriggerId.isEmpty() && nodeBox.get().type == QLatin1String("nodetool.triggers.ManualTrigger")) {
          manualTriggerId = nodeBox.get().id;
        }
      }
    }
  }
  QJsonObject triggerEvent; // json-boundary: trigger_event payload
  if (!manualTriggerId.isEmpty()) {
    triggerEvent = QJsonObject{{QStringLiteral("node_id"), manualTriggerId}, {QStringLiteral("payload"), QJsonObject{}}};
  }
  return submitRunJson(snapshot, params, typed, m_runMetadata, executed, false, triggerEvent);
}
QString WorkflowSession::fireTriggerNode(const QJsonObject &snapshot, const QString &nodeId, const QJsonObject &payload) { // json-boundary: trigger event payload
  m_lastPlan = {};
  if (nodeId.isEmpty()) {
    emit errorOccurred("Trigger node ID is required");
    return {};
  }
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
  const QJsonObject triggerEvent{{QStringLiteral("node_id"), nodeId}, {QStringLiteral("payload"), payload}}; // json-boundary: trigger_event payload
  return submitRunJson(snapshot, {}, typed, m_runMetadata, executed, false, triggerEvent);
}
QString WorkflowSession::submitRunTyped(const schema::WorkflowResponse &snapshot, const QJsonObject &params, // json-boundary: dynamic run params map
                                        const schema::WorkflowResponse &fullSnapshot,
                                        const QHash<QString, schema::NodeMetadata> &metadata,
                                        const QStringList &executed, bool localOnly,
                                        const QJsonObject &triggerEvent) { // json-boundary: optional trigger_event payload
  return submitRunJson(snapshot.toJson(), params, fullSnapshot, metadata, executed, localOnly, triggerEvent);
}
QString WorkflowSession::submitRunJson(const QJsonObject &snapshot, const QJsonObject &params, // json-boundary: run submission payload
                                       const schema::WorkflowResponse &fullSnapshot,
                                       const QHash<QString, schema::NodeMetadata> &metadata,
                                       const QStringList &executed, bool localOnly,
                                       const QJsonObject &triggerEvent) { // json-boundary: optional trigger_event payload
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
  if (!triggerEvent.isEmpty()) {
    auto resolvedTrigger = triggerEvent;
    if (resolvedTrigger.value(QStringLiteral("input_id")).toString().isEmpty()) {
      resolvedTrigger.insert(QStringLiteral("input_id"), id + QStringLiteral("-fire"));
    }
    request.triggerEvent = nodetool::runs::bytesOf(QJsonDocument(resolvedTrigger).toJson(QJsonDocument::Compact).toStdString()); // json-boundary: run backend JSON wire codec
  }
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
