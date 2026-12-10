#include "AssetLibrary.h"
#include <QJsonArray>    // json-boundary: asset rows and AssetListModel boundary
#include <algorithm>
#include <functional>
#include <optional>
#include <stop_token>
#include <QJsonDocument> // json-boundary: list query and protocol JSON
#include <QJsonObject>   // json-boundary: tRPC wire values
#include <QPointer>
#include <QUrlQuery>
#include <nodetool/protocol/generated/assets_codecs.h>
#include <nodetool/rows/typed.h>
#include <nlohmann/json.hpp>
namespace nodetool::media {
namespace {
// The asset rows of a page, encoded as the server's AssetResponse.
nodetool::Result<QJsonArray> assetRows(const nodetool::rows::RowPage &page) { // json-boundary: asset rows
  auto decoded = nodetool::rows::decodeAssetPage(page);
  if (!decoded) { return decoded.error(); }
  QJsonArray out;
  for (const auto &asset : decoded.value().assets) {
    const auto text = nodetool::protocol::assets::toJson_AssetResponse(asset).dump();
    out.append(QJsonDocument::fromJson(QByteArray(text.data(), static_cast<qsizetype>(text.size()))).object()); // json-boundary: protocol JSON to Qt JSON
  }
  return out;
}
}
AssetLibrary::AssetLibrary(QObject *parent) : QObject(parent) {}
void AssetLibrary::setProject(const QString &projectId) {
  if (project_ == projectId) { return; }
  project_ = projectId;
  ++epoch_;
  tasks_.clear(); listTask_ = nodetool::Task{}; listing_ = false;
  // The breadcrumbs name folders of the previous project.
  folder_.clear(); crumbs_.clear(); error_.clear();
  model_.apply({}, true);
  emit changed();
  if (opened_ && !project_.isEmpty()) { refresh(); }
}
void AssetLibrary::setRows(std::shared_ptr<nodetool::rows::Rows> rows, Call call, const QString &userId) {
  if (!rows && !rows_) { return; }
  ++epoch_;
  tasks_.clear(); listTask_ = nodetool::Task{}; listing_ = false;
  rows_ = std::move(rows); call_ = std::move(call);
  if (rows_) { user_ = userId; }
  folder_.clear(); crumbs_.clear(); error_.clear(); relinkError_.clear();
  model_.apply({}, true);
  emit changed();
  if (opened_ && configured()) { refresh(); }
}
void AssetLibrary::send(const QByteArray &method, const QString &name, const QJsonObject &input, std::function<void(nodetool::Result<QJsonValue>)> done) { // json-boundary: tRPC and REST wire values
  if (!call_) { done(nodetool::Error{nodetool::Errc::Unsupported, "not available on this server", {}}); return; }
  const auto epoch = epoch_;
  // A finished task holds only its spent state.
  std::erase_if(tasks_, [](const nodetool::Task &task) { return !task.pending(); });
  tasks_.push_back(call_(method, name, input).then(receiver_, [self = QPointer(this), epoch, done = std::move(done)](nodetool::Result<QJsonValue> result) { // json-boundary: tRPC and REST wire values. NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.
    if (self && epoch == self->epoch_) { done(std::move(result)); }
  }));
}
void AssetLibrary::refresh() {
  // Without a host the list waits: setRows lists once a host arrives.
  opened_ = true;
  if (!configured()) { return; }
  if (crumbs_.isEmpty()) {
    // The server's home folder id is the user id. Without one, as on a local
    // server without accounts, the server lists the home folder by default.
    folder_ = user_;
    crumbs_ = {QVariantMap{{"id", user_}, {"name", tr("Assets")}}};
  }
  list();
}
void AssetLibrary::openFolder(const QString &id) {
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
void AssetLibrary::goUp() {
  if (crumbs_.size() < 2) { return; }
  openFolder(crumbs_[crumbs_.size() - 2].toMap()["id"].toString());
}
void AssetLibrary::list() {
  if (!rows_) { return; }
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
  // A new listing supersedes the one in flight, so its request stops.
  listTask_ = nodetool::Task{};
  if (global) {
    // Search has no Rows procedure; it goes to assets.search.
    if (!call_) { finish(nodetool::Error{nodetool::Errc::Unsupported, "not available on this server", {}}); return; }
    listTask_ = call_("GET", "assets.search", input).then(receiver_, [finish](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire value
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
    finish(assetRows(page.value()));
  });
}
void AssetLibrary::apply(QJsonArray assets, bool global) { // json-boundary: asset rows
    // Folders first, as in the web asset grid, then the newest asset first.
    auto rows = assets.toVariantList();
    if (global) {
      const auto search = search_.trimmed(), tag = tag_.trimmed();
      rows.removeIf([&](const QVariant &value) {
        const auto asset = value.toMap();
        if (!search.isEmpty() && !asset["name"].toString().contains(search, Qt::CaseInsensitive)) { return true; }
        const bool isFavorite = asset["favorite"].toBool() || asset["metadata"].toMap()["favorite"].toBool();
        if (favorites_ && !isFavorite) { return true; }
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
    if (!localPreviewProvider_.isEmpty()) {
      for (auto &value : rows) {
        auto asset = value.toMap();
        const auto id = asset.value("id").toString();
        const auto kind = mediaType(asset);
        if (id.isEmpty() || (kind != QLatin1String("image") && kind != QLatin1String("video") && kind != QLatin1String("audio"))) {
          continue;
        }
        if (asset.value("thumb_url").toString().isEmpty()) {
          QUrl url;
          url.setScheme(QStringLiteral("image"));
          url.setHost(localPreviewProvider_);
          url.setPath(QLatin1Char('/') + id);
          QUrlQuery query;
          query.addQueryItem(QStringLiteral("kind"), kind);
          auto version = asset.value("updated_at").toString();
          if (version.isEmpty()) { version = asset.value("created_at").toString(); }
          if (!version.isEmpty()) { query.addQueryItem(QStringLiteral("v"), version); }
          url.setQuery(query);
          const auto preview = url.toString();
          asset.insert(QStringLiteral("thumb_url"), preview);
          if (kind == QLatin1String("image") && asset.value("get_url").toString().isEmpty()) {
            asset.insert(QStringLiteral("get_url"), preview);
          }
          value = asset;
        }
      }
    }
    model_.apply(QJsonArray::fromVariantList(rows)); // json-boundary: native/media AssetListModel boundary
    emit changed();
}
void AssetLibrary::workspaceFilesChanged(const QString &workspaceId) {
  if (!configured() || crumbs_.isEmpty()) { return; }
  if (!workspaceId.isEmpty() && !projectWorkspace_.isEmpty() && workspaceId != projectWorkspace_) { return; }
  list();
}
void AssetLibrary::relink(const QString &id, const QUrl &file) {
  if (id.isEmpty() || !file.isLocalFile()) { return; }
  if (!configured()) { relinkError_ = tr("Connect to a server to relink files."); emit changed(); return; }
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
}
void AssetLibrary::filterChanged() {
  model_.apply({}, true);
  emit changed();
  if (configured() && !crumbs_.isEmpty()) { list(); }
}
void AssetLibrary::setSearchText(const QString &value) { if (search_ != value) { search_ = value; filterChanged(); } }
void AssetLibrary::setTypeFilter(const QString &value) {
  if (type_ == value || !QStringList{"", "image", "video", "audio", "folder", "other"}.contains(value)) { return; }
  type_ = value; filterChanged();
}
void AssetLibrary::setTagFilter(const QString &value) { if (tag_ != value) { tag_ = value; filterChanged(); } }
void AssetLibrary::setFavoritesOnly(bool value) { if (favorites_ != value) { favorites_ = value; filterChanged(); } }
void AssetLibrary::createFolder(const QString &name) {
  if (name.trimmed().isEmpty()) { return; }
  if (!configured()) { error_ = tr("Connect to a server to create folders."); emit changed(); return; }
  QJsonObject fields{{"name", name.trimmed()}, {"content_type", "folder"}, {"parent_id", folder_.isEmpty() ? user_ : folder_}}; // json-boundary: REST body
  // Inside a project the server makes a directory of its folder, not a folder row.
  if (!project_.isEmpty()) { fields.insert("project_id", project_); }
  send("REST", "/api/assets", fields, [this](nodetool::Result<QJsonValue> result) { // json-boundary: REST body
    if (!result) { error_ = tr("Could not create the folder (%1).").arg(QString::fromStdString(result.error().message)); emit changed(); return; }
    list();
  });
}
void AssetLibrary::moveAsset(const QString &id, const QString &parentId) {
  if (id.isEmpty() || id == parentId) { return; }
  if (!configured()) { error_ = tr("Connect to a server to move assets."); emit changed(); return; }
  send("POST", "assets.update", {{"id", id}, {"parent_id", parentId.isEmpty() ? user_ : parentId}}, [this](nodetool::Result<QJsonValue> result) { // json-boundary: tRPC wire value
    if (!result) { error_ = tr("Could not move the asset (%1).").arg(QString::fromStdString(result.error().message)); emit changed(); return; }
    list();
  });
}
QString AssetLibrary::mediaType(const QVariantMap &asset) const {
  const auto type = asset.value("content_type").toString();
  const auto name = asset.value("name").toString().toLower();
  if (type.toLower().startsWith("model/") || name.endsWith(".glb") || name.endsWith(".gltf")) { return "model3d"; }
  for (const auto &kind : {QStringLiteral("image"), QStringLiteral("video"), QStringLiteral("audio")}) {
    if (type.startsWith(kind + '/')) { return kind; }
  }
  return {};
}
QUrl AssetLibrary::mediaUrl(const QString &path) const {
  if (path.isEmpty()) { return {}; }
  const QUrl parsed(path);
  if (parsed.isValid() && (parsed.scheme() == QLatin1String("image") || parsed.scheme() == QLatin1String("file") ||
                           parsed.scheme() == QLatin1String("http") || parsed.scheme() == QLatin1String("https"))) {
    return parsed;
  }
  if (base_.isEmpty()) { return {}; }
  return base_.resolved(parsed);
}
void AssetLibrary::dragAsset(const QVariantMap &asset) {
  if (asset.value("id").toString().isEmpty() || asset.value("content_type") == "folder" || dragging_) { return; }
  dragging_ = true;
  emit dragRequested(asset);
}
}
