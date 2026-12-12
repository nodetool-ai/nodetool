#pragma once

#include <AssetLibrary.h>
#include <ProjectFiles.h>
#include <QAbstractListModel>
#include <QList>
#include <QObject>
#include <QString>
#include <QUrl>
#include <memory>
#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <vector>

namespace nodetool::game {

class GameHost;

// One selectable project in the ProjectSelector menu. Immutable value.
struct ProjectEntry {
  // Empty key represents the account's Personal project (matching web ProjectSelector).
  QString id;
  // Underlying row id (e.g. "personal:1" for Personal, or equal to `id` for named projects).
  QString backendProjectId;
  QString name;
  QString workspaceId;
  QString folderPath;
  bool hasFolder = false;
  bool folderAccessible = false;
  bool isPersonal = false;
  bool localOnly = false;
  bool selected = false;

  bool operator==(const ProjectEntry &other) const = default;
};

// Thread affinity: UI thread only.
// Row-level list model backing the game editor's ProjectSelector menu.
class ProjectListModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
  enum Role {
    ProjectIdRole = Qt::UserRole + 1,
    NameRole,
    WorkspaceIdRole,
    FolderPathRole,
    IsPersonalRole,
    SelectedRole,
  };
  Q_ENUM(Role)

  explicit ProjectListModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = {}) const override;
  QVariant data(const QModelIndex &index, int role) const override;
  QHash<int, QByteArray> roleNames() const override;

  int count() const noexcept { return static_cast<int>(rows_.size()); }
  const std::vector<ProjectEntry> &entries() const noexcept { return rows_; }

  void setEntries(std::vector<ProjectEntry> entries);
  void setSelectedId(const QString &projectId);
  bool updateFolder(const QString &projectId, const QString &workspaceId, const QString &folderPath,
                    bool accessible);
  const ProjectEntry *findById(const QString &projectId) const noexcept;

signals:
  void countChanged();

private:
  std::vector<ProjectEntry> rows_;
};

// Thread affinity: UI thread only.
// Owns the shared NodeTool.Files tree model, NodeTool.Media AssetLibrary, and
// project selector state for the game editor. Bridges them to GameHost (remote
// server or local datastore) or to a local folder in file mode.
//
// Ownership and destruction: EditorController owns one instance by value/unique_ptr.
// Pending async tasks cancel before receiver_ drops, and the host reference is
// released off the UI thread through GameHost::release.
class GameWorkspaceModel final : public QObject {
  Q_OBJECT

  Q_PROPERTY(nodetool::files::ProjectFiles *projectFiles READ projectFiles CONSTANT)
  Q_PROPERTY(nodetool::media::AssetLibrary *assetLibrary READ assetLibrary CONSTANT)
  Q_PROPERTY(nodetool::game::ProjectListModel *projectsModel READ projectsModel CONSTANT)

  Q_PROPERTY(QString activeProjectId READ activeProjectId NOTIFY projectChanged)
  Q_PROPERTY(QString activeProjectName READ activeProjectName NOTIFY projectChanged)
  Q_PROPERTY(QString activeProjectFolderPath READ activeProjectFolderPath NOTIFY projectChanged)
  Q_PROPERTY(QString activeProjectWorkspaceId READ activeProjectWorkspaceId NOTIFY projectChanged)
  Q_PROPERTY(QString folderState READ folderState NOTIFY projectChanged)
  Q_PROPERTY(bool revealable READ revealable NOTIFY projectChanged)
  Q_PROPERTY(QString revealLabel READ revealLabel CONSTANT)
  Q_PROPERTY(bool projectsLoading READ projectsLoading NOTIFY projectsLoadingChanged)
  Q_PROPERTY(bool hasHost READ hasHost NOTIFY hostChanged)
  Q_PROPERTY(bool isRemote READ isRemote NOTIFY hostChanged)
  Q_PROPERTY(QString statusError READ statusError NOTIFY statusErrorChanged)
  Q_PROPERTY(QString importError READ importError WRITE setImportError NOTIFY importErrorChanged)

public:
  explicit GameWorkspaceModel(QObject *parent = nullptr);
  ~GameWorkspaceModel() override;

  GameWorkspaceModel(const GameWorkspaceModel &) = delete;
  GameWorkspaceModel &operator=(const GameWorkspaceModel &) = delete;

  nodetool::files::ProjectFiles *projectFiles() noexcept { return &projectFiles_; }
  nodetool::media::AssetLibrary *assetLibrary() noexcept { return &assetLibrary_; }
  ProjectListModel *projectsModel() noexcept { return &projectsModel_; }

  QString activeProjectId() const { return activeProjectId_; }
  QString activeProjectName() const;
  QString activeProjectFolderPath() const { return activeFolderPath_; }
  QString activeProjectWorkspaceId() const { return activeWorkspaceId_; }
  QString folderState() const { return folderState_; }
  bool revealable() const;
  static QString revealLabel();
  bool projectsLoading() const noexcept { return projectsLoading_; }
  bool hasHost() const noexcept { return host_ != nullptr; }
  bool isRemote() const noexcept;
  QString statusError() const { return statusError_; }
  QString importError() const { return importError_; }
  void setImportError(const QString &error);

  // Attaches a remote or local GameHost (or nullptr to detach). Binds ProjectFiles,
  // AssetLibrary, and reloads the project list.
  void setHost(std::shared_ptr<GameHost> host);

  // Updates the fallback local folder when editing a standalone game document in file mode.
  void setLocalDocumentPath(const QString &documentPath);

  Q_INVOKABLE void selectProject(const QString &projectId);
  Q_INVOKABLE void refreshProjects();
  Q_INVOKABLE void openLocalFolder(const QUrl &folderUrl);
  Q_INVOKABLE void revealProjectFolder();
  Q_INVOKABLE void importLibraryFiles(const QList<QUrl> &files);
  Q_INVOKABLE void clearImportError();
  Q_INVOKABLE void reportError(const QString &title, const QString &message);

signals:
  void projectChanged();
  void projectsLoadingChanged();
  void hostChanged();
  void statusErrorChanged();
  void importErrorChanged();
  void openGameFileRequested(const QString &path);
  void openScriptFileRequested(const QString &path);
  void connectRequested();

private:
  void bindAssetLibrary();
  void bindProjectFiles();
  void applyActiveProject();
  void resolveMissingFolders(quint64 epoch, std::vector<std::pair<QString, QString>> unresolved);
  void populateLocalOnlyProjects();
  void setStatusError(const QString &error);

  ProjectListModel projectsModel_;
  nodetool::files::ProjectFiles projectFiles_;
  nodetool::media::AssetLibrary assetLibrary_;

  std::shared_ptr<GameHost> host_;
  QString activeProjectId_;
  QString activeProjectName_;
  QString activeFolderPath_;
  QString activeWorkspaceId_;
  QString folderState_;
  QString localDocumentFolder_;
  QString customLocalFolder_;
  QString statusError_;
  QString importError_;
  bool projectsLoading_ = false;
  quint64 epoch_ = 0;

  // Declaration order is reverse destruction order: tasks drop before receiver_,
  // and receiver_ drops before ioLane_.
  std::unique_ptr<nodetool::Lane> ioLane_;
  std::shared_ptr<nodetool::qt::Receiver> receiver_;
  std::vector<nodetool::Task> tasks_;
};

} // namespace nodetool::game
