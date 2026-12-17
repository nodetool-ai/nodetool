#pragma once
#include "AssetListModel.h"
#include <QObject>
#include <QUrl>
#include <QVariantList>
#include <QVariantMap>
#include <QJsonArray>  // json-boundary: asset rows
#include <QJsonObject> // json-boundary: tRPC and REST wire values

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

#include <functional>
#include <memory>
#include <vector>
namespace nodetool::media {
// The account's asset library for the Library side panel: the rows of one
// folder, in the shape that AssetGrid and AssetItem read as their `browser`.
// The host owns one and passes LibraryPanel.qml a non-owning pointer through
// its required `library` property. Reads go through Rows, and the other
// server calls through an injected function.
// Thread affinity: UI thread only.
class AssetLibrary : public QObject {
  Q_OBJECT
  Q_PROPERTY(AssetListModel *assetModel READ assetModel CONSTANT)
  Q_PROPERTY(bool configured READ configured NOTIFY changed)
  Q_PROPERTY(bool busy READ busy NOTIFY changed)
  Q_PROPERTY(QString error READ error NOTIFY changed)
  Q_PROPERTY(QString folderId READ folderId NOTIFY changed)
  Q_PROPERTY(QVariantList breadcrumbs READ breadcrumbs NOTIFY changed)
  // An active filter searches every folder, as in the timeline Library.
  Q_PROPERTY(QString searchText READ searchText WRITE setSearchText NOTIFY changed)
  Q_PROPERTY(QString typeFilter READ typeFilter WRITE setTypeFilter NOTIFY changed)
  Q_PROPERTY(QString tagFilter READ tagFilter WRITE setTagFilter NOTIFY changed)
  Q_PROPERTY(bool favoritesOnly READ favoritesOnly WRITE setFavoritesOnly NOTIFY changed)
  // Why the last Relink failed, or empty.
  Q_PROPERTY(QString relinkError READ relinkError NOTIFY changed)
public:
  explicit AssetLibrary(QObject *parent = nullptr);
  // A server call with no Rows procedure. `method` is "GET" (tRPC query:
  // assets.search), "POST" (tRPC mutation: assets.update, assets.relinkExternal)
  // or "REST" (POST to a path: /api/assets). Completes with result.data, or the
  // REST body.
  using Call = std::function<nodetool::Op<QJsonValue>(const QByteArray &method, const QString &name, const QJsonObject &input)>; // json-boundary: tRPC and REST wire values
  // Folder listings read Rows::listPage(Asset) and the rest goes to `call`.
  // `userId` names the account whose home folder the library opens. A refresh
  // asked for without rows lists the home folder when they arrive.
  void setRows(std::shared_ptr<nodetool::rows::Rows> rows, Call call, const QString &userId);
  // The server's base URL. mediaUrl resolves relative asset paths against it.
  void setBaseUrl(const QUrl &base) { base_ = base; }
  // QML image provider name (e.g. "localasset") for local/daemon previews when
  // rows lack a server-generated thumb_url. Empty disables synthetic URLs.
  void setLocalPreviewProvider(const QString &provider) { localPreviewProvider_ = provider; }
  AssetListModel *assetModel() { return &model_; }
  bool configured() const { return rows_ != nullptr; }
  bool busy() const { return listing_; }
  QString error() const { return error_; }
  QString folderId() const { return folder_; }
  QVariantList breadcrumbs() const { return crumbs_; }
  QString searchText() const { return search_; }
  QString typeFilter() const { return type_; }
  QString tagFilter() const { return tag_; }
  bool favoritesOnly() const { return favorites_; }
  QString relinkError() const { return relinkError_; }
  // The project the tab shows, as projects.list names it, empty while
  // unknown. Lists, searches and new folders are scoped to it, so inside a
  // project the folders are the directories of its folder. A change returns
  // to the project's root and lists it when the panel listed before.
  void setProject(const QString &projectId);
  QString project() const { return project_; }
  // The folder workspace of the project the tab shows, empty while unknown.
  void setProjectWorkspace(const QString &workspaceId) { projectWorkspace_ = workspaceId; }
  // A `workspacefile` push: files in that workspace changed, so a renamed
  // asset has a new name and a deleted one is offline. Lists the open folder
  // again when the workspace is the shown project's folder, when either id is
  // unknown, and never before the first list.
  void workspaceFilesChanged(const QString &workspaceId);
  // Points an asset at a file at another place, as assets.relinkExternal does:
  // the file's absolute path on the server's disk.
  Q_INVOKABLE void relink(const QString &id, const QUrl &file);
  void setSearchText(const QString &);
  void setTypeFilter(const QString &);
  void setTagFilter(const QString &);
  void setFavoritesOnly(bool);
  Q_INVOKABLE void createFolder(const QString &name);
  // Lists the current folder again. The first call opens the home folder.
  Q_INVOKABLE void refresh();
  Q_INVOKABLE void openFolder(const QString &id);
  Q_INVOKABLE void goUp();
  Q_INVOKABLE void moveAsset(const QString &id, const QString &parentId);
  Q_INVOKABLE QString mediaType(const QVariantMap &asset) const;
  Q_INVOKABLE QUrl mediaUrl(const QString &path) const;
  // A tile drag: emits dragRequested for an asset that is not a folder while
  // no drag runs. The host starts the platform drag and calls dragFinished.
  Q_INVOKABLE void dragAsset(const QVariantMap &asset);
  void dragFinished() { dragging_ = false; }
signals:
  void changed();
  void dragRequested(QVariantMap asset);
private:
  struct ListPages;
  void list();
  void listPage(std::shared_ptr<ListPages> state, const QString &cursor);
  bool filtered() const { return !search_.trimmed().isEmpty() || !type_.isEmpty() || !tag_.trimmed().isEmpty() || favorites_; }
  void filterChanged();
  void apply(QJsonArray assets, bool global); // json-boundary: asset rows
  // Runs a host call and delivers its result while the epoch holds.
  void send(const QByteArray &method, const QString &name, const QJsonObject &input, std::function<void(nodetool::Result<QJsonValue>)> done); // json-boundary: tRPC and REST wire values
  AssetListModel model_;
  // The host's base URL. mediaUrl resolves relative asset paths against it.
  QUrl base_;
  QString localPreviewProvider_;
  QString user_, folder_, error_, relinkError_, project_, projectWorkspace_;
  QString search_, type_, tag_;
  bool favorites_ = false;
  bool dragging_ = false;
  // Whether refresh() ran, so a project change or a new host lists the root.
  bool opened_ = false;
  // The opened folders from the home folder down: {id, name} rows.
  QVariantList crumbs_;
  quint64 epoch_ = 0;
  bool listing_ = false;
  // The latest host listing; an older reply is dropped.
  quint64 listSerial_ = 0;
  // Shared with the host. Null without one.
  std::shared_ptr<nodetool::rows::Rows> rows_;
  Call call_;
  // Owned. Delivers completions on this object's thread.
  std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
  // In-flight host calls. Declared after receiver_, so destroyed first. Cleared when the epoch moves.
  std::vector<nodetool::Task> tasks_;
  nodetool::Task listTask_;
};
}
