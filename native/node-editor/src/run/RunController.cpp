#include "RunController.h"
#include "../media/LocalMediaStore.h"
#include <nodetool/graph_runner.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/runs/local.h>
#include <nodetool/runs/server.h>
#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QJsonDocument> // json-boundary: run backend JSON wire codec
#include <QPointer>
#include <QRandomGenerator>
#include <QStringList>
#include <QTimer>
#include <utility>
namespace nodetool::node_editor {
namespace {
QString &guestBundleOption() {
  // native-rules #14: function-static mutable guest bundle path
  static QString path;
  return path;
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
QString localAssetDir() {
  for (const auto *name : {"ASSET_FOLDER", "STORAGE_PATH"}) {
    const auto value = qEnvironmentVariable(name).trimmed();
    if (!value.isEmpty()) { return value; }
  }
  return QDir(nodetoolDataDir()).filePath("assets");
}
std::filesystem::path pathOf(const QString &path) { return std::filesystem::path(QFile::encodeName(path).toStdString()); }
// One loaded guest serves every controller in the process. Controllers live on
// the GUI thread, so the weak reference needs no lock.
std::shared_ptr<gr::GraphRunner> sharedLocalRunner() {
  // native-rules #14: function-static mutable runner handle shared by all sessions
  static std::weak_ptr<gr::GraphRunner> shared;
  if (qEnvironmentVariable("NODETOOL_LOCAL_RUNNER") == "0") { return {}; }
  if (auto runner = shared.lock()) { return runner; }
  const auto bundle = nodetool::runs::local::findGuestBundle(
      pathOf(guestBundleOption()),
      QCoreApplication::instance() ? pathOf(QCoreApplication::applicationDirPath()) : std::filesystem::path{});
  if (bundle.empty()) { return {}; }
  const auto workspace = localWorkspaceDir();
  const auto assets = localAssetDir();
  QDir().mkpath(workspace);
  QDir().mkpath(assets);
  // Image outputs stay in this process as pixels. Run messages carry a
  // local-media:// URI, so nothing encodes, copies or bounds them as data.
  auto runner = nodetool::runs::local::startRunner(
      bundle, pathOf(workspace), pathOf(assets), [store = LocalMediaStore::shared()](gr::OutputImage output) {
        return store->add(QString::fromStdString(output.run), output.width, output.height, std::move(output.rgba))
            .toStdString();
      });
  shared = runner;
  return runner;
}
QJsonObject objectOf(const nodetool::Bytes &bytes) { // json-boundary: run backend JSON wire decode
  const auto view = bytes.view();
  return QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), qsizetype(view.size()))).object(); // json-boundary: run backend JSON wire decode
}
} // namespace

void RunController::setGuestBundlePath(const QString &path) { guestBundleOption() = path; }
QString RunController::guestBundlePath() {
  if (qEnvironmentVariable("NODETOOL_LOCAL_RUNNER") == "0") { return {}; }
  const auto bundle = nodetool::runs::local::findGuestBundle(
      pathOf(guestBundleOption()),
      QCoreApplication::instance() ? pathOf(QCoreApplication::applicationDirPath()) : std::filesystem::path{});
  return bundle.empty() ? QString{} : QFile::decodeName(bundle.string().c_str());
}
std::shared_ptr<gr::GraphRunner> RunController::localRunner() { return sharedLocalRunner(); }
std::size_t RunController::finishLocalRunJobs(std::chrono::steady_clock::time_point deadline) {
  return nodetool::runs::local::finishHostJobs(deadline);
}
bool RunController::isPersonalProject(const QString &projectId) {
  return nodetool::runs::isPersonalProject(projectId.toStdString());
}

RunController::RunController(QObject *parent) : QObject(parent), m_receiver(nodetool::qt::Receiver::create(this)) {
  m_runner = sharedLocalRunner();
  if (!m_runner) { return; }
  nodetool::runs::local::LocalOptions options;
  options.engine = nodetool::runs::local::graphRunnerEngine(m_runner);
  options.assetDir = pathOf(localAssetDir());
  m_local = nodetool::runs::local::make(std::move(options));
  m_localEvents = m_local->watch(m_receiver, [self = QPointer<RunController>(this)](const nodetool::runs::RunEvent &event) {
    if (!self) { return; }
    emit self->runMessage(QString::fromStdString(event.jobId), objectOf(event.message), true);
  });
  // Run availability changes when the bundle finishes loading.
  auto *poll = new QTimer(this);
  poll->setInterval(100);
  connect(poll, &QTimer::timeout, this, [this, poll] {
    if (m_runner->ready() || !m_runner->loadError().empty()) {
      poll->deleteLater();
      emit localReadyChanged();
    }
  });
  poll->start();
}

RunController::~RunController() {
  m_serverTasks.clear();
  m_serverEvents = {};
  m_serverLink = {};
  m_localEvents = {};
  m_tasks.clear();
  // The facade's destructor shuts the backend down: it cancels every active
  // job and waits up to 2 s for each one's last message.
  m_local.reset();
  for (const auto &id : std::as_const(m_inProcess)) { LocalMediaStore::instance().releaseRun(id); }
}

void RunController::keep(nodetool::Task task) {
  m_tasks.remove_if([](const nodetool::Task &t) { return !t.pending(); });
  m_tasks.push_back(std::move(task));
}

bool RunController::localReady() const { return m_runner && m_runner->ready(); }

bool RunController::runnerSupports(const QByteArray &workflowJson) const {
  if (!localReady()) { return false; }
  const auto graph = nodetool::runs::runGraph(nodetool::runs::bytesOf(workflowJson.toStdString()).view());
  return graph && m_runner->canRun(graph.value().graph);
}

bool RunController::admitsLocally(const QByteArray &workflowJson, const QString &project) const {
  if (!m_local || !localReady()) { return false; }
  nodetool::runs::RunRequest request;
  request.projectId = project.toStdString();
  request.graph = nodetool::runs::bytesOf(workflowJson.toStdString());
  return m_local->admits(request);
}

nodetool::runs::ReconnectPolicy RunController::policy() {
  // Each host records into its own queue, which setServer adopts: a retired
  // host's late draws never reach the next host, and draws made before
  // setServer stay.
  m_nextJitters = std::make_shared<Jitters>();
  auto policy = m_policy;
  policy.jitter = [inner = m_policy.jitter, jitters = m_nextJitters] {
    const double value = inner ? inner() : QRandomGenerator::global()->generateDouble();
    std::lock_guard lock(jitters->mutex);
    jitters->values.push_back(value);
    return value;
  };
  return policy;
}

void RunController::setServer(std::shared_ptr<nodetool::runs::Runs> server) {
  m_serverEvents = {};
  m_serverLink = {};
  // A start() still on the old backend's lane must not report into this one.
  m_serverTasks.clear();
  dropServerRuns();
  m_server = std::move(server);
  m_jitters = m_server && m_nextJitters ? std::exchange(m_nextJitters, nullptr) : std::make_shared<Jitters>();
  m_attempt = 0;
  m_everReady = false;
  m_link = nodetool::runs::LinkState::Down;
  if (!m_server) {
    emit linkChanged();
    return;
  }
  const QPointer<RunController> self(this);
  m_serverEvents = m_server->watch(m_receiver, [self](const nodetool::runs::RunEvent &event) {
    if (!self) { return; }
    auto message = objectOf(event.message);
    if (event.jobId.empty()) {
      emit self->serverMessage(std::move(message));
      return;
    }
    // The server stamps a run's provider updates with its job ID. The shared
    // Generations panel reads them from serverMessage, so they go there too.
    if (message.value(QStringLiteral("type")).toString() == QLatin1String("prediction")) {
      emit self->serverMessage(message);
      if (!self) { return; }
    }
    emit self->runMessage(QString::fromStdString(event.jobId), std::move(message), false);
  });
  m_serverLink = m_server->watchLink(m_receiver, [self](nodetool::runs::LinkState state, int attempt) {
    if (self) { self->linkUpdate(state, attempt); }
  });
}

void RunController::linkUpdate(nodetool::runs::LinkState state, int attempt) {
  const bool wasReady = m_link == nodetool::runs::LinkState::Ready;
  m_link = state;
  m_attempt = attempt;
  if (state == nodetool::runs::LinkState::Ready) {
    m_everReady = true;
  } else if (wasReady) {
    // The server may have finished or lost these runs while the socket was closed.
    for (auto i = m_runs.begin(); i != m_runs.end(); ++i) {
      if (!i.value().terminal && !m_inProcess.contains(i.key())) {
        i.value().uncertain = true;
        i.value().hasUncertain = true;
      }
    }
  }
  if (state == nodetool::runs::LinkState::Reconnecting && attempt > 0) {
    double jitter = 0.5;
    {
      std::lock_guard lock(m_jitters->mutex);
      if (!m_jitters->values.empty()) {
        jitter = m_jitters->values.front();
        m_jitters->values.pop_front();
      }
    }
    // A slot may destroy this controller.
    const QPointer<RunController> self(this);
    emit retryScheduled(attempt, m_policy.delayMs(attempt - 1, jitter));
    if (!self) { return; }
  }
  emit linkChanged();
}

void RunController::start(const QString &jobId, bool local, nodetool::runs::RunRequest request, TrackedRun tracked) {
  request.jobId = jobId.toStdString();
  m_runs.insert(jobId, std::move(tracked));
  auto *backend = local ? m_local.get() : m_server.get();
  if (local) { m_inProcess.insert(jobId); }
  if (!backend) {
    emit startFailed(jobId, tr("Connect before running"));
    return;
  }
  auto task = backend->start(std::move(request)).then(m_receiver, [self = QPointer<RunController>(this), jobId](nodetool::Result<std::string> started) {
    if (!self || started) { return; }
    // An error without the job ID as its subject means the backend never sent
    // the run, so it settles as failed. With the ID, the run may have left and
    // a reconnect asks for it.
    const auto message = QString::fromStdString(started.error().message);
    if (started.error().subject.empty() && self->m_runs.contains(jobId) && !self->m_runs[jobId].terminal) {
      auto &run = self->m_runs[jobId];
      run.terminal = true;
      run.uncertain = false;
      run.hasUncertain = true;
      run.status = QStringLiteral("failed");
      run.error = message;
      run.hasError = true;
    }
    emit self->startFailed(jobId, message);
  });
  if (local) {
    keep(std::move(task));
  } else {
    m_serverTasks.remove_if([](const nodetool::Task &t) { return !t.pending(); });
    m_serverTasks.push_back(std::move(task));
  }
}

bool RunController::stop(const QString &jobId) {
  if (!m_runs.contains(jobId)) { return false; }
  auto *backend = m_inProcess.contains(jobId) ? m_local.get() : m_server.get();
  if (!backend) { return false; }
  keep(backend->cancel(jobId.toStdString()).then(m_receiver, [](nodetool::Result<void>) {}));
  return true;
}

bool RunController::updateNode(const QString &jobId, const QString &nodeId, const QByteArray &propertiesJson) {
  if (nodeId.isEmpty() || !m_runs.contains(jobId) || m_runs.value(jobId).terminal) { return false; }
  const bool local = m_inProcess.contains(jobId);
  // A change that cannot reach the server stays in the document for the next run.
  if (!local && !serverReady()) { return false; }
  auto *backend = local ? m_local.get() : m_server.get();
  if (!backend) { return false; }
  keep(backend->updateNode(jobId.toStdString(), nodeId.toStdString(), nodetool::runs::bytesOf(propertiesJson.toStdString()))
           .then(m_receiver, [](nodetool::Result<void>) {}));
  return true;
}

void RunController::reconnectNow() {
  if (m_server) { nodetool::runs::server::reconnectNow(*m_server); }
}

void RunController::resumeRuns() {
  if (m_server && serverReady()) { keep(nodetool::runs::server::resumeRuns(*m_server).then(m_receiver, [](nodetool::Result<void>) {})); }
}

void RunController::setOpenProject(const QString &projectId) {
  if (m_server) { nodetool::runs::server::setOpenProject(*m_server, projectId.toStdString()); }
}

void RunController::forget(const QString &jobId) {
  m_runs.remove(jobId);
  if (m_inProcess.remove(jobId)) { LocalMediaStore::instance().releaseRun(jobId); }
}

void RunController::dropServerRuns() {
  for (auto i = m_runs.begin(); i != m_runs.end();) {
    i = m_inProcess.contains(i.key()) ? std::next(i) : m_runs.erase(i);
  }
}

RunController::Track RunController::track(const QJsonObject &message) { // json-boundary: run message lifecycle fields
  const auto id = message["job_id"].toString();
  if (!m_runs.contains(id)) { return Track::Untracked; }
  auto &run = m_runs[id];
  const auto type = message["type"].toString();
  // value() keeps a missing sequence missing in the message the runtime receives.
  const auto seq = message.value("job_seq").toDouble();
  if (seq > 0 && seq <= run.lastSeq) { return Track::Duplicate; }
  const bool lifecycle = type == "job_update" || type == "job_resumed";
  const auto reported = message.value("status").toString();
  const bool settles = QStringList{"completed", "failed", "cancelled", "finished", "error", "timed_out"}.contains(reported);
  // A late lifecycle frame never reopens a finished run.
  if (lifecycle && run.terminal && !settles) { return Track::Late; }
  if (type == "job_resumed" && reported == "unknown") {
    // The server lost the run. Like settleLostRun in web/src/stores/workflowUpdates.ts,
    // settle it as failed so it neither runs forever nor blocks the next run.
    run.uncertain = false;
    run.hasUncertain = true;
    run.terminal = true;
    run.status = QStringLiteral("failed");
    run.error = tr("Lost track of this run after reconnecting. Check the job queue for its result.");
    run.hasError = true;
    return Track::Lost;
  }
  if (seq > 0 || lifecycle) {
    run.uncertain = false;
    run.hasUncertain = true;
  }
  // A "finished" reply with frames to replay leaves the outcome to the replayed job_update.
  const bool awaitingReplay = type == "job_resumed" && reported == "finished" && message.value("replay_count").toDouble() > 0;
  if (lifecycle && settles && !awaitingReplay) { run.terminal = true; }
  if (seq > 0) { run.lastSeq = seq; }
  if (awaitingReplay) { return Track::AwaitingReplay; }
  if (!lifecycle) { return Track::Progress; }
  auto status = message["status"].toString();
  if (status == "finished") { status = "completed"; }
  if (status == "error" || status == "timed_out") { status = "failed"; }
  if (message["started_at"].isString()) { run.startedAt = message["started_at"].toString(); }
  run.status = status;
  run.queuePosition = message["queue_position"].toVariant();
  run.hasQueuePosition = true;
  run.error = message["error"].toVariant();
  run.hasError = true;
  if (status == "failed") { run.terminal = true; }
  return Track::Lifecycle;
}
} // namespace nodetool::node_editor
