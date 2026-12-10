#include "CanvasDropController.h"
#include "host/EditorHost.h"
#include "host/HostCall.h"
#include "host/RowJson.h"
#include "WorkflowGraphModel.h"
#include "CardBodies.h"
#include "CardMedia.h"
#include <QApplication>
#include <QDropEvent>
#include <QFile>
#include <QFileDialog>
#include <QFileInfo>
#include "ui/CanvasSurface.h"
#include <QJsonDocument> // json-boundary: QMimeData / tRPC / dropped JSON file parsing
#include <QMimeData>
#include <QMimeDatabase>
#include <QPointer>
#include <QRegularExpression>
#include <QTimer>
#include <QUrlQuery>
#include <QUuid>
#include <cmath>
#include <optional>
#include <utility>
#include <limits>
#include "nodetool/account/qt/ServerToken.h"
namespace nodetool {
namespace {
constexpr auto DragMime = "application/x-nodetool-drag";
constexpr qint64 TextLimit = 8 * 1024 * 1024;
QString mediaKind(QString mime, const QString &name) {
  mime = mime.section(';', 0, 0).trimmed().toLower();
  if (mime.startsWith("model/") || (mime == "application/octet-stream" && QSet<QString>{"glb", "gltf", "obj", "fbx", "stl", "ply"}.contains(QFileInfo(name).suffix().toLower()))) return "model_3d";
  if (QSet<QString>{"image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "image/tiff", "image/bmp", "image/x-icon", "image/heic", "image/heif"}.contains(mime)) return "image";
  if (QSet<QString>{"video/mp4", "video/mpeg", "video/ogg", "video/webm", "video/quicktime", "video/x-msvideo", "video/x-matroska", "video/3gpp", "video/3gpp2"}.contains(mime)) return "video";
  if (QSet<QString>{"audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav", "audio/webm", "audio/mp3", "audio/aac", "audio/midi", "audio/x-midi", "audio/flac", "audio/x-flac", "audio/x-m4a", "audio/mp4"}.contains(mime)) return "audio";
  if (QSet<QString>{"application/json", "text/plain", "text/html", "text/markdown", "text/xml", "application/xml", "text/javascript", "application/javascript", "text/css"}.contains(mime)) return "text";
  if (QSet<QString>{"text/csv", "application/x-yaml", "text/x-yaml", "application/x-parquet", "application/x-hdf5"}.contains(mime)) return "dataframe";
  if (QSet<QString>{"application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/msword", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/vnd.ms-powerpoint", "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet", "application/vnd.oasis.opendocument.presentation", "application/rtf", "text/rtf", "application/x-tex", "application/epub+zip"}.contains(mime)) return "document";
  return mime == "folder" ? "folder" : QString{};
}
QString nodeType(const QString &kind) {
  static const QHash<QString, QString> types{{"image", "nodetool.constant.Image"}, {"audio", "nodetool.constant.Audio"}, {"video", "nodetool.constant.Video"}, {"document", "nodetool.constant.Document"}, {"model_3d", "nodetool.constant.Model3D"}, {"text", "nodetool.constant.String"}, {"dataframe", "nodetool.constant.DataFrame"}, {"folder", "nodetool.input.AssetFolderInput"}};
  return types.value(kind);
}
QJsonObject dragPayload(const QMimeData *mime) { // json-boundary: QMimeData drag payload decode
  QByteArray bytes = mime->data(DragMime);
  if (bytes.isEmpty() && mime->hasFormat("asset")) { const auto legacy = mime->data("asset"); return legacy.size() <= 64 * 1024 ? QJsonObject{{"type", "asset"}, {"payload", QJsonDocument::fromJson(legacy).object()}} : QJsonObject{}; } // json-boundary: QMimeData legacy asset payload
  if (bytes.isEmpty() && mime->hasFormat("selectedAssetIds")) { const auto legacy = mime->data("selectedAssetIds"); return legacy.size() <= 64 * 1024 ? QJsonObject{{"type", "assets-multiple"}, {"payload", QJsonDocument::fromJson(legacy).array()}} : QJsonObject{}; } // json-boundary: QMimeData legacy asset list
  return bytes.size() <= 64 * 1024 ? QJsonDocument::fromJson(bytes).object() : QJsonObject{}; // json-boundary: QMimeData drag payload decode
}
QStringList assetIds(const QJsonObject &drag) { // json-boundary: QMimeData drag payload decode
  QStringList ids;
  if (drag["type"] == "asset") ids.append(drag["payload"].toObject()["id"].toString());
  else if (drag["type"] == "assets-multiple") for (const auto &value : drag["payload"].toArray()) { if (!value.isString()) return {}; ids.append(value.toString()); }
  if (ids.isEmpty() || ids.size() > 256) return {};
  for (const auto &id : ids) if (id.isEmpty() || id.size() > 1024) return {};
  return ids;
}
// A file from the project Files panel (web lib/dragdrop "project-file"): its
// project, its path in the folder, and the asset id of the folder it is in.
struct ProjectFileDrop { QString projectId, path, directoryId; };
ProjectFileDrop projectFileDrop(const QJsonObject &drag) { // json-boundary: QMimeData drag payload decode
  if (drag["type"] != "project-file") return {};
  const auto payload = drag["payload"].toObject();
  ProjectFileDrop file{payload["projectId"].toString(), payload["path"].toString(), payload["directoryId"].toString()};
  if (file.projectId.isEmpty() || file.path.isEmpty() || file.directoryId.isEmpty() || file.path.size() > 4096 || file.directoryId.size() > 8192) return {};
  return file;
}
// A saved sketch or timeline enters the graph as a constant node that names the
// document by ID (web hooks/handlers/useDropHandler.ts:195-239).
struct DocumentDrop { QString nodeType, kind, id, title; };
DocumentDrop documentDrop(const QJsonObject &drag) { // json-boundary: QMimeData drag payload decode
    const auto kind = drag["type"].toString();
    const auto payload = drag["payload"].toObject();
    const auto id = payload["id"].toString();
    if ((kind != "sketch" && kind != "timeline") || id.isEmpty() || id.size() > 1024) { return {}; }
    const auto name = payload["name"].toString();
    if (kind == "sketch") { return {"nodetool.constant.Sketch", kind, id, name.isEmpty() ? QObject::tr("Untitled sketch") : name}; }
    return {"nodetool.constant.Timeline", kind, id, name.isEmpty() ? QObject::tr("Untitled video") : name};
}
// A document file of a project folder (project-services *-file.ts suffixes).
bool isDocumentFile(const QString &path) {
  const auto lower = path.toLower();
  for (const auto *suffix : {".workflow.json", ".timeline.json", ".storyboard.json", ".script.json", ".app.json", ".jsscript.json"})
    if (lower.endsWith(QLatin1String(suffix))) return true;
  return false;
}
// The constant node and ref value a document enters the graph as (web
// hooks/handlers/documentFileConstant.ts). Empty for an unknown type.
std::pair<QString, QJsonObject> documentFileConstant(const QString &type, const QString &id) { // json-boundary: dynamic document ref property value
  static const QHash<QString, QString> nodeTypes{{"workflow", "nodetool.constant.Workflow"}, {"timeline", "nodetool.constant.Timeline"},
    {"storyboard", "nodetool.constant.Storyboard"}, {"script", "nodetool.constant.Script"},
    {"application", "nodetool.constant.Application"}, {"jsscript", "nodetool.constant.JsScript"}};
  if (!nodeTypes.contains(type) || id.isEmpty()) return {};
  QJsonObject value{{"type", type}, {"id", id}}; // json-boundary: dynamic document ref property value
  if (type == "storyboard") value["data"] = QJsonValue::Null; // json-boundary: dynamic document ref property value
  return {nodeTypes.value(type), value};
}
// A document constant's zone names its kind "document:<kind>".
bool documentZone(const QString &target) { return target.startsWith(QLatin1String("document:")); }
// A Collection's zone names its kind "collection", or "collection:<type>" once
// its first item locks the type. It takes any asset kind until then.
bool collectionZone(const QString &target) { return target == QLatin1String("collection") || target.startsWith(QLatin1String("collection:")); }
bool zoneTakes(const QString &target, const QString &kind) {
  if (!collectionZone(target)) return kind == target;
  const auto locked = target.section(QLatin1Char(':'), 1);
  return !kind.isEmpty() && (locked.isEmpty() || locked == kind);
}
QJsonObject trpcData(const QJsonValue &value) { // json-boundary: tRPC response decode
  const auto data = value.toObject();
  return data["json"].isObject() ? data["json"].toObject() : data;
}
// The reason a call failed, as the HTTP status the messages showed before.
QString reason(const nodetool::Error &error) {
  switch (error.code) {
  case nodetool::Errc::NotFound: return QStringLiteral("HTTP 404");
  case nodetool::Errc::Conflict: return QStringLiteral("HTTP 409");
  case nodetool::Errc::NotGranted: return QStringLiteral("HTTP 403");
  case nodetool::Errc::Unauthorized: return QStringLiteral("HTTP 401");
  default: return QString::fromStdString(error.message).left(200);
  }
}
bool utf8(const QByteArray &bytes, QString &text) {
  const auto payload = bytes.startsWith(QByteArray::fromHex("efbbbf")) ? bytes.mid(3) : bytes;
  text = QString::fromUtf8(payload); return text.toUtf8() == payload;
}
std::optional<QList<QStringList>> csvRows(const QString &text, QChar delimiter, int maximumRows = 0) {
  QList<QStringList> rows; QStringList row; QString cell; bool quoted = false, afterQuote = false;
  const auto pushRow = [&] {
    row.append(cell); cell.clear(); bool empty = true;
    for (const auto &value : row) if (!value.trimmed().isEmpty()) empty = false;
    if (!empty) rows.append(row);
    row.clear();
  };
  for (qsizetype i = 0; i < text.size(); ++i) {
    const auto c = text[i];
    if (quoted) {
      if (c == '"') { if (i + 1 < text.size() && text[i + 1] == '"') { cell += '"'; ++i; } else { quoted = false; afterQuote = true; } }
      else cell += c;
      continue;
    }
    if (c == '"' && cell.isEmpty() && !afterQuote) { quoted = true; continue; }
    if (c == delimiter) { row.append(cell); cell.clear(); afterQuote = false; continue; }
    if (c == '\r' || c == '\n') {
      if (c == '\r' && i + 1 < text.size() && text[i + 1] == '\n') ++i;
      pushRow(); afterQuote = false;
      if (maximumRows > 0 && rows.size() >= maximumRows) return rows;
      continue;
    }
    if (afterQuote) { if (c == ' ' || c == '\t') continue; return std::nullopt; }
    cell += c;
  }
  if (quoted) return std::nullopt;
  pushRow(); return rows;
}
QJsonValue dataframe(QString text) { // json-boundary: dynamic dataframe property value
  if (text.startsWith(QChar(0xfeff))) text.remove(0, 1);
  QChar delimiter(','); double bestAverage = 1.99; qint64 bestDelta = std::numeric_limits<qint64>::max();
  for (const auto candidate : {QChar(','), QChar('\t'), QChar('|'), QChar(';'), QChar(0x1e), QChar(0x1f)}) {
    const auto sample = csvRows(text, candidate, 10); if (!sample || sample->isEmpty()) continue;
    qint64 fields = 0, delta = 0, previous = sample->first().size();
    for (const auto &row : *sample) { fields += row.size(); delta += std::abs(qint64(row.size()) - previous); previous = row.size(); }
    const auto average = double(fields) / sample->size();
    if (average >= 1.99 && (delta < bestDelta || (delta == bestDelta && average > bestAverage))) { delimiter = candidate; bestDelta = delta; bestAverage = average; }
  }
  auto rows = csvRows(text, delimiter); if (!rows || rows->isEmpty()) return {};
  QJsonArray columns, data; // json-boundary: dynamic dataframe property value
  for (const auto &name : rows->takeFirst()) columns.append(QJsonObject{{"name", name}, {"data_type", "string"}}); // json-boundary: dynamic dataframe property value
  for (const auto &values : *rows) { QJsonArray cells; for (const auto &value : values) cells.append(value); data.append(cells); } // json-boundary: dynamic dataframe property value
  return QJsonObject{{"type", "dataframe"}, {"columns", columns}, {"data", data}}; // json-boundary: dynamic dataframe property value
}
}
CanvasDropController::CanvasDropController(WorkflowGraphModel &model, CanvasSurface &canvas, QObject *parent)
    : QObject(parent), model_(model), canvas_(canvas), uploader_(this) {
  canvas_.viewportWidget().setAcceptDrops(true); canvas_.viewportWidget().installEventFilter(this);
  connect(&uploader_, &node_editor::AssetPickerController::progress, this, [this](const QString &key, qint64 sent, qint64 total) {
    if (!transfers_.contains(key)) return; auto &row = transfers_[key]; row.sent = sent; row.total = total; emit changed();
  });
  connect(&uploader_, &node_editor::AssetPickerController::failed, this, [this](const QString &key, QString message) {
    message.replace(tr("Choose the file again to retry."), tr("Retry the upload."));
    fail(key, message);
  });
  connect(&uploader_, &node_editor::AssetPickerController::uploaded, this, [this](const QString &key, const QVariantMap &reference) {
    if (!transfers_.contains(key) || transfers_[key].state == "cancelled") return;
    transfers_[key].assetId = reference["asset_id"].toString(); fetchAsset(key);
  });
}
CanvasDropController::~CanvasDropController() { canvas_.viewportWidget().removeEventFilter(this); cancelAll(); }
QVariantList CanvasDropController::transfers() const {
  QVariantList result;
  for (const auto &key : order_) {
    const auto row = transfers_.value(key);
    result.append(QVariantMap{{"key", key}, {"name", row.name}, {"kind", row.kind}, {"state", row.state}, {"error", row.error}, {"sent", row.sent}, {"total", row.total}});
  }
  return result;
}
void CanvasDropController::setHost(const std::shared_ptr<node_editor::EditorHost> &host) {
  uploader_.setHost(host);
  trpc_ = {}; rest_ = {}; fetch_ = {};
  origin_ = host ? host->baseUrl() : QUrl{};
  if (!host) return;
  std::weak_ptr<node_editor::EditorHost> weak = host;
  if (host->isLocal()) {
    trpc_ = [weak](const QString &procedure, const QJsonValue &input, bool) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
      auto live = weak.lock();
      if (!live) return node_editor::rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
      const auto obj = input.toObject();
      if (procedure == QLatin1String("assets.get") && live->rows()) {
        nodetool::Completion<QJsonValue> completion;
        auto op = completion.operation();
        auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
        auto call = live->rows()->get(nodetool::rows::Kind::Asset, obj.value(QLatin1String("id")).toString().toStdString())
                        .forward([completion, stopCall](nodetool::Result<nodetool::Bytes> bytes) mutable {
                          if (!bytes) { completion.complete(bytes.error()); return; }
                          auto asset = node_editor::rowjson::asset(bytes.value());
                          if (!asset) { completion.complete(asset.error()); return; }
                          completion.complete(QJsonValue(asset.value()));
                        });
        stopCall->emplace(completion.stopToken(), std::function<void()>([call] {
          if (auto state = call.lock()) { state->cancel(false); }
        }));
        return op;
      }
      if (procedure == QLatin1String("assets.list") && live->rows()) {
        nodetool::rows::ListOptions options;
        options.rawQueryJson = QJsonDocument(obj).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
        nodetool::Completion<QJsonValue> completion;
        auto op = completion.operation();
        auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
        auto call = live->rows()->listPage(nodetool::rows::Kind::Asset, std::move(options))
                        .forward([completion, stopCall](nodetool::Result<nodetool::rows::RowPage> page) mutable {
                          if (!page) { completion.complete(page.error()); return; }
                          auto assets = node_editor::rowjson::assets(page.value());
                          if (!assets) { completion.complete(assets.error()); return; }
                          completion.complete(QJsonValue(QJsonObject{{"assets", assets.value()}})); // json-boundary: asset rows
                        });
        stopCall->emplace(completion.stopToken(), std::function<void()>([call] {
          if (auto state = call.lock()) { state->cancel(false); }
        }));
        return op;
      }
      if (procedure == QLatin1String("projects.documentByFile") && node_editor::hasDaemon(live)) {
        return node_editor::daemonCallJson(live, QStringLiteral("projects.documentByFile"), obj);
      }
      return node_editor::rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "not available in local mode", {}});
    };
    rest_ = [weak](const QByteArray &method, const QString &path, const QByteArray &) -> nodetool::Op<QByteArray> {
      auto live = weak.lock();
      if (!live) return node_editor::rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
      if (method == "GET" && path.startsWith(QLatin1String("/api/content/")) && live->media()) {
        const std::string assetId = path.mid(13).section('?', 0, 0).toStdString();
        nodetool::Completion<QByteArray> completion;
        auto op = completion.operation();
        auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
        auto call = live->media()->acquire(nodetool::MediaRef{nodetool::MediaRef::Kind::Asset, assetId},
                                           {nodetool::MediaUse::Export, nodetool::Priority::Interactive})
                        .forward([completion, stopCall](nodetool::Result<nodetool::MediaLease> lease) mutable {
                          if (!lease) { completion.complete(lease.error()); return; }
                          auto reader = lease.value().openReader();
                          if (!reader) { completion.complete(nodetool::Error{nodetool::Errc::Internal, "media lease has no reader", {}}); return; }
                          const auto total = reader->size();
                          if (total > static_cast<std::uint64_t>(TextLimit)) {
                            completion.complete(nodetool::Error{nodetool::Errc::Unsupported, "text asset exceeds size limit", {}});
                            return;
                          }
                          QByteArray bytes(static_cast<qsizetype>(total), Qt::Uninitialized);
                          std::uint64_t offset = 0;
                          while (offset < total) {
                            auto got = reader->read(offset, std::span<std::byte>(reinterpret_cast<std::byte *>(bytes.data()) + offset, total - offset), completion.stopToken());
                            if (!got) { completion.complete(got.error()); return; }
                            if (got.value() == 0) { break; }
                            offset += got.value();
                          }
                          bytes.resize(static_cast<qsizetype>(offset));
                          completion.complete(std::move(bytes));
                        });
        stopCall->emplace(completion.stopToken(), std::function<void()>([call] {
          if (auto state = call.lock()) { state->cancel(false); }
        }));
        return op;
      }
      return node_editor::rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Unsupported, "not available in local mode", {}});
    };
  } else {
    trpc_ = node_editor::trpcCall(host);
    rest_ = node_editor::restCall(host);
  }
  fetch_ = [weak](const QString &url, qsizetype maxBytes) -> nodetool::Op<QByteArray> {
    auto live = weak.lock();
    if (!live) return node_editor::rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
    return live->rpc().fetchExternal(url, maxBytes);
  };
}
template<class T> void CanvasDropController::track(const QString &key, quint64 serial, nodetool::Op<T> op, std::function<void(nodetool::Result<T>)> done) {
  const auto epoch = epoch_;
  // Replacing or removing the task inside its own callback is safe: delivery moves the callback out first.
  replies_.insert_or_assign(key, std::move(op).then(receiver_, [self = QPointer(this), key, epoch, serial, done = std::move(done)](nodetool::Result<T> result) {
    if (!self || epoch != self->epoch_ || !self->transfers_.contains(key) || self->transfers_[key].serial != serial || self->transfers_[key].state == "cancelled") return;
    done(std::move(result));
  }));
}
void CanvasDropController::setTypedCatalog(QHash<QString, node_editor::schema::NodeMetadata> metadata) {
  catalog_ = std::move(metadata);
}
void CanvasDropController::setCatalog(const QJsonArray &metadata) { // json-boundary: legacy JSON facade
  catalog_.clear();
  for (const auto &value : metadata) {
    const auto obj = value.toObject();
    auto entry = node_editor::schema::NodeMetadata::fromJson(obj);
    const auto key = entry.node_type.isEmpty() ? obj["type"].toString() : entry.node_type;
    if (!key.isEmpty()) { catalog_.insert(key, std::move(entry)); }
  }
}
void CanvasDropController::setWorkflowId(const QString &id) { if (workflow_ != id) { cancelAll(); workflow_ = id; } }
void CanvasDropController::cancelAll() {
  ++epoch_;
  const auto keys = transfers_.keys(); for (const auto &key : keys) cancel(key);
  transfers_.clear(); order_.clear(); emit changed();
}
void CanvasDropController::cancel(const QString &key) {
  if (!transfers_.contains(key)) return;
  transfers_[key].state = "cancelled"; transfers_[key].serial = ++nextSerial_; transfers_[key].error.clear();
  uploader_.cancel(key); replies_.erase(key); emit changed();
}
void CanvasDropController::retry(const QString &key) {
  if (!transfers_.contains(key) || (transfers_[key].state != "failed" && transfers_[key].state != "cancelled")) return;
  start(key);
}
void CanvasDropController::fail(const QString &key, const QString &message) {
  if (!transfers_.contains(key) || transfers_[key].state == "cancelled") return;
  transfers_[key].state = "failed"; transfers_[key].error = message; emit changed(); emit errorOccurred(message);
}
bool CanvasDropController::accepts(const QMimeData *mime) const {
  // A document reference needs no upload, so it needs no server.
  if (!model_.readOnly() && !documentDrop(dragPayload(mime)).id.isEmpty()) return true;
  if (!trpc_ || model_.readOnly()) return false;
  if (!assetIds(dragPayload(mime)).isEmpty() || !projectFileDrop(dragPayload(mime)).path.isEmpty()) return true;
  if (!mime->hasUrls() || mime->urls().isEmpty() || mime->urls().size() > 256) return false;
  for (const auto &url : mime->urls()) if (url.isLocalFile() && QFileInfo(url.toLocalFile()).isFile()) return true;
  return false;
}
bool CanvasDropController::eventFilter(QObject *object, QEvent *event) {
  // A click on a drop zone opens a file picker. The scene still sees the click and selects the card.
  if (object == &canvas_.viewportWidget() && (event->type() == QEvent::MouseButtonPress || event->type() == QEvent::MouseButtonRelease)) {
    auto *mouse = static_cast<QMouseEvent *>(event);
    if (mouse->button() != Qt::LeftButton) return QObject::eventFilter(object, event);
    const auto point = mouse->position().toPoint();
    if (event->type() == QEvent::MouseButtonPress) {
      pressZone_ = clickZone(point);
      pressPoint_ = point;
    } else {
      const auto zone = pressZone_;
      pressZone_.clear();
      if (!zone.isEmpty() && clickZone(point) == zone && (point - pressPoint_).manhattanLength() < QApplication::startDragDistance()) {
        if (zone[3] == QLatin1String("copy")) {
          emit copyRequested(zone[0], zone[1]);
        } else {
          QTimer::singleShot(0, this, [this, zone, point] { pickFile(zone, point); });
        }
      }
    }
    return QObject::eventFilter(object, event);
  }
  if (object != &canvas_.viewportWidget() || (event->type() != QEvent::DragEnter && event->type() != QEvent::DragMove && event->type() != QEvent::Drop)) return QObject::eventFilter(object, event);
  auto *dropEvent = static_cast<QDropEvent *>(event);
  if (dropEvent->mimeData()->hasFormat("application/x-nodetool-node-type")) return false;
  if (!accepts(dropEvent->mimeData())) {
    if (dropEvent->mimeData()->hasUrls() || dropEvent->mimeData()->hasFormat(DragMime) || dropEvent->mimeData()->hasFormat("asset") || dropEvent->mimeData()->hasFormat("selectedAssetIds")) { dropEvent->ignore(); return true; }
    return false;
  }
  if (!(dropEvent->possibleActions() & Qt::CopyAction)) { dropEvent->ignore(); return true; }
  const auto document = documentDrop(dragPayload(dropEvent->mimeData()));
  const auto zone = document.id.isEmpty() ? dropZone(dropEvent->position().toPoint()) : QStringList{};
  const bool namesAsset = !assetIds(dragPayload(dropEvent->mimeData())).isEmpty() || !projectFileDrop(dragPayload(dropEvent->mimeData())).path.isEmpty();
  if ((namesAsset && zone.isEmpty()) || !document.id.isEmpty()) {
    if (canvas_.nodeAt(dropEvent->position().toPoint(), true) != QtNodes::InvalidNodeId) {
      dropEvent->ignore();
      return true;
    }
  }
  dropEvent->setDropAction(Qt::CopyAction); dropEvent->accept();
  if (event->type() == QEvent::Drop) {
    bool invertible = false; const auto inverse = canvas_.viewportTransform().inverted(&invertible);
    if (!invertible) { dropEvent->ignore(); return true; }
    drop(dropEvent->mimeData(), inverse.map(dropEvent->position()), zone);
  }
  return true;
}
void CanvasDropController::pickFile(const QStringList &zone, const QPoint &viewportPosition) {
    const auto kind = collectionZone(zone[2]) ? zone[2].section(QLatin1Char(':'), 1) : zone[2];
    QString path;
    if (chooseFile) {
        path = chooseFile(kind);
    } else {
        const QHash<QString, QString> filters{{"image", tr("Images (*.png *.jpg *.jpeg *.webp *.gif *.bmp)")},
                                              {"video", tr("Videos (*.mp4 *.mov *.webm *.mkv)")},
                                              {"audio", tr("Audio (*.wav *.mp3 *.ogg *.flac *.m4a)")}};
        path = QFileDialog::getOpenFileName(canvas_.hostWidget().window(), tr("Choose %1").arg(kind), {}, filters.value(kind, tr("All files (*)")));
    }
    bool invertible = false;
    const auto inverse = canvas_.viewportTransform().inverted(&invertible);
    if (path.isEmpty() || !invertible) return;
    QMimeData mime;
    mime.setUrls({QUrl::fromLocalFile(path)});
    drop(&mime, inverse.map(QPointF(viewportPosition)), zone);
}
QStringList CanvasDropController::dropZone(const QPoint &viewportPosition) const {
    const auto node = canvas_.nodeAt(viewportPosition, true);
    if (node == QtNodes::InvalidNodeId) { return {}; }
    const auto local = canvas_.mapToNode(node, canvas_.mapToScene(viewportPosition));
    const auto row = model_.dropZoneAt(node, local);
    if (row < 0) {
        // PainterBody's onAreaDrop: an image dropped on the paint area becomes its source image.
        for (const auto &paint : model_.layout(node).rows) {
            if (paint.kind == NodeRowKind::Paint && !model_.readOnly() && paint.parts.value(0, paint.rect).contains(local)) {
                return {model_.resourceId(node), QStringLiteral("image"), QStringLiteral("image")};
            }
        }
        return {};
    }
    const auto &zone = model_.layout(node).rows[row];
    return {model_.resourceId(node), zone.propertyName, zone.typeName};
}
QStringList CanvasDropController::clickZone(const QPoint &viewportPosition) const {
    auto zone = dropZone(viewportPosition);
    if (zone.isEmpty()) {
        return {};
    }
    // An empty zone opens the picker anywhere. A loaded image does so only from
    // its Replace action, as the web's dropped zone takes no click.
    const auto node = canvas_.nodeAt(viewportPosition, true);
    if (node == QtNodes::InvalidNodeId) { return {}; }
    const auto local = canvas_.mapToNode(node, canvas_.mapToScene(viewportPosition));
    // The Painter canvas takes drops only, so a press there paints.
    const auto index = model_.dropZoneAt(node, local);
    if (index < 0) {
        return {};
    }
    const auto &row = model_.layout(node).rows[index];
    // A document constant changes only by a drop, so its zone takes no click.
    if (documentZone(row.typeName)) {
        return {};
    }
    // A Collection's grid holds its tiles, so only the empty grid opens the picker.
    if (collectionZone(row.typeName)) {
        return row.placeholder ? zone << QStringLiteral("pick") : QStringList{};
    }
    if (row.placeholder || row.mediaKind.isEmpty() || cardMediaActionRect(row, CardMediaAction::Replace).contains(local)) {
        return zone << QStringLiteral("pick");
    }
    if (cardMediaActionRect(row, CardMediaAction::Copy).contains(local)) {
        return zone << QStringLiteral("copy");
    }
    return {};
}
void CanvasDropController::drop(const QMimeData *mime, const QPointF &position, const QStringList &zone) {
  if (const auto document = documentDrop(dragPayload(mime)); !document.id.isEmpty()) {
    if (model_.readOnly() || !catalog_.contains(document.nodeType) || !createNode || !applyCommand) {
      emit errorOccurred(tr("Could not create %1 node: metadata is missing.").arg(document.kind));
      return;
    }
    auto node = createNode(catalog_.value(document.nodeType).toJson(), position, QJsonObject{{"value", QJsonObject{{"type", document.kind}, {"id", document.id}}}}); // json-boundary: node creation callback
    auto ui = node["ui_properties"].toObject();
    ui["title"] = document.title;
    node["ui_properties"] = ui;
    if (!node["id"].toString().isEmpty() && applyCommand(QJsonObject{{"op", "addNode"}, {"node", node}})) { emit nodeCreated(node["id"].toString()); } // json-boundary: document command payload
    return;
  }
  if (zone.size() >= 3 && documentZone(zone[2])) {
    // DocumentConstantProperty.tsx: only a Files panel file of the same kind replaces the value.
    const auto file = projectFileDrop(dragPayload(mime));
    const auto kind = zone[2].section(QLatin1Char(':'), 1);
    if (file.path.isEmpty() || !isDocumentFile(file.path)) {
      emit warningOccurred(tr("Drop a %1 file from the Files panel here.").arg(kind));
      return;
    }
  }
  if (const auto file = projectFileDrop(dragPayload(mime)); !file.path.isEmpty()) {
    Transfer row; row.key = QUuid::createUuid().toString(QUuid::Id128); row.position = position;
    row.projectId = file.projectId; row.projectPath = file.path; row.directoryId = file.directoryId; row.name = file.path.section('/', -1);
    if (!zone.isEmpty()) { row.targetNode = zone[0]; row.targetProperty = zone[1]; row.targetKind = zone[2]; }
    transfers_.insert(row.key, row); order_.append(row.key); start(row.key);
    return;
  }
  const auto ids = assetIds(dragPayload(mime));
  // A drop zone takes one file, as the web's single media property does. A Collection takes them all.
  const auto count = !zone.isEmpty() && !collectionZone(zone[2]) ? qsizetype(1) : ids.isEmpty() ? mime->urls().size() : ids.size();
  for (qsizetype index = 0; index < count; ++index) {
    Transfer row; row.key = QUuid::createUuid().toString(QUuid::Id128); row.position = position + QPointF((index % 2) * 250, (index / 2) * 250);
    if (!zone.isEmpty()) {
        row.targetNode = zone[0];
        row.targetProperty = zone[1];
        row.targetKind = zone[2];
    }
    if (ids.isEmpty()) { row.file = mime->urls()[index]; row.name = row.file.fileName(); }
    else { row.assetId = ids[index]; row.name = row.assetId; }
    transfers_.insert(row.key, row); order_.append(row.key); start(row.key);
  }
}
void CanvasDropController::start(const QString &key) {
  if (!transfers_.contains(key)) return;
  auto &row = transfers_[key]; row.serial = ++nextSerial_; row.error.clear(); row.sent = row.total = 0; row.hasValue = false;
  if (!trpc_ || model_.readOnly()) { fail(key, tr("Connect to a server and enable graph editing before dropping files")); return; }
  if (row.file.isEmpty()) {
    if (!row.projectPath.isEmpty() && isDocumentFile(row.projectPath)) lookupDocumentFile(key);
    else if (!row.projectPath.isEmpty() && row.assetId.isEmpty()) lookupProjectFile(key);
    else fetchAsset(key);
    return;
  }
  if (!row.file.isLocalFile() || !QFileInfo(row.file.toLocalFile()).isFile()) { fail(key, tr("Drop a readable local file")); return; }
  const auto mime = QMimeDatabase{}.mimeTypeForFile(row.file.toLocalFile()).name(); row.kind = mediaKind(mime, row.name);
  if (!row.targetNode.isEmpty() && !zoneTakes(row.targetKind, row.kind)) {
      const auto locked = collectionZone(row.targetKind) ? row.targetKind.section(QLatin1Char(':'), 1) : row.targetKind;
      fail(key, locked.isEmpty() ? tr("Unsupported drop type: %1").arg(row.name)
                : collectionZone(row.targetKind) ? tr("Collection only accepts \"%1\" items.").arg(locked)
                                                 : tr("Drop a %1 file here").arg(locked));
      return;
  }
  if (row.kind.isEmpty() || (row.targetNode.isEmpty() && !catalog_.contains(nodeType(row.kind)))) { fail(key, tr("Unsupported drop type or missing node metadata: %1").arg(row.name)); return; }
  // A Collection keeps the uploaded asset, not the file's text.
  if (!collectionZone(row.targetKind) && (row.kind == "text" || (row.kind == "dataframe" && mime == "text/csv"))) {
    QFile file(row.file.toLocalFile()); if (!file.open(QIODevice::ReadOnly) || file.size() > TextLimit) { fail(key, tr("Could not read text file, or it exceeds the 8 MiB limit")); return; }
    const auto bytes = file.readAll(); QString text;
    if (!utf8(bytes, text)) { fail(key, tr("Drop a UTF-8 text file")); return; }
    if (QFileInfo(row.name).suffix().compare("json", Qt::CaseInsensitive) == 0) {
      QJsonParseError error; const auto parsed = QJsonDocument::fromJson("[" + text.toUtf8() + "]", &error); // json-boundary: dropped JSON file validation
      if (error.error != QJsonParseError::NoError || parsed.array().size() != 1) { fail(key, tr("Invalid JSON file")); return; } // json-boundary: dropped JSON file validation
      const auto graph = parsed.array()[0].toObject()["graph"].toObject();
      if (graph["nodes"].isArray() && graph["edges"].isArray()) {
        // The web opens a dropped workflow file as its own workflow instead of
        // pasting it into this graph (hooks/handlers/dropHandlerUtils.ts:204-220).
        const auto path = row.file.toLocalFile();
        transfers_.remove(key);
        order_.removeAll(key);
        emit changed();
        emit workflowFileDropped(path);
        return;
      }
    }
    row.value = row.kind == "dataframe" ? dataframe(text) : QJsonValue(text); row.hasValue = true; // json-boundary: opaque dropped property value
    if (row.value.isNull() || row.value.isUndefined()) { fail(key, tr("CSV data is empty or malformed")); return; }
    if (row.kind == "dataframe") { finish(key, row.value); return; }
  }
  row.state = "uploading";
  const auto uploadKind = row.kind == "image" || row.kind == "audio" || row.kind == "video" ? row.kind : QString("asset");
  const auto file = row.file; const auto serial = row.serial; emit changed();
  if (transfers_.contains(key) && transfers_[key].serial == serial) uploader_.upload(key, uploadKind, file, workflow_);
}
void CanvasDropController::fetchAsset(const QString &key) {
  if (!transfers_.contains(key)) return;
  auto &row = transfers_[key]; row.state = "loading";
  const auto requested = row.assetId; const auto serial = row.serial; emit changed();
  if (!transfers_.contains(key) || transfers_[key].serial != serial) return;
  track<QJsonValue>(key, serial, trpc_("assets.get", QJsonObject{{"id", requested}}, false), [this, key, requested](nodetool::Result<QJsonValue> reply) { // json-boundary: tRPC wire value
    const auto asset = reply ? trpcData(reply.value()) : QJsonObject{}; const auto id = asset["id"].toString(); // json-boundary: tRPC wire value
    const bool prefix = requested.size() == 12 && QRegularExpression("^[0-9a-f]{32}$").match(id).hasMatch() && id.left(12) == requested;
    if (!reply || id.isEmpty() || (id != requested && !prefix)) { fail(key, tr("Could not load the dropped asset (%1)").arg(reply ? tr("wrong asset") : reason(reply.error()))); return; }
    auto &row = transfers_[key]; const auto kind = mediaKind(asset["content_type"].toString(), asset["name"].toString());
    if (kind.isEmpty() || (row.targetNode.isEmpty() ? !catalog_.contains(nodeType(kind)) : !zoneTakes(row.targetKind, kind)) || (!row.file.isEmpty() && kind != row.kind)) { fail(key, tr("The asset type is unsupported or does not match the dropped file")); return; }
    row.assetId = id; row.kind = kind; row.name = asset["name"].toString(id);
    if ((kind == "text" || kind == "dataframe") && !row.hasValue && row.file.isEmpty() && !collectionZone(row.targetKind)) {
      if (origin_.isEmpty()) {
        downloadText(key, QUrl(QStringLiteral("asset://") + id));
        return;
      }
      auto contentUrl = QUrl(asset["get_url"].toString());
      if (contentUrl.isEmpty()) contentUrl = origin_.resolved(QUrl("/api/content/" + id));
      else if (contentUrl.isRelative() && !contentUrl.toString().startsWith("//")) contentUrl = origin_.resolved(contentUrl);
      downloadText(key, contentUrl); return;
    }
    finish(key, row.hasValue ? row.value : QJsonValue(QJsonObject{{"type", kind}, {"asset_id", id}, {"uri", kind == "folder" ? QString{} : "asset://" + id}})); // json-boundary: dynamic media ref value
  });
}
void CanvasDropController::lookupProjectFile(const QString &key) {
  if (!transfers_.contains(key)) return;
  auto &row = transfers_[key]; row.state = "loading";
  const auto path = row.projectPath; const auto serial = row.serial; emit changed();
  if (!transfers_.contains(key) || transfers_[key].serial != serial) return;
  // assetOfFile in the web workspaceTreeActions.ts: the folder's assets, matched by workspace_path.
  track<QJsonValue>(key, serial, trpc_("assets.list", QJsonObject{{"project_id", row.projectId}, {"parent_id", row.directoryId}}, false), [this, key, path](nodetool::Result<QJsonValue> reply) { // json-boundary: tRPC wire value
    if (!reply) { fail(key, tr("Could not find the dropped file (%1)").arg(reason(reply.error()))); return; }
    for (const auto &value : trpcData(reply.value())["assets"].toArray()) {
      const auto asset = value.toObject();
      if (asset["workspace_path"].toString() == path && !asset["id"].toString().isEmpty()) {
        transfers_[key].assetId = asset["id"].toString(); fetchAsset(key); return;
      }
    }
    fail(key, tr("%1 is not an asset, so it cannot become a node").arg(path));
  });
}
void CanvasDropController::lookupDocumentFile(const QString &key) {
  if (!transfers_.contains(key)) return;
  auto &row = transfers_[key]; row.state = "loading";
  if (!row.targetNode.isEmpty() && !documentZone(row.targetKind)) { fail(key, tr("Drop a document file on the canvas, not on a media property")); return; }
  const auto path = row.projectPath; const auto serial = row.serial; emit changed();
  if (!transfers_.contains(key) || transfers_[key].serial != serial) return;
  // projects.documentByFile resolves the file to its owner-scoped document row.
  track<QJsonValue>(key, serial, trpc_("projects.documentByFile", QJsonObject{{"id", row.projectId}, {"path", path}}, false), [this, key, path](nodetool::Result<QJsonValue> reply) { // json-boundary: tRPC wire value
    if (!reply) { fail(key, tr("Could not find the dropped file (%1)").arg(reason(reply.error()))); return; }
    const auto document = trpcData(reply.value());
    const auto [type, value] = documentFileConstant(document["type"].toString(), document["ref"].toString());
    const auto row = transfers_[key];
    if (documentZone(row.targetKind)) {
      // A drop on a document constant replaces its value, and only with its own kind.
      const auto kind = row.targetKind.section(QLatin1Char(':'), 1);
      transfers_.remove(key); order_.removeAll(key); emit changed();
      if (type.isEmpty() || document["type"].toString() != kind) {
        emit warningOccurred(tr("%1 is not a %2 file. The node keeps its document.").arg(path, kind));
        return;
      }
      auto linked = value; linked["name"] = document["name"].toString();
      const QJsonObject command{{"op", "setProperty"}, {"id", row.targetNode}, {"name", row.targetProperty}, {"value", linked}}; // json-boundary: document command payload
      if (model_.readOnly() || !applyCommand || !applyCommand(command)) { emit errorOccurred(tr("Could not link %1. Local work is unchanged.").arg(path)); }
      return;
    }
    if (type.isEmpty()) { fail(key, tr("%1 has no document, so it cannot become a node").arg(path)); return; }
    if (model_.readOnly() || !catalog_.contains(type) || !createNode || !applyCommand) { fail(key, tr("Could not create a node for %1: metadata is missing.").arg(path)); return; }
    auto node = createNode(catalog_.value(type).toJson(), transfers_[key].position, QJsonObject{{"value", value}}); // json-boundary: node creation callback
    auto ui = node["ui_properties"].toObject(); ui["title"] = document["name"].toString(); node["ui_properties"] = ui;
    if (node["id"].toString().isEmpty() || !applyCommand(QJsonObject{{"op", "addNode"}, {"node", node}})) { fail(key, tr("Could not add the dropped document. Local work is unchanged.")); return; } // json-boundary: document command payload
    transfers_.remove(key); order_.removeAll(key); emit changed(); emit nodeCreated(node["id"].toString());
  });
}
void CanvasDropController::downloadText(const QString &key, const QUrl &url) {
  const bool localAsset = url.scheme() == QLatin1String("asset") && !url.host().isEmpty();
  if (!localAsset && (!url.isValid() || (url.scheme() != "http" && url.scheme() != "https") || !url.userInfo().isEmpty() || (origin_.scheme() == "https" && url.scheme() != "https"))) {
    fail(key, tr("The asset has no supported content URL"));
    return;
  }
  // The server's own content goes through the session with its credentials, another origin without them.
  auto op = localAsset
      ? rest_("GET", QStringLiteral("/api/content/") + url.host(), {})
      : (nodetool::account::qt::sameServerOrigin(url, origin_)
             ? rest_("GET", url.path(QUrl::FullyEncoded) + (url.hasQuery() ? "?" + url.query(QUrl::FullyEncoded) : QString{}), {})
             : fetch_(url.toString(), TextLimit));
  track<QByteArray>(key, transfers_[key].serial, std::move(op), [this, key](nodetool::Result<QByteArray> reply) {
    QString text;
    if (!reply || reply.value().size() > TextLimit || !utf8(reply.value(), text)) { fail(key, tr("Could not read the asset as UTF-8 text (%1)").arg(reply ? tr("not UTF-8") : reason(reply.error()))); return; }
    const auto value = transfers_[key].kind == "dataframe" ? dataframe(text) : QJsonValue(text); // json-boundary: opaque dropped property value
    if (value.isNull() || value.isUndefined()) { fail(key, tr("CSV asset is empty or malformed")); return; }
    finish(key, value);
  });
}
void CanvasDropController::finish(const QString &key, const QJsonValue &value) { // json-boundary: opaque dropped property value
  if (!transfers_.contains(key) || transfers_[key].state == "cancelled") return;
  const auto row = transfers_[key]; const auto type = nodeType(row.kind);
  if (!row.targetNode.isEmpty() && collectionZone(row.targetKind)) {
      finishCollection(key, row);
      return;
  }
  if (!row.targetNode.isEmpty()) {
      // Keep fields of the stored reference that this drop does not replace.
      auto reference = QJsonObject{}; // json-boundary: dynamic media ref property value
      for (const auto id : model_.allNodeIds()) {
          if (model_.resourceId(id) == row.targetNode) {
              reference = model_.nodeSnapshot(id)["data"].toObject()[row.targetProperty].toObject();
          }
      }
      const auto dropped = value.toObject();
      for (auto it = dropped.begin(); it != dropped.end(); ++it) {
          reference.insert(it.key(), it.value());
      }
      const QJsonObject command{{"op", "setProperty"}, {"id", row.targetNode}, {"name", row.targetProperty}, {"value", reference}}; // json-boundary: document command payload
      if (model_.readOnly() || !applyCommand || !applyCommand(command)) {
          fail(key, tr("Could not set the dropped file. Local work is unchanged."));
          return;
      }
      transfers_.remove(key);
      order_.removeAll(key);
      emit changed();
      return;
  }
  if (model_.readOnly() || !catalog_.contains(type) || !createNode || !applyCommand) { fail(key, tr("The graph or node metadata changed. Retry this drop when editing is available.")); return; }
  QJsonObject properties{{"value", value}}; // json-boundary: dynamic node property overrides
  if (row.kind == "folder") { auto name = row.name.toLower(); name.replace(QRegularExpression("\\s+"), "_"); properties["name"] = name; }
  const auto node = createNode(catalog_.value(type).toJson(), row.position, properties); // json-boundary: node creation callback
  if (node["id"].toString().isEmpty() || node["type"] != type || !applyCommand(QJsonObject{{"op", "addNode"}, {"node", node}})) { fail(key, tr("Could not add the dropped asset. Local work is unchanged.")); return; } // json-boundary: document command payload
  transfers_.remove(key); order_.removeAll(key); emit changed(); emit nodeCreated(node["id"].toString());
}
void CanvasDropController::finishCollection(const QString &key, const Transfer &row) {
  // assetToItem in collectionItems.ts: the asset reference with the asset's name.
  const QJsonObject item{{"type", row.kind}, {"asset_id", row.assetId}, {"uri", "asset://" + row.assetId}, {"name", row.name}}; // json-boundary: dynamic collection item value
  QJsonArray items; // json-boundary: dynamic collection items array
  for (const auto id : model_.allNodeIds()) {
    if (model_.resourceId(id) == row.targetNode) { items = model_.nodeSnapshot(id)["data"].toObject()[row.targetProperty].toArray(); }
  }
  const auto result = appendCollectionItems(items, QJsonArray{item}); // json-boundary: dynamic collection items array
  if (!result.ok) {
    // An asset already in the collection is left as it is.
    if (result.expected == row.kind) { transfers_.remove(key); order_.removeAll(key); emit changed(); return; }
    fail(key, tr("Collection only accepts \"%1\" items.").arg(result.expected));
    return;
  }
  const QJsonObject command{{"op", "setProperty"}, {"id", row.targetNode}, {"name", row.targetProperty}, {"value", result.items}}; // json-boundary: document command payload
  if (model_.readOnly() || !applyCommand || !applyCommand(command)) {
    fail(key, tr("Could not add the dropped file. Local work is unchanged."));
    return;
  }
  transfers_.remove(key);
  order_.removeAll(key);
  emit changed();
}
}
