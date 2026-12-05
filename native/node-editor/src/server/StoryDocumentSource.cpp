#include "StoryDocumentSource.h"
#include <QJsonDocument> // json-boundary: tRPC HTTP wire codec
#include <QNetworkReply>
#include <QPointer>
#include <QRandomGenerator>
#include <QUrlQuery>
#include "../host/EditorHost.h"
#include "../host/RowJson.h"

namespace nodetool::node_editor {
StoryDocumentSource::StoryDocumentSource(QString kind, QUrl origin, QString token, QString user, QObject *parent)
    : QObject(parent), network_(this), kind_(std::move(kind)), origin_(std::move(origin)), token_(std::move(token)), user_(std::move(user)) {}
QString StoryDocumentSource::name() const {
  return result_.toMap().value("name").toString();
}
void StoryDocumentSource::setHost(const std::shared_ptr<EditorHost> &host) {
  setDocuments(host ? host->documents() : nullptr);
}
void StoryDocumentSource::setDocuments(std::shared_ptr<nodetool::documents::Documents> documents) {
  task_ = nodetool::Task{};
  busy_ = false;
  documents_ = std::move(documents);
  emit changed();
}
nodetool::documents::DocumentKind StoryDocumentSource::documentKind() const {
  return kind_ == "scripts" ? nodetool::documents::DocumentKind::Script : nodetool::documents::DocumentKind::Storyboard;
}
void StoryDocumentSource::finish(const QString &error) {
  busy_ = false;
  error_ = error;
  emit changed();
}
bool StoryDocumentSource::loadDocument(const QString &id) {
  if (busy_) { return false; }
  busy_ = true;
  error_.clear();
  emit changed();
  task_ = documents_->load(documentKind(), id.toStdString())
              .then(receiver_, [self = QPointer(this)](nodetool::Result<nodetool::documents::DocumentEnvelope> loaded) {
                if (!self) { return; }
                if (!loaded) { self->finish(QString::fromStdString(loaded.error().message)); return; }
                const auto view = loaded.value().body.view();
                auto data = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size()))).object(); // json-boundary: document body
                if (data.isEmpty()) { self->finish(tr("The document reply is empty.")); return; }
                // The envelope's revision is the base of the next save.
                if (!loaded.value().revision.updatedAt.empty()) { data.insert("updatedAt", QString::fromStdString(loaded.value().revision.updatedAt)); }
                if (!data.contains("id")) { data.insert("id", QString::fromStdString(loaded.value().id)); }
                self->result_ = data.toVariantMap();
                self->finish({});
              });
  return true;
}
bool StoryDocumentSource::saveDocument(const QJsonObject &saved, QJsonObject body) { // json-boundary: document save input
  if (busy_) { return false; }
  nodetool::documents::SaveRequest request;
  request.kind = documentKind();
  request.id = saved.value("id").toString().toStdString();
  request.base.updatedAt = saved.value("updatedAt").toString().toStdString();
  // One id per save call; the backend replays it if the acknowledgement is lost.
  const auto a = QRandomGenerator::system()->generate64();
  const auto b = QRandomGenerator::system()->generate64();
  request.mutationId = QStringLiteral("%1%2").arg(a, 16, 16, QLatin1Char('0')).arg(b, 16, 16, QLatin1Char('0')).toStdString();
  request.body = rowjson::bytesOf(QJsonDocument(body).toJson(QJsonDocument::Compact)); // json-boundary: document save input
  busy_ = true;
  error_.clear();
  emit changed();
  const auto id = saved.value("id").toString();
  task_ = documents_->save(std::move(request))
              .then(receiver_, [self = QPointer(this), id](nodetool::Result<nodetool::documents::SaveResult> result) {
                if (!self) { return; }
                if (!result) { self->finish(QString::fromStdString(result.error().message)); return; }
                // The editor shows the saved row, so read it back with its new revision.
                self->busy_ = false;
                (void)self->loadDocument(id);
              });
  return true;
}
bool StoryDocumentSource::load(const QString &id) {
  if (id.isEmpty()) { return false; }
  if (documents_) { return loadDocument(id); }
  return call(kind_ + ".get", {{"id", id}}, false);
}
bool StoryDocumentSource::saveStoryboard(const QJsonObject &storyboard) { // json-boundary: QML StoryWorkspace tRPC payload
  if (kind_ != "storyboards" || storyboard.value("updatedAt").toString().isEmpty()) { return false; }
  QJsonObject input{{"id", storyboard.value("id")}, {"document", storyboard.value("document")}, {"baseUpdatedAt", storyboard.value("updatedAt")}}; // json-boundary: tRPC HTTP wire payload
  if (!storyboard.value("name").toString().trimmed().isEmpty()) { input.insert("name", storyboard.value("name")); }
  if (documents_) {
    input.remove("id");
    input.remove("baseUpdatedAt");
    return saveDocument(storyboard, input);
  }
  return call("storyboards.update", input, true);
}
bool StoryDocumentSource::saveScript(const QJsonObject &script) { // json-boundary: QML StoryWorkspace tRPC payload
  if (kind_ != "scripts" || script.value("updatedAt").toString().isEmpty()) { return false; }
  if (documents_) { return saveDocument(script, {{"document", script.value("document")}}); }
  return call("scripts.update", {{"id", script.value("id")}, {"document", script.value("document")}, {"baseUpdatedAt", script.value("updatedAt")}}, true);
}
bool StoryDocumentSource::call(const QString &procedure, const QJsonObject &input, bool mutation) { // json-boundary: tRPC HTTP wire boundary
  if (busy_ || !origin_.isValid()) { return false; }
  auto url = origin_.resolved(QUrl("/trpc/" + procedure));
  const auto bytes = QJsonDocument(input).toJson(QJsonDocument::Compact); // json-boundary: tRPC HTTP wire codec
  if (!mutation) {
    QUrlQuery query;
    query.addQueryItem("input", QString::fromUtf8(bytes));
    url.setQuery(query);
  }
  QNetworkRequest request(url);
  request.setTransferTimeout(30000);
  request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
  request.setRawHeader("Authorization", "Bearer " + token_.toUtf8());
  request.setRawHeader("x-user-id", user_.toUtf8());
  request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
  auto *reply = mutation ? network_.post(request, bytes) : network_.get(request);
  busy_ = true;
  error_.clear();
  emit changed();
  connect(reply, &QNetworkReply::readyRead, this, [reply] { if (reply->bytesAvailable() > 32 * 1024 * 1024) { reply->abort(); } });
  connect(reply, &QNetworkReply::finished, this, [this, reply] {
    reply->deleteLater();
    const auto envelope = QJsonDocument::fromJson(reply->readAll()).object(); // json-boundary: tRPC HTTP wire codec
    auto data = envelope["result"].toObject()["data"].toObject();
    if (data["json"].isObject()) { data = data["json"].toObject(); }
    busy_ = false;
    if (reply->error() != QNetworkReply::NoError || envelope.contains("error") || data.isEmpty()) {
      error_ = envelope["error"].toObject()["message"].toString(reply->errorString());
    } else {
      result_ = data.toVariantMap();
    }
    emit changed();
  });
  return true;
}
} // namespace nodetool::node_editor
