#include "ProjectFolder.h"
#include <QDesktopServices>
#include <QFileInfo>
#include <QJsonArray>    // json-boundary: tRPC wire values
#include <QJsonDocument> // json-boundary: workspace_id extra decode
#include <QPointer>
#include <nodetool/rows/typed.h>

namespace nodetool::project_folder {
namespace {
ProjectInfo projectOf(const nodetool::rows::Project &row) {
  ProjectInfo info{QString::fromStdString(row.id), QString::fromStdString(row.name), row.folder.has_value(), {}};
  if (row.folder) {
    info.folder = {QString::fromStdString(row.folder->path.value_or(std::string{})), QString::fromStdString(row.folder->workspace_id),
                   row.folder->is_accessible};
  }
  return info;
}
ProjectInfo decodeProject(const QJsonObject &row) { // json-boundary: tRPC project response decode
  ProjectInfo info{row["id"].toString(), row["name"].toString(), row.value("folder").isObject(), {}};
  if (info.hasFolder) {
    const auto f = row.value("folder").toObject();
    info.folder = {f.value("path").toString(), f.value("workspace_id").toString(), f.value("is_accessible").toBool()};
  }
  return info;
}
DocumentFileInfo decodeFile(const QJsonObject &file) { // json-boundary: tRPC document file response decode
  return {file.value("state").toString(), file.value("path").toString(), file.value("error").toString()};
}
QString fallbackWorkspaceIdOf(const nodetool::rows::Project &row, const ProjectInfo &info) {
  if (info.hasFolder) { return {}; }
  const auto wsIt = row.extras.find("workspace_id");
  if (wsIt == row.extras.end() || wsIt->second.isNull()) { return {}; }
  const auto wrapped = QByteArrayLiteral("[") + QByteArray::fromStdString(wsIt->second.raw) + QByteArrayLiteral("]");
  const auto arr = QJsonDocument::fromJson(wrapped).array(); // json-boundary: workspace_id extra decode
  return (!arr.isEmpty() && arr.first().isString()) ? arr.first().toString() : QString{};
}
}
ProjectFolder::ProjectFolder(QObject *parent) : QObject(parent) {
  connect(&m_lock, &nodetool::account::qt::ProjectLockState::changed, this, &ProjectFolder::changed);
}
void ProjectFolder::updateLock() {
  const bool local = revealable();
  m_lock.setTarget(local ? folderPath() : QString(), local ? projectId() : QString());
}
void ProjectFolder::setLoadedProject(std::optional<ProjectInfo> project) {
  m_project = std::move(project);
  updateLock();
}
void ProjectFolder::setRows(std::shared_ptr<nodetool::rows::Rows> rows, Call call, const QString &userId) {
  if (!rows && !m_rows) { return; }
  ++m_epoch;
  m_tasks.clear();
  m_rows = std::move(rows);
  m_call = std::move(call);
  if (m_rows) { m_user = userId; }
  m_file = {};
  m_locateError.clear();
  m_restoreError.clear();
  m_busy = false;
  setLoadedProject(std::nullopt);
  emit changed();
  refresh();
}
void ProjectFolder::setProject(const QString &projectKey) {
  if (projectKey == m_key) { return; }
  m_key = projectKey;
  ++m_epoch;
  m_tasks.clear();
  m_file = {};
  m_locateError.clear();
  m_restoreError.clear();
  m_busy = false;
  setLoadedProject(std::nullopt);
  emit changed();
  refresh();
}
void ProjectFolder::setDocument(const QString &workflowId) {
  if (workflowId == m_document) { return; }
  m_document = workflowId;
  m_file = {};
  m_restoreError.clear();
  emit changed();
  loadDocuments();
}
QString ProjectFolder::folderState() const {
  if (!m_project) { return {}; }
  if (!m_project->hasFolder) { return QStringLiteral("none"); }
  return m_project->folder.accessible ? QStringLiteral("ok") : QStringLiteral("missing");
}
bool ProjectFolder::revealable() const {
  // Only a server on this machine names a folder here.
  const auto path = folderPath();
  return folderState() == QLatin1String("ok") && !path.isEmpty() && QFileInfo(path).isDir();
}
QString ProjectFolder::revealLabel() {
#if defined(Q_OS_MACOS)
  return tr("Reveal in Finder");
#elif defined(Q_OS_WIN)
  return tr("Show in File Explorer");
#else
  return tr("Show in file manager");
#endif
}
void ProjectFolder::request(const QByteArray &method, const QString &procedure, const QJsonObject &input, Done done) { // json-boundary: tRPC wire values
  if (!m_rows) { done({}, tr("Connect to a server first")); return; }
  const auto epoch = m_epoch;
  const auto deliver = [self = QPointer(this), epoch, done](QJsonValue data, QString error) { // json-boundary: tRPC wire values
    if (self && epoch == self->m_epoch) { done(std::move(data), std::move(error)); }
  };
  if (m_call) {
    std::erase_if(m_tasks, [](const nodetool::Task &task) { return !task.pending(); });
    m_tasks.push_back(m_call(method, procedure, input).then(m_receiver, [deliver](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire values. NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.
      if (!data) { deliver({}, QString::fromStdString(data.error().message)); return; }
      deliver(data.value(), {});
    }));
  } else {
    done({}, tr("Not available on this server"));
  }
}
void ProjectFolder::applyLoadedProject(const ProjectInfo &info, const QString &fallbackWorkspaceId, quint64 epoch) {
  setLoadedProject(info);
  emit changed();
  if (m_project && !m_project->hasFolder && !fallbackWorkspaceId.isEmpty() && m_call) {
    const QString projectId = m_project->id;
    request("GET", QStringLiteral("workspaces.get"), QJsonObject{{"id", fallbackWorkspaceId}},
        [self = QPointer(this), epoch, projectId, fallbackWorkspaceId](QJsonValue data, QString error) { // json-boundary: tRPC wire values
      if (!self || epoch != self->m_epoch || !error.isEmpty() || !data.isObject()) { return; }
      if (!self->m_project || self->m_project->id != projectId) { return; }
      const auto obj = data.toObject();
      const QString path = obj.value(QLatin1String("path")).toString();
      if (path.isEmpty()) { return; }
      auto updated = *self->m_project;
      updated.hasFolder = true;
      updated.folder = {path, fallbackWorkspaceId, QFileInfo(path).isDir()};
      self->setLoadedProject(std::move(updated));
      emit self->changed();
    });
  }
  loadDocuments();
}
void ProjectFolder::findProjectInPages(quint64 epoch, const QString &cursor) {
  if (!m_rows || epoch != m_epoch) { return; }
  std::erase_if(m_tasks, [](const nodetool::Task &task) { return !task.pending(); });
  nodetool::rows::ListOptions opts;
  opts.cursor = cursor.toStdString();
  m_tasks.push_back(m_rows->listPage(nodetool::rows::Kind::Project, std::move(opts)).then(m_receiver,
      [self = QPointer(this), epoch, cursor](nodetool::Result<nodetool::rows::RowPage> page) {
    if (!self || epoch != self->m_epoch || !page) { return; }
    auto decoded = nodetool::rows::decodeProjectPage(page.value());
    if (!decoded) { return; }
    // Personal is the row the server marks, as useProjectFolder reads it on the web.
    const auto personal = ("personal:" + self->m_user).toStdString();
    const auto key = self->m_key.toStdString();
    for (const auto &row : decoded.value().projects) {
      if (key.empty() ? (row.isPersonal || row.id == personal) : row.id == key) {
        const auto info = projectOf(row);
        self->applyLoadedProject(info, fallbackWorkspaceIdOf(row, info), epoch);
        return;
      }
    }
    if (decoded.value().next && !decoded.value().next->empty()) {
      const auto next = QString::fromStdString(*decoded.value().next);
      if (next != cursor) {
        self->findProjectInPages(epoch, next);
        return;
      }
    }
    self->setLoadedProject(std::nullopt);
    emit self->changed();
    self->loadDocuments();
  }));
}
void ProjectFolder::refresh() {
  if (!m_rows) { return; }
  const auto epoch = m_epoch;
  const std::string lookupId = !m_key.isEmpty()
      ? m_key.toStdString()
      : (!m_user.isEmpty() ? ("personal:" + m_user).toStdString() : std::string{});
  if (lookupId.empty()) {
    findProjectInPages(epoch, {});
    return;
  }
  std::erase_if(m_tasks, [](const nodetool::Task &task) { return !task.pending(); });
  m_tasks.push_back(m_rows->get(nodetool::rows::Kind::Project, lookupId).then(m_receiver,
      [self = QPointer(this), epoch](nodetool::Result<nodetool::Bytes> raw) {
    if (!self || epoch != self->m_epoch) { return; }
    if (!raw) {
      if (raw.error().code == nodetool::Errc::Unsupported) {
        self->findProjectInPages(epoch, {});
      }
      return;
    }
    auto decoded = nodetool::rows::decodeProject(raw.value());
    if (decoded) {
      const auto info = projectOf(decoded.value());
      self->applyLoadedProject(info, fallbackWorkspaceIdOf(decoded.value(), info), epoch);
      return;
    }
    if (decoded.error().code == nodetool::Errc::NotFound) {
      if (self->m_key.isEmpty()) {
        // A legacy personal project may use a non-canonical ID marked with isPersonal.
        self->findProjectInPages(epoch, {});
        return;
      }
      self->setLoadedProject(std::nullopt);
      emit self->changed();
      self->loadDocuments();
    }
  }));
}
void ProjectFolder::loadDocuments() {
  const auto project = projectId();
  if (!m_rows || project.isEmpty() || m_document.isEmpty()) { return; }
  const auto document = m_document;
  const auto epoch = m_epoch;
  // Only the newest request applies: after A, B, A an old reply for A is stale.
  const auto serial = ++m_documentsSerial;
  request("GET", "projects.documents", {{"id", project}}, [this, epoch, serial, document](QJsonValue data, QString error) { // json-boundary: tRPC wire values
    if (!error.isEmpty() || !data.isArray() || epoch != m_epoch || serial != m_documentsSerial || document != m_document) { return; }
    DocumentFileInfo file;
    for (const auto &value : data.toArray()) {
      const auto entry = value.toObject();
      if (entry["type"] == "workflow" && entry["ref"].toString() == document) {
        file = decodeFile(entry["file"].toObject());
        break;
      }
    }
    if (file == m_file) { return; }
    m_file = std::move(file);
    emit changed();
  });
}
void ProjectFolder::reveal() {
  if (revealable()) { QDesktopServices::openUrl(QUrl::fromLocalFile(folderPath())); }
}
void ProjectFolder::locate(const QUrl &folder) {
  const auto project = projectId();
  if (m_busy || project.isEmpty() || !folder.isLocalFile()) { return; }
  m_busy = true;
  m_locateError.clear();
  emit changed();
  request("POST", "projects.relocate", {{"project_id", project}, {"path", folder.toLocalFile()}},
          [this](QJsonValue data, QString error) { // json-boundary: tRPC wire values
    m_busy = false;
    if (!error.isEmpty() || !data.isObject()) {
      m_locateError = tr("Could not locate the folder: %1").arg(error.isEmpty() ? tr("Invalid response") : error);
    } else {
      setLoadedProject(decodeProject(data.toObject()));
      loadDocuments();
    }
    emit changed();
  });
}
void ProjectFolder::restoreFile() {
  if (m_busy || m_document.isEmpty() || fileState() != QLatin1String("missing")) { return; }
  m_busy = true;
  m_restoreError.clear();
  emit changed();
  const auto document = m_document;
  request("POST", "projects.restoreDocumentFile", {{"type", "workflow"}, {"ref", document}},
          [this, document](QJsonValue data, QString error) { // json-boundary: tRPC wire values
    m_busy = false;
    if (document == m_document) {
      if (!error.isEmpty() || !data.isObject()) {
        m_restoreError = tr("The file was not restored: %1").arg(error.isEmpty() ? tr("Invalid response") : error);
      } else {
        m_file = decodeFile(data.toObject()["file"].toObject());
      }
    }
    emit changed();
  });
}
void ProjectFolder::documentFileChanged(const QJsonObject &resource) { // json-boundary: WebSocket documentfile push payload
  if (m_document.isEmpty() || resource.value("id").toString() != m_document) { return; }
  m_restoreError.clear();
  loadDocuments();
}
}
