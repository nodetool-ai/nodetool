#include "LibraryBrowser.h"
#include <QDrag>
#include <QJsonDocument> // json-boundary: REST body and QMimeData JSON I/O
#include <QJsonObject>   // json-boundary: tRPC wire values and QMimeData JSON I/O
#include <QMimeData>
#include <QPointer>
#include <QTimer>
#include <functional>
#include <optional>
#include <stop_token>
#include "../host/EditorHost.h"
#include "../host/RowJson.h"

namespace nodetool::node_editor {
void setLibraryHost(LibraryBrowser &library, const std::shared_ptr<EditorHost> &host) {
  if (!host) { library.setBaseUrl({}); library.setRows(nullptr, {}, {}); return; }
  library.setBaseUrl(host->baseUrl());
  std::weak_ptr<EditorHost> weak = host;
  library.setRows(host->rows(), [weak](const QByteArray &method, const QString &name, const QJsonObject &input) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC and REST wire values
    auto live = weak.lock();
    if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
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
