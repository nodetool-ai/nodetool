#pragma once
#include <nodetool/core/lane.h>
#include <nodetool/runs/reconnect_policy.h>
#include "model/generated/NodeEditorSchema.h"
#include <nodetool/runs/runs.h>
#include <QHash>
#include <QJsonObject> // json-boundary: run messages arrive as JSON from both run backends
#include <QObject>
#include <QSet>
#include <QString>
#include <QVariant>
#include <atomic>
#include <chrono>
#include <cstddef>
#include <deque>
#include <list>
#include <memory>
#include <mutex>
namespace gr { class GraphRunner; }
namespace nodetool::qt { class Receiver; }
namespace nodetool::node_editor {
class EditorHost;
// Routes runs to the in-process backend (native/runs local) or the server
// backend that the host owns, and tracks each run's lifecycle.
//
// Owner: the WorkflowSession, as a member. UI thread only. Backend callbacks
// arrive through a nodetool::qt::Receiver on this object, so none reaches a
// destroyed controller. The local backend shares the process's one
// gr::GraphRunner. The destructor cancels local runs still in flight and
// shuts the local backend down (2 s grace). The server backend belongs to
// EditorHost, whose deleter shuts it down off the UI thread.
class RunController final : public QObject {
  Q_OBJECT
public:
  struct TrackedRun {
    QString workflowId;
    QString name;
    QString status;
    QVariant error;
    QVariant startedAt;
    QVariant queuePosition;
    double lastSeq = 0.0;
    quint64 edit = 0;
    quint64 order = 0;
    bool terminal = false;
    bool uncertain = false;
    bool hasQueuePosition = false;
    bool hasError = false;
    bool hasUncertain = false;
  };
  // What a run message did to its tracked run.
  enum class Track { Untracked, Duplicate, Late, Lost, AwaitingReplay, Lifecycle, Progress };
  explicit RunController(QObject *parent = nullptr);
  RunController(const RunController &) = delete;
  RunController &operator=(const RunController &) = delete;
  RunController(RunController &&) = delete;
  RunController &operator=(RunController &&) = delete;
  ~RunController() override;
  // Guest bundle for in-process runs, from --guest-bundle. Set it before the
  // first controller is created.
  static void setGuestBundlePath(const QString &path);
  // Local data folder, from --data-dir. Set before the first controller is created.
  static void setDataDir(const QString &path);
  // Reconfigures local admission for daemon mode (enables named-project runs and
  // daemon assets.localPath lookup for project-folder assets).
  void setLocalHost(const std::shared_ptr<EditorHost> &host);
  // The guest bundle in-process runs load (runs::local::findGuestBundle), or empty.
  static QString guestBundlePath();
  // Shared in-process GraphRunner for the guest bundle, or null. UI thread only.
  static std::shared_ptr<gr::GraphRunner> localRunner();
  // This tab's configured GraphRunner (including daemon asset resolver & workspace
  // context when setLocalHost has bound a daemon host). UI thread only.
  std::shared_ptr<gr::GraphRunner> runner() const { return m_runner; }
  bool allowsProjectLocally(const QString &project) const {
    return m_allowAnyProject || isPersonalProject(project);
  }
  bool allowsAnyProjectLocally() const { return m_allowAnyProject; }
  // Local asset directory path used for non-daemon local asset checks (pure path lookup).
  static QString localAssetDirectory();
  // Pure in-memory scan of effective merged node properties (matching serializeGraphJson)
  // collecting unique asset IDs referenced by active (non-bypassed) nodes.
  static QSet<QString> collectGraphLiveAssetIds(const schema::Graph &graph);
  // Single-pass filesystem verification safe to call on a background worker thread.
  // Returns false early when `cancel` is signalled.
  static bool verifyLiveAssetsExistInDir(const QSet<QString> &ids,
                                         const QString &assetDir,
                                         const std::shared_ptr<std::atomic<bool>> &cancel = nullptr);
  // Convenience wrapper for tests combining collectGraphLiveAssetIds + verifyLiveAssetsExistInDir.
  static bool liveAssetsAreLocal(const schema::Graph &graph, const QString &assetDir);
  // Live-session admission: checks runner readiness, project locality, and local
  // asset presence without rejecting live-domain nodes via finite GraphRunner::canRun().
  bool admitsLiveLocally(const schema::Graph &graph, const QString &project, QString *reason = nullptr) const;
  // runs::local::finishHostJobs: gives native host jobs of local runs until
  // `deadline`. Returns how many lane threads still run a job. While any
  // does, the caller ends the process with std::quick_exit.
  static std::size_t finishLocalRunJobs(std::chrono::steady_clock::time_point deadline);
  static bool isPersonalProject(const QString &projectId);
  // Whether `nodeType` belongs to a known Python node pack (matching
  // packages/protocol/src/python-packs.ts).
  static bool isPythonNodeType(const QString &nodeType);
  // Filters Python nodes (and edges incident to them) from a serialized
  // {nodes, edges} graph JSON so GraphRunner::canRun() can validate the
  // remaining non-Python nodes when the Python bridge is installed.
  static QByteArray stripPythonNodesForLocalCheck(const QByteArray &graphJson,
                                                  bool *hadPythonNodes = nullptr);
  bool localReady() const;
  // Whether `workflowJson` (a snapshot with "graph", or {nodes, edges}) of
  // `project` runs in process: the runner admits every node, its assets are
  // in the local store and the project is Personal.
  // Whether the runner supports every node of the workflow, assets and project aside.
  bool runnerSupports(const QByteArray &workflowJson) const;
  bool admitsLocally(const QByteArray &workflowJson, const QString &project) const;
  // The host's server backend, or null after a disconnect. A replaced backend
  // drops the server runs it tracked.
  void setServer(std::shared_ptr<nodetool::runs::Runs> server);
  bool hasServer() const { return m_server != nullptr; }
  bool serverReady() const { return m_link == nodetool::runs::LinkState::Ready; }
  nodetool::runs::LinkState link() const { return m_link; }
  int attempt() const { return m_attempt; }
  bool everReady() const { return m_everReady; }
  // The reconnect schedule passed to the next host. The jitter it returns is
  // recorded, so retryScheduled reports the delay the backend waits.
  // Call it once per host, before setServer of that host.
  nodetool::runs::ReconnectPolicy policy();
  void setPolicy(nodetool::runs::ReconnectPolicy policy) { m_policy = std::move(policy); }
  // Starts `request` under its jobId on the local or the server backend.
  // The run is tracked before start() completes.
  void start(const QString &jobId, bool local, nodetool::runs::RunRequest request, TrackedRun tracked);
  // Cancels the run. Returns at once: the backend sends the cancel on its lane.
  bool stop(const QString &jobId);
  bool updateNode(const QString &jobId, const QString &nodeId, const QByteArray &propertiesJson);
  void reconnectNow();
  // Asks the server for every run still in flight on the open socket.
  void resumeRuns();
  void setOpenProject(const QString &projectId);
  bool inProcess(const QString &jobId) const { return m_inProcess.contains(jobId); }
  QHash<QString, TrackedRun> &runs() { return m_runs; }
  const QHash<QString, TrackedRun> &runs() const { return m_runs; }
  quint64 nextOrder() { return ++m_order; }
  // Drops a finished run and the media of a local one.
  void forget(const QString &jobId);
  // Drops the server runs. In-process runs do not depend on the server.
  void dropServerRuns();
  // Applies a run message to its tracked run. `message` is const: a
  // QJsonObject::operator[] read would insert missing keys.
  Track track(const QJsonObject &message);
signals:
  // A message of a run, decoded as JSON. `local` is true for in-process runs.
  void runMessage(QString jobId, QJsonObject message, bool local); // json-boundary: run message from a run backend
  // A server message that belongs to no run: prediction, system_stats, resource_change.
  void serverMessage(QJsonObject message); // json-boundary: run socket message without a job
  void linkChanged();
  void retryScheduled(int attempt, int delayMs);
  void startFailed(QString jobId, QString message);
  void localReadyChanged();

private:
  void watchRunnerReady();
  void linkUpdate(nodetool::runs::LinkState state, int attempt);
  std::shared_ptr<nodetool::qt::Receiver> m_receiver;
  std::shared_ptr<gr::GraphRunner> m_runner;
  std::unique_ptr<nodetool::runs::Runs> m_local;
  std::shared_ptr<nodetool::runs::Runs> m_server;
  nodetool::Subscription m_localEvents, m_serverEvents, m_serverLink;
  nodetool::runs::ReconnectPolicy m_policy;
  // Jitter values the server backend drew, oldest first. Shared with the
  // policy's jitter function, which runs on the backend's socket thread.
  struct Jitters {
    std::mutex mutex;
    std::deque<double> values; // guarded by mutex
  };
  std::shared_ptr<Jitters> m_jitters = std::make_shared<Jitters>();
  // The queue of the host the last policy() went to, until setServer adopts it.
  std::shared_ptr<Jitters> m_nextJitters;
  nodetool::runs::LinkState m_link = nodetool::runs::LinkState::Down;
  int m_attempt = 0;
  bool m_everReady = false;
  bool m_allowAnyProject = false;
  QHash<QString, TrackedRun> m_runs;
  QSet<QString> m_inProcess;
  quint64 m_order = 0;
  // Backend operations in flight. A dropped Op or Task cancels its job.
  std::list<nodetool::Task> m_tasks;
  // Server start() operations, dropped with the backend they went to.
  std::list<nodetool::Task> m_serverTasks;
  void keep(nodetool::Task task);
};
} // namespace nodetool::node_editor
