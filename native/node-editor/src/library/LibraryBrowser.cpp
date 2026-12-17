#include "LibraryBrowser.h"
#include <QDrag>
#include <QJsonArray>    // json-boundary: daemon asset search response
#include <QJsonDocument> // json-boundary: REST body and QMimeData JSON I/O
#include <QJsonObject>   // json-boundary: tRPC wire values and QMimeData JSON I/O
#include <QMimeData>
#include <QPointer>
#include <QSet>
#include <QTimer>
#include <algorithm>
#include <functional>
#include <mutex>
#include <optional>
#include <stop_token>
#include <utility>
#include "../host/EditorHost.h"
#include "../host/HostCall.h"
#include "../host/RowJson.h"

namespace nodetool::node_editor {
namespace {
// Shared between the async Rows::listPage forward chain and the completion stop callback
// so cancellation reaches whichever page operation is currently in flight.
struct LocalLibrarySearch {
  std::shared_ptr<nodetool::rows::Rows> rows;
  nodetool::Completion<QJsonValue> completion;
  QJsonObject baseQuery; // json-boundary: list query
  QString needle;
  QStringList tags;
  QSet<QString> seenCursors;
  QSet<QString> seenIds;
  // Guards activeCancel across worker completion threads and caller stop-token threads.
  std::mutex mutex;
  std::function<void()> activeCancel;
  std::optional<std::stop_callback<std::function<void()>>> stopCb;
};

bool matchesLocalLibraryAsset(const QJsonObject &asset, const LocalLibrarySearch &state) { // json-boundary: asset row
  if (!state.needle.isEmpty() && !asset.value(QLatin1String("name")).toString().contains(state.needle, Qt::CaseInsensitive)) {
    return false;
  }
  if (!state.tags.isEmpty()) {
    const auto ownTags = asset.value(QLatin1String("metadata")).toObject().value(QLatin1String("tags")).toVariant().toStringList();
    for (const auto &tag : state.tags) {
      if (!ownTags.contains(tag, Qt::CaseInsensitive)) { return false; }
    }
  }
  return true;
}

void fetchLocalLibrarySearchPage(const std::shared_ptr<LocalLibrarySearch> &state, const QString &cursor) {
  if (state->completion.stopToken().stop_requested()) {
    state->completion.complete(nodetool::Error{nodetool::Errc::Cancelled, "cancelled", {}});
    return;
  }
  QJsonObject listQuery = state->baseQuery; // json-boundary: list query
  if (!cursor.isEmpty()) { listQuery.insert(QStringLiteral("cursor"), cursor); }
  nodetool::rows::ListOptions options;
  options.rawQueryJson = QJsonDocument(listQuery).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
  auto pageOp = state->rows->listPage(nodetool::rows::Kind::Asset, std::move(options))
                    .forward([state](nodetool::Result<nodetool::rows::RowPage> page) mutable {
                      {
                        std::lock_guard lock(state->mutex);
                        state->activeCancel = {};
                      }
                      if (!page) { state->completion.complete(page.error()); return; }
                      auto assets = rowjson::assets(page.value());
                      if (!assets) { state->completion.complete(assets.error()); return; }
                      QJsonArray matched; // json-boundary: asset rows
                      for (const auto &entry : assets.value()) {
                        const auto asset = entry.toObject();
                        const auto id = asset.value(QLatin1String("id")).toString();
                        if (!id.isEmpty() && state->seenIds.contains(id)) { continue; }
                        if (!matchesLocalLibraryAsset(asset, *state)) { continue; }
                        if (!id.isEmpty()) { state->seenIds.insert(id); }
                        matched.append(asset);
                      }
                      QString nextCursor = page.value().hasMore
                                               ? QString::fromStdString(page.value().nextCursor)
                                               : QString();
                      if (!nextCursor.isEmpty() && state->seenCursors.contains(nextCursor)) {
                        nextCursor.clear();
                      }
                      if (matched.isEmpty() && !nextCursor.isEmpty() && !state->completion.stopToken().stop_requested()) {
                        state->seenCursors.insert(nextCursor);
                        fetchLocalLibrarySearchPage(state, nextCursor);
                        return;
                      }
                      state->completion.complete(QJsonValue(QJsonObject{
                          {QStringLiteral("assets"), matched},
                          {QStringLiteral("next_cursor"), nextCursor.isEmpty() ? QJsonValue::Null : QJsonValue(nextCursor)}
                      })); // json-boundary: asset rows
                    });
  {
    std::lock_guard lock(state->mutex);
    state->activeCancel = [pageOp] {
      if (auto live = pageOp.lock()) { live->cancel(false); }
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

nodetool::Op<QJsonValue> localLibrarySearch(std::shared_ptr<nodetool::rows::Rows> rows, const QJsonObject &input) { // json-boundary: tRPC query input
  auto state = std::make_shared<LocalLibrarySearch>();
  state->rows = std::move(rows);
  state->needle = input.value(QLatin1String("query")).toString().trimmed();
  for (const auto &tag : input.value(QLatin1String("tags")).toArray()) {
    const auto trimmed = tag.toString().trimmed();
    if (!trimmed.isEmpty()) { state->tags.append(trimmed); }
  }
  QJsonObject baseQuery{{"page_size", std::max(1, input.value(QLatin1String("page_size")).toInt(200))}}; // json-boundary: list query
  if (!input.value(QLatin1String("project_id")).toString().isEmpty()) {
    baseQuery.insert(QStringLiteral("project_id"), input.value(QLatin1String("project_id")));
  }
  if (!input.value(QLatin1String("content_type")).toString().isEmpty()) {
    baseQuery.insert(QStringLiteral("content_type"), input.value(QLatin1String("content_type")));
  }
  if (input.value(QLatin1String("favorite")).toBool()) {
    baseQuery.insert(QStringLiteral("favorite"), true);
  }
  state->baseQuery = std::move(baseQuery);
  const QString initialCursor = input.value(QLatin1String("cursor")).toString();
  if (!initialCursor.isEmpty()) { state->seenCursors.insert(initialCursor); }
  auto op = state->completion.operation();
  std::weak_ptr<LocalLibrarySearch> weakState = state;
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
  fetchLocalLibrarySearchPage(state, initialCursor);
  return op;
}
} // namespace
void setLibraryHost(LibraryBrowser &library, const std::shared_ptr<EditorHost> &host) {
  if (!host) {
    library.setBaseUrl({});
    library.setLocalPreviewProvider({});
    library.setRows(nullptr, {}, {});
    return;
  }
  library.setBaseUrl(host->baseUrl());
  library.setLocalPreviewProvider(host->isLocal() ? QString::fromLatin1(kLocalPreviewProvider) : QString());
  std::weak_ptr<EditorHost> weak = host;
  library.setRows(host->rows(), [weak](const QByteArray &method, const QString &name, const QJsonObject &input) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC and REST wire values
    auto live = weak.lock();
    if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
    if (live->isLocal()) {
      if (method == "GET" && name == QLatin1String("assets.search")) {
        auto rows = live->rows();
        if (!rows) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "rows unavailable", {}}); }
        return localLibrarySearch(std::move(rows), input);
      }
      if (hasDaemon(live)) {
        if (method == "REST" && name == QLatin1String("/api/assets")) {
          QJsonObject params{{"name", input.value("name")}, {"parentId", input.value("parent_id")}}; // json-boundary: daemon RPC params
          if (!input.value("project_id").toString().isEmpty()) { params.insert("projectId", input.value("project_id")); }
          return daemonCallJson(live, QStringLiteral("assets.createFolder"), params);
        }
        if (method == "POST" && name == QLatin1String("assets.update")) {
          QJsonObject params{{"id", input.value("id")}}; // json-boundary: daemon RPC params
          if (input.contains("parent_id")) { params.insert("parentId", input.value("parent_id")); }
          if (input.contains("name")) { params.insert("name", input.value("name")); }
          if (input.contains("favorite")) { params.insert("favorite", input.value("favorite")); }
          return daemonCallJson(live, QStringLiteral("assets.updateMetadata"), params);
        }
        if (method == "POST" && name == QLatin1String("assets.relinkExternal")) {
          return daemonCallJson(live, QStringLiteral("assets.relinkExternal"), input);
        }
        if (method == "POST" && name == QLatin1String("assets.delete")) {
          return daemonCallJson(live, QStringLiteral("assets.delete"), input);
        }
      }
      return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "not available in local mode", {}});
    }
    if (method == "GET") { return live->rpc().query(name, input); }
    if (method == "POST") { return live->rpc().mutate(name, input); }
    nodetool::Completion<QJsonValue> completion;
    auto op = completion.operation();
    // Maps the REST body to JSON on the completing thread. A project or host change drops
    // the Task, which stops `completion`, and the stop cancels the REST call.
    auto stopRest = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
    auto rest = live->rpc().rest("POST", name, QJsonDocument(input).toJson(QJsonDocument::Compact)).forward([completion, stopRest](nodetool::Result<QByteArray> body) mutable { // json-boundary: REST body
      if (!body) { completion.complete(body.error()); }
      else { completion.complete(QJsonValue(QJsonDocument::fromJson(body.value()).object())); } // json-boundary: REST body
    });
    stopRest->emplace(completion.stopToken(), std::function<void()>([rest] {
      if (auto state = rest.lock()) { state->cancel(false); }
    }));
    return op;
  }, host->userId());
}
void startAssetDrag(LibraryBrowser &library, const QVariantMap &asset) {
  const auto id = asset.value("id").toString();
  const auto payload = QJsonDocument(QJsonObject{{"type", "asset"}, {"payload", QJsonObject::fromVariantMap(asset)}}).toJson(QJsonDocument::Compact); // json-boundary: QMimeData drag payload encode
  // QDrag::exec runs a nested event loop, so it starts after the QML handler returns.
  QTimer::singleShot(0, &library, [self = QPointer<LibraryBrowser>(&library), payload, id] {
    if (!self) { return; }
    auto mime = std::make_unique<QMimeData>();
    mime->setData("application/x-nodetool-drag", payload);
    mime->setData("application/x-nodetool-asset", id.toUtf8());
    QDrag drag(self.data());
    drag.setMimeData(mime.release());  // QDrag owns the mime data from here.
    drag.exec(Qt::CopyAction, Qt::CopyAction);
    if (self) { self->dragFinished(); }
  });
}
}
