#include "RunController.h"
#include "../host/EditorHost.h"
#include "../media/LocalMediaStore.h"
#include <nodetool/app_host/sidecar.h>
#include <nodetool/graph_runner.h>
#include <nodetool/provider_bridge.h>
#include <nodetool/python_bridge.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/runs/local.h>
#include <nodetool/runs/server.h>
#ifdef NODETOOL_APP_HOST_DAEMON
#include <nodetool/daemon/client.h>
#include <nodetool/daemon/model_call.h>
#endif
#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QJsonArray>    // json-boundary: live asset reference scan
#include <QJsonDocument> // json-boundary: run backend JSON wire codec
#include <QJsonObject>   // json-boundary: live asset reference scan
#include <QMetaObject>
#include <QPointer>
#include <QRandomGenerator>
#include <QSet>
#include <QStringList>
#include <QTimer>
#include <atomic>
#include <filesystem>
#include <string_view>
#include <unordered_set>
#include <utility>
namespace nodetool::node_editor {
namespace {
QString &guestBundleOption() {
  // native-rules #14: function-static mutable guest bundle path
  static QString path;
  return path;
}
QString &dataDirOption() {
  // native-rules #14: function-static mutable --data-dir override
  static QString path;
  return path;
}
// The NodeTool data directory, as getNodetoolDataDir in packages/config.
QString nodetoolDataDir() {
  if (!dataDirOption().trimmed().isEmpty()) { return dataDirOption().trimmed(); }
  if (const auto env = qEnvironmentVariable("NODETOOL_DATA_DIR").trimmed(); !env.isEmpty()) { return env; }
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
gr::SidecarEndpointResolver appSidecarResolver(QString dataDir);

gr::PythonBridgeOptions pythonBridgeOptionsFromEnv() {
  gr::PythonBridgeOptions pyOpts;
  if (const auto url = qEnvironmentVariable("NODETOOL_PYTHON_WORKER_URL").trimmed(); !url.isEmpty()) {
    pyOpts.wsUrl = url.toStdString();
  } else if (const auto fallbackUrl = qEnvironmentVariable("NODETOOL_WORKER_URL").trimmed(); !fallbackUrl.isEmpty()) {
    pyOpts.wsUrl = fallbackUrl.toStdString();
  }
  if (const auto token = qEnvironmentVariable("NODETOOL_PYTHON_WORKER_TOKEN").trimmed(); !token.isEmpty()) {
    pyOpts.workerToken = token.toStdString();
  } else if (const auto fallbackToken = qEnvironmentVariable("NODETOOL_WORKER_TOKEN").trimmed();
             !fallbackToken.isEmpty()) {
    pyOpts.workerToken = fallbackToken.toStdString();
  }
  if (const auto cmd = qEnvironmentVariable("NODETOOL_PYTHON_BRIDGE_CMD").trimmed(); !cmd.isEmpty()) {
    pyOpts.command = cmd.toStdString();
  }
  return pyOpts;
}

// Pairs a gr::GraphRunner with its idempotent Python bridge shutdown hook so the
// transport closes cleanly on either QCoreApplication::aboutToQuit or final runner
// release. Thread-safe: the hook itself is thread-safe and idempotent; Qt disconnects
// QMetaObject::Connection safely from any thread.
struct RunnerTeardown {
  std::shared_ptr<gr::GraphRunner> runner;
  std::shared_ptr<std::function<void()>> shutdownHook;
  QMetaObject::Connection quitConnection;

  RunnerTeardown() = default;
  RunnerTeardown(const RunnerTeardown &) = delete;
  RunnerTeardown &operator=(const RunnerTeardown &) = delete;
  RunnerTeardown(RunnerTeardown &&) = delete;
  RunnerTeardown &operator=(RunnerTeardown &&) = delete;

  ~RunnerTeardown() {
    try {
      if (quitConnection) {
        QObject::disconnect(quitConnection);
      }
      // Destroy the GraphRunner before tearing down the Python bridge so active jobs
      // finish cancelling before worker transports close (matching graph-runner/src/main.cpp).
      runner.reset();
      if (shutdownHook && *shutdownHook) {
        (*shutdownHook)();
      }
    } catch (...) {
      qWarning("RunnerTeardown::~RunnerTeardown caught exception during Python bridge cleanup");
    }
  }
};

std::shared_ptr<gr::GraphRunner> attachPythonBridgeShutdown(
    std::shared_ptr<gr::GraphRunner> runner,
    std::shared_ptr<std::function<void()>> shutdownHook) {
  if (!runner) {
    if (shutdownHook && *shutdownHook) {
      (*shutdownHook)();
    }
    return {};
  }
  // Shared ownership: returned aliasing shared_ptr<gr::GraphRunner> extends RunnerTeardown's
  // lifetime across all RunControllers and runs::local engines using this runner.
  auto teardown = std::make_shared<RunnerTeardown>();
  teardown->runner = std::move(runner);
  teardown->shutdownHook = std::move(shutdownHook);
  if (auto *app = QCoreApplication::instance()) {
    std::weak_ptr<std::function<void()>> weakHook = teardown->shutdownHook;
    teardown->quitConnection = QObject::connect(app, &QCoreApplication::aboutToQuit, [weakHook]() {
      if (auto hook = weakHook.lock(); hook && *hook) {
        (*hook)();
      }
    });
  }
  return std::shared_ptr<gr::GraphRunner>(teardown, teardown->runner.get());
}

bool canRunWithPythonBridge(const gr::GraphRunner &runner, const std::string &graphJson) {
  if (runner.canRun(graphJson)) { return true; }
  if (!runner.ready()) { return false; }
  bool hadPythonNodes = false;
  const QByteArray filtered =
      RunController::stripPythonNodesForLocalCheck(QByteArray::fromStdString(graphJson), &hadPythonNodes);
  return hadPythonNodes && !filtered.isEmpty() && runner.canRun(filtered.toStdString());
}

// Wraps runs::local::graphRunnerEngine so local admission recognizes Python nodes
// handled by the installed python:* bridge while keeping GraphRunner::canRun() checks
// for every non-Python node. Thread-safe: delegates to thread-safe runner and inner engine.
class PythonBridgeAwareEngine final : public nodetool::runs::local::Engine {
public:
  explicit PythonBridgeAwareEngine(std::shared_ptr<gr::GraphRunner> runner)
      : m_runner(std::move(runner)), m_inner(nodetool::runs::local::graphRunnerEngine(m_runner)) {}

  bool ready() const override { return m_inner && m_inner->ready(); }
  bool canRun(const std::string &graphJson) const override {
    return m_runner && canRunWithPythonBridge(*m_runner, graphJson);
  }
  void submit(std::string jobId, std::string workflowId, std::string graphJson, std::string paramsJson,
              Handler onMessage, std::string triggerEventJson = {}) override {
    if (m_inner) {
      m_inner->submit(std::move(jobId), std::move(workflowId), std::move(graphJson), std::move(paramsJson),
                      std::move(onMessage), std::move(triggerEventJson));
    }
  }
  bool cancel(const std::string &jobId) override { return m_inner && m_inner->cancel(jobId); }
  bool updateNodeProperties(const std::string &jobId, const std::string &nodeId,
                            const std::string &propertiesJson) override {
    return m_inner && m_inner->updateNodeProperties(jobId, nodeId, propertiesJson);
  }

private:
  // Shared ownership: keeps the process's local GraphRunner alive while the local runs
  // backend submits/checks graphs on its lane thread.
  std::shared_ptr<gr::GraphRunner> m_runner;
  std::unique_ptr<nodetool::runs::local::Engine> m_inner;
};

std::unique_ptr<nodetool::runs::local::Engine> makeLocalEngine(std::shared_ptr<gr::GraphRunner> runner) {
  return std::make_unique<PythonBridgeAwareEngine>(std::move(runner));
}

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
  const QString dataDir = nodetoolDataDir();
  // Shared between RunnerTeardown and QCoreApplication::aboutToQuit for idempotent teardown.
  auto pythonShutdown = std::make_shared<std::function<void()>>();
  auto runner = nodetool::runs::local::startRunner(
      bundle, pathOf(workspace), pathOf(assets),
      [store = LocalMediaStore::shared()](gr::OutputImage output) {
        return store->add(QString::fromStdString(output.run), output.width, output.height, std::move(output.rgba))
            .toStdString();
      },
      [dataDir, pythonShutdown](gr::HostOptions &hostOptions) {
        if (!dataDir.isEmpty()) {
          const QString sqliteDir = QDir(dataDir).filePath(QStringLiteral("sqlite"));
          if (QDir().mkpath(sqliteDir)) {
            hostOptions.sqliteDirectory = pathOf(sqliteDir).string();
          }
          (void)gr::installSidecarProviderBridge(hostOptions, appSidecarResolver(dataDir));
        }
        (void)gr::installPythonBridge(hostOptions, pythonBridgeOptionsFromEnv(), pythonShutdown.get());
      });
  runner = attachPythonBridgeShutdown(std::move(runner), std::move(pythonShutdown));
  shared = runner;
  return runner;
}
QJsonObject objectOf(const nodetool::Bytes &bytes) { // json-boundary: run backend JSON wire decode
  const auto view = bytes.view();
  return QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), qsizetype(view.size()))).object(); // json-boundary: run backend JSON wire decode
}
#ifdef NODETOOL_APP_HOST_DAEMON
std::string assetIdFromUri(std::string_view uri) {
  if (uri.starts_with("asset://")) { uri.remove_prefix(8); }
  const auto cut = uri.find_first_of("/?#");
  if (cut != std::string_view::npos) { uri = uri.substr(0, cut); }
  const auto dot = uri.find('.');
  if (dot != std::string_view::npos) { uri = uri.substr(0, dot); }
  return std::string(uri);
}
gr::HostOptions::AssetLocalPath daemonAssetLocalPath(const std::shared_ptr<nodetool::daemon::Client> &client) {
  return [weak = std::weak_ptr<nodetool::daemon::Client>(client)](std::string uri,
                                                                  std::function<void(std::string)> done) {
    if (!done) { return; }
    const auto self = weak.lock();
    const std::string id = assetIdFromUri(uri);
    if (!self || id.empty()) {
      done({});
      return;
    }
    (void)self->call("assets.localPath", nlohmann::json{{"id", id}})
        .forward([done = std::move(done)](nodetool::Result<nodetool::daemon::Reply> reply) {
          if (!reply || !reply.value().result.is_object()) {
            done({});
            return;
          }
          const auto found = reply.value().result.find("path");
          done(found != reply.value().result.end() && found->is_string() ? found->get<std::string>() : std::string());
        });
  };
}
#endif
// Resolves the app's shared provider sidecar from a host I/O lane thread by
// hopping onto the Qt event loop where requestSidecar() lives.
gr::SidecarEndpointResolver appSidecarResolver(QString dataDir) {
  return [dataDir = std::move(dataDir)](
             std::stop_token stop,
             std::function<void(bool ok, gr::SidecarEndpoint endpoint, std::string error)> done) {
    if (stop.stop_requested()) {
      done(false, {}, "Run cancelled");
      return;
    }
    auto *app = QCoreApplication::instance();
    if (!app) {
      done(false, {}, "The provider sidecar needs a running Qt application.");
      return;
    }
    // Shared between the queued UI-thread invocation and requestSidecar's callback
    // so `done` is called at most once.
    struct OneShot {
      explicit OneShot(std::function<void(bool, gr::SidecarEndpoint, std::string)> cb) : fn(std::move(cb)) {}
      std::atomic<bool> fired{false};
      std::function<void(bool, gr::SidecarEndpoint, std::string)> fn;
      void complete(bool ok, gr::SidecarEndpoint endpoint, std::string error) {
        if (!fired.exchange(true) && fn) { fn(ok, std::move(endpoint), std::move(error)); }
      }
    };
    auto once = std::make_shared<OneShot>(std::move(done));
    const bool posted = QMetaObject::invokeMethod(
        app,
        [dataDir, stop, once]() {
          if (stop.stop_requested()) {
            once->complete(false, {}, "Run cancelled");
            return;
          }
          auto *currentApp = QCoreApplication::instance();
          if (!currentApp) {
            once->complete(false, {}, "The provider sidecar needs a running Qt application.");
            return;
          }
          nodetool::app::requestSidecar(
              dataDir, currentApp, [once](const nodetool::app::SidecarEndpoint &endpoint, const QString &error) {
                if (!error.isEmpty()) {
                  once->complete(false, {}, error.toStdString());
                  return;
                }
                once->complete(
                    true,
                    gr::SidecarEndpoint{endpoint.url.toString(QUrl::RemoveUserInfo).toStdString(),
                                        endpoint.token.toStdString()},
                    {});
              });
        },
        Qt::QueuedConnection);
    if (!posted) {
      once->complete(false, {}, "Could not dispatch provider sidecar request to the UI thread.");
    }
  };
}
} // namespace

void RunController::setGuestBundlePath(const QString &path) { guestBundleOption() = path; }
void RunController::setDataDir(const QString &path) { dataDirOption() = path; }
void RunController::watchRunnerReady() {
  if (!m_runner) { return; }
  if (m_runner->ready() || !m_runner->loadError().empty()) {
    emit localReadyChanged();
    return;
  }
  auto *poll = new QTimer(this); // NOLINT(cppcoreguidelines-owning-memory): owned by Qt parent (this)
  poll->setInterval(100);
  connect(poll, &QTimer::timeout, this, [this, poll, runner = m_runner] {
    if (runner != m_runner) {
      poll->deleteLater();
      return;
    }
    if (runner->ready() || !runner->loadError().empty()) {
      poll->deleteLater();
      emit localReadyChanged();
    }
  });
  poll->start();
}
void RunController::setLocalHost(const std::shared_ptr<EditorHost> &host) {
  if (!m_runner || !host || !host->isLocal()) { return; }
  if (host->app().usesDaemon()) {
    const auto bundle = nodetool::runs::local::findGuestBundle(
        pathOf(guestBundleOption()),
        QCoreApplication::instance() ? pathOf(QCoreApplication::applicationDirPath()) : std::filesystem::path{});
    if (!bundle.empty()) {
      const QString dataDir = QString::fromStdString(host->app().dataDir().string());
#ifdef NODETOOL_APP_HOST_DAEMON
      const auto daemon = host->app().daemonClient();
#endif
      const auto workspace = localWorkspaceDir();
      const auto assets = localAssetDir();
      QDir().mkpath(workspace);
      QDir().mkpath(assets);
      // Shared between RunnerTeardown and QCoreApplication::aboutToQuit for idempotent teardown.
      auto pythonShutdown = std::make_shared<std::function<void()>>();
      auto daemonRunner = nodetool::runs::local::startRunner(
          bundle, pathOf(workspace), pathOf(assets),
          [store = LocalMediaStore::shared()](gr::OutputImage output) {
            return store->add(QString::fromStdString(output.run), output.width, output.height, std::move(output.rgba))
                .toStdString();
          },
          [
#ifdef NODETOOL_APP_HOST_DAEMON
              daemon,
#endif
              dataDir, pythonShutdown](gr::HostOptions &hostOptions) {
#ifdef NODETOOL_APP_HOST_DAEMON
            if (daemon) {
              hostOptions.context.userId = std::string(daemon->userId());
              hostOptions.modelCall = nodetool::daemon::modelCall(daemon);
              if (daemon->supports("assets.localPath.v1")) {
                hostOptions.assetLocalPath = daemonAssetLocalPath(daemon);
              }
            }
#endif
            if (!dataDir.isEmpty()) {
              const QString sqliteDir = QDir(dataDir).filePath(QStringLiteral("sqlite"));
              if (QDir().mkpath(sqliteDir)) {
                hostOptions.sqliteDirectory = pathOf(sqliteDir).string();
              }
              (void)gr::installSidecarProviderBridge(hostOptions, appSidecarResolver(dataDir));
            }
            (void)gr::installPythonBridge(hostOptions, pythonBridgeOptionsFromEnv(), pythonShutdown.get());
          });
      daemonRunner = attachPythonBridgeShutdown(std::move(daemonRunner), std::move(pythonShutdown));
      if (daemonRunner) {
        m_runner = std::move(daemonRunner);
        watchRunnerReady();
      }
    }
  }
  nodetool::runs::local::LocalOptions options;
  options.engine = makeLocalEngine(m_runner);
  // A local daemon host has no remote server to fall back to, and all stored
  // assets live on this machine (in the asset store or project folders).
  options.allowAnyProject = true;
  m_allowAnyProject = true;
  m_localEvents = {};
  m_local = nodetool::runs::local::make(std::move(options));
  m_localEvents = m_local->watch(m_receiver, [self = QPointer<RunController>(this)](const nodetool::runs::RunEvent &event) {
    if (!self) { return; }
    emit self->runMessage(QString::fromStdString(event.jobId), objectOf(event.message), true);
  });
}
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

bool RunController::isPythonNodeType(const QString &nodeType) {
  const QString trimmed = nodeType.trimmed();
  if (trimmed.isEmpty()) { return false; }
  constexpr QLatin1StringView kPrefix("nodetool.nodes.");
  const QString qualified = trimmed.startsWith(kPrefix) ? trimmed : (QString(kPrefix) + trimmed);
  for (const QLatin1StringView ns : {QLatin1StringView("nodetool.nodes.mlx"),
                                     QLatin1StringView("nodetool.nodes.huggingface")}) {
    if (qualified == ns || (qualified.startsWith(ns) && qualified.size() > ns.size() &&
                            qualified.at(ns.size()) == QLatin1Char('.'))) {
      return true;
    }
  }
  return false;
}

QByteArray RunController::stripPythonNodesForLocalCheck(const QByteArray &graphJson, bool *hadPythonNodes) {
  if (hadPythonNodes) { *hadPythonNodes = false; }
  const QJsonDocument doc = QJsonDocument::fromJson(graphJson); // json-boundary: run graph eligibility filter
  if (!doc.isObject()) { return {}; }
  QJsonObject obj = doc.object(); // json-boundary: run graph eligibility filter
  const QJsonValue nodesVal = obj.value(QStringLiteral("nodes")); // json-boundary: run graph eligibility filter
  const QJsonValue edgesVal = obj.value(QStringLiteral("edges")); // json-boundary: run graph eligibility filter
  if (!nodesVal.isArray() || !edgesVal.isArray()) { return {}; }
  const QJsonArray nodes = nodesVal.toArray(); // json-boundary: run graph eligibility filter
  QJsonArray keptNodes; // json-boundary: run graph eligibility filter
  QSet<QString> pythonNodeIds;
  bool foundPython = false;
  for (const QJsonValue &entry : nodes) { // json-boundary: run graph eligibility filter
    if (entry.isObject()) {
      const QJsonObject nodeObj = entry.toObject(); // json-boundary: run graph eligibility filter
      const QString type = nodeObj.value(QStringLiteral("type")).toString();
      if (isPythonNodeType(type)) {
        foundPython = true;
        const QString id = nodeObj.value(QStringLiteral("id")).toString();
        if (!id.isEmpty()) { pythonNodeIds.insert(id); }
        continue;
      }
    }
    keptNodes.append(entry);
  }
  if (hadPythonNodes) { *hadPythonNodes = foundPython; }
  if (!foundPython) { return graphJson; }
  QJsonArray keptEdges; // json-boundary: run graph eligibility filter
  const QJsonArray edges = edgesVal.toArray(); // json-boundary: run graph eligibility filter
  for (const QJsonValue &entry : edges) { // json-boundary: run graph eligibility filter
    if (entry.isObject()) {
      const QJsonObject edgeObj = entry.toObject(); // json-boundary: run graph eligibility filter
      if (pythonNodeIds.contains(edgeObj.value(QStringLiteral("source")).toString()) ||
          pythonNodeIds.contains(edgeObj.value(QStringLiteral("target")).toString())) {
        continue;
      }
    }
    keptEdges.append(entry);
  }
  obj.insert(QStringLiteral("nodes"), keptNodes);
  obj.insert(QStringLiteral("edges"), keptEdges);
  return QJsonDocument(obj).toJson(QJsonDocument::Compact); // json-boundary: filtered graph for canRun
}

RunController::RunController(QObject *parent) : QObject(parent), m_receiver(nodetool::qt::Receiver::create(this)) {
  m_runner = sharedLocalRunner();
  if (!m_runner) { return; }
  nodetool::runs::local::LocalOptions options;
  options.engine = makeLocalEngine(m_runner);
  options.assetDir = pathOf(localAssetDir());
  m_local = nodetool::runs::local::make(std::move(options));
  m_localEvents = m_local->watch(m_receiver, [self = QPointer<RunController>(this)](const nodetool::runs::RunEvent &event) {
    if (!self) { return; }
    emit self->runMessage(QString::fromStdString(event.jobId), objectOf(event.message), true);
  });
  // Run availability changes when the bundle finishes loading.
  watchRunnerReady();
}

RunController::~RunController() {
  try {
    m_serverTasks.clear();
    m_serverEvents = {};
    m_serverLink = {};
    m_localEvents = {};
    m_tasks.clear();
    // The facade's destructor shuts the backend down: it cancels every active
    // job and waits up to 2 s for each one's last message.
    m_local.reset();
    for (const auto &id : std::as_const(m_inProcess)) { LocalMediaStore::instance().releaseRun(id); }
  } catch (...) {
    qWarning("RunController::~RunController caught exception during cleanup");
  }
}

void RunController::keep(nodetool::Task task) {
  m_tasks.remove_if([](const nodetool::Task &t) { return !t.pending(); });
  m_tasks.push_back(std::move(task));
}

bool RunController::localReady() const { return m_runner && m_runner->ready(); }

bool RunController::runnerSupports(const QByteArray &workflowJson) const {
  if (!localReady()) { return false; }
  const auto graph = nodetool::runs::runGraph(nodetool::runs::bytesOf(workflowJson.toStdString()).view());
  return graph && canRunWithPythonBridge(*m_runner, graph.value().graph);
}

bool RunController::admitsLocally(const QByteArray &workflowJson, const QString &project) const {
  if (!m_local || !localReady()) { return false; }
  nodetool::runs::RunRequest request;
  request.projectId = project.toStdString();
  request.graph = nodetool::runs::bytesOf(workflowJson.toStdString());
  return m_local->admits(request);
}

namespace {
void collectLiveAssetIds(const QJsonValue &value, QSet<QString> &ids) { // json-boundary: recursive live asset ref scan
  if (value.isString()) {
    const QString text = value.toString();
    if (!text.startsWith(QLatin1String("asset://"))) {
      return;
    }
    QString id = text.mid(8);
    for (qsizetype i = 0; i < id.size(); ++i) {
      const QChar ch = id.at(i);
      if (ch == QLatin1Char('/') || ch == QLatin1Char('?') || ch == QLatin1Char('#')) {
        id = id.left(i);
        break;
      }
    }
    const qsizetype dot = id.indexOf(QLatin1Char('.'));
    if (dot >= 0) {
      id = id.left(dot);
    }
    if (!id.isEmpty()) {
      ids.insert(id);
    }
  } else if (value.isArray()) {
    const auto arr = value.toArray();
    for (const auto &item : arr) {
      collectLiveAssetIds(item, ids);
    }
  } else if (value.isObject()) {
    const auto obj = value.toObject();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
      if (it.key() == QLatin1String("asset_id") && it.value().isString() && !it.value().toString().isEmpty()) {
        ids.insert(it.value().toString());
      } else {
        collectLiveAssetIds(it.value(), ids);
      }
    }
  }
}

// Builds effective merged properties matching kernel/normalize.cpp and
// LiveSessionController::serializeGraphJson(): prefer "properties" over "data",
// then overlay "dynamic_properties" so overridden keys are never scanned twice.
QJsonObject effectiveLiveNodeProperties(const schema::GraphNode &node) { // json-boundary: merged node properties
  QJsonObject props;
  if (const QJsonValue existing = node.extras.value(QStringLiteral("properties")); existing.isObject()) {
    props = existing.toObject();
  } else if (node.data.has_value() && node.data->isObject()) {
    props = node.data->toObject();
  }
  if (const auto &dyn = node.dynamic_properties(); dyn.has_value() && dyn->isObject()) {
    const QJsonObject dynObj = dyn->toObject();
    for (auto it = dynObj.constBegin(); it != dynObj.constEnd(); ++it) {
      props.insert(it.key(), it.value());
    }
  }
  return props;
}
} // namespace

QString RunController::localAssetDirectory() { return localAssetDir(); }

QSet<QString> RunController::collectGraphLiveAssetIds(const schema::Graph &graph) {
  QSet<QString> ids;
  for (const auto &nodeBox : graph.nodes) {
    const auto &node = nodeBox.get();
    if (node.ui_properties.has_value() && node.ui_properties->value.has_value()) {
      const auto &ui = node.ui_properties->value->get();
      if (ui.bypassedOr(false) || ui.extras.value(QLatin1String("disabled")).toBool(false)) {
        continue;
      }
    }
    const QJsonObject props = effectiveLiveNodeProperties(node);
    collectLiveAssetIds(props, ids);
  }
  return ids;
}

bool RunController::verifyLiveAssetsExistInDir(const QSet<QString> &ids, const QString &assetDir,
                                               const std::shared_ptr<std::atomic<bool>> &cancel) {
  if (cancel && cancel->load(std::memory_order_acquire)) {
    return false;
  }
  if (ids.isEmpty() || assetDir.isEmpty()) {
    return true;
  }
  const auto root = pathOf(assetDir);
  // Single-pass scan over {root/"1", root} so cost is O(files + ids) rather than O(files * ids).
  // Index exact filenames and every dot-prefix so dotted legacy IDs (e.g. "clip.v1" backed by
  // "clip.v1.wav") match consistently with WP19's live_session asset lookup (SC3_8).
  std::unordered_set<std::string> availableIds;
  for (const auto &dir : {root / "1", root}) {
    if (cancel && cancel->load(std::memory_order_acquire)) {
      return false;
    }
    std::error_code ec;
    for (std::filesystem::directory_iterator it(dir, ec), end; !ec && it != end; it.increment(ec)) {
      if (cancel && cancel->load(std::memory_order_acquire)) {
        return false;
      }
      std::error_code fileEc;
      if (!std::filesystem::is_regular_file(it->path(), fileEc)) {
        continue;
      }
      const std::string name = it->path().filename().string();
      if (name.empty()) {
        continue;
      }
      availableIds.insert(name);
      for (std::size_t dot = name.find('.'); dot != std::string::npos; dot = name.find('.', dot + 1)) {
        if (dot > 0) {
          availableIds.insert(name.substr(0, dot));
        }
      }
    }
  }
  if (cancel && cancel->load(std::memory_order_acquire)) {
    return false;
  }
  for (const auto &id : ids) {
    if (!availableIds.contains(id.toStdString())) {
      return false;
    }
  }
  return true;
}

bool RunController::liveAssetsAreLocal(const schema::Graph &graph, const QString &assetDir) {
  return verifyLiveAssetsExistInDir(collectGraphLiveAssetIds(graph), assetDir);
}

bool RunController::admitsLiveLocally(const schema::Graph &graph, const QString &project, QString *reason) const {
  if (!localReady() || !m_runner) {
    if (reason) {
      *reason = tr("Local live runner is unavailable.");
    }
    return false;
  }
  if (!allowsProjectLocally(project)) {
    if (reason) {
      *reason = tr("Live sessions require Personal or a local project folder.");
    }
    return false;
  }
  // In daemon mode (m_allowAnyProject), daemon assets.localPath resolves both
  // asset store and project-folder assets; otherwise verify local asset store.
  if (!m_allowAnyProject && !liveAssetsAreLocal(graph, localAssetDir())) {
    if (reason) {
      *reason = tr("This live workflow uses assets that are not available locally.");
    }
    return false;
  }
  return true;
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
