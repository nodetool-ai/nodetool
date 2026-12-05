#include "LibraryBrowser.h"
#include <QJsonArray>    // json-boundary: HTTP tRPC and AssetListModel boundary
#include <algorithm>
#include <QJsonDocument> // json-boundary: HTTP tRPC and QMimeData JSON I/O
#include <QJsonObject>   // json-boundary: HTTP tRPC and QMimeData JSON I/O
#include <QDrag>
#include <QMimeData>
#include <QNetworkReply>
#include <QTimer>
#include <QUrlQuery>
#include "nodetool/account/qt/ServerToken.h"
#include "../host/EditorHost.h"
#include "../host/RowJson.h"
#include <QPointer>
namespace nodetool::node_editor {
namespace {
constexpr qint64 ResponseLimit = 16 * 1024 * 1024;
QJsonObject trpcData(const QByteArray &bytes) { // json-boundary: HTTP tRPC envelope decode
  auto data = QJsonDocument::fromJson(bytes).object()["result"].toObject()["data"].toObject(); // json-boundary: HTTP tRPC envelope decode
  return data.contains("json") ? data["json"].toObject() : data;
}
}
LibraryBrowser::LibraryBrowser(QObject *parent) : QObject(parent) {}
void LibraryBrowser::configure(const QUrl &origin, const QString &token, const QString &userId) {
  if (origin_ == origin && token_ == token && user_ == userId) { return; }
  origin_ = origin; token_ = token; user_ = userId;
  ++epoch_;
  tasks_.clear(); listTask_ = nodetool::Task{}; listing_ = false;
  if (list_) { list_->abort(); }
  folder_.clear(); crumbs_.clear(); error_.clear(); relinkError_.clear();
  opened_ = false;
  model_.apply({}, true);
  emit changed();
}
void LibraryBrowser::setProject(const QString &projectId) {
  if (project_ == projectId) { return; }
  project_ = projectId;
  ++epoch_;
  tasks_.clear(); listTask_ = nodetool::Task{}; listing_ = false;
  if (list_) { list_->abort(); }
  // The breadcrumbs name folders of the previous project.
  folder_.clear(); crumbs_.clear(); error_.clear();
  model_.apply({}, true);
  emit changed();
  if (opened_ && !project_.isEmpty()) { refresh(); }
}
void LibraryBrowser::setHost(const std::shared_ptr<EditorHost> &host) {
  if (!host) { setRows(nullptr, {}, user_); return; }
  std::weak_ptr<EditorHost> weak = host;
  setRows(host->rows(), [weak](const QByteArray &method, const QString &name, const QJsonObject &input) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC and REST wire values
    auto live = weak.lock();
    if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
    if (method == "GET") { return live->rpc().query(name, input); }
    if (method == "POST") { return live->rpc().mutate(name, input); }
    nodetool::Completion<QJsonValue> completion;
    auto op = completion.operation();
    // Maps the REST body to JSON on the completing thread; the call is short and not cancelled.
    (void)live->rpc().rest("POST", name, QJsonDocument(input).toJson(QJsonDocument::Compact)).forward([completion](nodetool::Result<QByteArray> body) mutable { // json-boundary: REST body
      if (!body) { completion.complete(body.error()); }
      else { completion.complete(QJsonValue(QJsonDocument::fromJson(body.value()).object())); } // json-boundary: REST body
    });
    return op;
  }, host->userId());
}
void LibraryBrowser::setRows(std::shared_ptr<nodetool::rows::Rows> rows, Call call, const QString &userId) {
  if (!rows && !rows_) { return; }
  ++epoch_;
  tasks_.clear(); listTask_ = nodetool::Task{}; listing_ = false;
  if (list_) { list_->abort(); }
  rows_ = std::move(rows); call_ = std::move(call);
  if (rows_) { user_ = userId; }
  folder_.clear(); crumbs_.clear(); error_.clear(); relinkError_.clear();
  model_.apply({}, true);
  emit changed();
  if (opened_ && configured()) { refresh(); }
}
void LibraryBrowser::send(const QByteArray &method, const QString &name, const QJsonObject &input, std::function<void(nodetool::Result<QJsonValue>)> done) { // json-boundary: tRPC and REST wire values
  if (!call_) { done(nodetool::Error{nodetool::Errc::Unsupported, "not available on this server", {}}); return; }
  const auto epoch = epoch_;
  tasks_.push_back(call_(method, name, input).then(receiver_, [self = QPointer(this), epoch, done = std::move(done)](nodetool::Result<QJsonValue> result) { // json-boundary: tRPC and REST wire values
    if (self && epoch == self->epoch_) { done(std::move(result)); }
  }));
}
QNetworkRequest LibraryBrowser::request(const QUrl &url) const {
  QNetworkRequest request(url);
  request.setTransferTimeout(30000);
  nodetool::account::qt::attachServerToken(request, origin_, token_);
  if (!user_.isEmpty()) { request.setRawHeader("x-user-id", user_.toUtf8()); }
  return request;
}
void LibraryBrowser::refresh() {
  if (!configured()) { return; }
  opened_ = true;
  if (crumbs_.isEmpty()) {
    // The server's home folder id is the user id. Without one, as on a local
    // server without accounts, the server lists the home folder by default.
    folder_ = user_;
    crumbs_ = {QVariantMap{{"id", user_}, {"name", tr("Assets")}}};
  }
  list();
}
void LibraryBrowser::openFolder(const QString &id) {
  if (!configured() || id == folder_) { return; }
  qsizetype known = -1;
  for (qsizetype i = 0; i < crumbs_.size(); ++i) { if (crumbs_[i].toMap()["id"] == id) { known = i; break; } }
  if (known >= 0) { crumbs_ = crumbs_.mid(0, known + 1); }
  else if (id.isEmpty()) { return; }
  else {
    const auto row = model_.get(id);
    crumbs_.append(QVariantMap{{"id", id}, {"name", row.value("name").toString()}});
  }
  folder_ = id;
  model_.apply({}, true);
  list();
}
void LibraryBrowser::goUp() {
  if (crumbs_.size() < 2) { return; }
  openFolder(crumbs_[crumbs_.size() - 2].toMap()["id"].toString());
}
void LibraryBrowser::list() {
  if (list_) { list_->abort(); }
  if (rows_) {
    const bool global = filtered();
    QJsonObject input{{"page_size", global ? 1000 : 500}}; // json-boundary: list query
    if (global) { input.insert("query", search_.trimmed()); }
    else if (!folder_.isEmpty()) { input.insert("parent_id", folder_); }
    if (!project_.isEmpty()) { input.insert("project_id", project_); }
    error_.clear();
    listing_ = true;
    emit changed();
    const auto epoch = epoch_;
    const auto serial = ++listSerial_;
    const auto folder = folder_;
    const auto finish = [self = QPointer(this), epoch, serial, folder, global](nodetool::Result<QJsonArray> assets) {
      if (!self || epoch != self->epoch_ || serial != self->listSerial_ || folder != self->folder_) { return; }
      self->listing_ = false;
      if (!assets) {
        self->error_ = tr("Could not load assets (%1). Refresh to try again.").arg(QString::fromStdString(assets.error().message));
        emit self->changed();
        return;
      }
      self->apply(std::move(assets).value(), global);
    };
    if (global) {
      // Search has no Rows procedure; it goes to assets.search.
      send("GET", "assets.search", input, [finish](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire value
        if (!data) { finish(data.error()); return; }
        const auto object = data.value().toObject();
        if (!object.value("assets").isArray()) { finish(nodetool::Error{nodetool::Errc::Corrupt, "search reply has no assets", {}}); return; }
        finish(object.value("assets").toArray());
      });
      return;
    }
    nodetool::rows::ListOptions options;
    options.rawQueryJson = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
    listTask_ = rows_->listPage(nodetool::rows::Kind::Asset, std::move(options)).then(receiver_, [finish](nodetool::Result<nodetool::rows::RowPage> page) {
      if (!page) { finish(page.error()); return; }
      finish(rowjson::assets(page.value()));
    });
    return;
  }
  auto url = origin_.resolved(QUrl("/trpc/assets.list"));
  QUrlQuery query;
  const bool global = filtered();
  QJsonObject input{{"page_size", global ? 1000 : 500}}; // json-boundary: HTTP tRPC query input
  if (global) {
    url = origin_.resolved(QUrl("/trpc/assets.search"));
    input.insert("query", search_.trimmed());
  } else if (!folder_.isEmpty()) { input.insert("parent_id", folder_); }
  if (!project_.isEmpty()) { input.insert("project_id", project_); }
  query.addQueryItem("input", QString::fromUtf8(QJsonDocument(input).toJson(QJsonDocument::Compact))); // json-boundary: HTTP tRPC query input
  url.setQuery(query);
  auto *reply = network_.get(request(url));
  list_ = reply;
  error_.clear();
  emit changed();
  const auto epoch = epoch_;
  const auto folder = folder_;
  connect(reply, &QNetworkReply::readyRead, reply, [reply] { if (reply->bytesAvailable() > ResponseLimit) { reply->abort(); } });
  connect(reply, &QNetworkReply::finished, this, [this, reply, epoch, folder, global] {
    reply->deleteLater();
    if (epoch != epoch_ || folder != folder_ || list_ != reply) { return; }
    const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const auto data = trpcData(reply->readAll());
    list_.clear();
    if (reply->error() != QNetworkReply::NoError || status != 200 || !data["assets"].isArray()) {
      error_ = tr("Could not load assets (HTTP %1). Refresh to try again.").arg(status);
      emit changed();
      return;
    }
    apply(data["assets"].toArray(), global);
  });
}
void LibraryBrowser::apply(QJsonArray assets, bool global) { // json-boundary: asset rows
    // Folders first, as in the web asset grid, then the newest asset first.
    auto rows = assets.toVariantList();
    if (global) {
      const auto search = search_.trimmed(), tag = tag_.trimmed();
      rows.removeIf([&](const QVariant &value) {
        const auto asset = value.toMap();
        if (!search.isEmpty() && !asset["name"].toString().contains(search, Qt::CaseInsensitive)) { return true; }
        if (favorites_ && !asset["favorite"].toBool()) { return true; }
        if (!tag.isEmpty() && !asset["metadata"].toMap()["tags"].toStringList().contains(tag, Qt::CaseInsensitive)) { return true; }
        if (type_.isEmpty()) { return false; }
        auto kind = asset["content_type"] == "folder" ? QStringLiteral("folder") : mediaType(asset);
        if (kind.isEmpty() || kind == "model3d") { kind = "other"; }
        return kind != type_;
      });
    }
    std::stable_sort(rows.begin(), rows.end(), [](const QVariant &a, const QVariant &b) {
      const auto left = a.toMap(), right = b.toMap();
      const bool leftFolder = left["content_type"] == "folder", rightFolder = right["content_type"] == "folder";
      if (leftFolder != rightFolder) { return leftFolder; }
      return left["created_at"].toString() > right["created_at"].toString();
    });
    model_.apply(QJsonArray::fromVariantList(rows)); // json-boundary: native/media AssetListModel boundary
    emit changed();
}
void LibraryBrowser::workspaceFilesChanged(const QString &workspaceId) {
  if (!configured() || crumbs_.isEmpty()) { return; }
  if (!workspaceId.isEmpty() && !projectWorkspace_.isEmpty() && workspaceId != projectWorkspace_) { return; }
  list();
}
void LibraryBrowser::relink(const QString &id, const QUrl &file) {
  if (!configured() || id.isEmpty() || !file.isLocalFile()) { return; }
  if (rows_) {
    relinkError_.clear();
    emit changed();
    send("POST", "assets.relinkExternal", {{"id", id}, {"path", file.toLocalFile()}}, [this](nodetool::Result<QJsonValue> result) { // json-boundary: tRPC wire value
      if (!result) {
        relinkError_ = tr("Relink failed: %1").arg(QString::fromStdString(result.error().message));
        emit changed();
        return;
      }
      list();
    });
    return;
  }
  QNetworkRequest post = request(origin_.resolved(QUrl("/trpc/assets.relinkExternal")));
  post.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
  auto *reply = network_.post(post, QJsonDocument(QJsonObject{{"id", id}, {"path", file.toLocalFile()}}).toJson(QJsonDocument::Compact)); // json-boundary: HTTP tRPC POST body
  relinkError_.clear();
  emit changed();
  const auto epoch = epoch_;
  connect(reply, &QNetworkReply::readyRead, reply, [reply] { if (reply->bytesAvailable() > ResponseLimit) { reply->abort(); } });
  connect(reply, &QNetworkReply::finished, this, [this, reply, epoch] {
    reply->deleteLater();
    if (epoch != epoch_) { return; }
    const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const auto body = reply->readAll();
    if (reply->error() != QNetworkReply::NoError || status != 200) {
      // The server's reason, such as a file outside the allowed roots or of another media kind.
      auto failure = QJsonDocument::fromJson(body).object()["error"].toObject(); // json-boundary: HTTP error response decode
      if (failure["json"].isObject()) { failure = failure["json"].toObject(); }
      const auto reason = failure["message"].toString();
      relinkError_ = tr("Relink failed: %1").arg(reason.isEmpty() ? tr("HTTP %1").arg(status) : reason);
      emit changed();
      return;
    }
    list();
  });
}
void LibraryBrowser::filterChanged() {
  model_.apply({}, true);
  emit changed();
  if (configured() && !crumbs_.isEmpty()) { list(); }
}
void LibraryBrowser::setSearchText(const QString &value) { if (search_ != value) { search_ = value; filterChanged(); } }
void LibraryBrowser::setTypeFilter(const QString &value) {
  if (type_ == value || !QStringList{"", "image", "video", "audio", "folder", "other"}.contains(value)) { return; }
  type_ = value; filterChanged();
}
void LibraryBrowser::setTagFilter(const QString &value) { if (tag_ != value) { tag_ = value; filterChanged(); } }
void LibraryBrowser::setFavoritesOnly(bool value) { if (favorites_ != value) { favorites_ = value; filterChanged(); } }
void LibraryBrowser::createFolder(const QString &name) {
  if (!configured() || name.trimmed().isEmpty()) { return; }
  QNetworkRequest post = request(origin_.resolved(QUrl("/api/assets")));
  post.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
  QJsonObject fields{{"name", name.trimmed()}, {"content_type", "folder"}, {"parent_id", folder_.isEmpty() ? user_ : folder_}}; // json-boundary: HTTP POST body
  // Inside a project the server makes a directory of its folder, not a folder row.
  if (!project_.isEmpty()) { fields.insert("project_id", project_); }
  if (rows_) {
    send("REST", "/api/assets", fields, [this](nodetool::Result<QJsonValue> result) { // json-boundary: REST body
      if (!result) { error_ = tr("Could not create the folder (%1).").arg(QString::fromStdString(result.error().message)); emit changed(); return; }
      list();
    });
    return;
  }
  auto *reply = network_.post(post, QJsonDocument(fields).toJson(QJsonDocument::Compact)); // json-boundary: HTTP POST body
  const auto epoch = epoch_;
  connect(reply, &QNetworkReply::finished, this, [this, reply, epoch] {
    reply->deleteLater();
    if (epoch != epoch_) { return; }
    const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    if (reply->error() != QNetworkReply::NoError || status < 200 || status >= 300) {
      error_ = tr("Could not create the folder (HTTP %1).").arg(status);
      emit changed();
      return;
    }
    list();
  });
}
void LibraryBrowser::moveAsset(const QString &id, const QString &parentId) {
  if (!configured() || id.isEmpty() || id == parentId) { return; }
  if (rows_) {
    send("POST", "assets.update", {{"id", id}, {"parent_id", parentId.isEmpty() ? user_ : parentId}}, [this](nodetool::Result<QJsonValue> result) { // json-boundary: tRPC wire value
      if (!result) { error_ = tr("Could not move the asset (%1).").arg(QString::fromStdString(result.error().message)); emit changed(); return; }
      list();
    });
    return;
  }
  QNetworkRequest post = request(origin_.resolved(QUrl("/trpc/assets.update")));
  post.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
  // An empty parent moves the asset to the home folder, the server's default.
  auto *reply = network_.post(post, QJsonDocument(QJsonObject{{"id", id}, {"parent_id", parentId.isEmpty() ? user_ : parentId}}).toJson(QJsonDocument::Compact)); // json-boundary: HTTP tRPC POST body
  const auto epoch = epoch_;
  connect(reply, &QNetworkReply::finished, this, [this, reply, epoch] {
    reply->deleteLater();
    if (epoch != epoch_) { return; }
    const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    if (reply->error() != QNetworkReply::NoError || status != 200) {
      error_ = tr("Could not move the asset (HTTP %1).").arg(status);
      emit changed();
      return;
    }
    list();
  });
}
QString LibraryBrowser::mediaType(const QVariantMap &asset) const {
  const auto type = asset.value("content_type").toString();
  const auto name = asset.value("name").toString().toLower();
  if (type.toLower().startsWith("model/") || name.endsWith(".glb") || name.endsWith(".gltf")) { return "model3d"; }
  for (const auto &kind : {QStringLiteral("image"), QStringLiteral("video"), QStringLiteral("audio")}) {
    if (type.startsWith(kind + '/')) { return kind; }
  }
  return {};
}
QUrl LibraryBrowser::mediaUrl(const QString &path) const {
  if (path.isEmpty() || origin_.isEmpty()) { return {}; }
  return origin_.resolved(QUrl(path));
}
}
namespace nodetool::node_editor {
void LibraryBrowser::dragAsset(const QVariantMap &asset) {
  const auto id = asset.value("id").toString();
  if (id.isEmpty() || asset.value("content_type") == "folder" || dragging_) { return; }
  dragging_ = true;
  emit dragStarted(id);
  const auto payload = QJsonDocument(QJsonObject{{"type", "asset"}, {"payload", QJsonObject::fromVariantMap(asset)}}).toJson(QJsonDocument::Compact); // json-boundary: QMimeData drag payload encode
  // QDrag::exec runs a nested event loop, so it starts after the QML handler returns.
  QTimer::singleShot(0, this, [this, payload, id] {
    auto mime = std::make_unique<QMimeData>();
    mime->setData("application/x-nodetool-drag", payload);
    mime->setData("application/x-nodetool-asset", id.toUtf8());
    QDrag drag(this);
    drag.setMimeData(mime.release());  // QDrag owns the mime data from here.
    drag.exec(Qt::CopyAction, Qt::CopyAction);
    dragging_ = false;
  });
}
}
