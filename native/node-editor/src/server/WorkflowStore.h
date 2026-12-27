#pragma once
#include <QJsonObject> // json-boundary: workflow document bodies
#include <QList>
#include <QDeadlineTimer>
#include <QObject>
#include <QSet>
#include <QString>
#include <QTimer>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <nodetool/qt/receiver.h>
#include "document/OptimisticWorkflowSession.h"
#include "document/WorkflowMerge.h"

namespace nodetool::node_editor {

// One open server workflow over nodetool::documents (A3 of the node editor
// migration): load, manual save, debounced autosave, checkpoint, revision
// (CAS) tracking, conflict state and live sync from Documents::watch.
//
// UI thread only. Owned by its parent. Documents completions and watch events
// arrive on the UI thread through m_receiver. The Documents is shared with the
// host. setDocuments replaces it, which ends the read or save in flight; the
// payload of a save the switch dropped keeps its mutationId, so its retry on
// the new host replays instead of conflicting.
class WorkflowStore final : public QObject {
  Q_OBJECT
public:
  // Three-way merge of the last server copy, the local edit and the remote
  // copy. Returns the merged snapshot, or nothing when the edits conflict.
  using Merge = std::function<std::optional<QJsonObject>(const QJsonObject &base, const QJsonObject &local, // json-boundary: workflow snapshots
                                                         const QJsonObject &remote, const QList<MergeOpTouch> &ops)>;

  explicit WorkflowStore(QObject *parent = nullptr);
  ~WorkflowStore() override;

  void setDocuments(std::shared_ptr<nodetool::documents::Documents> documents);
  void setLiveOpsEnabled(bool enabled) noexcept { m_liveOpsEnabled = enabled; }
  bool liveOpsEnabled() const noexcept { return m_liveOpsEnabled; }
  // Quiet time after the last edit before an autosave. Default 2000 ms.
  void setAutosaveDelay(int ms);
  void setMerge(Merge merge);
  // Reads the current local snapshot before a save or comparison. Without a
  // source the store keeps the snapshot that edit() gave it.
  void setSnapshotSource(std::function<QJsonObject()> source); // json-boundary: workflow snapshot
  void setAutosaveEnabled(bool enabled);
  bool autosaveEnabled() const { return m_autosaveEnabled; }

  void open(const QString &id);
  // A local edit: marks the document dirty and schedules an autosave.
  void edit(const QJsonObject &snapshot); // json-boundary: workflow snapshot
  // A local edit whose snapshot the snapshot source reads later.
  void markEdited();
  // Runs a pending autosave now. During a save it runs after that save.
  void flush();
  // Creates the document from an unbound snapshot (workflows.create), then binds it.
  void create(const QJsonObject &snapshot); // json-boundary: workflow snapshot
  // Refetches the server copy and compares it, as a Resync does.
  void compare();
  // Forgets the bound document. Local edits stay with the caller.
  void detach();
  // A restored version became the server copy at `revision`.
  void acknowledge(const QJsonObject &response); // json-boundary: workflow snapshot
  // A manual save (workflows.update). Refused during a conflict or after a deletion.
  void save();
  // A forced checkpoint described "Before execution". done(true) lets the run go ahead.
  void checkpoint(std::function<void(bool)> done);
  // The user keeps the local copy: CAS advances to the compared remote revision and saves.
  void keepLocal();
  // The user takes the remote copy.
  void reloadRemote();

  QString id() const { return m_id; }
  QString revision() const { return m_revision; }
  QJsonObject snapshot() const { return m_snapshot; } // json-boundary: workflow snapshot
  QJsonObject remote() const { return m_remote; } // json-boundary: workflow snapshot
  bool dirty() const { return m_dirty; }
  bool saving() const { return m_saving; }
  // A remote comparison is in flight.
  bool comparing() const { return m_comparing; }
  // Keeps the merged document but holds writes until the user picks a copy.
  void holdConflict();
  // saved, unsaved, saving, conflict, deleted, reloaded or error.
  QString state() const { return m_state; }
  QString error() const { return m_error; }
  bool isLiveMode() const noexcept { return m_liveSession && m_liveSession->isOpen(); }
  OptimisticWorkflowSession *liveSession() noexcept { return m_liveSession.get(); }
  const OptimisticWorkflowSession *liveSession() const noexcept { return m_liveSession.get(); }

signals:
  void opened();
  void changed();
  void saved(QString revision);
  void conflict();
  void failed(QString message);
  // An open() failed, after failed(). The bound document stays as it was.
  void openFailed();
  // An ops merge produced this snapshot. The caller applies its graph.
  void merged(QJsonObject snapshot); // json-boundary: workflow snapshot
  // Live-op delta emitted by OptimisticWorkflowSession for in-place patching
  // (preserves canvas viewport, selection, and in-flight drag overlays).
  void liveDelta(QJsonObject optimisticSnapshot, QByteArray deltaJson, bool fullReplace); // json-boundary: live workflow delta

private:
  void submit(nodetool::documents::SaveOptions options, std::function<void(bool)> done);
  void onEvent(const nodetool::documents::DocumentEvent &event);
  void compareRemote(std::optional<QList<MergeOpTouch>> ops);
  void compared(nodetool::Result<nodetool::documents::DocumentEnvelope> loaded, const std::optional<QList<MergeOpTouch>> &ops);
  void adopt(const QJsonObject &remote); // json-boundary: workflow snapshot
  void watch();
  void setState(const QString &state);
  bool writable() const;
  void pull();
  void afterSave();
  // Starts the autosave after the debounce, or after a rate limit window that is still open.
  void scheduleAutosave();
  // Ends the comparison, creation and sync of the bound document.
  void dropRemoteWork();
  void drainLiveCheckpoints();
  void submitLiveSnapshotDiff(const QJsonObject &snapshot); // json-boundary: workflow snapshot
  QJsonObject stampLiveEnvelope(QJsonObject obj) const; // json-boundary: workflow snapshot

  std::shared_ptr<nodetool::documents::Documents> m_documents;
  Merge m_merge;
  QString m_id, m_projectId, m_revision, m_state = QStringLiteral("saved"), m_error;
  QJsonObject m_snapshot, m_persisted, m_remote; // json-boundary: workflow snapshots
  bool m_dirty = false, m_saving = false, m_deleted = false, m_conflict = false;
  bool m_autosaveEnabled = true, m_flushAgain = false, m_comparing = false, m_compareAgain = false;
  bool m_liveOpsEnabled = true;
  bool m_initializingLive = false;
  bool m_syncingLive = false;
  bool m_liveCheckpointInFlight = false;
  // Ops from events that arrived during a save. An event without ops rules out a merge.
  QList<MergeOpTouch> m_pendingOps;
  bool m_pendingWithoutOps = false;
  // The compared remote revision a deferred Keep local applies to.
  QString m_keepLocalRevision;
  std::function<QJsonObject()> m_source; // json-boundary: workflow snapshot
  // Checkpoints that wait for the save in flight.
  QList<std::function<void(bool)>> m_waitingCheckpoints;
  quint64 m_edit = 0;
  quint64 m_epoch = 0;
  // Counts open() calls. A load answers only the latest one.
  quint64 m_openSerial = 0;
  int m_autosaveDelay = 2000;
  // The end of the server's rate limit window. Autosaves wait for it.
  QDeadlineTimer m_busyUntil;
  // The checkpoint callback of the save in flight.
  std::function<void(bool)> m_saveDone;
  // Every Documents instance this store wrote through. An event from one is our own echo,
  // also when a host switch replaced that instance during the save.
  QSet<QString> m_writerInstances;
  // The last payload sent and its mutationId. A retry of the same payload on
  // the same base reuses the id, so a lost acknowledgement replays.
  QByteArray m_sentBody;
  QString m_sentBase;
  std::string m_sentType;
  std::string m_sentMutation;
  QTimer m_autosave;
  // Owned. Delivers Documents completions and events on this object's thread.
  std::shared_ptr<nodetool::qt::Receiver> m_receiver = nodetool::qt::Receiver::create(this);
  // Declared after m_receiver, so destroyed first.
  std::unique_ptr<OptimisticWorkflowSession> m_liveSession;
  nodetool::Task m_load;
  nodetool::Task m_liveLoad;
  nodetool::Task m_save;
  nodetool::Task m_remoteRead;
  nodetool::Task m_create;
  nodetool::Subscription m_watch;
};

} // namespace nodetool::node_editor
