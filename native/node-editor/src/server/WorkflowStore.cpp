#include "WorkflowStore.h"
#include <QJsonArray>    // json-boundary: workflow graph and document ops
#include <QJsonDocument> // json-boundary: workflow document bodies
#include <QPointer>
#include <QRandomGenerator>
#include <algorithm>
#include <utility>
#include "../host/RowJson.h"

namespace nodetool::node_editor {
namespace docs = nodetool::documents;
namespace {
QJsonObject objectOf(const nodetool::Bytes &bytes) { // json-boundary: workflow document body
  const auto view = bytes.view();
  auto object = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size()))).object(); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
  // The local backend answers a workflow load as {role, workflow}.
  if (object.value("workflow").isObject()) { return object.value("workflow").toObject(); }
  return object;
}
QString revisionOf(const docs::DocumentEnvelope &envelope, const QJsonObject &body) { // json-boundary: workflow document body
  if (!envelope.revision.updatedAt.empty()) { return QString::fromStdString(envelope.revision.updatedAt); }
  const auto snake = body.value("updated_at").toString();
  return snake.isEmpty() ? body.value("updatedAt").toString() : snake;
}
QString instanceOf(std::string_view instance) { return QString::fromUtf8(instance.data(), static_cast<qsizetype>(instance.size())); }
std::string newMutationId() {
  const auto a = QRandomGenerator::system()->generate64();
  const auto b = QRandomGenerator::system()->generate64();
  return QStringLiteral("%1%2").arg(a, 16, 16, QLatin1Char('0')).arg(b, 16, 16, QLatin1Char('0')).toStdString();
}
// An autosave and a checkpoint rewrite the graph with nodes, edges and links
// only. A graph with other fields needs a manual save until the server schema
// passes them through (A3e).
bool autosaveKeepsGraph(const QJsonObject &snapshot) { // json-boundary: workflow snapshot
  if (!snapshot.value("graph").isObject()) { return false; }
  const auto graph = snapshot.value("graph").toObject();
  if (!graph.value("nodes").isArray() || !graph.value("edges").isArray()) { return false; }
  for (auto it = graph.begin(); it != graph.end(); ++it) {
    if (it.key() != "nodes" && it.key() != "edges" && it.key() != "links") { return false; }
  }
  if (graph.contains("links") && !graph.value("links").isArray()) { return false; }
  for (const auto &entry : graph.value("links").toArray()) {
    if (!entry.isObject()) { return false; }
    const auto link = entry.toObject();
    for (auto it = link.begin(); it != link.end(); ++it) {
      if (it.key() != "id" && it.key() != "source" && it.key() != "target" && it.key() != "label" && it.key() != "kind") { return false; }
    }
  }
  return true;
}
QList<MergeOpTouch> opsOf(const nodetool::Bytes &bytes) {
  const auto view = bytes.view();
  const auto ops = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size()))).array(); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
  const auto text = [](const QJsonObject &input, const char *key) { // json-boundary: document op input
    const auto value = input.value(QLatin1String(key));
    return value.isString() ? value.toString() : QString{};
  };
  QList<MergeOpTouch> touches;
  for (const auto &entry : ops) {
    const auto op = entry.toObject();
    const auto input = op.value("input").toObject();
    QString nodeId;
    for (const auto *key : {"id", "node_id", "source_node_id"}) {
      if (nodeId.isEmpty()) { nodeId = text(input, key); }
    }
    auto edgeId = text(input, "edge_id");
    if (edgeId.isEmpty()) { edgeId = text(input, "id"); }
    touches.append(MergeOpTouch{op.value("tool").toString(), nodeId, edgeId});
  }
  return touches;
}
} // namespace

WorkflowStore::WorkflowStore(QObject *parent) : QObject(parent) {
  m_autosave.setSingleShot(true);
  m_autosave.setInterval(m_autosaveDelay);
  connect(&m_autosave, &QTimer::timeout, this, [this] { submit({QStringLiteral("autosave").toStdString(), false, {}, 10}, {}); });
  m_merge = [](const QJsonObject &base, const QJsonObject &local, const QJsonObject &remote, const QList<MergeOpTouch> &ops) -> std::optional<QJsonObject> { // json-boundary: workflow snapshots
    const auto result = mergeWorkflowSnapshotsTyped(schema::WorkflowResponse::fromJson(base), schema::WorkflowResponse::fromJson(local),
                                                    schema::WorkflowResponse::fromJson(remote), ops);
    if (!result.conflicts.isEmpty()) { return std::nullopt; }
    return result.snapshot.toJson();
  };
  OptimisticWorkflowCallbacks liveCallbacks;
  liveCallbacks.onDocumentChanged = [self = QPointer(this)](std::string_view optimisticDocJson,
                                                            std::string_view deltaJson,
                                                            bool fullReplace) {
    if (!self || !self->m_liveSession || !self->m_liveSession->isOpen() || self->m_initializingLive) { return; }
    const auto parsed = QJsonDocument::fromJson(
        QByteArray(optimisticDocJson.data(), static_cast<qsizetype>(optimisticDocJson.size()))); // json-boundary: live workflow snapshot
    if (parsed.isObject()) {
      self->m_snapshot = self->stampLiveEnvelope(parsed.object());
    }
    if (!self->m_liveSession->updatedAt().empty()) {
      self->m_revision = QString::fromStdString(self->m_liveSession->updatedAt());
    }
    self->m_dirty = self->m_liveSession->isDirty();
    self->m_saving = self->m_liveSession->hasInFlight();
    if (!self->m_deleted && !self->m_conflict) {
      self->setState(self->m_liveSession->hasSyncError()
                         ? QStringLiteral("error")
                         : (self->m_saving ? QStringLiteral("saving")
                                           : (self->m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved"))));
    }
    const bool prevSyncing = self->m_syncingLive;
    self->m_syncingLive = true;
    emit self->liveDelta(self->m_snapshot,
                         QByteArray(deltaJson.data(), static_cast<qsizetype>(deltaJson.size())),
                         fullReplace);
    if (!self) { return; }
    self->m_syncingLive = prevSyncing;
    emit self->changed();
  };
  liveCallbacks.onConflict = [self = QPointer(this)](std::string_view conflictCode, std::string_view message) {
    if (!self || !self->m_liveSession || !self->m_liveSession->isOpen() || self->m_initializingLive) { return; }
    self->m_error = QString::fromUtf8(message.data(), static_cast<qsizetype>(message.size()));
    if (conflictCode == "deleted") {
      self->m_autosave.stop();
      self->m_deleted = true;
      self->m_remote = {};
      self->setState(QStringLiteral("deleted"));
      emit self->conflict();
      if (!self) { return; }
    } else if (conflictCode == "cross_user_undo_confirmation_required" || conflictCode == "undo_target_changed") {
      emit self->conflict();
      if (!self) { return; }
    } else if (conflictCode == "network_error" || conflictCode == "catch_up_failed") {
      self->setState(QStringLiteral("error"));
    }
    emit self->failed(self->m_error);
    if (!self) { return; }
    emit self->changed();
  };
  liveCallbacks.onStateChanged = [self = QPointer(this)]() {
    if (!self || !self->m_liveSession || !self->m_liveSession->isOpen() || self->m_initializingLive) { return; }
    if (!self->m_liveSession->updatedAt().empty()) {
      self->m_revision = QString::fromStdString(self->m_liveSession->updatedAt());
    }
    self->m_dirty = self->m_liveSession->isDirty();
    self->m_saving = self->m_liveSession->hasInFlight();
    if (self->m_liveSession->isDeleted()) {
      self->m_deleted = true;
      self->setState(QStringLiteral("deleted"));
    } else if (!self->m_conflict) {
      self->setState(self->m_liveSession->hasSyncError()
                         ? QStringLiteral("error")
                         : (self->m_saving ? QStringLiteral("saving")
                                           : (self->m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved"))));
    }
    emit self->changed();
  };
  m_liveSession = std::make_unique<OptimisticWorkflowSession>(m_receiver, std::move(liveCallbacks));
}
WorkflowStore::~WorkflowStore() = default;

void WorkflowStore::setAutosaveDelay(int ms) {
  m_autosaveDelay = ms;
  m_autosave.setInterval(ms);
}
void WorkflowStore::scheduleAutosave() {
  // QTimer::start(ms) keeps ms as the interval, so every start names its delay.
  const auto wait = m_busyUntil.isForever() ? 0 : m_busyUntil.remainingTime();
  m_autosave.start(static_cast<int>(std::max<qint64>(m_autosaveDelay, wait)));
}
void WorkflowStore::dropRemoteWork() {
  m_remoteRead = {};
  m_create = {};
  m_watch = {};
  m_comparing = m_compareAgain = m_flushAgain = m_pendingWithoutOps = false;
  m_pendingOps.clear();
  m_keepLocalRevision.clear();
}
void WorkflowStore::setMerge(Merge merge) { m_merge = std::move(merge); }
void WorkflowStore::setSnapshotSource(std::function<QJsonObject()> source) { m_source = std::move(source); } // json-boundary: workflow snapshot
void WorkflowStore::setAutosaveEnabled(bool enabled) {
  m_autosaveEnabled = enabled;
  if (!enabled) { m_autosave.stop(); }
  else if (m_dirty && writable() && m_documents && !m_saving) { scheduleAutosave(); }
}
void WorkflowStore::pull() {
  if (m_source) { m_snapshot = m_source(); }
}

void WorkflowStore::setDocuments(std::shared_ptr<docs::Documents> documents) {
  ++m_epoch;
  ++m_openSerial;
  m_load = {};
  m_liveLoad = {};
  const bool wasSaving = m_saving;
  const bool wasComparing = m_comparing || m_compareAgain || m_pendingWithoutOps || !m_pendingOps.isEmpty();
  auto done = std::exchange(m_saveDone, {});
  m_save = {};
  m_saving = false;
  dropRemoteWork();
  auto waiting = std::exchange(m_waitingCheckpoints, {});
  m_documents = std::move(documents);
  const bool wasLiveOpen = m_liveSession && m_liveSession->isOpen();
  if (m_liveSession && wasLiveOpen) {
    m_liveSession->setDocuments(m_documents);
    if (!m_liveOpsEnabled || !m_documents || !m_documents->supportsLiveOps()) {
      m_liveSession->detach();
    }
  } else if (m_liveSession) {
    m_liveSession->setDocuments(m_documents);
  }
  m_liveCheckpointInFlight = false;
  if (wasSaving) { setState(m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved")); }
  if (!isLiveMode()) { watch(); }
  // A save the switch dropped runs again on the new host with its mutationId.
  if (!isLiveMode() && m_documents && m_dirty && writable() && m_autosaveEnabled) { scheduleAutosave(); }
  // The switch cancelled the comparison, so the new host compares again.
  if (!isLiveMode() && wasComparing && m_documents && !m_id.isEmpty()) { compareRemote(std::nullopt); }
  emit changed();
  if (done) { done(false); }
  for (auto &callback : waiting) { callback(false); }
}

void WorkflowStore::watch() {
  if (!m_documents || m_id.isEmpty()) { return; }
  m_watch = m_documents->watch(docs::DocumentKind::Workflow, m_id.toStdString(), m_receiver, [self = QPointer(this)](const docs::DocumentEvent &event) {
    if (self) { self->onEvent(event); }
  });
}

void WorkflowStore::setState(const QString &state) { m_state = state; }
bool WorkflowStore::writable() const { return !m_conflict && !m_deleted && !m_id.isEmpty(); }

void WorkflowStore::open(const QString &id) {
  if (!m_documents) { m_error = tr("Connect to a server to open the workflow."); emit failed(m_error); return; }
  // The bound document keeps saving until the load succeeds, so a failed open leaves it as it was.
  const auto serial = ++m_openSerial;
  if (m_liveOpsEnabled && m_documents->supportsLiveOps() && m_liveSession) {
    m_liveLoad = m_documents->getSnapshot("workflow", id.toStdString()).then(
        m_receiver, [self = QPointer(this), serial](nodetool::Result<docs::LiveSnapshotResult> loaded) {
          if (!self || serial != self->m_openSerial) { return; }
          if (!loaded) {
            self->m_error = QString::fromStdString(loaded.error().message);
            emit self->failed(self->m_error);
            emit self->openFailed();
            return;
          }
          const auto &snap = loaded.value();
          const auto parsed = QJsonDocument::fromJson(
              QByteArray(snap.documentJson.data(), static_cast<qsizetype>(snap.documentJson.size()))); // json-boundary: live snapshot decode
          if (!parsed.isObject()) {
            self->m_error = tr("Invalid workflow response");
            emit self->failed(self->m_error);
            emit self->openFailed();
            return;
          }
          ++self->m_epoch;
          self->m_autosave.stop();
          auto done = std::exchange(self->m_saveDone, {});
          self->m_save = {};
          self->m_saving = false;
          self->m_liveCheckpointInFlight = false;
          self->dropRemoteWork();
          auto waiting = std::exchange(self->m_waitingCheckpoints, {});
          self->m_id = QString::fromStdString(snap.id);
          self->m_projectId = QString::fromStdString(snap.projectId);
          self->m_revision = QString::fromStdString(snap.updatedAt);
          QJsonObject body = self->stampLiveEnvelope(parsed.object());
          self->m_snapshot = self->m_persisted = body;
          self->m_remote = {};
          self->m_dirty = self->m_conflict = self->m_deleted = false;
          self->m_sentBody.clear();
          self->m_sentMutation.clear();
          self->m_error.clear();
          self->setState(QStringLiteral("saved"));
          // Suppress intermediate live callbacks until opened() lets WorkflowSession
          // reject stale opens atomically (CPP-79).
          self->m_initializingLive = true;
          self->m_liveSession->open(snap);
          self->m_initializingLive = false;
          emit self->opened();
          if (self && !self->m_id.isEmpty()) {
            emit self->changed();
          }
          if (done) { done(false); }
          for (auto &callback : waiting) { callback(false); }
        });
    return;
  }
  m_load = m_documents->load(docs::DocumentKind::Workflow, id.toStdString()).then(m_receiver, [self = QPointer(this), serial](nodetool::Result<docs::DocumentEnvelope> loaded) {
    if (!self || serial != self->m_openSerial) { return; }
    if (!loaded) { self->m_error = QString::fromStdString(loaded.error().message); emit self->failed(self->m_error); emit self->openFailed(); return; }
    auto body = objectOf(loaded.value().body);
    const auto revision = revisionOf(loaded.value(), body);
    if (!body.value("graph").isObject() || revision.isEmpty()) {
      self->m_error = tr("Invalid workflow response");
      emit self->failed(self->m_error);
      emit self->openFailed();
      return;
    }
    ++self->m_epoch;
    self->m_autosave.stop();
    auto done = std::exchange(self->m_saveDone, {});
    self->m_save = {};
    self->m_saving = false;
    self->dropRemoteWork();
    auto waiting = std::exchange(self->m_waitingCheckpoints, {});
    // The server resolves an exact 12-character id prefix to the full id.
    const auto asked = QString::fromStdString(loaded.value().id);
    const auto full = body.value("id").toString();
    self->m_id = full.size() == 32 && asked.size() == 12 && full.startsWith(asked) ? full : asked;
    self->m_revision = revision;
    body.insert("id", self->m_id);
    body.insert("updated_at", self->m_revision);
    self->m_snapshot = self->m_persisted = body;
    self->m_remote = {};
    self->m_dirty = self->m_conflict = self->m_deleted = false;
    self->m_sentBody.clear();
    self->m_error.clear();
    self->m_sentMutation.clear();
    self->setState(QStringLiteral("saved"));
    self->watch();
    emit self->opened();
    emit self->changed();
    if (done) { done(false); }
    for (auto &callback : waiting) { callback(false); }
  });
}

QJsonObject WorkflowStore::stampLiveEnvelope(QJsonObject obj) const { // json-boundary: workflow snapshot
  if (!m_id.isEmpty()) {
    obj.insert(QStringLiteral("id"), m_id);
  }
  if (!m_projectId.isEmpty()) {
    obj.insert(QStringLiteral("project_id"), m_projectId);
  }
  if (!m_revision.isEmpty()) {
    obj.insert(QStringLiteral("updated_at"), m_revision);
  }
  if (m_liveSession && m_liveSession->isOpen()) {
    obj.insert(QStringLiteral("revision"), static_cast<qint64>(m_liveSession->confirmedRevision()));
  }
  return obj;
}

void WorkflowStore::submitLiveSnapshotDiff(const QJsonObject &snapshot) { // json-boundary: workflow snapshot
  if (!m_liveSession || !m_liveSession->isOpen()) { return; }
  const auto currentDoc = QJsonDocument::fromJson(
      QByteArray::fromStdString(m_liveSession->optimisticSnapshotJson())).object(); // json-boundary: live workflow snapshot
  QJsonArray ops;
  if (snapshot.value(QStringLiteral("graph")).isObject() &&
      snapshot.value(QStringLiteral("graph")) != currentDoc.value(QStringLiteral("graph"))) {
    ops.append(QJsonObject{
        {QStringLiteral("op"), QStringLiteral("replaceGraph")},
        {QStringLiteral("graph"), snapshot.value(QStringLiteral("graph"))},
    });
  }
  QJsonObject metaPatch;
  for (const char *key : {"name", "description", "tags", "settings", "access"}) {
    const QString qk = QLatin1String(key);
    if (snapshot.contains(qk) && snapshot.value(qk) != currentDoc.value(qk)) {
      metaPatch.insert(qk, snapshot.value(qk));
    }
  }
  if (!metaPatch.isEmpty()) {
    QJsonObject metaOp{{QStringLiteral("op"), QStringLiteral("setWorkflowMeta")}};
    for (auto it = metaPatch.begin(); it != metaPatch.end(); ++it) {
      metaOp.insert(it.key(), it.value());
    }
    ops.append(metaOp);
  }
  if (ops.isEmpty()) { return; }
  const QByteArray opsBytes = QJsonDocument(ops).toJson(QJsonDocument::Compact); // json-boundary: live batch payload
  OptimisticEditResult res;
  if (ops.size() == 1) {
    const QByteArray opBytes = QJsonDocument(ops.first().toObject()).toJson(QJsonDocument::Compact); // json-boundary: live op payload
    res = m_liveSession->submitOp(std::string(opBytes.constData(), static_cast<std::size_t>(opBytes.size())));
  } else {
    res = m_liveSession->submitBatch(std::string(opsBytes.constData(), static_cast<std::size_t>(opsBytes.size())));
  }
  if (!res.ok) {
    m_dirty = true;
    m_error = QString::fromStdString(res.errorMessage.empty() ? res.errorCode : res.errorMessage);
    setState(QStringLiteral("error"));
    emit failed(m_error);
    return;
  }
  m_dirty = m_liveSession->isDirty();
}

void WorkflowStore::edit(const QJsonObject &snapshot) { // json-boundary: workflow snapshot
  if (isLiveMode()) {
    ++m_edit;
    if (m_syncingLive) {
      m_snapshot = stampLiveEnvelope(snapshot);
      emit changed();
      return;
    }
    m_snapshot = stampLiveEnvelope(snapshot);
    submitLiveSnapshotDiff(snapshot);
    emit changed();
    return;
  }
  m_snapshot = snapshot;
  ++m_edit;
  m_dirty = true;
  if (m_state != "conflict" && m_state != "deleted") { setState(QStringLiteral("unsaved")); }
  if (writable() && m_documents && m_autosaveEnabled && !m_saving) { scheduleAutosave(); }
  emit changed();
}

void WorkflowStore::markEdited() {
  if (isLiveMode()) {
    ++m_edit;
    if (!m_syncingLive && m_source) {
      const QJsonObject next = m_source();
      m_snapshot = stampLiveEnvelope(next);
      submitLiveSnapshotDiff(next);
      emit changed();
    }
    return;
  }
  ++m_edit;
  m_dirty = true;
  if (m_state != "conflict" && m_state != "deleted") { setState(QStringLiteral("unsaved")); }
  if (writable() && m_documents && m_autosaveEnabled && !m_saving) { scheduleAutosave(); }
}

void WorkflowStore::flush() {
  if (isLiveMode()) {
    if (m_liveSession && m_liveSession->hasSyncError()) {
      m_liveSession->retryNow();
    }
    return;
  }
  if (!m_autosaveEnabled || !m_dirty || !writable() || !m_documents) { return; }
  if (m_saving || m_comparing) { m_flushAgain = true; return; }
  submit({QStringLiteral("autosave").toStdString(), false, {}, 10}, {});
}

void WorkflowStore::compare() {
  if (isLiveMode()) {
    if (m_liveSession) { m_liveSession->requestResync(); }
    return;
  }
  if (m_saving || m_comparing) { m_compareAgain = true; return; }
  compareRemote(std::nullopt);
}

void WorkflowStore::detach() {
  ++m_epoch;
  ++m_openSerial;
  m_load = {};
  m_liveLoad = {};
  m_liveCheckpointInFlight = false;
  if (m_liveSession && m_liveSession->isOpen()) { m_liveSession->detach(); }
  auto done = std::exchange(m_saveDone, {});
  m_save = {};
  dropRemoteWork();
  m_autosave.stop();
  auto waiting = std::exchange(m_waitingCheckpoints, {});
  m_id.clear();
  m_projectId.clear();
  m_revision.clear();
  m_remote = {};
  m_persisted = {};
  m_saving = m_conflict = m_deleted = m_flushAgain = m_comparing = m_compareAgain = m_pendingWithoutOps = false;
  m_pendingOps.clear();
  m_keepLocalRevision.clear();
  m_sentBody.clear();
  m_sentMutation.clear();
  setState(m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved"));
  emit changed();
  if (done) { done(false); }
  for (auto &callback : waiting) { callback(false); }
}

void WorkflowStore::acknowledge(const QJsonObject &response) { // json-boundary: workflow snapshot
  const auto revision = response.value("updated_at").toString();
  if (response.value("id").toString() != m_id || revision.isEmpty()) { return; }
  m_revision = revision;
  m_persisted = response;
  m_snapshot.insert("updated_at", revision);
  m_remote = {};
  m_conflict = m_deleted = false;
  emit changed();
}

void WorkflowStore::create(const QJsonObject &snapshot) { // json-boundary: workflow snapshot
  if (!m_documents) { m_error = tr("Connect to a server to save the workflow."); emit failed(m_error); return; }
  if (m_saving) { return; }
  m_autosave.stop();
  m_watch = {};
  m_conflict = m_deleted = false;
  m_remote = {};
  auto body = snapshot;
  for (const auto *key : {"id", "updated_at", "etag", "expected_updated_at"}) { body.remove(QLatin1String(key)); }
  if (body.value("name").toString().isEmpty()) { body.insert("name", "New Workflow"); }
  if (!body.contains("access")) { body.insert("access", "private"); }
  m_snapshot = snapshot;
  const auto epoch = ++m_epoch;
  const auto edit = m_edit;
  m_saving = true;
  m_writerInstances.insert(instanceOf(m_documents->instanceId()));
  setState(QStringLiteral("saving"));
  emit changed();
  m_create = m_documents->create(docs::DocumentKind::Workflow, rowjson::bytesOf(QJsonDocument(body).toJson(QJsonDocument::Compact)))
                 .then(m_receiver, [self = QPointer(this), epoch, edit, body](nodetool::Result<docs::DocumentEnvelope> created) {
                   if (!self || epoch != self->m_epoch) { return; }
                   self->m_saving = false;
                   if (!created || created.value().id.empty() || created.value().revision.updatedAt.empty()) {
                     self->setState(QStringLiteral("error"));
                     self->m_error = created ? tr("Save response omitted revision. Reload before saving again")
                                             : QString::fromStdString(created.error().message);
                     emit self->failed(self->m_error);
                     emit self->changed();
                     return;
                   }
                   self->m_id = QString::fromStdString(created.value().id);
                   self->m_revision = QString::fromStdString(created.value().revision.updatedAt);
                   auto row = objectOf(created.value().body);
                   if (row.isEmpty()) { row = body; }
                   if (row.value("project_id").isString() && !row.value("project_id").toString().isEmpty()) {
                     self->m_projectId = row.value("project_id").toString();
                   }
                   row.insert("id", self->m_id);
                   row.insert("updated_at", self->m_revision);
                   self->m_persisted = row;
                   self->m_snapshot.insert("id", self->m_id);
                   self->m_snapshot.insert("updated_at", self->m_revision);
                   if (edit == self->m_edit) {
                     if (row.value("name").isString() && !row.value("name").toString().isEmpty()) {
                       self->m_snapshot.insert("name", row.value("name"));
                     }
                     if (row.value("project_id").isString() && !row.value("project_id").toString().isEmpty()) {
                       self->m_snapshot.insert("project_id", row.value("project_id"));
                     }
                     self->m_dirty = false;
                   }
                   // Bind the optimistic session to the newly created workflow B so
                   // subsequent edits never target the previous workflow A (CPP-73).
                   const bool bindLive = self->m_liveOpsEnabled && self->m_documents &&
                                         self->m_documents->supportsLiveOps() && self->m_liveSession;
                   if (bindLive) {
                     self->m_liveCheckpointInFlight = false;
                     docs::LiveSnapshotResult snap;
                     snap.kind = "workflow";
                     snap.id = created.value().id;
                     snap.projectId = self->m_projectId.toStdString();
                     snap.updatedAt = created.value().revision.updatedAt;
                     snap.revision = created.value().revision.rev.value_or(0);
                     const QByteArray docBytes = QJsonDocument(row).toJson(QJsonDocument::Compact); // json-boundary: live create snapshot
                     snap.documentJson.assign(docBytes.constData(), static_cast<std::size_t>(docBytes.size()));
                     self->m_initializingLive = true;
                     self->m_liveSession->open(snap);
                     self->m_initializingLive = false;
                     if (edit != self->m_edit) {
                       self->submitLiveSnapshotDiff(self->m_snapshot);
                     }
                     self->setState(self->m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved"));
                     emit self->opened();
                     if (!self) { return; }
                   } else {
                     if (self->m_liveSession && self->m_liveSession->isOpen()) {
                       self->m_liveSession->detach();
                     }
                     self->setState(self->m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved"));
                     self->watch();
                     if (self->m_dirty && self->writable() && self->m_autosaveEnabled) { self->scheduleAutosave(); }
                   }
                   emit self->saved(self->m_revision);
                   if (!self) { return; }
                   emit self->changed();
                   self->afterSave();
                 });
}

void WorkflowStore::save() {
  if (m_deleted) { m_error = tr("The workflow was deleted on the server. Local edits are preserved."); emit failed(m_error); return; }
  if (m_conflict) { m_error = tr("Compare the remote workflow, then reload or keep local before saving"); emit failed(m_error); return; }
  if (isLiveMode()) {
    // Route manual live saves through metadata diff + serialized checkpoint (CPP-78).
    if (m_source) {
      submitLiveSnapshotDiff(m_source());
    }
    checkpoint([](bool) {});
    return;
  }
  submit({}, {});
}

void WorkflowStore::drainLiveCheckpoints() {
  if (!isLiveMode() || m_liveCheckpointInFlight || m_waitingCheckpoints.isEmpty()) { return; }
  m_liveCheckpointInFlight = true;
  auto callbacks = std::exchange(m_waitingCheckpoints, {});
  const auto epoch = m_epoch;
  m_save = m_liveSession->checkpoint("Before execution", "checkpoint").then(
      m_receiver, [self = QPointer(this), epoch, callbacks = std::move(callbacks)](
                      nodetool::Result<docs::LiveCheckpointOutcome> res) mutable {
        if (!self || epoch != self->m_epoch) {
          for (auto &cb : callbacks) { if (cb) { cb(false); } }
          return;
        }
        self->m_liveCheckpointInFlight = false;
        if (res) {
          if (!res.value().updatedAt.empty()) {
            self->m_revision = QString::fromStdString(res.value().updatedAt);
          }
          emit self->saved(self->m_revision);
          if (!self) {
            for (auto &cb : callbacks) { if (cb) { cb(false); } }
            return;
          }
          emit self->changed();
        } else {
          self->m_error = QString::fromStdString(res.error().message);
          emit self->changed();
        }
        // Per WorkflowSession.h contract, nonfatal checkpoint failure on the same
        // document calls done(true) so execution is not silently cancelled (CPP-148).
        for (auto &cb : callbacks) { if (cb) { cb(true); } }
        if (self) { self->drainLiveCheckpoints(); }
      });
}

void WorkflowStore::checkpoint(std::function<void(bool)> done) {
  if (isLiveMode()) {
    m_waitingCheckpoints.append(std::move(done));
    drainLiveCheckpoints();
    return;
  }
  // The checkpoint queues behind a save or comparison in flight, so it sends the revision that work leaves.
  if ((m_saving || m_comparing) && m_documents && writable()) {
    m_waitingCheckpoints.append(std::move(done));
    return;
  }
  pull();
  // A run never waits on a document that cannot be written or has no nodes.
  if (!m_documents || !writable() || m_snapshot.value("graph").toObject().value("nodes").toArray().isEmpty() ||
      !autosaveKeepsGraph(m_snapshot)) {
    done(true);
    return;
  }
  submit({QStringLiteral("checkpoint").toStdString(), true, QStringLiteral("Before execution").toStdString(), 10}, std::move(done));
}

void WorkflowStore::submit(docs::SaveOptions options, std::function<void(bool)> done) {
  const bool automatic = !options.saveType.empty();
  const bool checkpointing = options.saveType == "checkpoint";
  m_autosave.stop();
  if ((m_saving || m_comparing) && automatic && !checkpointing) { m_flushAgain = true; return; }
  pull();
  if (!m_documents || !writable() || m_saving || m_revision.isEmpty()) {
    if (done) { done(true); }
    return;
  }
  if (automatic && !autosaveKeepsGraph(m_snapshot)) {
    setState(QStringLiteral("error"));
    m_error = tr("Autosave cannot preserve unsupported graph metadata. Local edits are preserved. Save the workflow manually.");
    emit failed(m_error);
    emit changed();
    if (done) { done(true); }
    return;
  }
  auto body = m_snapshot;
  for (const auto *key : {"id", "updated_at", "etag", "expected_updated_at"}) { body.remove(QLatin1String(key)); }
  const auto bytes = QJsonDocument(body).toJson(QJsonDocument::Compact);
  // One mutationId per payload and base: a retry after a lost acknowledgement replays.
  // A manual save writes every field and an autosave only the graph, so the mode is part of the payload.
  if (bytes != m_sentBody || m_revision != m_sentBase || options.saveType != m_sentType || m_sentMutation.empty()) {
    m_sentBody = bytes;
    m_sentBase = m_revision;
    m_sentType = options.saveType;
    m_sentMutation = newMutationId();
  }
  docs::SaveRequest request;
  request.kind = docs::DocumentKind::Workflow;
  request.id = m_id.toStdString();
  request.mutationId = m_sentMutation;
  request.base.updatedAt = m_revision.toStdString();
  request.body = rowjson::bytesOf(bytes);
  request.options = std::move(options);
  const auto epoch = m_epoch;
  const auto edit = m_edit;
  m_saving = true;
  m_saveDone = std::move(done);
  m_writerInstances.insert(instanceOf(m_documents->instanceId()));
  setState(QStringLiteral("saving"));
  emit changed();
  m_save = m_documents->save(std::move(request)).then(m_receiver, [self = QPointer(this), epoch, edit, sent = m_snapshot, automatic, checkpointing](nodetool::Result<docs::SaveResult> result) {
    if (!self || epoch != self->m_epoch) { return; }
    self->m_saving = false;
    const auto done = std::exchange(self->m_saveDone, {});
    if (!result) {
      const auto &error = result.error();
      if (error.code == Errc::Busy && error.retryAfterMs > 0) {
        // The rate limit acknowledged nothing. The same payload goes again after the window.
        self->setState(QStringLiteral("unsaved"));
        self->m_busyUntil.setRemainingTime(static_cast<qint64>(error.retryAfterMs));
        if (!checkpointing && self->m_autosaveEnabled) { self->scheduleAutosave(); }
      } else if (error.code == Errc::Conflict && !self->m_pendingOps.isEmpty() && !self->m_pendingWithoutOps) {
        // An event with ops already explains the stale revision: merge, as the web does.
        self->setState(QStringLiteral("unsaved"));
      } else if (error.code == Errc::Conflict) {
        self->m_conflict = true;
        self->setState(QStringLiteral("conflict"));
        emit self->conflict();
        self->compareRemote(std::nullopt);
      } else if (error.code == Errc::NotFound) {
        self->m_deleted = true;
        self->m_remote = {};
        self->setState(QStringLiteral("deleted"));
        emit self->conflict();
      } else {
        // A lost acknowledgement keeps the payload's mutationId for the retry.
        self->setState(checkpointing ? (self->m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved")) : QStringLiteral("error"));
        self->m_error = QString::fromStdString(error.message);
        if (!checkpointing) { emit self->failed(self->m_error); }
        if (!checkpointing && error.retryable && self->m_autosaveEnabled) { self->scheduleAutosave(); }
      }
      // A deletion event during the save keeps its state over the save's failure.
      if (self->m_deleted) { self->m_autosave.stop(); self->setState(QStringLiteral("deleted")); }
      emit self->changed();
      if (done) { done(true); }
      self->afterSave();
      return;
    }
    self->m_revision = QString::fromStdString(result.value().revision.updatedAt);
    self->m_snapshot.insert("updated_at", self->m_revision);
    // An autosave writes the graph only. Other edited fields still need a manual save.
    const auto rest = [](QJsonObject value) { // json-boundary: workflow snapshot fields an autosave leaves
      for (const auto *key : {"graph", "id", "updated_at", "etag"}) { value.remove(QLatin1String(key)); }
      return value;
    };
    const bool whole = !automatic || rest(sent) == rest(self->m_persisted);
    if (automatic) { self->m_persisted.insert("graph", sent.value("graph")); }
    else { self->m_persisted = sent; }
    self->m_persisted.insert("id", self->m_id);
    self->m_persisted.insert("updated_at", self->m_revision);
    self->m_sentMutation.clear();
    if (edit == self->m_edit && whole) { self->m_dirty = false; }
    self->setState(self->m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved"));
    if (self->m_dirty && edit != self->m_edit && self->m_autosaveEnabled && !self->m_flushAgain) { self->scheduleAutosave(); }
    if (self->m_deleted) { self->m_autosave.stop(); self->setState(QStringLiteral("deleted")); }
    emit self->saved(self->m_revision);
    emit self->changed();
    if (done) { done(true); }
    self->afterSave();
  });
}

void WorkflowStore::afterSave() {
  for (auto &waiting : std::exchange(m_waitingCheckpoints, {})) { checkpoint(std::move(waiting)); }
  if (!m_keepLocalRevision.isEmpty() && !m_comparing) {
    const auto revision = std::exchange(m_keepLocalRevision, QString{});
    // The user chose the compared server copy. A newer one needs a new decision.
    if (m_conflict && m_remote.value("updated_at").toString() == revision) { keepLocal(); return; }
  }
  if (m_saving || m_comparing) { return; }
  if (std::exchange(m_compareAgain, false) || !m_pendingOps.isEmpty() || m_pendingWithoutOps) {
    const auto ops = std::exchange(m_pendingOps, {});
    const bool withoutOps = std::exchange(m_pendingWithoutOps, false);
    compareRemote(withoutOps || ops.isEmpty() ? std::nullopt : std::optional(ops));
    return;
  }
  if (std::exchange(m_flushAgain, false)) { flush(); }
}

void WorkflowStore::holdConflict() {
  m_autosave.stop();
  m_remote = m_persisted;
  m_conflict = true;
  setState(QStringLiteral("conflict"));
  emit conflict();
  emit changed();
}

void WorkflowStore::onEvent(const docs::DocumentEvent &event) {
  if (!m_documents || m_id.isEmpty()) { return; }
  // Our own write comes back as an echo.
  if (!event.writerInstance.empty() && m_writerInstances.contains(instanceOf(event.writerInstance))) { return; }
  if (!event.id.empty() && QString::fromStdString(event.id) != m_id) { return; }
  switch (event.event) {
  case docs::ChangeEvent::Deleted:
    m_autosave.stop();
    m_deleted = true;
    m_remote = {};
    setState(QStringLiteral("deleted"));
    emit conflict();
    emit changed();
    return;
  case docs::ChangeEvent::Resync:
    if (m_saving || m_comparing) { m_compareAgain = true; return; }
    compareRemote(std::nullopt);
    return;
  case docs::ChangeEvent::Created:
  case docs::ChangeEvent::Updated:
    if (QString::fromStdString(event.revision.updatedAt) == m_revision) { return; }
    if (m_saving || m_comparing) {
      // The comparison runs once the save or comparison in flight ends.
      if (event.ops.empty()) { m_pendingWithoutOps = true; }
      else { m_pendingOps.append(opsOf(event.ops)); }
      return;
    }
    compareRemote(event.ops.empty() ? std::nullopt : std::optional(opsOf(event.ops)));
    return;
  }
}

void WorkflowStore::compareRemote(std::optional<QList<MergeOpTouch>> ops) {
  if (!m_documents || m_id.isEmpty()) { return; }
  m_autosave.stop();
  pull();
  const auto epoch = m_epoch;
  m_comparing = true;
  emit changed();
  m_remoteRead = m_documents->load(docs::DocumentKind::Workflow, m_id.toStdString()).then(m_receiver, [self = QPointer(this), epoch, ops = std::move(ops)](nodetool::Result<docs::DocumentEnvelope> loaded) {
    if (!self || epoch != self->m_epoch) { return; }
    self->m_comparing = false;
    self->compared(std::move(loaded), ops);
    self->afterSave();
  });
}

void WorkflowStore::compared(nodetool::Result<docs::DocumentEnvelope> loaded, const std::optional<QList<MergeOpTouch>> &ops) {
  if (!loaded) {
    if (loaded.error().code == Errc::NotFound) {
      m_deleted = true;
    m_remote = {};
      setState(QStringLiteral("deleted"));
      emit conflict();
    } else {
      // The comparison stopped the debounce, so a failed read rearms it.
      m_error = QString::fromStdString(loaded.error().message);
      if (m_dirty && writable() && m_autosaveEnabled && !m_flushAgain) { scheduleAutosave(); }
    }
    emit changed();
    return;
  }
  auto remote = objectOf(loaded.value().body);
  const auto revision = revisionOf(loaded.value(), remote);
  remote.insert("id", m_id);
  remote.insert("updated_at", revision);
  if (revision == m_revision) {
    if (m_dirty && writable() && m_autosaveEnabled && !m_flushAgain) { scheduleAutosave(); }
    emit changed();
    return;
  }
  if (!m_dirty && !m_conflict) {
    adopt(remote);
    return;
  }
  if (ops && !m_conflict && m_merge) {
    pull();
    if (auto result = m_merge(m_persisted, m_snapshot, remote, *ops)) {
      result->insert("id", m_id);
      result->insert("updated_at", revision);
      m_snapshot = *result;
      m_persisted = remote;
      m_revision = revision;
      ++m_edit;
      setState(QStringLiteral("unsaved"));
      emit merged(*result);
      if (m_autosaveEnabled && writable() && !m_flushAgain) { scheduleAutosave(); }
      emit changed();
      return;
    }
  }
  const bool fresh = !m_conflict;
  m_remote = remote;
  m_conflict = true;
  setState(QStringLiteral("conflict"));
  if (fresh) { emit conflict(); }
  emit changed();
}

void WorkflowStore::adopt(const QJsonObject &remote) { // json-boundary: workflow snapshot
  m_snapshot = m_persisted = remote;
  m_revision = remote.value("updated_at").toString();
  m_remote = {};
  m_dirty = m_conflict = false;
  ++m_edit;
  setState(QStringLiteral("reloaded"));
  emit opened();
  emit changed();
}

void WorkflowStore::reloadRemote() {
  if (m_remote.isEmpty() || m_saving) { return; }
  adopt(m_remote);
}

void WorkflowStore::keepLocal() {
  if (!m_conflict || m_remote.isEmpty()) { return; }
  // A click during a save or comparison runs when that work ends.
  if (m_saving || m_comparing) { m_keepLocalRevision = m_remote.value("updated_at").toString(); return; }
  // Explicit consent advances CAS to the compared remote revision. A newer write still conflicts.
  m_revision = m_remote.value("updated_at").toString();
  m_persisted = m_remote;
  m_remote = {};
  m_conflict = false;
  m_dirty = true;
  save();
}

} // namespace nodetool::node_editor
