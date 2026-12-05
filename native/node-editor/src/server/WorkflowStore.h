#pragma once
#include <QJsonObject> // json-boundary: workflow document bodies
#include <QList>
#include <QObject>
#include <QString>
#include <QTimer>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <nodetool/qt/receiver.h>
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
  // Quiet time after the last edit before an autosave. Default 2000 ms.
  void setAutosaveDelay(int ms);
  void setMerge(Merge merge);

  void open(const QString &id);
  // A local edit: marks the document dirty and schedules an autosave.
  void edit(const QJsonObject &snapshot); // json-boundary: workflow snapshot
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
  // saved, unsaved, saving, conflict, deleted, reloaded or error.
  QString state() const { return m_state; }
  QString error() const { return m_error; }

signals:
  void opened();
  void changed();
  void saved(QString revision);
  void conflict();
  void failed(QString message);

private:
  void submit(nodetool::documents::SaveOptions options, std::function<void(bool)> done);
  void onEvent(const nodetool::documents::DocumentEvent &event);
  void compareRemote(std::optional<QList<MergeOpTouch>> ops);
  void adopt(const QJsonObject &remote); // json-boundary: workflow snapshot
  void watch();
  void setState(const QString &state);
  bool writable() const;

  std::shared_ptr<nodetool::documents::Documents> m_documents;
  Merge m_merge;
  QString m_id, m_revision, m_state = QStringLiteral("saved"), m_error;
  QJsonObject m_snapshot, m_persisted, m_remote; // json-boundary: workflow snapshots
  bool m_dirty = false, m_saving = false, m_deleted = false, m_conflict = false;
  quint64 m_edit = 0;
  quint64 m_epoch = 0;
  // The last payload sent and its mutationId. A retry of the same payload on
  // the same base reuses the id, so a lost acknowledgement replays.
  QByteArray m_sentBody;
  QString m_sentBase;
  std::string m_sentMutation;
  QTimer m_autosave;
  // Owned. Delivers Documents completions and events on this object's thread.
  std::shared_ptr<nodetool::qt::Receiver> m_receiver = nodetool::qt::Receiver::create(this);
  // Declared after m_receiver, so destroyed first.
  nodetool::Task m_load;
  nodetool::Task m_save;
  nodetool::Task m_remoteRead;
  nodetool::Subscription m_watch;
};

} // namespace nodetool::node_editor
