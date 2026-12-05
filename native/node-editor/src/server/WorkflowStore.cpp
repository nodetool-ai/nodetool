#include "WorkflowStore.h"
#include <QJsonArray>    // json-boundary: workflow graph and document ops
#include <QJsonDocument> // json-boundary: workflow document bodies
#include <QPointer>
#include <QRandomGenerator>
#include <utility>
#include "../host/RowJson.h"

namespace nodetool::node_editor {
namespace docs = nodetool::documents;
namespace {
QJsonObject objectOf(const nodetool::Bytes &bytes) { // json-boundary: workflow document body
  const auto view = bytes.view();
  return QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size()))).object(); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}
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
  m_autosave.setInterval(2000);
  connect(&m_autosave, &QTimer::timeout, this, [this] { submit({QStringLiteral("autosave").toStdString(), false, {}, 10}, {}); });
  m_merge = [](const QJsonObject &base, const QJsonObject &local, const QJsonObject &remote, const QList<MergeOpTouch> &ops) -> std::optional<QJsonObject> { // json-boundary: workflow snapshots
    const auto result = mergeWorkflowSnapshotsTyped(schema::WorkflowResponse::fromJson(base), schema::WorkflowResponse::fromJson(local),
                                                    schema::WorkflowResponse::fromJson(remote), ops);
    if (!result.conflicts.isEmpty()) { return std::nullopt; }
    return result.snapshot.toJson();
  };
}
WorkflowStore::~WorkflowStore() = default;

void WorkflowStore::setAutosaveDelay(int ms) { m_autosave.setInterval(ms); }
void WorkflowStore::setMerge(Merge merge) { m_merge = std::move(merge); }

void WorkflowStore::setDocuments(std::shared_ptr<docs::Documents> documents) {
  ++m_epoch;
  m_load = {};
  m_save = {};
  m_remoteRead = {};
  m_watch = {};
  const bool wasSaving = std::exchange(m_saving, false);
  m_documents = std::move(documents);
  if (wasSaving) { setState(m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved")); }
  watch();
  // A save the switch dropped runs again on the new host with its mutationId.
  if (m_documents && m_dirty && writable()) { m_autosave.start(); }
  emit changed();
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
  const auto epoch = ++m_epoch;
  m_save = {};
  m_saving = false;
  m_autosave.stop();
  m_load = m_documents->load(docs::DocumentKind::Workflow, id.toStdString()).then(m_receiver, [self = QPointer(this), epoch](nodetool::Result<docs::DocumentEnvelope> loaded) {
    if (!self || epoch != self->m_epoch) { return; }
    if (!loaded) { self->m_error = QString::fromStdString(loaded.error().message); emit self->failed(self->m_error); return; }
    auto body = objectOf(loaded.value().body);
    if (!body.value("graph").isObject() || loaded.value().revision.updatedAt.empty()) {
      self->m_error = tr("Invalid workflow response");
      emit self->failed(self->m_error);
      return;
    }
    self->m_id = QString::fromStdString(loaded.value().id);
    self->m_revision = QString::fromStdString(loaded.value().revision.updatedAt);
    body.insert("id", self->m_id);
    body.insert("updated_at", self->m_revision);
    self->m_snapshot = self->m_persisted = body;
    self->m_remote = {};
    self->m_dirty = self->m_conflict = self->m_deleted = false;
    self->m_sentBody.clear();
    self->m_error.clear();
    self->setState(QStringLiteral("saved"));
    self->watch();
    emit self->opened();
    emit self->changed();
  });
}

void WorkflowStore::edit(const QJsonObject &snapshot) { // json-boundary: workflow snapshot
  m_snapshot = snapshot;
  ++m_edit;
  m_dirty = true;
  if (m_state != "conflict" && m_state != "deleted") { setState(QStringLiteral("unsaved")); }
  if (writable() && m_documents) { m_autosave.start(); }
  emit changed();
}

void WorkflowStore::save() {
  if (m_deleted) { m_error = tr("The workflow was deleted on the server. Local edits are preserved."); emit failed(m_error); return; }
  if (m_conflict) { m_error = tr("Compare the remote workflow, then reload or keep local before saving"); emit failed(m_error); return; }
  submit({}, {});
}

void WorkflowStore::checkpoint(std::function<void(bool)> done) {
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
  if (bytes != m_sentBody || m_revision != m_sentBase || m_sentMutation.empty()) {
    m_sentBody = bytes;
    m_sentBase = m_revision;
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
  setState(QStringLiteral("saving"));
  emit changed();
  m_save = m_documents->save(std::move(request)).then(m_receiver, [self = QPointer(this), epoch, edit, sent = m_snapshot, checkpointing, done](nodetool::Result<docs::SaveResult> result) {
    if (!self || epoch != self->m_epoch) { if (done) { done(false); } return; }
    self->m_saving = false;
    if (!result) {
      const auto &error = result.error();
      if (error.code == Errc::Busy && error.retryAfterMs > 0) {
        // The rate limit acknowledged nothing. The same payload goes again after the window.
        self->setState(QStringLiteral("unsaved"));
        if (!checkpointing) { self->m_autosave.start(static_cast<int>(error.retryAfterMs)); }
      } else if (error.code == Errc::Conflict) {
        self->m_conflict = true;
        self->setState(QStringLiteral("conflict"));
        emit self->conflict();
        self->compareRemote(std::nullopt);
      } else if (error.code == Errc::NotFound) {
        self->m_deleted = true;
        self->setState(QStringLiteral("deleted"));
        emit self->conflict();
      } else {
        // A lost acknowledgement keeps the payload's mutationId for the retry.
        self->setState(checkpointing ? (self->m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved")) : QStringLiteral("error"));
        self->m_error = QString::fromStdString(error.message);
        if (!checkpointing) { emit self->failed(self->m_error); }
        if (!checkpointing && error.retryable) { self->m_autosave.start(); }
      }
      emit self->changed();
      if (done) { done(true); }
      return;
    }
    self->m_revision = QString::fromStdString(result.value().revision.updatedAt);
    self->m_snapshot.insert("updated_at", self->m_revision);
    self->m_persisted = sent;
    self->m_persisted.insert("updated_at", self->m_revision);
    self->m_sentMutation.clear();
    if (edit == self->m_edit) { self->m_dirty = false; }
    self->setState(self->m_dirty ? QStringLiteral("unsaved") : QStringLiteral("saved"));
    if (self->m_dirty) { self->m_autosave.start(); }
    emit self->saved(self->m_revision);
    emit self->changed();
    if (done) { done(true); }
  });
}

void WorkflowStore::onEvent(const docs::DocumentEvent &event) {
  if (!m_documents || m_id.isEmpty()) { return; }
  // Our own write comes back as an echo.
  if (!event.writerInstance.empty() && event.writerInstance == m_documents->instanceId()) { return; }
  if (!event.id.empty() && QString::fromStdString(event.id) != m_id) { return; }
  switch (event.event) {
  case docs::ChangeEvent::Deleted:
    m_autosave.stop();
    m_deleted = true;
    setState(QStringLiteral("deleted"));
    emit conflict();
    emit changed();
    return;
  case docs::ChangeEvent::Resync:
    compareRemote(std::nullopt);
    return;
  case docs::ChangeEvent::Created:
  case docs::ChangeEvent::Updated:
    if (QString::fromStdString(event.revision.updatedAt) == m_revision) { return; }
    compareRemote(event.ops.empty() ? std::nullopt : std::optional(opsOf(event.ops)));
    return;
  }
}

void WorkflowStore::compareRemote(std::optional<QList<MergeOpTouch>> ops) {
  if (!m_documents || m_id.isEmpty()) { return; }
  m_autosave.stop();
  const auto epoch = m_epoch;
  m_remoteRead = m_documents->load(docs::DocumentKind::Workflow, m_id.toStdString()).then(m_receiver, [self = QPointer(this), epoch, ops = std::move(ops)](nodetool::Result<docs::DocumentEnvelope> loaded) {
    if (!self || epoch != self->m_epoch) { return; }
    if (!loaded) {
      if (loaded.error().code == Errc::NotFound) {
        self->m_deleted = true;
        self->setState(QStringLiteral("deleted"));
        emit self->conflict();
      }
      emit self->changed();
      return;
    }
    auto remote = objectOf(loaded.value().body);
    const auto revision = QString::fromStdString(loaded.value().revision.updatedAt);
    remote.insert("id", self->m_id);
    remote.insert("updated_at", revision);
    if (revision == self->m_revision) {
      if (self->m_dirty && self->writable()) { self->m_autosave.start(); }
      return;
    }
    if (!self->m_dirty && !self->m_conflict) {
      self->adopt(remote);
      return;
    }
    if (ops && !self->m_conflict && self->m_merge) {
      if (auto merged = self->m_merge(self->m_persisted, self->m_snapshot, remote, *ops)) {
        merged->insert("id", self->m_id);
        merged->insert("updated_at", revision);
        self->m_snapshot = *merged;
        self->m_persisted = remote;
        self->m_revision = revision;
        ++self->m_edit;
        self->setState(QStringLiteral("unsaved"));
        self->m_autosave.start();
        emit self->changed();
        return;
      }
    }
    const bool fresh = !self->m_conflict;
    self->m_remote = remote;
    self->m_conflict = true;
    self->setState(QStringLiteral("conflict"));
    if (fresh) { emit self->conflict(); }
    emit self->changed();
  });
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
  if (!m_conflict || m_remote.isEmpty() || m_saving) { return; }
  // Explicit consent advances CAS to the compared remote revision. A newer write still conflicts.
  m_revision = m_remote.value("updated_at").toString();
  m_persisted = m_remote;
  m_remote = {};
  m_conflict = false;
  m_dirty = true;
  save();
}

} // namespace nodetool::node_editor
