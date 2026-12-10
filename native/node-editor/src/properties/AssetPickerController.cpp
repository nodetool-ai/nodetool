#include "AssetPickerController.h"
#include <QFileInfo>
#include <QJsonArray> // json-boundary: asset rows
#include <QJsonDocument> // json-boundary: list query and upload reply
#include <QJsonObject> // json-boundary: asset rows
#include <QMimeDatabase>
#include <QTimer>
#include <QUrlQuery>
#include <memory>
#include <optional>
#include <stop_token>
#include <utility>
#include "../host/EditorHost.h"
#include "../host/HostCall.h"
#include "../host/RowJson.h"
namespace nodetool::node_editor {
AssetPickerController::AssetPickerController(QObject* parent) : QObject(parent) {}
void AssetPickerController::cancel(const QString& key) {
 m_serials.remove(key);
 m_tasks.remove(key);
 m_pending.remove(key);
}
quint64 AssetPickerController::begin(const QString& key) { cancel(key); const auto serial = ++m_next; m_serials.insert(key, serial); return serial; }
void AssetPickerController::expectHost(bool coming) {
 m_hostComing = coming;
 if (!coming) { failWaiting(tr("Connect to a server to choose media")); }
}
void AssetPickerController::failWaiting(const QString& message) {
 m_hostComing = false;
 const auto pending = std::exchange(m_pending, {});
 for (auto it = pending.cbegin(); it != pending.cend(); ++it) { emit failed(it.key(), message); }
}
void AssetPickerController::wait(const QString& key, std::function<void()> retry) {
 if (m_hostComing) { m_pending.insert(key, std::move(retry)); return; }
 emit failed(key, tr("Connect to a server to choose media"));
}
bool AssetPickerController::current(const QString& key, quint64 serial) const { return m_serials.value(key) == serial; }
bool AssetPickerController::ready(const QString& key, const QString& kind) {
    if (key.isEmpty() || (kind != "image" && kind != "audio" && kind != "video" && kind != "asset" && kind != "document")) {
        emit failed(key, tr("Choose a supported media type"));
        return false;
    }
 return true;
}
void AssetPickerController::search(const QString& key, const QString& kind, const QString& text, const QString& cursor) {
 const auto serial = begin(key);
 if (!ready(key, kind)) { return; }
 // A search asked for before the host arrives runs when setRows delivers one.
 if (!m_rows) { wait(key, [this, key, kind, text, cursor] { search(key, kind, text, cursor); }); return; }
 searchRows(key, serial, kind, text, cursor);
}
void AssetPickerController::emitListed(const QString& key, const QString& kind, const QJsonArray& assets, const QString& next) {
 QVariantList rows;
 for (const auto& entry : assets) {
  const auto asset = entry.toObject();
  if (asset.value("id").toString().isEmpty() || ((kind == "asset" || kind == "document") ? asset.value("content_type").toString().isEmpty() || asset.value("content_type") == "folder" : !asset.value("content_type").toString().startsWith(kind + "/"))) {
   continue;
  }
  rows.append(asset.toVariantMap());
 }
 emit listed(key, rows, next);
}
void AssetPickerController::setHost(const std::shared_ptr<EditorHost>& host) {
 if (!host) { setRows(nullptr, {}, {}); return; }
 m_user = host->userId();
 std::weak_ptr<EditorHost> weak = host;
 setRows(host->rows(), [weak](const QString& procedure, const QJsonValue& input) -> nodetool::Op<QJsonValue> {
  auto live = weak.lock();
  if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
  if (live->isLocal() && procedure == QLatin1String("assets.search") && live->rows()) {
   const auto obj = input.toObject();
   const QString needle = obj.value(QLatin1String("query")).toString().trimmed();
   QJsonObject listQuery{{"page_size", 1000}}; // json-boundary: list query
   if (!obj.value(QLatin1String("content_type")).toString().isEmpty()) {
    listQuery.insert(QStringLiteral("content_type"), obj.value(QLatin1String("content_type")));
   }
   nodetool::rows::ListOptions options;
   options.rawQueryJson = QJsonDocument(listQuery).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
   nodetool::Completion<QJsonValue> completion;
   auto op = completion.operation();
   auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
   auto call = live->rows()->listPage(nodetool::rows::Kind::Asset, std::move(options))
                   .forward([completion, stopCall, needle](nodetool::Result<nodetool::rows::RowPage> page) mutable {
                    if (!page) { completion.complete(page.error()); return; }
                    auto assets = rowjson::assets(page.value());
                    if (!assets) { completion.complete(assets.error()); return; }
                    QJsonArray filtered; // json-boundary: asset rows
                    for (const auto& entry : assets.value()) {
                     const auto asset = entry.toObject();
                     if (needle.isEmpty() || asset.value(QLatin1String("name")).toString().contains(needle, Qt::CaseInsensitive)) {
                      filtered.append(asset);
                     }
                    }
                    completion.complete(QJsonValue(QJsonObject{{"assets", filtered}})); // json-boundary: tRPC wire response
                   });
   stopCall->emplace(completion.stopToken(), std::function<void()>([call] {
    if (auto state = call.lock()) { state->cancel(false); }
   }));
   return op;
  }
  return live->rpc().query(procedure, input);
 }, host->baseUrl(), [weak](const QString& filePath, const QJsonObject& json) -> nodetool::Op<QByteArray> { // json-boundary: REST multipart metadata
  return uploadAsset(weak.lock(), QStringLiteral("/api/assets"), filePath, json);
 });
}
void AssetPickerController::setRows(std::shared_ptr<nodetool::rows::Rows> rows, Query query, const QUrl& base, Upload upload) {
 // In-flight requests end. Queued ones stay, so the cleared() handlers can still cancel them.
 m_serials.clear(); m_tasks.clear();
 m_rows = std::move(rows); m_query = std::move(query); m_rowsBase = base; m_upload = std::move(upload);
 emit cleared();
 if (!m_rows) { return; }
 m_hostComing = false;
 const auto pending = std::exchange(m_pending, {});
 for (const auto& run : pending) { run(); }
}
void AssetPickerController::searchRows(const QString& key, quint64 serial, const QString& kind, const QString& text, const QString& cursor) {
 const auto finish = [self = QPointer(this), key, serial, kind](nodetool::Result<QJsonArray> assets, const QString& next) {
  if (!self || !self->current(key, serial)) { return; }
  self->m_tasks.remove(key); self->m_serials.remove(key);
  if (!assets) { emit self->failed(key, tr("Could not load assets (%1). Retry the search.").arg(QString::fromStdString(assets.error().message))); return; }
  self->emitListed(key, kind, assets.value(), next);
 };
 auto task = std::make_shared<nodetool::Task>();
 m_tasks.insert(key, task);
 // A plain list, which Rows serves on every backend, which Rows serves on every backend.
 const auto list = [this, task, kind, cursor, finish] {
  QJsonObject input{{"page_size", 100}}; // json-boundary: list query
  if (kind != "asset") { input.insert("content_type", kind); }
  if (!cursor.isEmpty()) { input.insert("cursor", cursor); }
  nodetool::rows::ListOptions options;
  options.rawQueryJson = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
  *task = m_rows->listPage(nodetool::rows::Kind::Asset, std::move(options)).then(m_receiver, [finish](nodetool::Result<nodetool::rows::RowPage> page) {
   if (!page) { finish(page.error(), {}); return; }
   finish(rowjson::assets(page.value()), QString::fromStdString(page.value().nextCursor));
  });
 };
 // An unfiltered list is the home folder only, so browsing any asset or
 // document searches the whole library with an empty query. A backend without
 // assets.search falls back to the list.
 const bool wholeLibrary = text.isEmpty() && (kind == "asset" || kind == "document");
 if (!m_query || (text.isEmpty() && !wholeLibrary)) { list(); return; }
 QJsonObject input{{"query", text}, {"page_size", 100}}; // json-boundary: tRPC query input
 if (kind != "asset") { input.insert("content_type", kind); }
 if (!cursor.isEmpty()) { input.insert("cursor", cursor); }
 *task = m_query("assets.search", input).then(m_receiver, [self = QPointer(this), key, serial, wholeLibrary, list, finish](nodetool::Result<QJsonValue> data) {
  const auto object = data ? data.value().toObject() : QJsonObject{};
  if (wholeLibrary && (!data || !object.value("assets").isArray())) {
   // The list replaces this task, so it starts after this reply returns.
   if (self && self->current(key, serial)) {
    QTimer::singleShot(0, self.data(), [self, key, serial, list] { if (self && self->current(key, serial)) { list(); } });
   }
   return;
  }
  if (!data) { finish(data.error(), {}); return; }
  if (!object.value("assets").isArray()) { finish(nodetool::Error{nodetool::Errc::Corrupt, "search reply has no assets", {}}, {}); return; }
  finish(object.value("assets").toArray(), object.value("next_cursor").toString());
 });
}
void AssetPickerController::describeRows(const QString& key, quint64 serial, const QString& id) {
 auto task = std::make_shared<nodetool::Task>();
 m_tasks.insert(key, task);
 *task = m_rows->get(nodetool::rows::Kind::Asset, id.toStdString()).then(m_receiver, [self = QPointer(this), key, serial](nodetool::Result<nodetool::Bytes> row) {
  if (!self || !self->current(key, serial)) { return; }
  self->m_tasks.remove(key); self->m_serials.remove(key);
  if (!row) { return; }
  auto asset = rowjson::asset(row.value());
  if (!asset) { return; }
  auto object = asset.value();
  if (!object.value("thumb_url").toString().isEmpty() && !self->m_rowsBase.isEmpty()) {
   object.insert("thumb_url", self->m_rowsBase.resolved(QUrl(object.value("thumb_url").toString())).toString());
  } else if (self->m_rowsBase.isEmpty()) {
   const QString contentType = object.value(QLatin1String("content_type")).toString();
   QString mediaKind;
   if (contentType.startsWith(QLatin1String("image/"))) { mediaKind = QStringLiteral("image"); }
   else if (contentType.startsWith(QLatin1String("video/"))) { mediaKind = QStringLiteral("video"); }
   else if (contentType.startsWith(QLatin1String("audio/"))) { mediaKind = QStringLiteral("audio"); }
   const QString assetId = object.value(QLatin1String("id")).toString();
   if (!assetId.isEmpty() && !mediaKind.isEmpty()) {
    QUrl preview(QStringLiteral("image://localasset/") + assetId);
    QUrlQuery query;
    query.addQueryItem(QStringLiteral("kind"), mediaKind);
    const QString rev = object.value(QLatin1String("updated_at")).toString();
    if (!rev.isEmpty()) { query.addQueryItem(QStringLiteral("v"), rev); }
    preview.setQuery(query);
    object.insert(QStringLiteral("thumb_url"), preview.toString());
   }
  }
  emit self->described(key, object.toVariantMap());
 });
}
void AssetPickerController::describe(const QString& key, const QString& id) {
    const auto serial = begin(key);
    if (!ready(key, "asset")) { return; }
    if (!m_rows) { wait(key, [this, key, id] { describe(key, id); }); return; }
    describeRows(key, serial, id);
}
void AssetPickerController::upload(const QString& key, const QString& kind, const QUrl& url, const QString& workflowId) {
 const auto serial = begin(key);
 if (!ready(key, kind)) { return; }
 if (!m_rows || !m_upload) { emit failed(key, tr("Connect to a server to upload media")); return; }
 if (!url.isLocalFile()) { emit failed(key, tr("Choose a local file to upload")); return; }
 const auto path = url.toLocalFile();
 const auto mime = QMimeDatabase{}.mimeTypeForFile(path).name();
 if (kind != "asset" && kind != "document" && !mime.startsWith(kind + "/")) {
  emit failed(key, tr("Choose an %1 file").arg(kind));
  return;
 }
 if (!QFileInfo(path).isReadable()) { emit failed(key, tr("Could not read the selected file")); return; }
 QJsonObject fields{{"name", QFileInfo(path).fileName()}, {"content_type", mime}, {"parent_id", m_user}}; // json-boundary: REST multipart metadata
 if (!workflowId.isEmpty()) { fields.insert("workflow_id", workflowId); }
 auto task = std::make_shared<nodetool::Task>();
 m_tasks.insert(key, task);
 *task = m_upload(path, fields).then(m_receiver, [self = QPointer(this), key, serial, kind](nodetool::Result<QByteArray> body) {
  if (!self || !self->current(key, serial)) { return; }
  self->m_tasks.remove(key); self->m_serials.remove(key);
  if (!body) { emit self->failed(key, tr("Upload failed (%1). Choose the file again to retry.").arg(QString::fromStdString(body.error().message))); return; }
  const auto asset = QJsonDocument::fromJson(body.value()).object(); // json-boundary: REST upload response
  const auto id = asset.value("id").toString();
  const auto type = asset.value("content_type").toString();
  if (id.isEmpty() || ((kind == "asset" || kind == "document") ? type.isEmpty() || type == "folder" : !type.startsWith(kind + "/"))) {
   emit self->failed(key, tr("Upload failed (invalid reply). Choose the file again to retry."));
   return;
  }
  emit self->uploaded(key, {{"type", kind}, {"asset_id", id}, {"uri", "asset://" + id}});
 });
}
}
