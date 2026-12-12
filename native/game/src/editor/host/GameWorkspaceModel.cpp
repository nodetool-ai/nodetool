#include "editor/host/GameWorkspaceModel.h"

#include "editor/host/DatabaseSnapshot.h"
#include "editor/host/GameHost.h"

#include <QDir>
#include <QDrag>
#include <QFileInfo>
#include <QJsonArray>    // json-boundary: asset search and tRPC wire values
#include <QJsonDocument> // json-boundary: tRPC/REST wire values and drag MIME JSON
#include <QJsonObject>   // json-boundary: tRPC/REST wire values
#include <QMimeData>
#include <QPointer>
#include <QTimer>
#include <algorithm>
#include <functional>
#include <nodetool/app_host/assets.h>
#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#endif
#include <nodetool/rows/typed.h>
#include <optional>
#include <stop_token>
#include <utility>

namespace nodetool::game {
namespace {

template <class T> nodetool::Op<T> failedOp(nodetool::Error error) {
  nodetool::Completion<T> completion;
  auto op = completion.operation();
  completion.complete(std::move(error));
  return op;
}

QString errorMessage(const nodetool::Error &error) { return QString::fromStdString(error.message); }

QString closedMessage() { return QStringLiteral("The server connection closed."); }

QString folderDisplayName(const QString &folderPath) {
  const QFileInfo info(folderPath);
  const QString name = info.fileName();
  return name.isEmpty() ? folderPath : name;
}

QString extraStringField(const nodetool::rows::Project &row, const char *key) {
  const auto it = row.extras.find(key);
  if (it == row.extras.end() || it->second.isNull()) {
    return {};
  }
  const auto wrapped =
      QByteArrayLiteral("[") + QByteArray::fromStdString(it->second.raw) + QByteArrayLiteral("]");
  const auto arr = QJsonDocument::fromJson(wrapped).array(); // json-boundary: project extra decode
  return (!arr.isEmpty() && arr.first().isString()) ? arr.first().toString() : QString();
}

nodetool::Result<QJsonValue> parseJsonValue(const std::string &text) {
  if (text.empty()) {
    return QJsonValue(QJsonObject{});
  }
  QJsonParseError err{};
  const auto doc = QJsonDocument::fromJson(QByteArray::fromStdString(text), &err);
  if (err.error != QJsonParseError::NoError) {
    return nodetool::Error{nodetool::Errc::Internal, err.errorString().toStdString(), {}};
  }
  if (doc.isObject()) {
    return QJsonValue(doc.object());
  }
  if (doc.isArray()) {
    return QJsonValue(doc.array());
  }
  return QJsonValue(QJsonObject{});
}

nodetool::Op<QJsonValue> wrapTrpcJson(nodetool::Op<std::string> raw) {
  nodetool::Completion<QJsonValue> completion;
  auto op = completion.operation();
  auto stopLink = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
  auto weak = std::move(raw).forward([completion, stopLink](nodetool::Result<std::string> res) mutable {
    if (!res) {
      completion.complete(res.error());
      return;
    }
    auto parsed = parseJsonValue(res.value());
    if (!parsed) {
      completion.complete(parsed.error());
      return;
    }
    completion.complete(std::move(parsed).value());
  });
  stopLink->emplace(completion.stopToken(), std::function<void()>([weak] {
    if (auto state = weak.lock()) {
      state->cancel(false);
    }
  }));
  return op;
}

nodetool::Op<QJsonValue> localAssetSearch(const std::shared_ptr<nodetool::rows::Rows> &rows,
                                          const QJsonObject &input) {
  if (!rows) {
    return failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "rows unavailable", {}});
  }
  QJsonObject listQuery{{QStringLiteral("page_size"), input.value(QLatin1String("page_size")).toInt(1000)}};
  const QString projectId = input.value(QLatin1String("project_id")).toString();
  if (!projectId.isEmpty()) {
    listQuery.insert(QStringLiteral("project_id"), projectId);
  }
  nodetool::rows::ListOptions options;
  options.rawQueryJson = QJsonDocument(listQuery).toJson(QJsonDocument::Compact).toStdString();
  nodetool::Completion<QJsonValue> completion;
  auto op = completion.operation();
  auto stopLink = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
  auto pageOp = rows->listPage(nodetool::rows::Kind::Asset, std::move(options))
                    .forward([completion, stopLink](nodetool::Result<nodetool::rows::RowPage> page) mutable {
                      if (!page) {
                        completion.complete(page.error());
                        return;
                      }
                      const auto view = page.value().body.view();
                      QJsonParseError err{};
                      const auto doc = QJsonDocument::fromJson(
                          QByteArray(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size())),
                          &err);
                      if (err.error != QJsonParseError::NoError) {
                        completion.complete(
                            nodetool::Error{nodetool::Errc::Internal, err.errorString().toStdString(), {}});
                        return;
                      }
                      QJsonArray assets;
                      if (doc.isObject()) {
                        assets = doc.object().value(QLatin1String("assets")).toArray();
                      } else if (doc.isArray()) {
                        assets = doc.array();
                      }
                      completion.complete(QJsonValue(QJsonObject{{QStringLiteral("assets"), assets}}));
                    });
  stopLink->emplace(completion.stopToken(), std::function<void()>([pageOp] {
    if (auto state = pageOp.lock()) {
      state->cancel(false);
    }
  }));
  return op;
}

} // namespace

ProjectListModel::ProjectListModel(QObject *parent) : QAbstractListModel(parent) {}

int ProjectListModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant ProjectListModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 || index.row() >= static_cast<int>(rows_.size())) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case ProjectIdRole:
    return row.id;
  case NameRole:
    return row.name;
  case WorkspaceIdRole:
    return row.workspaceId;
  case FolderPathRole:
    return row.folderPath;
  case IsPersonalRole:
    return row.isPersonal;
  case SelectedRole:
    return row.selected;
  default:
    return {};
  }
}

QHash<int, QByteArray> ProjectListModel::roleNames() const {
  return {
      {ProjectIdRole, "projectId"},
      {NameRole, "name"},
      {WorkspaceIdRole, "workspaceId"},
      {FolderPathRole, "folderPath"},
      {IsPersonalRole, "isPersonal"},
      {SelectedRole, "selected"},
  };
}

void ProjectListModel::setEntries(std::vector<ProjectEntry> entries) {
  if (rows_ == entries) {
    return;
  }
  const int previousCount = count();
  beginResetModel();
  rows_ = std::move(entries);
  endResetModel();
  if (count() != previousCount) {
    emit countChanged();
  }
}

void ProjectListModel::setSelectedId(const QString &projectId) {
  for (int i = 0; i < static_cast<int>(rows_.size()); ++i) {
    const bool want = rows_[static_cast<std::size_t>(i)].id == projectId;
    if (rows_[static_cast<std::size_t>(i)].selected != want) {
      rows_[static_cast<std::size_t>(i)].selected = want;
      const QModelIndex idx = index(i, 0);
      emit dataChanged(idx, idx, {SelectedRole});
    }
  }
}

bool ProjectListModel::updateFolder(const QString &projectId, const QString &workspaceId,
                                    const QString &folderPath, bool accessible) {
  for (int i = 0; i < static_cast<int>(rows_.size()); ++i) {
    auto &row = rows_[static_cast<std::size_t>(i)];
    if (row.id != projectId) {
      continue;
    }
    const bool changed = (row.workspaceId != workspaceId) || (row.folderPath != folderPath) ||
                         !row.hasFolder || (row.folderAccessible != accessible);
    row.workspaceId = workspaceId;
    row.folderPath = folderPath;
    row.hasFolder = !folderPath.isEmpty();
    row.folderAccessible = accessible;
    if (changed) {
      const QModelIndex idx = index(i, 0);
      emit dataChanged(idx, idx, {WorkspaceIdRole, FolderPathRole});
    }
    return changed;
  }
  return false;
}

const ProjectEntry *ProjectListModel::findById(const QString &projectId) const noexcept {
  for (const auto &entry : rows_) {
    if (entry.id == projectId) {
      return &entry;
    }
  }
  return nullptr;
}

GameWorkspaceModel::GameWorkspaceModel(QObject *parent)
    : QObject(parent), ioLane_(std::make_unique<nodetool::Lane>(1)),
      receiver_(nodetool::qt::Receiver::create(this)) {
  connect(&projectFiles_, &nodetool::files::ProjectFiles::openFileRequested, this,
          [this](const QString &relativePath) {
            const QString local = projectFiles_.resolveLocalFile(relativePath);
            const QString resolved = local.isEmpty() ? relativePath : local;
            if (relativePath.endsWith(QStringLiteral(".json"), Qt::CaseInsensitive) &&
                !relativePath.endsWith(QStringLiteral(".timeline.json"), Qt::CaseInsensitive)) {
              emit openGameFileRequested(resolved);
            } else if (relativePath.endsWith(QStringLiteral(".luau"), Qt::CaseInsensitive) ||
                       relativePath.endsWith(QStringLiteral(".lua"), Qt::CaseInsensitive)) {
              emit openScriptFileRequested(resolved);
            }
          });

  connect(&assetLibrary_, &nodetool::media::AssetLibrary::dragRequested, this,
          [this](const QVariantMap &asset) {
            const QString id = asset.value(QStringLiteral("id")).toString();
            const QByteArray payload =
                QJsonDocument(QJsonObject{{QStringLiteral("type"), QStringLiteral("asset")},
                                          {QStringLiteral("payload"), QJsonObject::fromVariantMap(asset)}})
                    .toJson(QJsonDocument::Compact);
            QTimer::singleShot(0, &assetLibrary_, [self = QPointer(&assetLibrary_), payload, id] {
              if (!self) {
                return;
              }
              auto mime = std::make_unique<QMimeData>();
              mime->setData(QStringLiteral("application/x-nodetool-drag"), payload);
              mime->setData(QStringLiteral("application/x-nodetool-asset"), id.toUtf8());
              QDrag drag(self.data());
              drag.setMimeData(mime.release());
              drag.exec(Qt::CopyAction, Qt::CopyAction);
              if (self) {
                self->dragFinished();
              }
            });
          });

  populateLocalOnlyProjects();
}

GameWorkspaceModel::~GameWorkspaceModel() {
  ++epoch_;
  tasks_.clear();
  projectFiles_.setBackend({}, {});
  assetLibrary_.setRows(nullptr, {}, {});
  receiver_.reset();
  if (ioLane_) {
    (void)ioLane_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    ioLane_.reset();
  }
  GameHost::release(std::move(host_));
}

QString GameWorkspaceModel::activeProjectName() const {
  if (!activeProjectName_.isEmpty()) {
    return activeProjectName_;
  }
  if (activeProjectId_.isEmpty()) {
    return tr("Personal");
  }
  return activeProjectId_;
}

bool GameWorkspaceModel::revealable() const {
  return folderState_ == QLatin1String("ok") && !activeFolderPath_.isEmpty() && QFileInfo(activeFolderPath_).isDir();
}

QString GameWorkspaceModel::revealLabel() {
#if defined(Q_OS_MACOS)
  return tr("Reveal in Finder");
#elif defined(Q_OS_WIN)
  return tr("Show in File Explorer");
#else
  return tr("Show in file manager");
#endif
}

bool GameWorkspaceModel::isRemote() const noexcept { return host_ && host_->isRemote(); }

void GameWorkspaceModel::setImportError(const QString &error) {
  if (importError_ == error) {
    return;
  }
  importError_ = error;
  emit importErrorChanged();
}

void GameWorkspaceModel::clearImportError() { setImportError({}); }

void GameWorkspaceModel::setStatusError(const QString &error) {
  if (statusError_ == error) {
    return;
  }
  statusError_ = error;
  emit statusErrorChanged();
}

void GameWorkspaceModel::reportError(const QString &title, const QString &message) {
  const QString combined = title.isEmpty() ? message : (title + QStringLiteral(": ") + message);
  setStatusError(combined);
}

void GameWorkspaceModel::setHost(std::shared_ptr<GameHost> host) {
  ++epoch_;
  tasks_.clear();
  GameHost::release(std::move(host_));
  host_ = std::move(host);
  setStatusError({});
  clearImportError();
  bindAssetLibrary();
  bindProjectFiles();
  emit hostChanged();
  if (host_) {
    refreshProjects();
  } else {
    populateLocalOnlyProjects();
  }
}

void GameWorkspaceModel::setLocalDocumentPath(const QString &documentPath) {
  if (documentPath.isEmpty()) {
    return;
  }
  const QFileInfo info(documentPath);
  const QString dir = info.isDir() ? info.absoluteFilePath() : info.absolutePath();
  if (dir.isEmpty() || !QFileInfo(dir).isDir()) {
    return;
  }
  localDocumentFolder_ = QDir::cleanPath(dir);
  if (!host_) {
    populateLocalOnlyProjects();
  } else if (activeFolderPath_.isEmpty() && activeWorkspaceId_.isEmpty()) {
    applyActiveProject();
  }
}

void GameWorkspaceModel::openLocalFolder(const QUrl &folderUrl) {
  const QString localPath = folderUrl.isLocalFile() ? folderUrl.toLocalFile() : folderUrl.toString();
  const QString cleaned = QDir::cleanPath(localPath);
  if (cleaned.isEmpty() || !QFileInfo(cleaned).isDir()) {
    setStatusError(tr("Selected folder does not exist."));
    return;
  }
  setStatusError({});
  customLocalFolder_ = cleaned;
  const QString localKey = QStringLiteral("local:") + cleaned;
  auto entries = projectsModel_.entries();
  auto existing = std::find_if(entries.begin(), entries.end(),
                               [&](const ProjectEntry &entry) { return entry.id == localKey; });
  if (existing == entries.end()) {
    entries.push_back(ProjectEntry{
        .id = localKey,
        .backendProjectId = {},
        .name = folderDisplayName(cleaned),
        .workspaceId = {},
        .folderPath = cleaned,
        .hasFolder = true,
        .folderAccessible = true,
        .isPersonal = false,
        .localOnly = true,
        .selected = false,
    });
    projectsModel_.setEntries(std::move(entries));
  }
  selectProject(localKey);
}

void GameWorkspaceModel::revealProjectFolder() {
  if (revealable()) {
    projectFiles_.reveal(QStringLiteral("."));
  }
}

void GameWorkspaceModel::bindAssetLibrary() {
  if (!host_ || !host_->rows()) {
    assetLibrary_.setBaseUrl({});
    assetLibrary_.setRows(nullptr, {}, {});
    return;
  }
  assetLibrary_.setBaseUrl(host_->baseUrl());
  const std::weak_ptr<GameHost> weakHost = host_;
  assetLibrary_.setRows(
      host_->rows(),
      [weakHost](const QByteArray &method, const QString &name,
                 const QJsonObject &input) -> nodetool::Op<QJsonValue> {
        auto live = weakHost.lock();
        if (!live) {
          return failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
        }
        if (auto session = live->session()) {
          if (method == "GET") {
            return wrapTrpcJson(session->callTrpc(
                name.toStdString(), QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(), false));
          }
          if (method == "POST") {
            return wrapTrpcJson(session->callTrpc(
                name.toStdString(), QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(), true));
          }
          if (method == "REST" && name == QLatin1String("/api/assets")) {
            if (auto assets = live->assets()) {
              return wrapTrpcJson(assets->createFolder(
                  input.value(QLatin1String("name")).toString().toStdString(),
                  input.value(QLatin1String("project_id")).toString().toStdString(),
                  input.value(QLatin1String("parent_id")).toString().toStdString()));
            }
          }
          return failedOp<QJsonValue>(
              nodetool::Error{nodetool::Errc::Unsupported, "operation not available on this host", {}});
        }
        // Local host mode: search via local Rows and route writes through AppHost::assets().
        if (method == "GET" && name == QLatin1String("assets.search")) {
          return localAssetSearch(live->rows(), input);
        }
        if (auto assets = live->assets()) {
          if (method == "REST" && name == QLatin1String("/api/assets")) {
            return wrapTrpcJson(assets->createFolder(
                input.value(QLatin1String("name")).toString().toStdString(),
                input.value(QLatin1String("project_id")).toString().toStdString(),
                input.value(QLatin1String("parent_id")).toString().toStdString()));
          }
          if (method == "POST" && name == QLatin1String("assets.update")) {
            const std::string id = input.value(QLatin1String("id")).toString().toStdString();
            if (input.contains(QLatin1String("parent_id"))) {
              return wrapTrpcJson(assets->move(id, input.value(QLatin1String("parent_id")).toString().toStdString()));
            }
            if (input.contains(QLatin1String("name"))) {
              return wrapTrpcJson(assets->rename(id, input.value(QLatin1String("name")).toString().toStdString()));
            }
            if (input.contains(QLatin1String("favorite"))) {
              return wrapTrpcJson(assets->setFavorite(id, input.value(QLatin1String("favorite")).toBool()));
            }
          }
          if (method == "POST" && name == QLatin1String("assets.relinkExternal")) {
            return wrapTrpcJson(assets->relink(input.value(QLatin1String("id")).toString().toStdString(),
                                               input.value(QLatin1String("path")).toString().toStdString()));
          }
        }
        return failedOp<QJsonValue>(
            nodetool::Error{nodetool::Errc::Unsupported, "not available in local mode", {}});
      },
      host_->userId());
}

void GameWorkspaceModel::bindProjectFiles() {
  if (!host_ || !host_->session()) {
    projectFiles_.setBackend({}, {});
    return;
  }
  using Backend = nodetool::files::ProjectFiles::Backend;
  struct CallBag {
    std::shared_ptr<nodetool::qt::Receiver> receiver;
    std::vector<nodetool::Task> tasks;
    void add(nodetool::Task task) {
      std::erase_if(tasks, [](const nodetool::Task &t) { return !t.pending(); });
      tasks.push_back(std::move(task));
    }
  };
  auto bag = std::make_shared<CallBag>();
  bag->receiver = nodetool::qt::Receiver::create(&projectFiles_);
  const std::weak_ptr<GameHost> weakHost = host_;
  nodetool::Lane *lanePtr = ioLane_.get();

  Backend backend;
  backend.trpc = [bag, weakHost](const QString &procedure, const QJsonObject &input, bool mutation,
                                 Backend::JsonReply reply) {
    auto live = weakHost.lock();
    if (!live || !live->session()) {
      reply({}, closedMessage());
      return;
    }
    auto op = wrapTrpcJson(live->session()->callTrpc(
        procedure.toStdString(), QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(), mutation));
    bag->add(std::move(op).then(bag->receiver, [reply = std::move(reply)](nodetool::Result<QJsonValue> res) {
      if (!res) {
        reply({}, errorMessage(res.error()));
      } else {
        reply(res.value(), {});
      }
    }));
  };
  backend.download = [bag, weakHost, lanePtr](const QString &path, Backend::BytesReply reply) {
    auto live = weakHost.lock();
    if (!live || !live->session() || !lanePtr) {
      reply({}, closedMessage());
      return;
    }
    const auto session = live->session();
    const std::string url = session->baseOrigin() + path.toStdString();
    auto op = lanePtr->submit<QByteArray>(
        nodetool::Priority::Interactive,
        [session, url](std::stop_token stop) -> nodetool::Result<QByteArray> {
          nodetool::session::Request req;
          req.url = url;
          auto resp = session->pinnedRequest(req, 30000, stop);
          if (!resp) {
            return resp.error();
          }
          if (resp.value().status < 200 || resp.value().status >= 300) {
            return nodetool::Error{nodetool::Errc::Internal,
                                   "HTTP " + std::to_string(resp.value().status), {}};
          }
          return QByteArray::fromStdString(resp.value().body);
        });
    bag->add(std::move(op).then(bag->receiver, [reply = std::move(reply)](nodetool::Result<QByteArray> body) {
      if (!body) {
        reply({}, errorMessage(body.error()));
      } else {
        reply(body.value(), {});
      }
    }));
  };
  backend.upload = [bag, weakHost](const QString &localFile, const QJsonObject &json, Backend::BytesReply reply) {
    auto live = weakHost.lock();
    if (!live || !live->assets()) {
      reply({}, closedMessage());
      return;
    }
    nodetool::app::AssetImport req;
    req.file = localFile.toStdString();
    req.name = json.value(QLatin1String("name")).toString().toStdString();
    req.projectId = json.value(QLatin1String("project_id")).toString().toStdString();
    req.parentId = json.value(QLatin1String("parent_id")).toString().toStdString();
    bag->add(live->assets()->importFile(std::move(req)).then(
        bag->receiver, [reply = std::move(reply)](nodetool::Result<nodetool::app::ImportedAsset> res) {
          if (!res) {
            reply({}, errorMessage(res.error()));
          } else {
            reply(QByteArray::fromStdString(res.value().asset), {});
          }
        }));
  };
  projectFiles_.setBackend(host_->baseUrl(), std::move(backend));
}

void GameWorkspaceModel::refreshProjects() {
  if (!host_ || !host_->rows()) {
    populateLocalOnlyProjects();
    return;
  }
  const quint64 epoch = epoch_;
  if (!projectsLoading_) {
    projectsLoading_ = true;
    emit projectsLoadingChanged();
  }
  std::erase_if(tasks_, [](const nodetool::Task &task) { return !task.pending(); });
  tasks_.push_back(host_->rows()->listPage(nodetool::rows::Kind::Project, {}).then(
      receiver_, [self = QPointer(this), epoch](nodetool::Result<nodetool::rows::RowPage> page) {
        if (!self || epoch != self->epoch_) {
          return;
        }
        if (self->projectsLoading_) {
          self->projectsLoading_ = false;
          emit self->projectsLoadingChanged();
        }
        if (!page) {
          self->setStatusError(errorMessage(page.error()));
          self->populateLocalOnlyProjects();
          return;
        }
        auto decoded = nodetool::rows::decodeProjectPage(page.value().body);
        if (!decoded) {
          self->setStatusError(errorMessage(decoded.error()));
          self->populateLocalOnlyProjects();
          return;
        }
        self->setStatusError({});
        const std::string personalId = ("personal:" + self->host_->userId()).toStdString();
        std::vector<ProjectEntry> entries;
        ProjectEntry personal;
        personal.id = QString();
        personal.name = tr("Personal");
        personal.isPersonal = true;

        std::vector<ProjectEntry> named;
        for (const auto &row : decoded.value().projects) {
          ProjectEntry entry;
          entry.name = QString::fromStdString(row.name);
          if (row.folder) {
            entry.hasFolder = true;
            entry.folderPath = QString::fromStdString(row.folder->path.value_or(std::string{}));
            entry.workspaceId = QString::fromStdString(row.folder->workspace_id);
            entry.folderAccessible = row.folder->is_accessible;
          } else {
            // Local SQLite rows (and some server payloads) carry workspace_id in extras
            // without an expanded folder object; resolve it asynchronously below.
            entry.workspaceId = extraStringField(row, "workspace_id");
          }
          if (row.isPersonal || row.id == personalId || row.id == "default") {
            personal.backendProjectId = QString::fromStdString(row.id);
            personal.workspaceId = entry.workspaceId;
            personal.folderPath = entry.folderPath;
            personal.hasFolder = entry.hasFolder;
            personal.folderAccessible = entry.folderAccessible;
            continue;
          }
          entry.id = QString::fromStdString(row.id);
          entry.backendProjectId = entry.id;
          named.push_back(std::move(entry));
        }
        entries.push_back(std::move(personal));
        for (auto &entry : named) {
          entries.push_back(std::move(entry));
        }
        if (!self->customLocalFolder_.isEmpty()) {
          entries.push_back(ProjectEntry{
              .id = QStringLiteral("local:") + self->customLocalFolder_,
              .backendProjectId = {},
              .name = folderDisplayName(self->customLocalFolder_),
              .workspaceId = {},
              .folderPath = self->customLocalFolder_,
              .hasFolder = true,
              .folderAccessible = QFileInfo(self->customLocalFolder_).isDir(),
              .isPersonal = false,
              .localOnly = true,
              .selected = false,
          });
        }
        const bool keepCurrent =
            std::any_of(entries.begin(), entries.end(),
                        [&](const ProjectEntry &e) { return e.id == self->activeProjectId_; });
        if (!keepCurrent) {
          self->activeProjectId_.clear();
        }
        std::vector<std::pair<QString, QString>> unresolved;
        for (auto &entry : entries) {
          entry.selected = (entry.id == self->activeProjectId_);
          if (!entry.localOnly && !entry.hasFolder && !entry.workspaceId.isEmpty()) {
            unresolved.emplace_back(entry.id, entry.workspaceId);
          }
        }
        self->projectsModel_.setEntries(std::move(entries));
        if (!unresolved.empty()) {
          const bool activeUnresolved = std::any_of(
              unresolved.begin(), unresolved.end(),
              [&](const auto &pair) { return pair.first == self->activeProjectId_; });
          if (activeUnresolved) {
            self->projectFiles_.setFolderResolving(true);
          }
          self->applyActiveProject();
          self->resolveMissingFolders(epoch, std::move(unresolved));
        } else {
          self->projectFiles_.setFolderResolving(false);
          self->applyActiveProject();
        }
      }));
}

void GameWorkspaceModel::resolveMissingFolders(
    quint64 epoch, std::vector<std::pair<QString, QString>> unresolved) {
  if (!host_ || unresolved.empty()) {
    projectFiles_.setFolderResolving(false);
    return;
  }
  if (host_->isRemote() && host_->session()) {
    auto remaining = std::make_shared<int>(static_cast<int>(unresolved.size()));
    const auto session = host_->session();
    std::erase_if(tasks_, [](const nodetool::Task &task) { return !task.pending(); });
    for (const auto &[projectId, workspaceId] : unresolved) {
      const QJsonObject input{{QStringLiteral("id"), workspaceId}};
      auto op = wrapTrpcJson(session->callTrpc(
          "workspaces.get", QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(), false));
      tasks_.push_back(std::move(op).then(
          receiver_, [self = QPointer(this), epoch, projectId, workspaceId, remaining](
                         nodetool::Result<QJsonValue> res) {
            if (!self || epoch != self->epoch_) {
              return;
            }
            if (res && res.value().isObject()) {
              const QString path = res.value().toObject().value(QLatin1String("path")).toString();
              if (!path.isEmpty()) {
                self->projectsModel_.updateFolder(projectId, workspaceId, path,
                                                  QFileInfo(path).isDir());
              }
            }
            if (--(*remaining) == 0) {
              self->projectFiles_.setFolderResolving(false);
              self->applyActiveProject();
            } else if (projectId == self->activeProjectId_) {
              self->projectFiles_.setFolderResolving(false);
              self->applyActiveProject();
            }
          }));
    }
    return;
  }

#if defined(NODETOOL_APP_HOST_DAEMON)
  if (host_->usesDaemon() && host_->app() && host_->app()->daemonClient()) {
    auto remaining = std::make_shared<int>(static_cast<int>(unresolved.size()));
    const auto daemon = host_->app()->daemonClient();
    std::erase_if(tasks_, [](const nodetool::Task &task) { return !task.pending(); });
    for (const auto &[projectId, workspaceId] : unresolved) {
      tasks_.push_back(
          daemon->call("rows.get", {{"kind", "workspace"}, {"id", workspaceId.toStdString()}})
              .then(
                  receiver_, [self = QPointer(this), epoch, projectId, workspaceId, remaining](
                         nodetool::Result<nodetool::daemon::Reply> res) {
            if (!self || epoch != self->epoch_) {
              return;
            }
            if (res) {
              const auto view = res.value().payload.view();
              const QByteArray bytes = view.empty()
                                           ? QByteArray::fromStdString(res.value().result.dump())
                                           : QByteArray(reinterpret_cast<const char *>(view.data()),
                                                        static_cast<qsizetype>(view.size()));
              const auto doc = QJsonDocument::fromJson(bytes); // json-boundary: daemon rows.get workspace decode
              if (doc.isObject()) {
                const QString path = doc.object().value(QLatin1String("path")).toString();
                if (!path.isEmpty()) {
                  self->projectsModel_.updateFolder(projectId, workspaceId, path,
                                                    QFileInfo(path).isDir());
                }
              }
            }
            if (--(*remaining) == 0) {
              self->projectFiles_.setFolderResolving(false);
              self->applyActiveProject();
            } else if (projectId == self->activeProjectId_) {
              self->projectFiles_.setFolderResolving(false);
              self->applyActiveProject();
            }
          }));
    }
    return;
  }
#endif

  const auto dbPath = host_->localDatabase();
  if (dbPath.empty() || !ioLane_) {
    projectFiles_.setFolderResolving(false);
    return;
  }
  using FolderMap = std::unordered_map<std::string, std::filesystem::path>;
  std::erase_if(tasks_, [](const nodetool::Task &task) { return !task.pending(); });
  auto op = ioLane_->submit<FolderMap>(
      nodetool::Priority::Interactive,
      [dbPath](std::stop_token) -> nodetool::Result<FolderMap> {
        return workspaceFoldersById(dbPath);
      });
  tasks_.push_back(std::move(op).then(
      receiver_,
      [self = QPointer(this), epoch, unresolved = std::move(unresolved)](
          nodetool::Result<FolderMap> res) {
        if (!self || epoch != self->epoch_) {
          return;
        }
        if (res) {
          const auto &map = res.value();
          for (const auto &[projectId, workspaceId] : unresolved) {
            const auto it = map.find(workspaceId.toStdString());
            if (it != map.end()) {
              const QString path = QString::fromStdU16String(it->second.u16string());
              self->projectsModel_.updateFolder(projectId, workspaceId, path,
                                                QFileInfo(path).isDir());
            }
          }
        }
        self->projectFiles_.setFolderResolving(false);
        self->applyActiveProject();
      }));
}

void GameWorkspaceModel::populateLocalOnlyProjects() {
  projectFiles_.setFolderResolving(false);
  std::vector<ProjectEntry> entries;
  auto addFolder = [&](const QString &rawPath, bool isDefault) {
    const QString cleaned = QDir::cleanPath(rawPath);
    if (cleaned.isEmpty() || !QFileInfo(cleaned).isDir()) {
      return;
    }
    const QString key = QStringLiteral("local:") + cleaned;
    const bool duplicate = std::any_of(entries.begin(), entries.end(),
                                       [&](const ProjectEntry &e) { return e.id == key; });
    if (duplicate) {
      return;
    }
    entries.push_back(ProjectEntry{
        .id = key,
        .backendProjectId = {},
        .name = folderDisplayName(cleaned),
        .workspaceId = {},
        .folderPath = cleaned,
        .hasFolder = true,
        .folderAccessible = true,
        .isPersonal = isDefault && entries.empty(),
        .localOnly = true,
        .selected = false,
    });
  };

  if (host_) {
    for (const auto &folder : host_->projectFolders()) {
      addFolder(QString::fromStdU16String(folder.u16string()), false);
    }
  }
  if (!customLocalFolder_.isEmpty()) {
    addFolder(customLocalFolder_, false);
  }
  if (!localDocumentFolder_.isEmpty()) {
    addFolder(localDocumentFolder_, true);
  }
  if (entries.empty()) {
    entries.push_back(ProjectEntry{
        .id = {},
        .backendProjectId = {},
        .name = tr("Personal"),
        .workspaceId = {},
        .folderPath = {},
        .hasFolder = false,
        .folderAccessible = false,
        .isPersonal = true,
        .localOnly = true,
        .selected = true,
    });
  }
  const bool keepCurrent = std::any_of(entries.begin(), entries.end(),
                                       [&](const ProjectEntry &e) { return e.id == activeProjectId_; });
  if (!keepCurrent) {
    activeProjectId_ = entries.front().id;
  }
  for (auto &entry : entries) {
    entry.selected = (entry.id == activeProjectId_);
  }
  projectsModel_.setEntries(std::move(entries));
  applyActiveProject();
}

void GameWorkspaceModel::selectProject(const QString &projectId) {
  if (!projectsModel_.findById(projectId)) {
    return;
  }
  activeProjectId_ = projectId;
  projectsModel_.setSelectedId(projectId);
  applyActiveProject();
}

void GameWorkspaceModel::applyActiveProject() {
  const ProjectEntry *entry = projectsModel_.findById(activeProjectId_);
  if (!entry) {
    activeProjectName_ = tr("Personal");
    activeFolderPath_.clear();
    activeWorkspaceId_.clear();
    folderState_ = host_ ? QStringLiteral("none") : QString();
    projectFiles_.setProject({});
    projectFiles_.setProjectName(activeProjectName_);
    projectFiles_.setFolder({});
    assetLibrary_.setProject({});
    assetLibrary_.setProjectWorkspace({});
    emit projectChanged();
    return;
  }

  activeProjectName_ = entry->name;
  activeFolderPath_ = entry->folderPath;
  activeWorkspaceId_ = entry->workspaceId;

  if (entry->localOnly) {
    const bool ok = !entry->folderPath.isEmpty() && QFileInfo(entry->folderPath).isDir();
    folderState_ = entry->folderPath.isEmpty() ? QStringLiteral("none")
                                               : (ok ? QStringLiteral("ok") : QStringLiteral("missing"));
    projectFiles_.setProject({});
    projectFiles_.setProjectName(entry->name);
    if (ok) {
      projectFiles_.setLocalFolder(entry->folderPath);
    } else {
      projectFiles_.setFolder({});
    }
    assetLibrary_.setProject({});
    assetLibrary_.setProjectWorkspace({});
  } else {
    const QString effectiveProjectId =
        entry->backendProjectId.isEmpty() ? entry->id : entry->backendProjectId;
    const bool localExists = !entry->folderPath.isEmpty() && QFileInfo(entry->folderPath).isDir();
    if (!entry->hasFolder) {
      folderState_ = QStringLiteral("none");
    } else if (entry->folderAccessible || localExists) {
      folderState_ = QStringLiteral("ok");
    } else {
      folderState_ = QStringLiteral("missing");
    }
    projectFiles_.setProject(effectiveProjectId);
    projectFiles_.setProjectName(entry->name);
    if (host_ && host_->isRemote()) {
      if (!entry->workspaceId.isEmpty()) {
        projectFiles_.setFolder(entry->workspaceId, localExists ? entry->folderPath : QString());
      } else {
        projectFiles_.setFolder({});
      }
    } else if (localExists) {
      projectFiles_.setLocalFolder(entry->folderPath);
    } else if (!localDocumentFolder_.isEmpty()) {
      projectFiles_.setLocalFolder(localDocumentFolder_);
    } else {
      projectFiles_.setFolder({});
    }
    assetLibrary_.setProject(effectiveProjectId);
    assetLibrary_.setProjectWorkspace(entry->workspaceId);
  }
  emit projectChanged();
}

void GameWorkspaceModel::importLibraryFiles(const QList<QUrl> &files) {
  clearImportError();
  if (files.isEmpty()) {
    return;
  }
  if (!host_ || !host_->assets()) {
    setImportError(tr("Connect to a server or open a project host to import assets."));
    return;
  }
  const auto assets = host_->assets();
  const quint64 epoch = epoch_;
  const ProjectEntry *activeEntry = projectsModel_.findById(activeProjectId_);
  const QString effectiveProjectId =
      (activeEntry && !activeEntry->localOnly && !activeEntry->backendProjectId.isEmpty())
          ? activeEntry->backendProjectId
          : (activeProjectId_.startsWith(QStringLiteral("local:")) ? QString() : activeProjectId_);
  const std::string projectId = effectiveProjectId.toStdString();
  const std::string parentId = assetLibrary_.folderId().toStdString();
  auto remaining = std::make_shared<int>(static_cast<int>(files.size()));
  auto anySuccess = std::make_shared<bool>(false);

  for (const QUrl &url : files) {
    const QString localPath = url.isLocalFile() ? url.toLocalFile() : url.toString();
    nodetool::app::AssetImport req;
    req.file = localPath.toStdString();
    req.projectId = projectId;
    req.parentId = parentId;
    std::erase_if(tasks_, [](const nodetool::Task &task) { return !task.pending(); });
    tasks_.push_back(assets->importFile(std::move(req)).then(
        receiver_, [self = QPointer(this), epoch, remaining, anySuccess](
                       nodetool::Result<nodetool::app::ImportedAsset> res) {
          if (!self || epoch != self->epoch_) {
            return;
          }
          if (!res) {
            self->setImportError(errorMessage(res.error()));
          } else {
            *anySuccess = true;
          }
          if (--(*remaining) == 0 && *anySuccess) {
            self->assetLibrary_.refresh();
          }
        }));
  }
}

} // namespace nodetool::game
