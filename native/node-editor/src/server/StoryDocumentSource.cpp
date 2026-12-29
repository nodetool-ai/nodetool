#include "StoryDocumentSource.h"
#include "qt-json/DocumentJson.h"
#include "qt-json/OrderedJson.h"
#include <QPointer>
#include <QRandomGenerator>
#include <utility>
#include "../host/EditorHost.h"
#include "../host/RowJson.h"

namespace nodetool::node_editor {
StoryDocumentSource::StoryDocumentSource(QString kind, const QUrl &server, const QString &user, QObject *parent)
    : QObject(parent), kind_(std::move(kind)), scope_(server.toString() + QLatin1Char('\n') + user),
      scopeGiven_(!server.isEmpty() || !user.isEmpty()) {}
QString StoryDocumentSource::name() const {
  return result_.toMap().value("name").toString();
}
void StoryDocumentSource::setHost(const std::shared_ptr<EditorHost> &host) {
  if (!host) { setDocuments(nullptr); return; }
  const auto scope = host->baseUrl().toString() + QLatin1Char('\n') + host->userId();
  // The token is part of the account: a new token for the same user is another session.
  setDocuments(host->documents(), host->baseUrl().toString() + QLatin1Char('\n') + host->token() + QLatin1Char('\n') + host->userId(), scope);
}
void StoryDocumentSource::setDocuments(std::shared_ptr<nodetool::documents::Documents> documents, const QString &account, const QString &scope) {
  // Before the first host, a queued load runs only on a host of the scope the source was made for.
  const bool sameAccount = hostAccount_.isEmpty()
      ? (scope.isEmpty() || !scopeGiven_ || scope == scope_)
      : (account.isEmpty() || account == hostAccount_);
  if (!account.isEmpty()) { hostAccount_ = account; scope_ = scope.isEmpty() ? account : scope; }
  const auto savedId = savingId_;
  // A load in flight on the old host runs again on a host of the same account.
  if (!loadingId_.isEmpty() && pendingLoad_.isEmpty()) { pendingLoad_ = loadingId_; }
  task_ = nodetool::Task{};
  loadingId_.clear();
  savingId_.clear();
  documents_ = std::move(documents);
  if (!savedId.isEmpty()) {
    if (!sameAccount) {
      pendingLoad_.clear();
      finish(tr("The save did not finish because the server connection changed. Save again."));
      return;
    }
    // The save may have reached the server, so the next save needs the current
    // revision: load the document again before the user retries.
    pendingLoad_ = savedId;
    note_ = tr("The save did not finish because the server connection changed. The document was loaded again. Save again.");
    error_ = note_;
  }
  if (!pendingLoad_.isEmpty() && !sameAccount) {
    pendingLoad_.clear();
    finish(tr("The document did not load because the account changed. Open it again."));
    return;
  }
  busy_ = !pendingLoad_.isEmpty();
  emit changed();
  if (documents_ && !pendingLoad_.isEmpty()) {
    busy_ = false;
    (void)loadDocument(std::exchange(pendingLoad_, {}));
  }
}
void StoryDocumentSource::expectHost(bool coming) {
  hostComing_ = coming;
  if (!coming) { failWaiting(tr("Connect to a server to open this document.")); }
}
void StoryDocumentSource::failWaiting(const QString &message) {
  hostComing_ = false;
  if (documents_ || pendingLoad_.isEmpty()) { return; }
  pendingLoad_.clear();
  finish(message);
}
nodetool::documents::DocumentKind StoryDocumentSource::documentKind() const {
  return kind_ == "scripts" ? nodetool::documents::DocumentKind::Script : nodetool::documents::DocumentKind::Storyboard;
}
void StoryDocumentSource::finish(const QString &error) {
  busy_ = false;
  loadingId_.clear();
  savingId_.clear();
  // A reload after a dropped save keeps its note when it succeeds.
  error_ = error.isEmpty() ? note_ : error;
  note_.clear();
  emit changed();
}
bool StoryDocumentSource::loadDocument(const QString &id) {
  if (busy_) { return false; }
  busy_ = true;
  loadingId_ = id;
  error_ = note_;
  emit changed();
  task_ = documents_->load(documentKind(), id.toStdString())
              .then(receiver_, [self = QPointer(this)](nodetool::Result<nodetool::documents::DocumentEnvelope> loaded) {
                if (!self) { return; }
                if (!loaded) { self->finish(QString::fromStdString(loaded.error().message)); return; }
                const auto view = loaded.value().body.view();
                const QByteArrayView bytes(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size()));
                const auto parsed = nt::qtjson::parseJsonValue(bytes);
                if (!parsed) { self->finish(parsed.error); return; }
                auto data = parsed.value.toObject();
                if (data.isEmpty()) { self->finish(tr("The document reply is empty.")); return; }
                const auto document = nt::qtjson::jsonAt(bytes, {"document"});
                if (data.contains("document") && document.isEmpty()) { self->finish(tr("The document JSON is invalid.")); return; }
                self->documentJson_ = document;
                // The envelope's revision is the base of the next save.
                if (!loaded.value().revision.updatedAt.empty()) { data.insert("updatedAt", QString::fromStdString(loaded.value().revision.updatedAt)); }
                if (!data.contains("id")) { data.insert("id", QString::fromStdString(loaded.value().id)); }
                self->result_ = data.toVariantMap();
                self->finish({});
              });
  return true;
}
bool StoryDocumentSource::saveDocument(const QJsonObject &saved, const QByteArray &document) { // json-boundary: document save input
  if (busy_ || saved.value("updatedAt").toString().isEmpty()) { return false; }
  if (!documents_) { error_ = tr("Connect to a server to save."); emit changed(); return false; }
  QJsonObject input; // json-boundary: document save metadata
  if (kind_ == "storyboards" && !saved.value("name").toString().trimmed().isEmpty()) { input.insert("name", saved.value("name")); }
  const auto source = saved.value("id").toString() == result_.toMap().value("id").toString() ? documentJson_ : QByteArray{};
  const auto payload = document.isEmpty() ? nt::qtjson::exactJson(saved.value("document"), source) : document;
  const auto body = nt::qtjson::withDocument(input, payload);
  if (body.isEmpty()) { error_ = tr("The document could not be encoded. Your draft is retained."); emit changed(); return false; }
  nodetool::documents::SaveRequest request;
  request.kind = documentKind();
  request.id = saved.value("id").toString().toStdString();
  request.base.updatedAt = saved.value("updatedAt").toString().toStdString();
  // One id per save call; the backend replays it if the acknowledgement is lost.
  const auto a = QRandomGenerator::system()->generate64();
  const auto b = QRandomGenerator::system()->generate64();
  request.mutationId = QStringLiteral("%1%2").arg(a, 16, 16, QLatin1Char('0')).arg(b, 16, 16, QLatin1Char('0')).toStdString();
  request.body = rowjson::bytesOf(body);
  busy_ = true;
  error_.clear();
  emit changed();
  const auto id = saved.value("id").toString();
  savingId_ = id;
  task_ = documents_->save(std::move(request))
              .then(receiver_, [self = QPointer(this), id](nodetool::Result<nodetool::documents::SaveResult> result) {
                if (!self) { return; }
                if (!result) { self->finish(QString::fromStdString(result.error().message)); return; }
                // The editor shows the saved row, so read it back with its new revision.
                self->busy_ = false;
                self->savingId_.clear();
                (void)self->loadDocument(id);
              });
  return true;
}
bool StoryDocumentSource::load(const QString &id) {
  if (id.isEmpty()) { return false; }
  if (documents_) { return loadDocument(id); }
  if (!hostComing_) {
    error_ = tr("Connect to a server to open this document.");
    emit changed();
    return false;
  }
  pendingLoad_ = id;
  busy_ = true;
  error_.clear();
  emit changed();
  return true;
}
bool StoryDocumentSource::saveStoryboard(const QJsonObject &storyboard, const QByteArray &document) { // json-boundary: QML StoryWorkspace tRPC payload
  return kind_ == "storyboards" && saveDocument(storyboard, document);
}
bool StoryDocumentSource::saveScript(const QJsonObject &script, const QByteArray &document) { // json-boundary: QML StoryWorkspace tRPC payload
  return kind_ == "scripts" && saveDocument(script, document);
}
void StoryDocumentSource::adoptResult(const QJsonObject &resource, const QByteArray &document) { // json-boundary: saved storyboard/script row
  if (resource.isEmpty()) { return; }
  documentJson_ = document;
  result_ = resource.toVariantMap();
  error_.clear();
  note_.clear();
  emit changed();
}
} // namespace nodetool::node_editor
