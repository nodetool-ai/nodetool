#pragma once
#include "../document/WorkflowMerge.h"
#include "../run/PartialRunPlanner.h"
#include "WorkflowStore.h"
#include "AccountJobs.h"
#include "../run/RunController.h"
#include "../run/GenerationHistory.h"
#include "ActivityReads.h"
#include "CatalogSource.h"
#include <nodetool/core/result.h>
#include <QJsonObject> // json-boundary: REST/tRPC/MsgPack/Q_PROPERTY wire types
#include <QJsonArray> // json-boundary: legacy JSON overloads and tRPC wire types
#include <QStringList>
#include <QObject>
#include <QTimer>
#include <QVariant>
#include <QVector>
#include <QSet>
#include <chrono>
#include <cstddef>
#include <functional>
#include <memory>
namespace nodetool::qt { class Receiver; }
namespace nodetool::node_editor { class EditorHost; }
namespace nodetool::node_editor {
using ReconnectPolicy = nodetool::runs::ReconnectPolicy;
// Host supplies credentials in memory. Snapshots use the persisted workflow
// format.
class WorkflowSession final : public QObject {
  Q_OBJECT
  Q_PROPERTY(QJsonObject workflow READ workflow NOTIFY workflowChanged) // json-boundary: QML workflow snapshot property
  Q_PROPERTY(QJsonObject catalog READ catalog NOTIFY catalogChanged) // json-boundary: QML catalog payload property
  Q_PROPERTY(bool dirty READ dirty NOTIFY stateChanged)
  Q_PROPERTY(bool saving READ saving NOTIFY stateChanged)
  Q_PROPERTY(bool remoteLoading READ remoteLoading NOTIFY stateChanged)
  Q_PROPERTY(bool autosaveEnabled READ autosaveEnabled WRITE setAutosaveEnabled NOTIFY stateChanged)
  Q_PROPERTY(QString autosaveState READ autosaveState NOTIFY stateChanged)
  Q_PROPERTY(bool conflictPending READ conflictPending NOTIFY stateChanged)
  Q_PROPERTY(QJsonObject conflictWorkflow READ conflictWorkflow NOTIFY stateChanged) // json-boundary: QML remote conflict workflow property
  Q_PROPERTY(QVariantList mergeConflicts READ mergeConflicts NOTIFY stateChanged)
  Q_PROPERTY(bool serverBound READ serverBound NOTIFY stateChanged)
  Q_PROPERTY(bool connected READ connected NOTIFY stateChanged)
public:
  Q_PROPERTY(QVariantList queue READ queue NOTIFY stateChanged)
  QVariantList queue() const;
  // Why the account's jobs list last failed to load, or empty.
  QString jobsError() const;
  // The server's latest `system_stats` sample: cpu_percent, memory_percent and memory_used_gb.
  QVariantMap systemStats() const { return m_systemStats; }
  explicit WorkflowSession(QObject *parent = nullptr);
  ~WorkflowSession() override;
  // Guest bundle for in-process runs, from --guest-bundle. Set it before the
  // first session is created. NODETOOL_GUEST_BUNDLE and a guest.bin or
  // guest.js next to the executable are the fallbacks. NODETOOL_LOCAL_RUNNER=0
  // turns in-process runs off.
  static void setGuestBundlePath(const QString &path);
  static void setDataDir(const QString &path);
  // Gives native host jobs of local runs until `deadline` to finish. They run
  // on the graph runner's process lanes, which outlive every runner. Call it
  // once every session, and with the last one the in-process runner, is
  // gone. Returns how many lane threads were still running a job at the
  // deadline. While any is, the caller must not run static destructors and
  // should end the process with std::quick_exit. Later local runs in this
  // process cannot start host jobs.
  static size_t finishLocalRunJobs(std::chrono::steady_clock::time_point deadline);
  // Supported graphs run in this process, with or without a server.
  bool localRunnerReady() const;
  // This tab's configured GraphRunner (with daemon asset/workspace hooks when local).
  std::shared_ptr<gr::GraphRunner> localGraphRunner() const;
  // Project/workspace admission check for local live sessions (in-memory only).
  bool allowsProjectLocally(const schema::WorkflowResponse &snapshot, QString *reason = nullptr) const;
  bool allowsAnyProjectLocally() const { return m_runs.allowsAnyProjectLocally(); }
  // Full local live-session admission check (runner readiness, project, and local assets).
  bool admitsLiveLocally(const schema::WorkflowResponse &snapshot, QString *reason = nullptr) const;
  // Whether the in-process runner supports this node's type and the open
  // workflow may run in process. The runner writes into Personal's folder, so
  // a workflow of another project runs on the server. It reads assets only
  // from the local store, so a node that names an asset missing there runs on
  // the server, where an account on a remote server keeps its assets.
  bool runsLocallyTyped(const schema::GraphNode &node) const;
  bool runsLocally(const QJsonObject &node) const; // json-boundary: legacy JSON overload
  // The tab's project: empty for Personal. Every socket open sends it as
  // set_open_project, and a change sends it again while the socket is open, so
  // the server watches that project's folder for this connection.
  void setOpenProject(const QString &projectKey);
  QString openProject() const { return m_openProject; }
  // The project a run of `snapshot` belongs to: its project_id, otherwise the
  // tab's project. Empty, "default" and "personal:<user>" name Personal.
  QString runProjectTyped(const schema::WorkflowResponse &snapshot) const;
  QString runProject(const QJsonObject &snapshot) const; // json-boundary: legacy JSON overload
  static bool isPersonalProject(const QString &projectId) { return RunController::isPersonalProject(projectId); }
  bool runsInProcess(const QString &jobId) const { return m_runs.inProcess(jobId); }
  QJsonObject workflow() const; // json-boundary: persisted workflow wire snapshot
  // The host invalidates synchronously. Only a snapshot reader serializes.
  void setSnapshotProvider(std::function<QJsonObject()> provider); // json-boundary: persisted workflow wire snapshot
  void documentChanged();
  // Emits a pending documentChanged() notification now instead of in its queued turn.
  void flushDocumentNotification();
  QJsonObject catalog() const; // json-boundary: legacy REST catalog wire facade
  const QVector<schema::NodeMetadata> &typedCatalog() const { return m_typedCatalog; }
  bool hasCatalog() const { return !m_typedCatalog.isEmpty() || !m_runMetadata.isEmpty(); }
  bool dirty() const { return m_dirty; }
  bool saving() const { return m_saving || m_restoreBusy; }
  bool remoteLoading() const { return m_store.comparing(); }
  bool autosaveEnabled() const { return m_store.autosaveEnabled(); }
  void setAutosaveEnabled(bool enabled);
  void setAutosaveDelay(int milliseconds) { m_store.setAutosaveDelay(qBound(1, milliseconds, 3600000)); }
  QString autosaveState() const { return m_autosaveState; }
  bool conflictPending() const { return m_conflictPending; }
  QJsonObject conflictWorkflow() const { return m_remoteWorkflow; } // json-boundary: REST remote workflow wire payload
  // Units the local draft kept after an operation-level merge: kind, id, label,
  // reason and remoteDeleted.
  QVariantList mergeConflicts() const { return m_mergeConflicts; }
  // Applies a merged graph to the host document as one undoable edit. Returns
  // false when the document refuses it. Without an applier the session
  // replaces its own snapshot.
  void setGraphApplier(std::function<bool(const QJsonObject &)> applier) { m_graphApplier = std::move(applier); } // json-boundary: document replaceGraph command boundary
  bool serverBound() const { return !m_id.isEmpty() && !m_revision.isEmpty(); }
  void setVersionRestoreBusy(bool busy) { m_restoreBusy = busy; emit stateChanged(); if (!busy) { refreshRemoteWorkflow(); } }
  void acknowledgeRestoredVersion(const QJsonObject &response); // json-boundary: tRPC restore wire response
  Q_INVOKABLE void flushAutosave();
  // Saves a "Before execution" checkpoint version, then calls done(true). Calls done(false) when
  // the document changed meanwhile, so the caller must not run it. Runs that need no checkpoint
  // (no server binding, no nodes, a conflict, a failed request) call done(true) at once or after the reply.
  void checkpointBeforeRun(std::function<void(bool)> done);
  Q_INVOKABLE void detachServerWorkflow();
  Q_INVOKABLE void refreshRemoteWorkflow();
  Q_INVOKABLE void reloadRemoteWorkflow();
  Q_INVOKABLE void keepLocalWorkflow();
  bool connected() const { return m_runs.serverReady(); }
  QUrl serverUrl() const { return m_base; }
  QString token() const { return m_token; }
  QString userId() const { return m_userId; }
  Q_INVOKABLE void connectToServer(const QUrl &base, const QString &token,
                                   const QString &userId = "1");
  Q_INVOKABLE void disconnectFromServer();
  // The services of the connected server and account, or null before the
  // host opens, after a disconnect and when the open failed (D8).
  std::shared_ptr<EditorHost> host() const { return m_host; }
  // True from openHost/openLocal until the host opens or fails.
  bool hostOpening() const { return m_hostOpen.pending() || m_localPending; }
  // Local mode (A7): binds the local host for workflow open and save, with no
  // hostChanged. Activity reads stay offline and the catalog comes from the
  // guest snapshot. A read-only host (writer lock held elsewhere) loads
  // through Rows::loadDocument and refuses saves.
  void setLocalHost(std::shared_ptr<EditorHost> host);
  // The local host is opening. An open or save asked for until setLocalHost
  // or failLocalHost waits for it.
  void expectLocalHost();
  // The local host did not open. A waiting open fails with `message`.
  void failLocalHost(const QString &message);
  Q_INVOKABLE void loadCatalog();
  Q_INVOKABLE void openWorkflow(const QString &id);
  Q_INVOKABLE void setSnapshot(const QJsonObject &snapshot); // json-boundary: persisted workflow wire snapshot
  Q_INVOKABLE void save();
  // Creates a new workflow on the daemon/server under `name` and binds this tab to it.
  Q_INVOKABLE void saveAs(const QString &name);
  // Returns the client-generated job ID. Never automatically resubmits a run.
  QString runTyped(const schema::WorkflowResponse &snapshot,
                   const QJsonObject &params = {}); // json-boundary: dynamic run params map
  Q_INVOKABLE QString run(const QJsonObject &snapshot, // json-boundary: legacy JSON overload
                          const QJsonObject &params = {}); // json-boundary: dynamic run params map
  // Fires one trigger node in `snapshot` with a trigger_event payload so its
  // emitTriggerEvent() path runs and streams outputs onto the canvas.
  Q_INVOKABLE QString fireTriggerNode(const QJsonObject &snapshot, const QString &nodeId,
                                      const QJsonObject &payload = {}); // json-boundary: trigger event payload
  // Plans targets through the web-compatible generation resolver.
  QString runSelectedTyped(const schema::WorkflowResponse &snapshot, const QStringList &nodeIds,
                           const QHash<QString, schema::NodeMetadata> &metadata,
                           const QJsonObject &params = {}); // json-boundary: dynamic run params map
  QString runSelected(const QJsonObject &snapshot, const QStringList &nodeIds, // json-boundary: legacy JSON overload
                      const QJsonArray &metadata, const QJsonObject &params = {}); // json-boundary: legacy JSON overload
  // Plans an edit preview: computed upstream nodes outside nodeIds reuse their
  // current generation (PartialRunPlanner::setPreview). A localOnly preview
  // runs only in process and fails without an error message, as the web's
  // browser preview does.
  QString runPreviewTyped(const schema::WorkflowResponse &snapshot, const QStringList &nodeIds,
                          const QHash<QString, schema::NodeMetadata> &metadata, bool localOnly = false);
  QString runPreview(const QJsonObject &snapshot, const QStringList &nodeIds, // json-boundary: legacy JSON overload
                     const QJsonArray &metadata, bool localOnly = false); // json-boundary: legacy JSON overload
  void setTypedNodeMetadata(const QVector<schema::NodeMetadata> &metadata);
  void setTypedNodeMetadata(const QHash<QString, schema::NodeMetadata> &byType) { m_runMetadata = byType; }
  void setNodeMetadata(const QJsonArray &metadata); // json-boundary: legacy JSON overload
  void clearGenerations() { m_history.setWorkflow(schema::WorkflowResponse{}); m_generations.clear(); }
  GenerationHistory *generationHistory() { return &m_history; }
  PartialRunPlan lastPartialPlan() const { return m_lastPlan; }
  Q_INVOKABLE void stop(const QString &jobId);
  // Sends a live property change of a node to a run in progress, as the
  // web's update_node_properties command does: a node that reads its
  // properties while it runs uses the values from its next block. Returns
  // false when the run is unknown or finished, or the change was not sent.
  bool updateNodeProperties(const QString &jobId, const QString &nodeId, const QJsonObject &properties); // json-boundary: dynamic node property patch
  Q_INVOKABLE void cancelJob(const QString &jobId);
  Q_INVOKABLE void reconnectRuns();
  // Retries the socket now, like the web's retryNow: a pending wait is cancelled, the attempt count
  // restarts and a session that gave up tries again. Does nothing while a socket is open or opening.
  Q_INVOKABLE void reconnectTransport();
  // How the status bar reads the socket, named as the web does: idle (no server chosen), connecting,
  // connected or offline.
  QString connectionState() const;
  // The text beside the state: "Reconnecting… (attempt N)" while retries continue, "Connection failed"
  // after the session gave up, and nothing otherwise.
  QString connectionDetail() const;
  // Consecutive attempts since the last open socket. Zero while connected.
  int reconnectAttempt() const { return m_reconnectAttempt; }
  RunController *runController() { return &m_runs; }
  bool isLiveMode() const noexcept { return m_store.isLiveMode(); }
  void setLiveOpsEnabled(bool enabled) noexcept { m_store.setLiveOpsEnabled(enabled); }
  OptimisticWorkflowSession *liveSession() noexcept { return m_store.liveSession(); }
  // True once the policy's limit or a close code that retrying cannot fix ended the retries.
  bool gaveUp() const { return m_gaveUp; }
  // The schedule of automatic reconnects. The default is the web's.
  void setReconnectPolicy(const ReconnectPolicy &policy) { m_runs.setPolicy(policy); }
  // Static preflight of the stored workflow (POST /api/sdk/v1/preflight). done gets
  // the summary's cost object, or an error. Needs a server-bound workflow.
  void preflightCost(std::function<void(QJsonObject, QString)> done); // json-boundary: REST preflight wire response
  // The account's generations.list page, newest first.
  void listGenerations(std::function<void(QJsonArray, QString)> done); // json-boundary: tRPC generations.list wire response
  // The account balance from GET /api/<provider>/credits, provider fal or kie.
  // done gets the response, or an error when the server sent none (no key, 204).
  void providerCredits(const QString &provider, std::function<void(QJsonObject, QString)> done); // json-boundary: REST provider credits wire response
  // A FAL endpoint's historical per-run cost (POST /api/fal/pricing/estimate).
  // done gets the response, or an error when the server has no estimate.
  void falPricingEstimate(const QString &endpointId, std::function<void(QJsonObject, QString)> done); // json-boundary: REST fal pricing wire response
signals:
  void workflowChanged();
  void generationsChanged();
  void workflowOpened();
  void liveDelta(QJsonObject optimisticSnapshot, QByteArray deltaJson, bool fullReplace); // json-boundary: live workflow delta
  void catalogChanged();
  void stateChanged();
  // A Connect or a disconnect changed serverUrl(), token() and userId().
  // Controllers drop work of the old account here and bind to hostChanged.
  void serverChanged();
  // The host opened for a connect, or null after a disconnect. A reconnect
  // revokes the old host without a null hostChanged.
  void hostChanged(std::shared_ptr<nodetool::node_editor::EditorHost> host);
  // The host did not open for a connect. Loads that wait for a host fail with `message`.
  void hostFailed(QString message);
  void errorOccurred(QString message);
  void saveConflict(QString workflowId);
  void saved(QString workflowId);
  void runEvent(QString jobId, QJsonObject event); // json-boundary: MsgPack/local run event wire signal
  void runSubmitted(QString jobId);
  void systemStatsChanged();
  // A `prediction` message: a provider call of any run on this socket.
  void predictionReceived(QJsonObject message); // json-boundary: MsgPack prediction wire signal
  // An automatic reconnect was queued as attempt number `attempt`, to start after `delayMs`.
  void reconnectScheduled(int attempt, int delayMs);
  // A `workspacefile` resource change: files in the workspace with this id
  // changed. The id is empty when the server named no workspace.
  void workspaceFilesChanged(QString workspaceId);
  // A `documentfile` resource change: the file of a workflow or timeline
  // became invalid, went missing or is fine again. `resource` carries id,
  // type, project_id, file_path and file_error.
  void documentFileChanged(QJsonObject resource); // json-boundary: MsgPack documentfile wire signal

private:
  QSharedPointer<nodetool::activity::AccountJobs> m_accountJobs;
  void openHost();
  // UI thread. Delivers host opens to this session; dropped once it is gone.
  std::shared_ptr<nodetool::qt::Receiver> m_hostReceiver;
  // Shared with controllers. Its deleter shuts it down off the UI thread.
  std::shared_ptr<EditorHost> m_host;
  // The pending open. Declared after the receiver, so it is destroyed first.
  nodetool::Task m_hostOpen;
  QString planAndSubmitTyped(const schema::WorkflowResponse &snapshot, const QStringList &nodeIds,
                             const QHash<QString, schema::NodeMetadata> &metadata,
                             const QJsonObject &params, bool preview, bool localOnly); // json-boundary: dynamic run params map
  QString submitRunTyped(const schema::WorkflowResponse &snapshot, const QJsonObject &params, // json-boundary: dynamic run params map
                         const schema::WorkflowResponse &fullSnapshot,
                         const QHash<QString, schema::NodeMetadata> &metadata,
                         const QStringList &executed, bool localOnly = false,
                         const QJsonObject &triggerEvent = {}); // json-boundary: optional trigger_event payload
  QString submitRunJson(const QJsonObject &snapshot, const QJsonObject &params, // json-boundary: MsgPack/GraphRunner run submission payload
                        const schema::WorkflowResponse &fullSnapshot,
                        const QHash<QString, schema::NodeMetadata> &metadata,
                        const QStringList &executed, bool localOnly = false,
                        const QJsonObject &triggerEvent = {}); // json-boundary: optional trigger_event payload
  void linkChanged();
  // Copies the store's persistence state into the facade and notifies QML.
  void syncStore();
  void storeOpened();
  void storeMerged(const QJsonObject &snapshot); // json-boundary: merged workflow snapshot
  // A run socket message that belongs to no run.
  void serverMessage(const QJsonObject &event); // json-boundary: run socket message without a job
  // Owns load, save, autosave, checkpoint and live sync over the host's Documents (A3).
  WorkflowStore m_store;
  // A workflow asked for before the host opened.
  QString m_pendingOpen;
  // True from expectLocalHost until setLocalHost or failLocalHost.
  bool m_localPending = false;
  // A load is in flight, started at edit m_openEdit.
  bool m_opening = false, m_saveWhenHost = false;
  QString m_saveAsWhenHost;
  quint64 m_openEdit = 0;
  std::function<bool(const QJsonObject &)> m_graphApplier; // json-boundary: document replaceGraph command boundary
  QVariantList m_mergeConflicts;
  // Conflicts of the merge in progress, held once the store applies it.
  QVariantList m_heldConflicts;
  QString m_autosaveState = "saved";
  QJsonObject m_remoteWorkflow; // json-boundary: remote workflow snapshot
  bool m_conflictPending = false, m_restoreBusy = false;
  ExecutionGenerationStore m_generations;
  GenerationHistory m_history;
  QHash<QString, schema::NodeMetadata> m_runMetadata;
  PartialRunPlan m_lastPlan;
  // Generations, credits, pricing and preflight over the host's EditorRpc (A6).
  ActivityReads m_activity;
  // Node metadata from the server, or from the guest snapshot without one (A6, A7d).
  CatalogSource m_catalogSource;
  QString m_openProject;
  // Run events from the server and from the in-process runner.
  void ingestRunEvent(QJsonObject event); // json-boundary: MsgPack/local run event wire decode
  void receiveLocal(const QString &jobId, QJsonObject event); // json-boundary: local run event
  // Routes and tracks runs. Declared after the host, so it is destroyed
  // first and drops its subscriptions while the host's server backend lives.
  RunController m_runs;
  QUrl m_base;
  QString m_token, m_userId, m_id, m_revision;
  std::function<QJsonObject()> m_snapshotProvider; // json-boundary: persisted workflow wire snapshot
  mutable QJsonObject m_workflow; // json-boundary: persisted workflow wire snapshot
  mutable quint64 m_snapshotEdit = 0;
  bool m_documentNotificationPending = false;
  QVector<schema::NodeMetadata> m_typedCatalog;
  QVariantMap m_systemStats;
  quint64 m_epoch = 0, m_edit = 0;
  bool m_dirty = false, m_saving = false;
  bool m_reconnecting = false;
  // Retries run only while a server is chosen and the user has not closed it.
  bool m_gaveUp = false;
  // A manual retry is opening; the next link change clears it.
  bool m_retrying = false;
  // The run socket opened once for this host. A later open refreshes the account's jobs.
  bool m_linkWasUp = false;
  // Why the EditorHost did not open for this connect, or empty.
  QString m_hostError;
  // The read-only local load in flight. Declared after m_hostReceiver.
  nodetool::Task m_readOnlyLoad;
  void openReadOnly(const QString &id);
  int m_reconnectAttempt = 0;
};
} // namespace nodetool::node_editor
