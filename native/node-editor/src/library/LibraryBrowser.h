#pragma once
#include "AssetListModel.h"
#include <QNetworkAccessManager>
#include <QObject>
#include <QPointer>
#include <QUrl>
#include <QVariantList>
#include <QJsonArray>  // json-boundary: asset rows
#include <QJsonObject> // json-boundary: tRPC and REST wire values

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

#include <functional>
#include <memory>
#include <vector>
class QNetworkReply;
namespace nodetool::node_editor {
class EditorHost;
// The account's asset library for the Library side panel: the rows of one
// folder, in the shape that NodeTool.Media's AssetGrid and AssetItem read as
// their `browser`. The editor window owns one per tab, and LibraryPanel.qml
// gets a non-owning pointer through its required `library` property.
// Thread affinity: UI thread only.
class LibraryBrowser : public QObject {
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
  explicit LibraryBrowser(QObject *parent = nullptr);
  // Server without a host: the legacy HTTP path. Removed in A8.
  void configure(const QUrl &origin, const QString &token, const QString &userId);
  // A server call with no Rows procedure. `method` is "GET" (tRPC query:
  // assets.search), "POST" (tRPC mutation: assets.update, assets.relinkExternal)
  // or "REST" (POST to a path: /api/assets). Completes with result.data, or the
  // REST body. Injected, so the later move to nodetool_media_library (P4) needs
  // no EditorRpc.
  using Call = std::function<nodetool::Op<QJsonValue>(const QByteArray &method, const QString &name, const QJsonObject &input)>; // json-boundary: tRPC and REST wire values
  // While a host is set, folder listings read Rows::listPage(Asset) and the
  // rest goes to EditorRpc. Null returns to configure()'s path.
  void setHost(const std::shared_ptr<EditorHost> &host);
  // The seam setHost uses, with the account whose home folder the browser opens.
  void setRows(std::shared_ptr<nodetool::rows::Rows> rows, Call call, const QString &userId);
  AssetListModel *assetModel() { return &model_; }
  bool configured() const { return !origin_.isEmpty() || rows_ != nullptr; }
  bool busy() const { return !list_.isNull() || listing_; }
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
  // Starts a platform drag with the web asset payload, so the canvas adds the
  // matching constant node.
  Q_INVOKABLE void dragAsset(const QVariantMap &asset);
signals:
  void changed();
  void dragStarted(QString assetId);
private:
  QNetworkRequest request(const QUrl &url) const;
  void list();
  bool filtered() const { return !search_.trimmed().isEmpty() || !type_.isEmpty() || !tag_.trimmed().isEmpty() || favorites_; }
  void filterChanged();
  void apply(QJsonArray assets, bool global); // json-boundary: asset rows
  // Runs a host call and delivers its result while the epoch holds.
  void send(const QByteArray &method, const QString &name, const QJsonObject &input, std::function<void(nodetool::Result<QJsonValue>)> done); // json-boundary: tRPC and REST wire values
  AssetListModel model_;
  QNetworkAccessManager network_;
  QUrl origin_;
  QString token_, user_, folder_, error_, relinkError_, project_, projectWorkspace_;
  QString search_, type_, tag_;
  bool favorites_ = false;
  bool dragging_ = false;
  // Whether refresh() ran since the last configure(), so a project change
  // lists the new project's root.
  bool opened_ = false;
  // The opened folders from the home folder down: {id, name} rows.
  QVariantList crumbs_;
  // The reply owns itself through deleteLater. A newer list replaces it.
  QPointer<QNetworkReply> list_;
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
