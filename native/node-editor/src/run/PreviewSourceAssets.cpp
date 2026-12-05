#include "PreviewSourceAssets.h"
#include <QJsonDocument> // json-boundary: HTTP tRPC JSON I/O
#include <QJsonObject>   // json-boundary: HTTP tRPC decode and dynamic preview value
#include <QNetworkReply>
#include <QPointer>
#include <QSet>
#include <QUrlQuery>
#include <algorithm>
#include "nodetool/account/qt/ServerToken.h"
#include "../host/EditorHost.h"
#include "../host/RowJson.h"

namespace nodetool::node_editor {
namespace {
constexpr qsizetype ResponseLimit = 8 * 1024 * 1024;

PreviewSourceAssets::SavedAsset decodeSavedAsset(const QJsonObject &asset) { // json-boundary: HTTP tRPC asset decode
  const auto metadata = asset["metadata"].toObject();
  PreviewSourceAssets::SavedAsset out;
  out.id = asset["id"].toString();
  out.nodeId = asset["node_id"].toString();
  out.workflowId = asset["workflow_id"].toString();
  out.jobId = asset["job_id"].toString();
  out.contentType = asset["content_type"].toString();
  out.name = asset["name"].toString();
  out.createdAt = asset["created_at"].toString();
  out.outputName = metadata["output_name"].toString();
  out.text = metadata["text"].toString();
  if (metadata.contains("json")) { out.json = metadata["json"]; }
  return out;
}

QJsonValue assetValue(const PreviewSourceAssets::SavedAsset &asset) { // json-boundary: dynamic preview output value
  const QJsonObject ref{{"asset_id", asset.id}, {"uri", QStringLiteral("asset://") + asset.id}}; // json-boundary: dynamic media ref value
  const auto typed = [&ref](const QString &type) { auto value = ref; value["type"] = type; return value; };
  if (asset.contentType.startsWith("image/")) { return typed("image"); }
  if (asset.contentType.startsWith("video/")) { return typed("video"); }
  if (asset.contentType.startsWith("audio/")) { return typed("audio"); }
  if (asset.contentType.startsWith("text/")) { return asset.text; }
  if (asset.contentType == "application/pdf") { return typed("document"); }
  if (asset.contentType.contains("json") && asset.json.has_value()) { return *asset.json; }
  if (asset.contentType.startsWith("model/") || asset.name.endsWith(".glb", Qt::CaseInsensitive) || asset.name.endsWith(".gltf", Qt::CaseInsensitive)) {
    return typed("model_3d");
  }
  return typed("asset");
}
}
PreviewSourceAssets::PreviewSourceAssets(QObject *parent) : QObject(parent), network_(this) {}
void PreviewSourceAssets::configure(const QUrl &origin, const QString &token, const QString &userId) {
  ++epoch_;
  origin_ = origin; token_ = token; user_ = userId;
  workflow_.clear(); assets_.clear(); requested_.clear();
  emit changed();
}
void PreviewSourceAssets::setHost(const std::shared_ptr<EditorHost> &host) {
  setRows(host ? host->rows() : nullptr);
}
void PreviewSourceAssets::setRows(std::shared_ptr<nodetool::rows::Rows> rows) {
  ++epoch_;
  tasks_.clear();
  rows_ = std::move(rows);
  assets_.clear(); requested_.clear();
  emit changed();
  request(workflow_, previews_);
}
void PreviewSourceAssets::request(const QString &workflowId, const QHash<QString, Wire> &previews) {
  if (workflowId != workflow_) { ++epoch_; tasks_.clear(); workflow_ = workflowId; assets_.clear(); requested_.clear(); }
  previews_ = previews;
  if ((!rows_ && origin_.isEmpty()) || workflow_.isEmpty()) { return; }
  for (const auto &wire : previews) {
    if (requested_.contains(wire.source)) { continue; }
    requested_.insert(wire.source);
    if (rows_) { fetchRows(wire.source, epoch_); } else { fetch(wire.source, epoch_); }
  }
}
void PreviewSourceAssets::fetchRows(const QString &source, quint64 epoch) {
  nodetool::rows::ListOptions options;
  options.rawQueryJson = QJsonDocument(QJsonObject{{"workflow_id", workflow_}, {"node_id", source}}).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
  tasks_.push_back(rows_->listPage(nodetool::rows::Kind::Asset, std::move(options))
                       .then(receiver_, [self = QPointer(this), source, epoch](nodetool::Result<nodetool::rows::RowPage> page) {
                         if (!self || epoch != self->epoch_ || !page) { return; }
                         if (auto decoded = rowjson::assets(page.value())) { self->apply(source, decoded.value()); }
                       }));
}
void PreviewSourceAssets::apply(const QString &source, const QJsonArray &assets) { // json-boundary: asset rows
  QList<SavedAsset> scoped;
  for (const auto &value : assets) {
    auto asset = decodeSavedAsset(value.toObject());
    if (asset.nodeId == source && asset.workflowId == workflow_ && asset.contentType != "folder") {
      scoped.append(std::move(asset));
    }
  }
  assets_.insert(source, std::move(scoped));
  emit changed();
}
void PreviewSourceAssets::fetch(const QString &source, quint64 epoch) {
  auto url = origin_.resolved(QUrl("/trpc/assets.list"));
  QUrlQuery query;
  query.addQueryItem("input", QString::fromUtf8(QJsonDocument(QJsonObject{{"workflow_id", workflow_}, {"node_id", source}}).toJson(QJsonDocument::Compact))); // json-boundary: HTTP tRPC query input
  url.setQuery(query);
  QNetworkRequest request(url);
  request.setTransferTimeout(30000);
  nodetool::account::qt::attachServerToken(request, origin_, token_);
  if (!user_.isEmpty()) { request.setRawHeader("x-user-id", user_.toUtf8()); }
  auto reply = network_.get(request);
  connect(reply, &QNetworkReply::readyRead, this, [reply] { if (reply->bytesAvailable() > ResponseLimit) { reply->abort(); } });
  connect(reply, &QNetworkReply::finished, this, [this, reply, source, epoch] {
    reply->deleteLater();
    if (epoch != epoch_ || reply->error() != QNetworkReply::NoError) { return; }
    auto data = QJsonDocument::fromJson(reply->readAll()).object()["result"].toObject()["data"].toObject(); // json-boundary: HTTP tRPC response decode
    if (data.contains("json")) { data = data["json"].toObject(); }
    apply(source, data["assets"].toArray());
  });
}
QJsonValue PreviewSourceAssets::previewValue(const QList<SavedAsset> &assets, const QString &outputName) { // json-boundary: dynamic preview output value
  QList<const SavedAsset *> sorted;
  for (const auto &asset : assets) {
    if (!asset.jobId.isEmpty()) { sorted.append(&asset); }
  }
  if (sorted.isEmpty()) { return QJsonValue(QJsonValue::Undefined); } // json-boundary: dynamic preview output value
  std::stable_sort(sorted.begin(), sorted.end(), [](const SavedAsset *a, const SavedAsset *b) { return a->createdAt > b->createdAt; });
  const auto &job = sorted.first()->jobId;
  QList<const SavedAsset *> last;
  for (const auto *asset : sorted) {
    if (asset->jobId == job) { last.append(asset); }
  }
  const bool named = std::any_of(last.cbegin(), last.cend(), [](const SavedAsset *asset) { return !asset->outputName.isEmpty(); });
  QJsonArray values; // json-boundary: dynamic preview list value
  for (const auto *asset : last) {
    if (named && !outputName.isEmpty() && asset->outputName != outputName) { continue; }
    values.append(assetValue(*asset));
  }
  if (values.isEmpty()) { return QJsonValue(QJsonValue::Undefined); } // json-boundary: dynamic preview output value
  return values.size() == 1 ? values.first() : QJsonValue(values); // json-boundary: dynamic preview output value
}
QJsonValue PreviewSourceAssets::previewValue(const QJsonArray &assets, const QString &outputName) { // json-boundary: legacy JSON assets bridge
  QList<SavedAsset> decoded;
  decoded.reserve(assets.size());
  for (const auto &value : assets) { decoded.append(decodeSavedAsset(value.toObject())); }
  return previewValue(decoded, outputName);
}
QHash<QString, QJsonValue> PreviewSourceAssets::values() const { // json-boundary: dynamic preview output values
  QHash<QString, QJsonValue> result; // json-boundary: dynamic preview output values
  for (auto it = previews_.cbegin(); it != previews_.cend(); ++it) {
    const auto value = previewValue(assets_.value(it->source), it->handle);
    if (!value.isUndefined()) { result.insert(it.key(), value); }
  }
  return result;
}
}
