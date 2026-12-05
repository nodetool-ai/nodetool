#include "WorkflowSession.h"
#include "MsgPack.h"
#include "../media/LocalMediaStore.h"
#include "nodetool/graph_runner.h"
#include "nodetool/host_lanes.h"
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
#include <nodetool/session/change_feed.h>
#include <nodetool/session/session.h>
#include <nodetool/net/egress.h>
#include <nodetool/qt/receiver.h>
#include <QRegularExpression>
#include <QSet>
#include <QTimer>
#include <QUrlQuery>
#include <algorithm>
#include <cstring>
#include <mutex>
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
QString &guestBundleOption() {
  // native-rules #14: function-static mutable guest bundle path
  static QString path;
  return path;
}
QString guestBundlePath() {
  if (!guestBundleOption().isEmpty()) { return guestBundleOption(); }
  const auto variable = qEnvironmentVariable("NODETOOL_GUEST_BUNDLE");
  if (!variable.isEmpty()) { return variable; }
  if (!QCoreApplication::instance()) { return {}; }
  const QDir dir(QCoreApplication::applicationDirPath());
  for (const auto &name : {"guest.bin", "guest.js"}) {
    if (QFileInfo::exists(dir.filePath(name))) { return dir.filePath(name); }
  }
  return {};
}
// The NodeTool data directory, as getNodetoolDataDir in packages/config.
QString nodetoolDataDir() {
#ifdef Q_OS_WIN
  auto base = qEnvironmentVariable("APPDATA");
  if (base.isEmpty()) { base = QDir::home().filePath("AppData/Roaming"); }
#else
  auto base = qEnvironmentVariable("XDG_DATA_HOME");
  if (base.isEmpty()) { base = QDir::home().filePath(".local/share"); }
#endif
  return QDir(base).filePath("nodetool");
}
// The local user's managed workspace, where the TypeScript server keeps it:
// NODETOOL_WORKSPACES_DIR, or `workspaces` in the NodeTool data directory,
// then the local user id.
QString localWorkspaceDir() {
  auto root = qEnvironmentVariable("NODETOOL_WORKSPACES_DIR").trimmed();
  if (root.isEmpty()) { root = QDir(nodetoolDataDir()).filePath("workspaces"); }
  return QDir(root).filePath("1");
}
// The local server's asset store, as getDefaultAssetsPath in packages/config:
// ASSET_FOLDER, STORAGE_PATH, or `assets` in the NodeTool data directory.
// Assets live at <user>/<id>.<ext>, so `asset://<id>` refs on constant and
// input nodes resolve here.
QString localAssetDir() {
  for (const auto *name : {"ASSET_FOLDER", "STORAGE_PATH"}) {
    const auto value = qEnvironmentVariable(name).trimmed();
    if (!value.isEmpty()) { return value; }
  }
  return QDir(nodetoolDataDir()).filePath("assets");
}
// The asset ids that a node value names, through `asset://<id>` URIs and
// `asset_id` keys, at any depth.
void collectAssetIds(const QJsonValue &value, QSet<QString> &ids) { // json-boundary: dynamic node property values
  if (value.isString()) {
    const auto text = value.toString();
    if (!text.startsWith(QLatin1String("asset://"))) { return; }
    auto id = text.mid(8).section(QLatin1Char('/'), 0, 0).section(QLatin1Char('?'), 0, 0).section(QLatin1Char('#'), 0, 0);
    id = id.section(QLatin1Char('.'), 0, 0);
    if (!id.isEmpty()) { ids.insert(id); }
  } else if (value.isArray()) {
    for (const auto &item : value.toArray()) { collectAssetIds(item, ids); }
  } else if (value.isObject()) {
    const auto object = value.toObject();
    for (auto it = object.begin(); it != object.end(); ++it) {
      if (it.key() == QLatin1String("asset_id") && it.value().isString() && !it.value().toString().isEmpty()) {
        ids.insert(it.value().toString());
      } else {
        collectAssetIds(it.value(), ids);
      }
    }
  }
}
// Whether the local asset store holds the asset, under the local user's
// folder or at its root, with or without an extension.
bool localAssetExists(const QString &id) {
  const QDir root(localAssetDir());
  const QStringList names{id, id + QStringLiteral(".*")};
  for (const auto &dir : {QDir(root.filePath(QStringLiteral("1"))), root}) {
    if (!dir.entryList(names, QDir::Files).isEmpty()) { return true; }
  }
  return false;
}
// One loaded guest serves every session in the process. Sessions live on the
// GUI thread, so the weak reference needs no lock. Runs get the local
// workspace and asset store, the GPU, and native media with the encoders the
// media nodes use.
std::shared_ptr<gr::GraphRunner> sharedLocalRunner() {
  if (qEnvironmentVariable("NODETOOL_LOCAL_RUNNER") == "0") { return {}; }
  // native-rules #14: function-static mutable runner handle shared by all sessions
  static std::weak_ptr<gr::GraphRunner> shared;
  if (auto runner = shared.lock()) { return runner; }
  const auto path = guestBundlePath();
  if (path.isEmpty() || !QFileInfo::exists(path)) { return {}; }
  gr::HostOptions options;
  const auto workspace = localWorkspaceDir();
  if (QDir().mkpath(workspace)) { options.workspaceDir = QFile::encodeName(workspace).toStdString(); }
  const auto assets = localAssetDir();
  if (QDir().mkpath(assets)) { options.assetDir = QFile::encodeName(assets).toStdString(); }
  // Runs act as the local user, so asset://<id> resolves to its key
  // <user>/<id>.<ext> without listing the user's whole asset folder.
  options.context.userId = "1";
  options.gpu.enabled = true;
  // Image outputs stay in this process as pixels. Run messages carry a
  // local-media:// URI, so nothing encodes, copies or bounds them as data.
  options.gpu.outputImages = [store = LocalMediaStore::shared()](gr::OutputImage output) {
    return store->add(QString::fromStdString(output.run), output.width, output.height, std::move(output.rgba))
        .toStdString();
  };
  options.allowMedia = true;
  options.mediaEncoders = {"libx264", "aac", "libmp3lame", "libopus"};
  // One admission ledger for the editor's runner, so its host jobs share one
  // set of process limits.
  options.admissionLedger = gr::newAdmissionLedger();
  auto runner = std::make_shared<gr::GraphRunner>(QFile::encodeName(path).toStdString(), std::move(options));
  shared = runner;
  return runner;
}
}
// Runner callbacks arrive on its worker thread. They post to the session
// under this lock, and the destructor clears the target under it, so no
// callback reaches a destroyed session.
struct WorkflowSession::LocalRunRelay {
  std::mutex mutex;
  WorkflowSession *session = nullptr;
};
void WorkflowSession::setGuestBundlePath(const QString &path) { guestBundleOption() = path; }
size_t WorkflowSession::finishLocalRunJobs(std::chrono::steady_clock::time_point deadline) {
  const gr::HostShutdown lanes = gr::shutdownHostLanes(deadline);
  return lanes.status == gr::HostShutdownStatus::TimedOut ? lanes.supervisor->liveThreads() : 0;
}
bool WorkflowSession::localRunnerReady() const { return m_localRunner && m_localRunner->ready(); }
bool WorkflowSession::isPersonalProject(const QString &projectId) {
  return projectId.isEmpty() || projectId == QLatin1String("default") || projectId.startsWith(QLatin1String("personal:"));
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
bool WorkflowSession::runsLocally(const QJsonObject &node) const { // json-boundary: GraphRunner JSON wire check
  if (!localRunnerReady() || !isPersonalProject(runProject(workflow()))) { return false; }
  if (!assetsAreLocal(QJsonArray{node})) { return false; }
  const QJsonObject graph{{"nodes", QJsonArray{node}}, {"edges", QJsonArray{}}}; // json-boundary: GraphRunner JSON wire check
  return m_localRunner->canRun(QJsonDocument(graph).toJson(QJsonDocument::Compact).toStdString()); // json-boundary: GraphRunner JSON wire codec
}
bool WorkflowSession::assetsAreLocal(const QJsonArray &nodes) const { // json-boundary: GraphRunner JSON wire check
  QSet<QString> ids;
  for (const auto &node : nodes) { collectAssetIds(node.toObject()["data"], ids); }
  for (const auto &id : ids) {
    if (m_localAssets.contains(id)) { continue; }
    if (!localAssetExists(id)) { return false; }
    m_localAssets.insert(id);
  }
  return true;
}
WorkflowSession::WorkflowSession(QObject *parent)
    : QObject(parent), m_autosave(this, [this] { flushAutosave(); }), m_history(&m_generations, this), m_network(this),
      m_socket(QString(), QWebSocketProtocol::VersionLatest, this),
      m_hostReceiver(nodetool::qt::Receiver::create(this)) {
  m_localRunner = sharedLocalRunner();
  if (m_localRunner) {
    m_localRelay = std::make_shared<LocalRunRelay>();
    m_localRelay->session = this;
    // Run availability changes when the bundle finishes loading.
    auto *poll = new QTimer(this);
    poll->setInterval(100);
    connect(poll, &QTimer::timeout, this, [this, poll] {
      if (m_localRunner->ready() || !m_localRunner->loadError().empty()) {
        poll->deleteLater();
        emit stateChanged();
      }
    });
    poll->start();
  }
  m_reconnectTimer.setSingleShot(true);
  connect(&m_reconnectTimer, &QTimer::timeout, this, [this] {
    if (m_autoReconnect && !m_base.isEmpty() && m_socket.state() == QAbstractSocket::UnconnectedState) {
      openSocket();
    }
  });
  connect(&m_history, &GenerationHistory::changed, this, &WorkflowSession::generationsChanged);
  m_socket.setMaxAllowedIncomingMessageSize(32 * 1024 * 1024);
  connect(&m_socket, &QWebSocket::connected, this, [this] {
    m_connected = true;
    m_opened = true;
    sendOpenProject();
    // Changes missed while the socket was closed reach the host's watchers as a resync.
    if (auto *feed = hostChangeFeed()) { feed->deliverResync(); }
    m_reconnectTimer.stop();
    m_reconnectAttempt = 0;
    m_gaveUp = false;
    emit stateChanged();
    reconnectRuns();
    if (m_accountJobs) {
        m_accountJobs->refresh(true);
    }
    if (serverBound()) refreshRemoteWorkflow();
  });
  connect(&m_socket, &QWebSocket::disconnected, this, [this] {
    m_connected = false;
    if (!m_systemStats.isEmpty()) {
      m_systemStats.clear();
      emit systemStatsChanged();
    }
    for (auto i = m_runs.begin(); i != m_runs.end(); ++i) {
      if (!i.value().terminal && !m_inProcessRuns.contains(i.key())) {
        i.value().uncertain = true;
        i.value().hasUncertain = true;
      }
    }
    emit stateChanged();
    socketClosed();
  });
  connect(&m_socket, &QWebSocket::binaryMessageReceived, this,
          &WorkflowSession::receive);
  connect(&m_socket, &QWebSocket::errorOccurred, this,
          [this](QAbstractSocket::SocketError) {
            // A failed retry shows as the status bar's attempt count. Panels such as Versions show
            // the last session error, so only the first failure and giving up report one.
            if (m_reconnectAttempt == 0) {
              emit errorOccurred(m_socket.errorString());
            }
            // A connect that never opened may report only the error.
            if (m_socket.state() == QAbstractSocket::UnconnectedState) {
              socketClosed();
            }
          });
}
WorkflowSession::~WorkflowSession() {
  // A closing socket must not schedule a retry into a session that is being destroyed.
  m_autoReconnect = false;
  m_reconnectTimer.stop();
  disconnect(&m_socket, nullptr, this, nullptr);
  if (!m_localRelay) { return; }
  {
    std::lock_guard lock(m_localRelay->mutex);
    m_localRelay->session = nullptr;
  }
  for (const auto &id : m_inProcessRuns) {
    if (!m_runs.value(id).terminal) { m_localRunner->cancel(id.toStdString()); }
    LocalMediaStore::instance().releaseRun(id);
  }
}
QString WorkflowSession::connectionState() const {
  if (m_connected) {
    return QStringLiteral("connected");
  }
  if (m_base.isEmpty()) {
    return QStringLiteral("idle");
  }
  return m_socket.state() == QAbstractSocket::UnconnectedState ? QStringLiteral("offline")
                                                                : QStringLiteral("connecting");
}
QString WorkflowSession::connectionDetail() const {
  if (!m_hostError.isEmpty()) {
    return m_hostError;
  }
  if (m_connected || m_base.isEmpty()) {
    return {};
  }
  if (m_gaveUp) {
    return QStringLiteral("Connection failed");
  }
  return m_reconnectAttempt > 0 ? QString::fromUtf8("Reconnecting\u2026 (attempt %1)").arg(m_reconnectAttempt) : QString{};
}
// The socket closed or a connect failed. Source: handleClose and shouldReconnect in
// web/src/lib/websocket/WebSocketManager.ts. Every close the user did not ask for retries.
void WorkflowSession::socketClosed() {
  if (!m_autoReconnect || m_gaveUp || m_base.isEmpty() || m_reconnectTimer.isActive()) {
    return;
  }
  // A close code belongs to this attempt only when the socket opened. Otherwise it is left over.
  const bool terminal = m_opened && ReconnectPolicy::terminalCloseCode(static_cast<int>(m_socket.closeCode()));
  if (terminal || !m_reconnectPolicy.allows(m_reconnectAttempt)) {
    m_gaveUp = true;
    emit stateChanged();
    if (m_reconnectAttempt > 0) {
      const auto reason = m_socket.errorString();
      emit errorOccurred(reason.isEmpty() ? QStringLiteral("Connection failed") : reason);
    }
    return;
  }
  scheduleReconnect();
}
void WorkflowSession::scheduleReconnect() {
  const int delay = m_reconnectPolicy.delayMs(m_reconnectAttempt);
  ++m_reconnectAttempt;
  m_reconnectTimer.start(delay);
  emit reconnectScheduled(m_reconnectAttempt, delay);
  emit stateChanged();
}
void WorkflowSession::openSocket() {
  auto url = m_base;
  url.setScheme(m_base.scheme() == "https" ? "wss" : "ws");
  url.setPath("/ws");
  QNetworkRequest request(url);
  nodetool::account::qt::attachServerToken(request, m_base, m_token);
  m_opened = false;
  m_socket.open(request);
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
    m_autosaveState = "unsaved";
    if (serverBound() && !m_conflictPending) {
        m_autosave.changed();
    }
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
        row.insert(QStringLiteral("local"), m_runs.contains(id));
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
            if (m_runs.contains(id)) {
                const auto &live = m_runs.value(id);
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
    QStringList local = m_runs.keys();
    std::sort(local.begin(), local.end(), [this](const QString &a, const QString &b) {
        return m_runs.value(a).order > m_runs.value(b).order;
    });
    for (const auto &id : local) {
        if (!seen.contains(id)) {
            const auto &run = m_runs.value(id);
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
  m_autosave.cancel();
  clearConflict();
  m_autosaveState = "saved";
  m_history.reset();
  m_history.expectHost(false);
  m_generations.clear();
  m_runMetadata = {};
  ++m_epoch;
  ++m_documentEpoch;
  // Closing on purpose is not a drop. Stop retries before the socket reports its close.
  m_autoReconnect = false;
  m_gaveUp = false;
  m_reconnectAttempt = 0;
  m_reconnectTimer.stop();
  for (auto *r : m_network.findChildren<QNetworkReply *>()) {
    r->abort();
  }
  m_network.clearAccessCache();
  m_network.setCookieJar(new QNetworkCookieJar(&m_network));
  m_socket.abort();
  m_token.clear();
  m_base = QUrl{};
  m_userId.clear();
  // In-process runs do not depend on the server connection.
  for (auto i = m_runs.begin(); i != m_runs.end();) {
    i = m_inProcessRuns.contains(i.key()) ? std::next(i) : m_runs.erase(i);
  }
  ++m_edit;
  m_workflow = {};
  // A host retains its local document across credential changes. Standalone
  // sessions have no document provider and keep the empty snapshot.
  if (!m_snapshotProvider) {
    m_snapshotEdit = m_edit;
  }
  m_persistedWorkflow = {};
  m_catalog = {};
  m_id.clear();
  m_revision.clear();
  m_connected = false;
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
            if (m_runs.contains(row.id) && row.status == QLatin1String("cancelled")) {
                m_runs[row.id].status = QStringLiteral("cancelled");
                m_runs[row.id].terminal = true;
            }
        }
        emit stateChanged();
    });
    connect(m_accountJobs.data(), &AccountJobs::cancelled, this, [this, accountEpoch](QString id, QString status) {
        if (accountEpoch != m_epoch) {
            return;
        }
        if (m_runs.contains(id)) {
            m_runs[id].status = status;
            m_runs[id].terminal = QStringList{"cancelled", "failed", "completed"}.contains(status);
            emit stateChanged();
        }
    });
    connect(m_accountJobs.data(), &AccountJobs::errorOccurred, this, &WorkflowSession::errorOccurred);
    m_accountJobs->refresh(true);
  emit credentialsChanged(m_base, m_token, m_userId);
  openHost();
  m_autoReconnect = true;
  openSocket();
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
  // This socket carries the session's resource_change feed: the host opens no second /ws.
  m_hostOpen = EditorHost::openAsync({m_base, m_token, m_userId, true})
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
                       if (self->m_accountJobs) { self->m_accountJobs->failWaiting(self->m_hostError); }
                       emit self->hostFailed(self->m_hostError);
                       return;
                     }
                     self->m_host = std::move(opened).value();
                     self->m_history.setHost(self->m_host);
                     if (self->m_connected) {
                       if (auto *feed = self->hostChangeFeed()) { feed->deliverResync(); }
                     }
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
  const auto loadEpoch = ++m_loadEpoch;
  const auto epoch = m_documentEpoch;
  const auto edit = m_edit;
  request(
      "GET",
      "/api/workflows/" + QString::fromLatin1(QUrl::toPercentEncoding(id)), {},
      [this, epoch, loadEpoch, edit, id](QJsonObject o, int, QString error) { // json-boundary: REST workflow wire response
        if (epoch != m_documentEpoch || loadEpoch != m_loadEpoch ||
            edit != m_edit) {
          return;
        }
        if (!error.isEmpty()) {
          emit errorOccurred(error);
          return;
        }
        // The server resolves an exact 12-character id prefix to the full id.
        const auto full = o["id"].toString();
        const bool prefix =
            QRegularExpression("^[0-9a-f]{12}$").match(id).hasMatch() &&
            QRegularExpression("^[0-9a-f]{32}$").match(full).hasMatch() &&
            full.startsWith(id);
        if ((full != id && !prefix) || o["updated_at"].toString().isEmpty() ||
            !o["graph"].isObject()) {
          emit errorOccurred("Invalid workflow response");
          return;
        }
        ++m_documentEpoch;
        m_autosave.cancel();
        clearConflict();
        m_autosaveState = "saved";
        m_saving = false;
        m_id = full;
        m_workflow = o;
        m_persistedWorkflow = o;
        m_revision = o["updated_at"].toString();
        m_dirty = false;
        ++m_edit;
        m_snapshotEdit = m_edit;
        m_history.setWorkflow(schema::WorkflowResponse::fromJson(o));
        m_history.refresh();
        emit workflowOpened();
        emit workflowChanged();
        emit stateChanged();
      });
}
void WorkflowSession::acknowledgeRestoredVersion(const QJsonObject &response) { // json-boundary: tRPC restore wire response
    if (response["id"].toString() != m_id || response["updated_at"].toString().isEmpty()) {
        return;
    }
    workflow();
    m_revision = response["updated_at"].toString();
    m_workflow.insert("updated_at", m_revision);
    m_persistedWorkflow = response;
    clearConflict();
    emit workflowChanged();
    emit stateChanged();
}
void WorkflowSession::setSnapshot(const QJsonObject &snapshot) { // json-boundary: persisted workflow wire snapshot
    if (snapshot == m_workflow && m_snapshotEdit == m_edit) {
        return;
    }
    if (snapshot.value("id") != m_workflow.value("id")) {
        ++m_documentEpoch;
        m_autosave.cancel();
        clearConflict();
        m_id.clear();
        m_revision.clear();
        m_saving = false;
    }
    m_workflow = snapshot;
    ++m_edit;
    m_snapshotEdit = m_edit;
    m_dirty = true;
    m_autosaveState = "unsaved";
    if (serverBound() && !m_conflictPending) {
        m_autosave.changed();
    }
    emit workflowChanged();
    emit stateChanged();
}
void WorkflowSession::save() {
  if (m_saving) {
    return;
  }
  if (m_remoteLoading) {
    emit errorOccurred("Wait for the remote workflow comparison before saving");
    return;
  }
  if (m_conflictPending) {
    emit errorOccurred("Compare the remote workflow, then reload or keep local before saving");
    return;
  }
    workflow();
  m_autosave.cancel();
  const bool creating = m_id.isEmpty();
  if (!creating &&
      (m_revision.isEmpty() || m_workflow["id"].toString() != m_id)) {
    emit errorOccurred("Reload the workflow revision before saving");
    return;
  }
  auto body = m_workflow;
  body.remove("expected_updated_at");
  if (creating) {
    body.remove("id");
    if (body["name"].toString().isEmpty()) {
      body.insert("name", "New Workflow");
    }
    if (!body.contains("access")) {
      body.insert("access", "private");
    }
  } else {
    body.insert("expected_updated_at", m_revision);
  }
  const auto edit = m_edit, epoch = m_documentEpoch;
  m_saving = true;
  m_autosaveState = "saving";
  emit stateChanged();
  request(
      creating ? "POST" : "PUT",
      creating ? "/api/workflows"
               : "/api/workflows/" +
                     QString::fromLatin1(QUrl::toPercentEncoding(m_id)),
      body,
      [this, edit, epoch, creating](QJsonObject o, int status, QString error) { // json-boundary: REST workflow save wire response
        if (epoch != m_documentEpoch) {
          return;
        }
        m_saving = false;
        if (!error.isEmpty()) {
          m_autosaveState = "error";
          if (status == 409) {
            m_conflictPending = true;
            m_autosaveState = "conflict";
            refreshRemoteWorkflow();
            emit saveConflict(m_id);
          }
          emit errorOccurred(error);
        } else if (o["updated_at"].toString().isEmpty() ||
                   o["id"].toString().isEmpty() ||
                   (!creating && o["id"].toString() != m_id)) {
          emit errorOccurred(
              "Save response omitted revision. Reload before saving again");
          m_revision.clear();
        } else {
            workflow();
          m_persistedWorkflow = o;
          m_id = o["id"].toString();
          m_revision = o["updated_at"].toString();
          if (edit == m_edit) {
            // Full-save responses may omit extension metadata retained locally.
            for (auto it = o.begin(); it != o.end(); ++it) { m_workflow.insert(it.key(), it.value()); }
            m_dirty = false;
            emit workflowChanged();
          }
          if (creating && edit != m_edit) {
            m_workflow.insert("id", m_id);
            m_workflow.insert("updated_at", m_revision);
            emit workflowChanged();
          }
          if (!m_conflictPending) {
            m_autosaveState = m_dirty ? "unsaved" : "saved";
            if (m_dirty) m_autosave.changed();
          }
          emit saved(m_id);
        }
        emit stateChanged();
        resumeKeepLocal();
        if (m_remoteAgain) { m_remoteAgain = false; refreshRemoteWorkflow(); }
      });
}
void WorkflowSession::detachServerWorkflow() {
  ++m_documentEpoch;
  ++m_loadEpoch;
  m_autosave.cancel();
  clearConflict();
  m_id.clear();
  m_revision.clear();
  m_saving = false;
  m_autosaveState = m_dirty ? "unsaved" : "saved";
  emit stateChanged();
}
void WorkflowSession::setAutosaveEnabled(bool enabled) {
  m_autosave.setEnabled(enabled);
  if (enabled && m_dirty && serverBound() && !m_conflictPending) m_autosave.changed();
  emit stateChanged();
}
void WorkflowSession::flushAutosave() {
  if (!m_autosave.enabled() || !m_dirty || !serverBound() || m_conflictPending) return;
  // An explicit flush waits for the save or remote comparison in flight, then runs.
  if (m_saving || m_remoteLoading) {
    m_flushAgain = true;
    return;
  }
  submitAutosave(false, {});
}
void WorkflowSession::submitAutosave(bool checkpoint, std::function<void(bool)> done) {
  m_flushAgain = false;
  m_autosave.cancel();
    workflow();
  const auto graph = m_workflow["graph"].toObject();
  bool compatible = m_workflow["graph"].isObject() && graph["nodes"].isArray() && graph["edges"].isArray();
  for (auto it = graph.begin(); it != graph.end(); ++it)
    if (it.key() != "nodes" && it.key() != "edges" && it.key() != "links") compatible = false;
  if (graph.contains("links") && !graph["links"].isArray()) compatible = false;
  for (const auto &entry : graph["links"].toArray()) {
    if (!entry.isObject()) { compatible = false; continue; }
    const auto link = entry.toObject();
    for (auto it = link.begin(); it != link.end(); ++it)
      if (it.key() != "id" && it.key() != "source" && it.key() != "target" && it.key() != "label" && it.key() != "kind") compatible = false;
  }
  if (!compatible && checkpoint) {
    // A checkpoint rewrites the graph the way an autosave does, so it has the same limits.
    // The run goes ahead without one.
    if (done) done(true);
    return;
  }
  if (!compatible) {
    m_autosaveState = "error";
    emit errorOccurred("Autosave cannot preserve unsupported graph metadata. Local edits are preserved. Save a local file before editing this document on the server.");
    emit stateChanged();
    return;
  }
  const auto epoch = m_documentEpoch, edit = m_edit;
  const auto id = m_id;
  auto body = QJsonObject{{"id", id}, {"save_type", checkpoint ? "checkpoint" : "autosave"}, // json-boundary: tRPC autosave wire request
    {"force", checkpoint}, {"client_id", "system"}, {"max_versions", 50},
    {"graph", m_workflow["graph"]}, {"expected_updated_at", m_revision}};
  if (checkpoint) body.insert("description", "Before execution");
  const auto sent = m_workflow;
  m_saving = true;
  m_autosaveState = "saving";
  emit stateChanged();
  request("POST", "/trpc/workflows.autosave", body,
    [this, epoch, edit, id, sent, checkpoint, done](QJsonObject response, int status, QString error) { // json-boundary: tRPC autosave wire response
      if (epoch != m_documentEpoch || id != m_id) {
        if (done) done(false);
        return;
      }
      m_saving = false;
      auto result = response["result"].toObject()["data"].toObject();
      if (result["json"].isObject()) result = result["json"].toObject();
      if (!error.isEmpty()) {
        // The web logs a failed checkpoint and runs anyway. Only a conflict needs the user.
        m_autosaveState = checkpoint ? (m_dirty ? "unsaved" : "saved") : "error";
        // An operation notice already explains the stale revision. Its comparison
        // merges the remote edits, as the web does after a failed autosave.
        const bool merging = status == 409 && !m_pendingOps.isEmpty() && !m_pendingWithoutOps;
        if (merging) {
          m_autosaveState = "unsaved";
          refreshRemoteWorkflow();
        } else if (status == 409) {
          m_conflictPending = true;
          m_autosaveState = "conflict";
          refreshRemoteWorkflow();
          emit saveConflict(id);
        }
        if (!merging && (!checkpoint || status == 409)) emit errorOccurred(error);
      } else if (result["skipped"].toBool() && checkpoint) {
        m_autosaveState = m_dirty ? "unsaved" : "saved";
      } else if (result["skipped"].toBool()) {
        // Rate limiting does not acknowledge our snapshot. Retry after the server window.
        m_autosaveState = "unsaved";
        m_autosave.later(30000);
      } else if (result["updated_at"].toString().isEmpty() || !result.contains("skipped")) {
        m_autosaveState = "error";
        m_revision.clear();
        emit errorOccurred("Autosave response omitted revision. Reopen the remote workflow before saving.");
      } else {
        workflow();
        m_revision = result["updated_at"].toString();
        m_workflow.insert("updated_at", m_revision);
        if (result.contains("etag")) m_workflow.insert("etag", result["etag"]);
        // Autosave only persists these supported fields. Metadata edited by
        // another surface still requires an explicit full save.
        auto unsupported = [](QJsonObject value) { // json-boundary: wire workflow diff excluding autosave-persisted keys
          for (const auto &key : {"graph", "updated_at", "etag"}) value.remove(key);
          return value;
        };
        const bool fullyPersisted = unsupported(sent) == unsupported(m_persistedWorkflow);
        m_persistedWorkflow["graph"] = sent["graph"];
        m_persistedWorkflow["updated_at"] = m_revision;
        if (edit == m_edit && fullyPersisted) m_dirty = false;
        if (!m_conflictPending) {
          m_autosaveState = m_dirty ? "unsaved" : "saved";
          if (m_dirty && edit != m_edit) {
            if (std::exchange(m_flushAgain, false)) {
              flushAutosave();
            } else {
              m_autosave.changed();
            }
          }
        }
        emit workflowChanged();
        emit saved(id);
      }
      emit stateChanged();
      resumeKeepLocal();
        if (m_remoteAgain) { m_remoteAgain = false; refreshRemoteWorkflow(); }
      if (done) done(true);
    });
}
void WorkflowSession::checkpointBeforeRun(std::function<void(bool)> done) {
  // Mirrors handleRun in web/src/hooks/useFloatingToolbarActions.ts lines 156 to 180: a forced
  // "checkpoint" autosave described "Before execution", skipped for an empty graph, and awaited
  // before the run starts. The web waits only for that one request, and so does this.
  if (!serverBound() || m_conflictPending) {
    done(true);
    return;
  }
  if (m_saving || m_remoteLoading) {
    // The web queues the checkpoint behind a save in flight (queueWorkflowSave), so the token
    // that save leaves is the one the checkpoint sends.
    const auto epoch = m_documentEpoch;
    // native-rules #1: shared_ptr<Connection> shared by lambda copies, no justification comment
    auto link = std::make_shared<QMetaObject::Connection>();
    *link = connect(this, &WorkflowSession::stateChanged, this, [this, epoch, done, link] {
      if (m_saving || m_remoteLoading) return;
      disconnect(*link);
      if (epoch != m_documentEpoch) {
        done(false);
        return;
      }
      checkpointBeforeRun(done);
    });
    return;
  }
  if (workflow()["graph"].toObject()["nodes"].toArray().isEmpty()) {
    done(true);
    return;
  }
  submitAutosave(true, std::move(done));
}
void WorkflowSession::clearConflict() {
  ++m_remoteEpoch;
  m_remoteWorkflow = {};
  m_conflictPending = false;
  m_remoteLoading = false;
  m_remoteAgain = false;
  m_flushAgain = false;
  m_keepLocalRevision.clear();
  m_mergeConflicts.clear();
  m_pendingOps = {};
  m_pendingWithoutOps = false;
}
void WorkflowSession::refreshRemoteWorkflow() {
  if (m_id.isEmpty()) return;
  if (m_saving || m_remoteLoading) { m_remoteAgain = true; return; }
  const auto epoch = m_documentEpoch, remoteEpoch = ++m_remoteEpoch;
  const auto id = m_id;
  // This comparison consumes the notices received so far. Later notices queue another one.
  const auto ops = std::exchange(m_pendingOps, QList<MergeOpTouch>{});
  const bool withoutOps = std::exchange(m_pendingWithoutOps, false);
  m_remoteLoading = true;
  m_autosave.cancel();
  emit stateChanged();
  request("GET", "/api/workflows/" + QString::fromLatin1(QUrl::toPercentEncoding(id)), {},
    [this, epoch, remoteEpoch, id, ops, withoutOps](QJsonObject remote, int status, QString error) { // json-boundary: REST remote workflow wire response
      if (epoch != m_documentEpoch || remoteEpoch != m_remoteEpoch || id != m_id) return;
      m_remoteLoading = false;
      if (!error.isEmpty()) {
        // A deleted/unreadable remote must never turn into an unconditional create.
        m_conflictPending = true;
        m_remoteWorkflow = {};
        m_autosaveState = status == 404 ? "deleted" : "error";
        emit errorOccurred(status == 404 ? "Remote workflow was deleted. Local edits are preserved." : error);
      } else if (remote["id"].toString() != id || remote["updated_at"].toString().isEmpty() || !remote["graph"].isObject()) {
        m_conflictPending = true;
        m_autosaveState = "error";
        emit errorOccurred("Invalid remote workflow response. Local edits are preserved.");
      } else if (remote["updated_at"].toString() == m_revision) {
        if (!m_conflictPending && m_dirty) {
          if (std::exchange(m_flushAgain, false)) {
            flushAutosave();
          } else {
            m_autosave.changed();
          }
        }
      } else if (m_dirty && !m_conflictPending && !withoutOps && !ops.isEmpty() && mergeRemoteWorkflow(remote, ops)) {
        // Merged. True conflicts, if any, now wait for review.
      } else if (m_dirty || m_conflictPending) {
        const bool newConflict = !m_conflictPending;
        m_remoteWorkflow = remote;
        m_conflictPending = true;
        m_autosaveState = "conflict";
        if (newConflict) emit saveConflict(id);
      } else {
        m_remoteWorkflow = remote;
        reloadRemoteWorkflow();
      }
      emit stateChanged();
      resumeKeepLocal();
        if (m_remoteAgain) { m_remoteAgain = false; refreshRemoteWorkflow(); }
    });
}
void WorkflowSession::reloadRemoteWorkflow() {
  if (m_remoteWorkflow.isEmpty() || m_remoteWorkflow["id"].toString() != m_id || m_saving) return;
  m_workflow = m_remoteWorkflow;
  m_persistedWorkflow = m_remoteWorkflow;
  m_revision = m_workflow["updated_at"].toString();
  ++m_edit;
    m_snapshotEdit = m_edit;
  ++m_documentEpoch;
  m_dirty = false;
  m_autosave.cancel();
  clearConflict();
  m_autosaveState = "reloaded";
  m_history.setWorkflow(schema::WorkflowResponse::fromJson(m_workflow));
  m_history.refresh();
  emit workflowOpened();
  emit workflowChanged();
  emit stateChanged();
}
void WorkflowSession::keepLocalWorkflow() {
  if (!m_conflictPending || m_remoteWorkflow.isEmpty()) return;
  // A click during a save or comparison runs when that work ends.
  if (m_remoteLoading || m_saving) {
    m_keepLocalRevision = m_remoteWorkflow["updated_at"].toString();
    return;
  }
  // Explicit user consent advances CAS to the compared remote revision. A newer
  // concurrent write still conflicts on the next save.
  m_revision = m_remoteWorkflow["updated_at"].toString();
  clearConflict();
  m_dirty = true;
  m_autosaveState = "unsaved";
  ++m_edit;
  emit stateChanged();
  save();
}
void WorkflowSession::resumeKeepLocal() {
  if (m_keepLocalRevision.isEmpty()) return;
  const auto revision = std::exchange(m_keepLocalRevision, QString{});
  // The user chose the compared server copy. A newer one needs a new decision.
  if (m_conflictPending && m_remoteWorkflow["updated_at"].toString() == revision) {
    keepLocalWorkflow();
  }
}
void WorkflowSession::externalWorkflowChange(const QJsonObject &event) { // json-boundary: MsgPack resource_change wire event
  if (event["resource_type"] != "workflow" || !serverBound()) return;
  const auto resource = event["resource"].toObject();
  if (resource["id"].toString() != m_id) return;
  if (event["event"] == "deleted") {
    clearConflict();
    m_autosave.cancel();
    m_conflictPending = true;
    m_remoteWorkflow = {};
    m_autosaveState = "deleted";
    emit saveConflict(m_id);
    emit stateChanged();
    return;
  }
  if (event["event"] != "updated" && event["event"] != "created") return;
  if (resource["updated_at"].toString() == m_revision) return;
  // A notice without ops is a whole-document replacement (resourceChangeMessageOutSchema).
  const auto ops = event["ops"].toArray();
  if (ops.isEmpty()) {
    m_pendingWithoutOps = true;
  } else {
    const auto text = [](const QJsonObject &input, const char *key) { // json-boundary: decode wire merge op input
      const auto value = input.value(QLatin1String(key));
      return value.isString() ? value.toString() : QString{};
    };
    for (const auto &entry : ops) {
      const auto op = entry.toObject();
      const auto tool = op.value(QLatin1String("tool")).toString();
      const auto input = op.value(QLatin1String("input")).toObject();
      QString nodeId;
      for (const auto *key : {"id", "node_id", "source_node_id"}) {
        if (nodeId.isEmpty()) { nodeId = text(input, key); }
      }
      auto edgeId = text(input, "edge_id");
      if (edgeId.isEmpty()) { edgeId = text(input, "id"); }
      m_pendingOps.append(MergeOpTouch{tool, nodeId, edgeId});
    }
  }
  // Notices carry row metadata, never an authoritative editable snapshot.
  refreshRemoteWorkflow();
}
bool WorkflowSession::mergeRemoteWorkflow(const QJsonObject &remote, const QList<MergeOpTouch> &ops) { // json-boundary: REST remote workflow wire object
  // Mirrors mergeExternalGraph in web/src/stores/WorkflowManagerStore.ts: merge
  // against the last server copy, then roll the base and revision to the remote.
  const auto local = workflow();
  const auto result = mergeWorkflowSnapshotsTyped(schema::WorkflowResponse::fromJson(m_persistedWorkflow),
                                                  schema::WorkflowResponse::fromJson(local),
                                                  schema::WorkflowResponse::fromJson(remote), ops);
  const auto mergedSnapshot = result.snapshot.toJson();
  const auto graph = mergedSnapshot["graph"].toObject();
  QVariantList conflicts;
  for (const auto &conflict : result.conflicts) {
    conflicts.append(QVariantMap{{"kind", conflict.kind}, {"id", conflict.id}, {"label", conflict.label},
      {"reason", conflict.reason}, {"remoteDeleted", conflict.external.isNull()}});
  }
  const auto persisted = std::exchange(m_persistedWorkflow, remote);
  const auto revision = std::exchange(m_revision, remote["updated_at"].toString());
  // Set before the host applies the graph, so its edit notification pauses writes.
  if (!conflicts.isEmpty()) {
    m_conflictPending = true;
    m_remoteWorkflow = remote;
    m_mergeConflicts = conflicts;
    m_autosaveState = "conflict";
  }
  if (m_graphApplier && graph != local["graph"].toObject() && !m_graphApplier(graph)) {
    // The document refused the merged graph. Offer the whole-workflow comparison instead.
    m_persistedWorkflow = persisted;
    m_revision = revision;
    m_conflictPending = false;
    m_remoteWorkflow = {};
    m_mergeConflicts.clear();
    return false;
  }
  // The applied edit already holds the graph. Root members and the revision live here.
  auto merged = mergedSnapshot;
  if (m_graphApplier) merged["graph"] = workflow()["graph"];
  m_workflow = merged;
  ++m_edit;
  m_snapshotEdit = m_edit;
  m_dirty = true;
  if (m_conflictPending) {
    // The host's edit notification marks the state unsaved. The review still waits.
    m_autosaveState = "conflict";
    emit saveConflict(m_id);
  } else {
    m_autosaveState = "unsaved";
    m_autosave.changed();
  }
  emit workflowChanged();
  return true;
}
void WorkflowSession::setOpenProject(const QString &projectKey) {
  if (projectKey == m_openProject) { return; }
  m_openProject = projectKey;
  if (m_connected) { sendOpenProject(); }
}
// web/src/lib/websocket/openProjectSignal.ts. The server replaces the
// connection's open project with each command and drops it when the socket closes.
void WorkflowSession::sendOpenProject() {
  const QString id = isPersonalProject(m_openProject) ? QStringLiteral("default") : m_openProject;
  send("set_open_project", {{"project_id", id}});
}
bool WorkflowSession::send(const QString &cmd, const QJsonObject &data) { // json-boundary: WebSocket MsgPack wire boundary
  if (!m_connected) {
    emit errorOccurred("Connect before sending a run command");
    return false;
  }
  return m_socket.sendBinaryMessage(encodeMsgPack(QJsonObject{ // json-boundary: WebSocket MsgPack wire encode
             {"type", cmd}, {"command", cmd}, {"data", data}})) >= 0;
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
QString WorkflowSession::submitRunJson(const QJsonObject &snapshot, const QJsonObject &params, // json-boundary: MsgPack/GraphRunner run submission payload
                                       const schema::WorkflowResponse &fullSnapshot,
                                       const QHash<QString, schema::NodeMetadata> &metadata,
                                       const QStringList &executed, bool localOnly) {
  for (const auto &run : m_runs) {
    if (run.uncertain) {
      if (!localOnly) { emit errorOccurred("Reconcile disconnected runs before submitting another run"); }
      return {};
    }
  }
  auto graph = snapshot["graph"].toObject();
  if (!graph["nodes"].isArray() || !graph["edges"].isArray()) {
    emit errorOccurred("Workflow requires a graph with nodes and edges");
    return {};
  }
  QSet<QString> excluded;
  QJsonArray nodes, edges; // json-boundary: GraphRunner/MsgPack filtered graph wire payload
  for (const auto &v : graph["nodes"].toArray()) {
    auto n = v.toObject();
    if (n["ui_properties"].toObject()["bypassed"].toBool()) {
      excluded.insert(n["id"].toString());
    } else {
      nodes.append(n);
    }
  }
  for (const auto &v : graph["edges"].toArray()) {
    auto e = v.toObject();
    if (!excluded.contains(e["source"].toString()) &&
        !excluded.contains(e["target"].toString())) {
      edges.append(e);
    }
  }
  const QJsonObject runGraph{{"nodes", nodes}, {"edges", edges}}; // json-boundary: GraphRunner/MsgPack filtered graph wire payload
  const auto graphJson = QJsonDocument(runGraph).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: GraphRunner JSON wire codec
  // The runner writes into Personal's folder. A workflow of another project
  // runs on the server, whose project resolver gives the run that project's folder.
  const auto project = runProjectTyped(fullSnapshot);
  const bool personal = isPersonalProject(project);
  const bool runnable = localRunnerReady() && m_localRunner->canRun(graphJson);
  const bool assetsLocal = assetsAreLocal(nodes);
  const bool inProcess = personal && runnable && assetsLocal;
  if (localOnly && !inProcess) { return {}; }
  if (!inProcess && !m_connected) {
    emit errorOccurred(!runnable    ? tr("Connect before running")
                       : !personal  ? tr("Connect to the server to run workflows of a project. Local runs write only to Personal's folder.")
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
      const auto jobId = entry.toMap()["jobId"].toString();
      m_runs.remove(jobId);
      if (m_inProcessRuns.remove(jobId)) { LocalMediaStore::instance().releaseRun(jobId); }
      --finished;
    }
  }
  const auto id = QUuid::createUuid().toString(QUuid::Id128);
  const auto workflowId = snapshot["id"].toString();
  const auto workflowName = snapshot["name"].toString();
  QJsonObject data{{"type", "run_job_request"}, // json-boundary: MsgPack run_job wire request
                   {"job_id", id},
                   {"workflow_id", snapshot["id"]},
                   {"job_name", snapshot["name"]},
                   {"job_type", "workflow"},
                   {"execution_strategy", "threaded"},
                   {"api_url", m_base.toString()},
                   {"user_id", m_userId},
                   {"auth_token", m_token},
                   {"params", params},
                   {"explicit_types", false},
                   {"concurrent", true},
                   {"settings", snapshot["settings"].toObject()},
                   {"graph", runGraph}};
  // A request with a graph names its project itself, because the server
  // reads the workflow row only for a request without one.
  if (!personal) { data.insert("project_id", project); }
  TrackedRun tracked;
  tracked.workflowId = workflowId;
  tracked.name = workflowName;
  tracked.status = QStringLiteral("starting");
  tracked.edit = m_edit;
  tracked.order = ++m_queueOrder;
  m_runs.insert(id, std::move(tracked));
  m_generations.submitted(id, fullSnapshot, metadata, executed);
  if (inProcess) {
    m_inProcessRuns.insert(id);
    m_localRunner->submit(id.toStdString(), workflowId.toStdString(), graphJson,
                          QJsonDocument(params).toJson(QJsonDocument::Compact).toStdString(), // json-boundary: GraphRunner JSON wire codec
                          [relay = m_localRelay, id, workflowId](const std::string &message, bool) {
                            std::lock_guard lock(relay->mutex);
                            if (!relay->session) { return; }
                            QPointer<WorkflowSession> session = relay->session;
                            QMetaObject::invokeMethod(relay->session, [session, id, workflowId, json = QByteArray::fromStdString(message)] {
                              if (session) { session->receiveLocal(id, workflowId, json); }
                            }, Qt::QueuedConnection);
                          });
  } else if (!send("run_job", data)) {
    m_runs[id].uncertain = true;
    m_runs[id].hasUncertain = true;
    emit errorOccurred(
        "Run submission uncertain. Reconnect using its job ID before retrying");
  }
    if (m_accountJobs && !inProcess) {
        m_accountJobs->refresh();
    }
  emit runSubmitted(id);
  emit stateChanged();
  return id;
}
void WorkflowSession::stop(const QString &id) {
    if (!m_runs.contains(id)) {
        emit errorOccurred("Unknown job ID");
        return;
    }
    if (m_inProcessRuns.contains(id)) {
        m_localRunner->cancel(id.toStdString());
        return;
    }
    send("cancel_job", {{"job_id", id}, {"workflow_id", m_runs.value(id).workflowId}});
}
bool WorkflowSession::updateNodeProperties(const QString &id, const QString &nodeId, const QJsonObject &properties) { // json-boundary: dynamic node property patch
    if (nodeId.isEmpty() || properties.isEmpty() || !m_runs.contains(id) || m_runs.value(id).terminal) {
        return false;
    }
    if (m_inProcessRuns.contains(id)) {
        return m_localRunner->updateNodeProperties(id.toStdString(), nodeId.toStdString(),
                                                   QJsonDocument(properties).toJson(QJsonDocument::Compact).toStdString()); // json-boundary: GraphRunner JSON wire codec
    }
    // A change that cannot reach the server stays in the document for the next run.
    if (!m_connected) { return false; }
    return send("update_node_properties", {{"job_id", id}, {"workflow_id", m_runs.value(id).workflowId},
                                           {"node_id", nodeId}, {"properties", properties}});
}
void WorkflowSession::cancelJob(const QString &id) {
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
  if (m_socket.state() != QAbstractSocket::UnconnectedState) {
    return;
  }
  // The web's retryNow counts the attempt it starts, so the next failure waits the second rung.
  // A session that gave up starts from the first.
  m_reconnectTimer.stop();
  m_reconnectAttempt = m_gaveUp ? 0 : 1;
  m_gaveUp = false;
  m_autoReconnect = true;
  openSocket();
}
void WorkflowSession::reconnectRuns() {
  for (auto i = m_runs.begin(); i != m_runs.end(); ++i) {
    // In-process runs have no server job. Like resumeInFlightJobs on the web,
    // only runs still in flight resume.
    if (m_inProcessRuns.contains(i.key()) || i.value().terminal) {
      continue;
    }
    QJsonObject d{{"workflow_id", i.value().workflowId}, // json-boundary: MsgPack reconnect_job wire request
                  {"last_seq", i.value().lastSeq},
                  {"job_id", i.key()}};
    send("reconnect_job", d);
  }
}
void WorkflowSession::receive(const QByteArray &bytes) {
  auto decoded = decodeMsgPack(bytes);
  if (!decoded || !decoded->isObject()) {
    emit errorOccurred("Invalid MsgPack run event");
    return;
  }
  auto event = decoded->toObject();
  if (event["type"] == "ping") {
    m_socket.sendBinaryMessage(encodeMsgPack(QJsonObject{{"type", "pong"}})); // json-boundary: WebSocket MsgPack wire pong
    return;
  }
  if (event["type"] == "prediction") {
    emit predictionReceived(event);
    return;
  }
  if (event["type"] == "system_stats") {
    m_systemStats = event["stats"].toObject().toVariantMap();
    emit systemStatsChanged();
    return;
  }
  if (event["type"] == "resource_resync") {
    if (auto *feed = hostChangeFeed()) { feed->deliverResync(); }
    return;
  }
  if (event["type"] == "resource_change") {
    forwardResourceChange(event);
    const auto resourceType = event.value("resource_type").toString();
    const auto resource = event.value("resource").toObject();
    if (resourceType == QLatin1String("workspacefile")) {
      emit workspaceFilesChanged(resource.value("id").toString());
      return;
    }
    if (resourceType == QLatin1String("documentfile")) {
      emit documentFileChanged(resource);
      return;
    }
    externalWorkflowChange(event);
    return;
  }
  ingestRunEvent(event);
}
nodetool::session::ResourceChangeFeed *WorkflowSession::hostChangeFeed() const {
  if (!m_host) { return nullptr; }
  const auto session = m_host->session();
  // The host holds the session for its own lifetime, and m_host outlives this call.
  return session ? &session->changeFeed() : nullptr;
}
void WorkflowSession::forwardResourceChange(const QJsonObject &event) { // json-boundary: MsgPack resource_change wire event
  auto *feed = hostChangeFeed();
  if (!feed) { return; }
  const auto kind = event.value("event").toString();
  nodetool::session::ResourceChangeEvent change;
  if (kind == QLatin1String("created")) {
    change.event = nodetool::session::EventKind::Created;
  } else if (kind == QLatin1String("updated")) {
    change.event = nodetool::session::EventKind::Updated;
  } else if (kind == QLatin1String("deleted")) {
    change.event = nodetool::session::EventKind::Deleted;
  } else {
    return;
  }
  change.resourceType = event.value("resource_type").toString().toLower().toStdString();
  if (change.resourceType.empty()) { return; }
  const auto resource = event.value("resource").toObject();
  const auto text = [](const QJsonObject &obj, const char *snake, const char *camel) {
    const auto value = obj.value(QLatin1String(snake)).toString();
    return (value.isEmpty() ? obj.value(QLatin1String(camel)).toString() : value).toStdString();
  };
  change.id = text(resource, "id", "id");
  change.updatedAt = text(resource, "updated_at", "updatedAt");
  change.projectId = text(resource, "project_id", "projectId");
  if (change.projectId.empty()) { change.projectId = text(event, "project_id", "projectId"); }
  // As change_feed.cpp parses its own socket: the resource's version, then a
  // top-level one overrides it. Snake case wins over camel case at each level.
  const auto schema = [](const QJsonObject &obj, int fallback) {
    if (obj.contains("schema_version")) { return obj.value("schema_version").toInt(fallback); }
    if (obj.contains("schemaVersion")) { return obj.value("schemaVersion").toInt(fallback); }
    return fallback;
  };
  change.schemaVersion = schema(event, schema(resource, 0));
  change.writerInstance = text(event, "writer_instance", "writerInstance");
  // The MsgPack decode already holds numbers as doubles, so an integer past
  // 2^53 in ops is rounded before this point. Ops carry document edits, whose
  // numbers stay in that range.
  if (const auto ops = event.value("ops").toArray(); !ops.isEmpty()) {
    const auto json = QJsonDocument(ops).toJson(QJsonDocument::Compact); // json-boundary: ops bytes for the change feed
    std::vector<std::byte> bytes(static_cast<std::size_t>(json.size()));
    std::memcpy(bytes.data(), json.constData(), bytes.size());
    change.ops = nodetool::Bytes(std::move(bytes));
  }
  feed->deliver(std::move(change));
}
void WorkflowSession::receiveLocal(const QString &jobId, const QString &workflowId, const QByteArray &json) {
  auto event = QJsonDocument::fromJson(json).object(); // json-boundary: GraphRunner JSON wire decode
  // The server relay stamps these on every message of a job; the kernel
  // stream carries them only on job and edge updates.
  if (!event.contains("job_id")) { event["job_id"] = jobId; }
  if (!event.contains("workflow_id")) { event["workflow_id"] = workflowId; }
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
  const QJsonObject message = std::move(event); // json-boundary: MsgPack/local run event wire decode
  const auto id = message["job_id"].toString();
  if (!m_runs.contains(id)) {
    if (m_accountJobs && (message["type"] == "job_update" || message["type"] == "job_resumed")) {
        m_accountJobs->refresh();
    }
    return;
  }
  auto &run = m_runs[id];
  const auto type = message["type"].toString();
  // value() keeps a missing sequence missing in the message the runtime receives.
  const auto seq = message.value("job_seq").toDouble();
  if (seq > 0 && seq <= run.lastSeq) {
    return;
  }
  const bool lifecycle = type == "job_update" || type == "job_resumed";
  const auto reported = message.value("status").toString();
  const bool settles = QStringList{"completed", "failed", "cancelled", "finished", "error", "timed_out"}.contains(reported);
  // A late lifecycle frame never reopens a finished run.
  if (lifecycle && run.terminal && !settles) {
    return;
  }
  if (type == "job_resumed" && reported == "unknown") {
    // The server lost the run. Like settleLostRun in web/src/stores/workflowUpdates.ts,
    // settle it as failed so it neither runs forever nor blocks the next run.
    const auto lost = tr("Lost track of this run after reconnecting. Check the job queue for its result.");
    run.uncertain = false;
    run.hasUncertain = true;
    run.terminal = true;
    run.status = QStringLiteral("failed");
    run.error = lost;
    run.hasError = true;
    if (m_accountJobs) {
        m_accountJobs->refresh();
    }
    emit errorOccurred(lost);
    emit stateChanged();
    emit runEvent(id, message);
    return;
  }
  if (seq > 0 || lifecycle) {
    run.uncertain = false;
    run.hasUncertain = true;
  }
  // A "finished" reply with frames to replay leaves the outcome to the replayed job_update.
  const bool awaitingReplay = type == "job_resumed" && reported == "finished" && message.value("replay_count").toDouble() > 0;
  if (lifecycle && settles && !awaitingReplay) {
    run.terminal = true;
  }
  if (seq > 0) {
    run.lastSeq = seq;
  }
  if (awaitingReplay) {
    emit stateChanged();
  } else if (lifecycle) {
    auto status = message["status"].toString();
    if (status == "finished") status = "completed";
    if (status == "error" || status == "timed_out") status = "failed";
    if (message["started_at"].isString()) {
        run.startedAt = message["started_at"].toString();
    }
    run.status = status;
    run.queuePosition = message["queue_position"].toVariant();
    run.hasQueuePosition = true;
    if (m_accountJobs && !m_inProcessRuns.contains(id)) {
        m_accountJobs->refresh();
    }
    run.error = message["error"].toVariant();
    run.hasError = true;
    if (status == "failed") run.terminal = true;
    emit stateChanged();
  }
  m_generations.ingest(id, message, QDateTime::currentMSecsSinceEpoch());
  if (type == "generation_complete") { m_history.liveChanged(); }
  emit runEvent(id, message);
}
} // namespace nodetool::node_editor
