#include "ResourcePickerController.h"
#ifdef QT_GUI_LIB
#include <QFontDatabase>
#include <QGuiApplication>
#endif
#include <QJsonArray> // json-boundary: tRPC and REST wire values
#include <QJsonDocument> // json-boundary: list query and row bodies
#include <QJsonObject> // json-boundary: tRPC and REST wire values
#include <QPointer>
#include <QSet>
#include <algorithm>
#include <mutex>
#include <optional>
#include <stop_token>
#include <utility>
#include "../host/EditorHost.h"
#include "../host/HostCall.h"
#include "../host/RowJson.h"
#include <nodetool/app_host/services.h>
namespace nodetool::node_editor {
namespace {
// Missing and forbidden targets are both unavailable to this caller. Unauthorized is a sign-in
// problem, so it surfaces as an error.
bool unavailable(const nodetool::Error& error) {
 return error.code == nodetool::Errc::NotFound || error.code == nodetool::Errc::NotGranted;
}

bool hasValidEntityMarker(const QJsonObject& asset) { // json-boundary: asset row
 const auto marker = asset.value(QLatin1String("metadata")).toObject().value(QLatin1String("nodetool_entity")).toObject();
 const auto kind = marker.value(QLatin1String("kind")).toString();
 return kind == QLatin1String("character") || kind == QLatin1String("location") ||
        kind == QLatin1String("style") || kind == QLatin1String("prop");
}

// Shared between the async Rows::listPage forward chain and the completion stop callback
// so cancellation reaches whichever page operation is currently in flight.
struct LocalResourceSearch {
 std::shared_ptr<nodetool::rows::Rows> rows;
 nodetool::Completion<QJsonValue> completion;
 QJsonObject baseQuery; // json-boundary: list query
 QString needle;
 bool entityOnly = false;
 QSet<QString> seenCursors;
 QSet<QString> seenIds;
 // Guards activeCancel across worker completion threads and caller stop-token threads.
 std::mutex mutex;
 std::function<void()> activeCancel;
 std::optional<std::stop_callback<std::function<void()>>> stopCb;
};

void fetchLocalResourceSearchPage(const std::shared_ptr<LocalResourceSearch>& state, const QString& cursor) {
 if (state->completion.stopToken().stop_requested()) {
  state->completion.complete(nodetool::Error{nodetool::Errc::Cancelled, "cancelled", {}});
  return;
 }
 QJsonObject listQuery = state->baseQuery; // json-boundary: list query
 if (!cursor.isEmpty()) { listQuery.insert(QStringLiteral("cursor"), cursor); }
 nodetool::rows::ListOptions options;
 options.rawQueryJson = QJsonDocument(listQuery).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
 auto call = state->rows->listPage(nodetool::rows::Kind::Asset, std::move(options))
                 .forward([state](nodetool::Result<nodetool::rows::RowPage> page) mutable {
                  {
                   std::lock_guard lock(state->mutex);
                   state->activeCancel = {};
                  }
                  if (!page) { state->completion.complete(page.error()); return; }
                  auto assets = rowjson::assets(page.value());
                  if (!assets) { state->completion.complete(assets.error()); return; }
                  QJsonArray filtered; // json-boundary: asset rows
                  for (const auto& entry : assets.value()) {
                   const auto asset = entry.toObject();
                   const auto id = asset.value(QLatin1String("id")).toString();
                   if (!id.isEmpty() && state->seenIds.contains(id)) { continue; }
                   if (state->entityOnly && !hasValidEntityMarker(asset)) { continue; }
                   if (!state->needle.isEmpty()) {
                    const auto assetName = asset.value(QLatin1String("name")).toString();
                    const auto entityName = asset.value(QLatin1String("metadata")).toObject()
                                                .value(QLatin1String("nodetool_entity")).toObject()
                                                .value(QLatin1String("name")).toString();
                    if (!assetName.contains(state->needle, Qt::CaseInsensitive) &&
                        !entityName.contains(state->needle, Qt::CaseInsensitive)) {
                     continue;
                    }
                   }
                   if (!id.isEmpty()) { state->seenIds.insert(id); }
                   filtered.append(asset);
                  }
                  QString nextCursor = page.value().hasMore
                                           ? QString::fromStdString(page.value().nextCursor)
                                           : QString();
                  if (!nextCursor.isEmpty() && state->seenCursors.contains(nextCursor)) {
                   nextCursor.clear();
                  }
                  if (filtered.isEmpty() && !nextCursor.isEmpty() && !state->completion.stopToken().stop_requested()) {
                   state->seenCursors.insert(nextCursor);
                   fetchLocalResourceSearchPage(state, nextCursor);
                   return;
                  }
                  state->completion.complete(QJsonValue(QJsonObject{
                      {QStringLiteral("assets"), filtered},
                      {QStringLiteral("next_cursor"), nextCursor.isEmpty() ? QJsonValue::Null : QJsonValue(nextCursor)}
                  })); // json-boundary: asset rows
                 });
 {
  std::lock_guard lock(state->mutex);
  state->activeCancel = [call] {
   if (auto live = call.lock()) { live->cancel(false); }
  };
 }
 if (state->completion.stopToken().stop_requested()) {
  std::function<void()> cancelNow;
  {
   std::lock_guard lock(state->mutex);
   cancelNow = std::exchange(state->activeCancel, {});
  }
  if (cancelNow) { cancelNow(); }
 }
}

nodetool::Op<QJsonValue> localResourceSearch(std::shared_ptr<nodetool::rows::Rows> rows, const QJsonObject& input) { // json-boundary: tRPC query input
 auto state = std::make_shared<LocalResourceSearch>();
 state->rows = std::move(rows);
 state->needle = input.value(QLatin1String("query")).toString().trimmed();
 state->entityOnly = input.value(QLatin1String("kind")).toString() == QLatin1String("entity");
 QJsonObject baseQuery{{"page_size", std::max(1, input.value(QLatin1String("page_size")).toInt(200))}}; // json-boundary: list query
 if (!input.value(QLatin1String("project_id")).toString().isEmpty()) {
  baseQuery.insert(QStringLiteral("project_id"), input.value(QLatin1String("project_id")));
 }
 const QString contentType = input.value(QLatin1String("content_type")).toString();
 if (!contentType.isEmpty()) {
  baseQuery.insert(QStringLiteral("content_type"), contentType);
 } else if (state->entityOnly) {
  baseQuery.insert(QStringLiteral("content_type"), QStringLiteral("image"));
 }
 if (input.value(QLatin1String("favorite")).toBool()) {
  baseQuery.insert(QStringLiteral("favorite"), true);
 }
 state->baseQuery = std::move(baseQuery);
 const QString initialCursor = input.value(QLatin1String("cursor")).toString();
 if (!initialCursor.isEmpty()) { state->seenCursors.insert(initialCursor); }
 auto op = state->completion.operation();
 std::weak_ptr<LocalResourceSearch> weakState = state;
 state->stopCb.emplace(state->completion.stopToken(), std::function<void()>([weakState] {
  if (auto live = weakState.lock()) {
   std::function<void()> cancelNow;
   {
    std::lock_guard lock(live->mutex);
    cancelNow = std::exchange(live->activeCancel, {});
   }
   if (cancelNow) { cancelNow(); }
  }
 }));
 fetchLocalResourceSearchPage(state, initialCursor);
 return op;
}
} // namespace
ResourcePickerController::ResourcePickerController(QObject* parent) : QObject(parent) {}
void ResourcePickerController::cancel(const QString& key) {
 m_serials.remove(key);
 m_tasks.remove(key);
 m_pending.remove(key);
}
void ResourcePickerController::expectHost(bool coming) {
 m_hostComing = coming;
 if (!coming) { failWaiting(tr("Connect to a server to choose a resource")); }
}
void ResourcePickerController::failWaiting(const QString& message) {
 m_hostComing = false;
 const auto pending = std::exchange(m_pending, {});
 for (auto it = pending.cbegin(); it != pending.cend(); ++it) { emit failed(it.key(), message); }
}
QJsonObject ResourcePickerController::localFontsReply() {
 static const QStringList bundled{
     QStringLiteral("Inter"),
     QStringLiteral("Space Grotesk"),
     QStringLiteral("Bebas Neue"),
     QStringLiteral("Playfair Display"),
     QStringLiteral("Lora"),
     QStringLiteral("JetBrains Mono")
 };
 QJsonArray fonts; // json-boundary: fonts.list entries
 QSet<QString> seen;
 for (const QString& family : bundled) {
  seen.insert(family);
  fonts.append(QJsonObject{
      {QStringLiteral("name"), family},
      {QStringLiteral("source"), QStringLiteral("bundled")},
      {QStringLiteral("portable"), true}
  });
 }
#ifdef QT_GUI_LIB
 if (QGuiApplication::instance() != nullptr) {
  QStringList systemFamilies = QFontDatabase::families();
  std::sort(systemFamilies.begin(), systemFamilies.end(), [](const QString& a, const QString& b) {
   return a.compare(b, Qt::CaseInsensitive) < 0;
  });
  for (const QString& family : systemFamilies) {
   if (family.isEmpty() || family.startsWith(QLatin1Char('.')) || seen.contains(family)) { continue; }
   seen.insert(family);
   fonts.append(QJsonObject{
       {QStringLiteral("name"), family},
       {QStringLiteral("source"), QStringLiteral("system")},
       {QStringLiteral("portable"), false}
   });
  }
 }
#endif
 return QJsonObject{{QStringLiteral("fonts"), fonts}}; // json-boundary: fonts.list reply
}

void ResourcePickerController::setHost(const std::shared_ptr<EditorHost>& host) {
 if (!host) { setServices(nullptr, {}); return; }
 std::weak_ptr<EditorHost> weak = host;
 setServices(host->rows(), [weak](const QByteArray& method, const QString& name, const QJsonObject& input) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC and REST wire values
  auto live = weak.lock();
  if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
  if (live->isLocal()) {
   if (method == "GET" && name == QLatin1String("fonts.list")) {
    nodetool::Completion<QJsonValue> completion;
    auto op = completion.operation();
    completion.complete(QJsonValue(localFontsReply()));
    return op;
   }
   if (method == "GET" && name == QLatin1String("applications.list") && hasDaemon(live)) {
    return daemonCallJson(live, QStringLiteral("rows.list"), QJsonObject{{"kind", "application"}}); // json-boundary: daemon RPC params
   }
   if (method == "GET" && name == QLatin1String("assets.search") && live->rows()) {
    return localResourceSearch(live->rows(), input);
   }
   if (method == "GET" && (name == QLatin1String("models.imageByProvider") || name == QLatin1String("models.videoByProvider"))) {
    const auto providers = live->app().services() ? live->app().services()->providers() : nullptr;
    if (!providers) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "providers unavailable", {}}); }
    const std::string inputJson = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: sidecar RPC input
    nodetool::Completion<QJsonValue> completion;
    auto op = completion.operation();
    auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
    auto call = providers->call(name.toStdString(), inputJson, false)
                    .forward([completion, stopCall](nodetool::Result<std::string> reply) mutable {
                     if (!reply) { completion.complete(reply.error()); return; }
                     const auto doc = QJsonDocument::fromJson(QByteArray::fromStdString(reply.value())); // json-boundary: sidecar RPC reply
                     if (doc.isArray()) { completion.complete(QJsonValue(doc.array())); }
                     else if (doc.isObject()) { completion.complete(QJsonValue(doc.object())); }
                     else { completion.complete(QJsonValue(QJsonArray{})); }
                    });
    stopCall->emplace(completion.stopToken(), std::function<void()>([call] {
     if (auto state = call.lock()) { state->cancel(false); }
    }));
    return op;
   }
   if (method == "REST" && name == QLatin1String("/api/assets") && hasDaemon(live)) {
    QJsonObject params{{"name", input.value("name")}, {"parentId", input.value("parent_id")}}; // json-boundary: daemon RPC params
    if (!input.value("project_id").toString().isEmpty()) { params.insert("projectId", input.value("project_id")); }
    return daemonCallJson(live, QStringLiteral("assets.createFolder"), params);
   }
   return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "not available in local mode", {}});
  }
  if (method == "GET") { return live->rpc().query(name, input); }
  if (method == "POST") { return live->rpc().mutate(name, input); }
  nodetool::Completion<QJsonValue> completion;
  auto op = completion.operation();
  // Maps the REST body to JSON on the completing thread. A cancelled key or a replaced host
  // drops the Task, which stops `completion`, and the stop cancels the REST call.
  auto stopRest = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
  auto rest = live->rpc().rest("POST", name, QJsonDocument(input).toJson(QJsonDocument::Compact)).forward([completion, stopRest](nodetool::Result<QByteArray> body) mutable { // json-boundary: REST body
   if (!body) { completion.complete(body.error()); }
   else { completion.complete(QJsonValue(QJsonDocument::fromJson(body.value()).object())); } // json-boundary: REST body
  });
  stopRest->emplace(completion.stopToken(), std::function<void()>([rest] {
   if (auto state = rest.lock()) { state->cancel(false); }
  }));
  return op;
 });
}
void ResourcePickerController::setServices(std::shared_ptr<nodetool::rows::Rows> rows, Call call) {
 const auto keys = m_serials.keys(); for (const auto& key : keys) { m_serials.remove(key); m_tasks.remove(key); }
 // A Connect sends a null host and then the new one: only the drop of live services clears,
 // so an open edit closes once.
 const bool hadServices = m_rows && m_call;
 m_rows = std::move(rows); m_call = std::move(call);
 if (hadServices) { emit cleared(); }
 if (!m_rows || !m_call) { return; }
 m_hostComing = false;
 const auto pending = std::exchange(m_pending, {});
 for (const auto& run : pending) { run(); }
}
bool ResourcePickerController::ready(const QString& key, std::function<void()> retry) {
 cancel(key);
 if (key.isEmpty()) { emit failed(key, tr("Connect to a server to choose a resource")); return false; }
 if (!m_rows || !m_call) {
  // A list or check asked for while a host opens runs when setHost delivers it.
  if (retry && m_hostComing) { m_pending.insert(key, std::move(retry)); }
  else { emit failed(key, tr("Connect to a server to choose a resource")); }
  return false;
 }
 return true;
}
template<class T> void ResourcePickerController::run(const QString& key, nodetool::Op<T> op, std::function<void(nodetool::Result<T>)> done) {
 const auto serial = ++m_next; m_serials.insert(key, serial);
 auto task = std::make_shared<nodetool::Task>();
 m_tasks.insert(key, task);
 *task = std::move(op).then(m_receiver, [self = QPointer(this), key, serial, done = std::move(done)](nodetool::Result<T> result) {
  if (!self || self->m_serials.value(key) != serial) { return; }
  // Dropping the task destroys this callback, so its captures move out first.
  const auto owner = self.data();
  const auto finish = done;
  const auto current = key;
  owner->m_serials.remove(current); owner->m_tasks.remove(current);
  finish(std::move(result));
 });
}
void ResourcePickerController::query(const QString& key, const QString& procedure, const QJsonObject& input, std::function<void(QJsonObject, int)> done) { // json-boundary: tRPC wire values
 if (!ready(key, [this, key, procedure, input, done] { query(key, procedure, input, done); })) { return; }
 run<QJsonValue>(key, m_call("GET", procedure, input), [this, key, done = std::move(done)](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire value
  if (!data && unavailable(data.error())) { done({}, 404); return; }
  if (!data || (!data.value().isObject() && !data.value().isArray())) {
   emit failed(key, tr("Could not load resources (%1). Retry after checking the server.").arg(data ? tr("invalid reply") : QString::fromStdString(data.error().message)));
   return;
  }
  done(data.value().isArray() ? QJsonObject{{"models", data.value()}} : data.value().toObject(), 200); // json-boundary: tRPC wire value
 });
}
void ResourcePickerController::workflows(const QString& key, const QString& cursor) {
 if (!ready(key, [this, key, cursor] { workflows(key, cursor); })) { return; }
 nodetool::rows::ListOptions options;
 options.limit = 100;
 options.cursor = cursor.toStdString();
 run<nodetool::rows::RowPage>(key, m_rows->listPage(nodetool::rows::Kind::Workflow, std::move(options)), [this, key, cursor](nodetool::Result<nodetool::rows::RowPage> page) {
  const auto workflows = page ? rowjson::workflows(page.value()) : nodetool::Result<QJsonArray>(page.error());
  if (!page) { emit failed(key, tr("Could not load workflows (%1). Retry after checking the server.").arg(QString::fromStdString(page.error().message))); return; }
  if (!workflows) { emit failed(key, tr("Server returned an invalid workflow page")); return; }
  const auto next = QString::fromStdString(page.value().nextCursor);
  if (!cursor.isEmpty() && cursor == next) { emit failed(key, tr("Server repeated its workflow page cursor")); return; }
  QVariantList rows;
  for (const auto& entry : workflows.value()) {
   const auto row = entry.toObject();
   if (row.value("id").toString().isEmpty() || !row.value("name").isString()) { emit failed(key, tr("Server returned an invalid workflow row")); return; }
   rows.append(QVariantMap{{"id", row.value("id").toString()}, {"name", row.value("name").toString()}});
  }
  emit listed(key, rows, next);
 });
}
void ResourcePickerController::collections(const QString& key) {
 query(key, "collections.list", {}, [this, key](QJsonObject data, int status) { // json-boundary: tRPC wire value
  if (status != 200 || !data.value("collections").isArray()) { emit failed(key, tr("Server returned an invalid collection list")); return; }
  QVariantList rows;
  for (const auto& entry : data.value("collections").toArray()) {
   const auto row = entry.toObject();
   if (row.value("name").toString().isEmpty()) { emit failed(key, tr("Server returned an invalid collection name")); return; }
   rows.append(QVariantMap{{"name", row.value("name").toString()}, {"count", row.value("count").toVariant()}});
  }
  emit collectionsListed(key, rows);
 });
}
void ResourcePickerController::applications(const QString& key) {
 query(key, "applications.list", {}, [this, key](QJsonObject data, int status) { // json-boundary: tRPC wire value
  // query() wraps an array result as {"models": [...]}.
  if (status != 200 || !data.value("models").isArray()) { emit failed(key, tr("Server returned an invalid app list")); return; }
  QVariantList rows;
  for (const auto& entry : data.value("models").toArray()) {
   const auto row = entry.toObject();
   if (row.value("id").toString().isEmpty() || !row.value("name").isString()) { emit failed(key, tr("Server returned an invalid app row")); return; }
   rows.append(QVariantMap{{"id", row.value("id").toString()}, {"name", row.value("name").toString()}});
  }
  emit listed(key, rows, QString{});
 });
}
void ResourcePickerController::verifyWorkflow(const QString& key, const QString& id) {
 if (id.isEmpty()) { cancel(key); emit verified(key, id, false); return; }
 if (!ready(key, [this, key, id] { verifyWorkflow(key, id); })) { return; }
 run<nodetool::Bytes>(key, m_rows->get(nodetool::rows::Kind::Workflow, id.toStdString()), [this, key, id](nodetool::Result<nodetool::Bytes> row) {
  if (!row && unavailable(row.error())) { emit verified(key, id, false); return; }
  if (!row) { emit failed(key, tr("Could not check the workflow (%1). Retry after checking the server.").arg(QString::fromStdString(row.error().message))); return; }
  const auto view = row.value().view();
  const auto text = QByteArray(reinterpret_cast<const char*>(view.data()), qsizetype(view.size()));
  if (text.trimmed() == "null") { emit verified(key, id, false); return; }
  if (QJsonDocument::fromJson(text).object().value("id").toString().isEmpty()) { emit failed(key, tr("Server returned an invalid workflow reference")); return; } // json-boundary: workflow row
  emit verified(key, id, true);
 });
}
struct ResourcePickerController::RemainingPages {
    QString key;
    QString kind;
    QString projectId;
    QJsonArray accumulated; // json-boundary: resource rows
    QSet<QString> seenIds;
    QSet<QString> seenCursors;
    std::function<void(const QJsonArray&)> accept;
};

void ResourcePickerController::remainingFolderPage(std::shared_ptr<RemainingPages> state, const QString& cursor) {
    QJsonObject input{{"content_type", "folder"}, {"project_id", state->projectId}}; // json-boundary: list query
    if (!cursor.isEmpty()) { input.insert(QStringLiteral("cursor"), cursor); }
    nodetool::rows::ListOptions options;
    options.rawQueryJson = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
    const QString key = state->key;
    run<nodetool::rows::RowPage>(key, m_rows->listPage(nodetool::rows::Kind::Asset, std::move(options)),
                                 [this, state = std::move(state)](nodetool::Result<nodetool::rows::RowPage> page) mutable {
        const auto assets = page ? rowjson::assets(page.value()) : nodetool::Result<QJsonArray>(page.error());
        if (!page) {
            emit failed(state->key, tr("Could not load resources (%1). Retry after checking the server.")
                                        .arg(QString::fromStdString(page.error().message)));
            return;
        }
        if (!assets) {
            emit failed(state->key, tr("Server returned an invalid resource list"));
            return;
        }
        for (const auto& entry : assets.value()) {
            const auto id = entry.toObject().value(QLatin1String("id")).toString();
            if (!id.isEmpty() && state->seenIds.contains(id)) { continue; }
            if (!id.isEmpty()) { state->seenIds.insert(id); }
            state->accumulated.append(entry);
        }
        const QString next = page.value().hasMore ? QString::fromStdString(page.value().nextCursor) : QString();
        if (!next.isEmpty()) {
            if (state->seenCursors.contains(next)) {
                emit failed(state->key, tr("Server repeated its resource page cursor"));
                return;
            }
            state->seenCursors.insert(next);
            remainingFolderPage(std::move(state), next);
            return;
        }
        state->accept(state->accumulated);
    });
}

void ResourcePickerController::remainingEntityPage(std::shared_ptr<RemainingPages> state, const QString& cursor) {
    QJsonObject input{{"query", ""}, {"page_size", 200}, {"project_id", state->projectId}, {"kind", "entity"}}; // json-boundary: tRPC query input
    if (!cursor.isEmpty()) { input.insert(QStringLiteral("cursor"), cursor); }
    const QString key = state->key;
    run<QJsonValue>(key, m_call("GET", QStringLiteral("assets.search"), input),
                    [this, state = std::move(state)](nodetool::Result<QJsonValue> data) mutable { // json-boundary: tRPC wire value
        if (!data || !data.value().isObject()) {
            emit failed(state->key, tr("Could not load resources (%1). Retry after checking the server.")
                                        .arg(data ? tr("invalid reply") : QString::fromStdString(data.error().message)));
            return;
        }
        const auto obj = data.value().toObject();
        if (!obj.value(QLatin1String("assets")).isArray()) {
            emit failed(state->key, tr("Server returned an invalid resource list"));
            return;
        }
        for (const auto& entry : obj.value(QLatin1String("assets")).toArray()) {
            const auto id = entry.toObject().value(QLatin1String("id")).toString();
            if (!id.isEmpty() && state->seenIds.contains(id)) { continue; }
            if (!id.isEmpty()) { state->seenIds.insert(id); }
            state->accumulated.append(entry);
        }
        QString next = obj.value(QLatin1String("next_cursor")).toString();
        if (next.isEmpty()) { next = obj.value(QLatin1String("next")).toString(); }
        if (!next.isEmpty()) {
            if (state->seenCursors.contains(next)) {
                emit failed(state->key, tr("Server repeated its resource page cursor"));
                return;
            }
            state->seenCursors.insert(next);
            remainingEntityPage(std::move(state), next);
            return;
        }
        state->accept(state->accumulated);
    });
}

void ResourcePickerController::remaining(const QString& key, const QString& kind, const QString& projectId) {
    if (kind != "font" && kind != "folder" && kind != "entity" && kind != "entity_list") {
        emit failed(key, tr("Unsupported resource picker"));
        return;
    }
    const auto accept = [this, key, kind](const QJsonArray& entries) { // json-boundary: resource rows
        QVariantList rows;
        for (const auto& entry : entries) {
            auto row = entry.toObject();
            if (kind == "entity" || kind == "entity_list") {
                const auto asset = row;
                row = asset.value("metadata").toObject().value("nodetool_entity").toObject();
                const QSet<QString> kinds{"character", "location", "style", "prop"};
                if (!kinds.contains(row.value("kind").toString())) {
                    continue;
                }
                row.insert("type", "entity");
                row.insert("id", asset.value("id"));
                row.insert("project_id", asset.value("project_id").toString("default"));
                row.insert("created_at", asset.value("created_at"));
                const auto referenceId = row.value("reference_asset_id").toString(asset.value("id").toString());
                row.insert("reference_images", QJsonArray{QJsonObject{{"type", "image"}, {"asset_id", referenceId}, {"uri", "asset://" + referenceId}}}); // json-boundary: QML entity reference payload
                row.remove("reference_asset_id");
                for (const auto& nullable : {"voice_id", "lora", "palette"}) {
                    if (!row.contains(nullable)) {
                        row.insert(nullable, QJsonValue::Null); // json-boundary: QML entity reference payload
                    }
                }
            }
            if (!row.value("name").isString() || (kind != "font" && row.value("id").toString().isEmpty())) {
                emit failed(key, tr("Server returned an invalid resource row"));
                return;
            }
            rows.append(row.toVariantMap());
        }
        emit remainingListed(key, rows);
    };
    if (kind == "font") {
        query(key, QStringLiteral("fonts.list"), {}, [this, key, accept](QJsonObject data, int status) { // json-boundary: tRPC wire value
            if (status != 200 || !data.value("fonts").isArray()) {
                emit failed(key, tr("Server returned an invalid resource list"));
                return;
            }
            accept(data.value("fonts").toArray());
        });
        return;
    }
    if (!ready(key, [this, key, kind, projectId] { remaining(key, kind, projectId); })) { return; }
    // Shared across sequential UI-thread page callbacks until pagination finishes or is cancelled.
    auto state = std::make_shared<RemainingPages>();
    state->key = key;
    state->kind = kind;
    state->projectId = projectId;
    state->accept = accept;
    if (kind == "folder") {
        // Folders are a plain asset list, which Rows serves.
        remainingFolderPage(std::move(state), {});
        return;
    }
    remainingEntityPage(std::move(state), {});
}

void ResourcePickerController::mediaConstraints(const QString& key, bool video, const QString& provider, const QString& id) {
    query(key, video ? "models.videoByProvider" : "models.imageByProvider", {{"provider", provider}}, [this, key, id](QJsonObject data, int) { // json-boundary: tRPC wire value
        for (const auto& entry : data.value("models").toArray()) {
            const auto row = entry.toObject();
            if (row.value("id") == id) {
                emit constraintsListed(key, row.toVariantMap());
                return;
            }
        }
        emit constraintsListed(key, {});
    });
}

void ResourcePickerController::createFolder(const QString& key, const QString& parentId, const QString& name) {
    if (name.trimmed().isEmpty()) { cancel(key); emit failed(key, tr("Connect to a server and enter a folder name")); return; }
    if (!ready(key)) { return; }
    const QJsonObject fields{{"parent_id", parentId}, {"content_type", "folder"}, {"name", name}}; // json-boundary: REST POST /api/assets body
    run<QJsonValue>(key, m_call("REST", QStringLiteral("/api/assets"), fields), [this, key](nodetool::Result<QJsonValue> created) { // json-boundary: REST body
        if (!created || created.value().toObject().value("id").toString().isEmpty()) {
            emit failed(key, tr("Could not create folder. Check the server and retry."));
            return;
        }
        emit folderCreated(key);
    });
}

void ResourcePickerController::verifyAsset(const QString& key, const QString& id) {
    if (!ready(key, [this, key, id] { verifyAsset(key, id); })) { return; }
    run<nodetool::Bytes>(key, m_rows->get(nodetool::rows::Kind::Asset, id.toStdString()), [this, key, id](nodetool::Result<nodetool::Bytes> row) {
        // Only a missing or hidden row is a missing asset. A transport or auth error is retryable.
        if (!row && !unavailable(row.error())) {
            emit failed(key, tr("Could not check the asset (%1). Retry after checking the server.").arg(QString::fromStdString(row.error().message)));
            return;
        }
        const auto asset = row ? rowjson::asset(row.value()) : nodetool::Result<QJsonObject>(row.error());
        emit verified(key, id, asset && asset.value().value("id") == id);
    });
}

}
