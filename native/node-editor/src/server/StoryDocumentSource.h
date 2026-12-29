#pragma once
#include <QByteArray>
#include <QJsonObject> // json-boundary: QML StoryWorkspace tRPC payload
#include <QObject>
#include <QUrl>
#include <QVariant>

#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <nodetool/qt/receiver.h>

#include <memory>

namespace nodetool::node_editor {
class EditorHost;
// UI thread only. Loads one storyboard or script through <kind>.get and saves it through
// <kind>.update. It is the controller that a StoryWorkspace edits through.
class StoryDocumentSource final : public QObject {
  Q_OBJECT
  Q_PROPERTY(QVariant result READ result NOTIFY changed)
  Q_PROPERTY(bool busy READ busy NOTIFY changed)
  Q_PROPERTY(QString error READ error NOTIFY changed)
  Q_PROPERTY(QString name READ name NOTIFY changed)
public:
  // kind is "storyboards" or "scripts". `server` and `user` name the draft
  // scope until the first host arrives.
  explicit StoryDocumentSource(QString kind, const QUrl &server = {}, const QString &user = {}, QObject *parent = nullptr);
  // Loads and saves through the host's Documents. A load asked for without a
  // host, or in flight when the host is replaced, runs when the next host of
  // the same account (base URL, token and user id) arrives, and busy stays
  // true until then. A load asked for before any host runs only on a host of
  // the constructor's server and user. A host of another account clears it
  // with an error. A save in flight when the host changes ends with an error,
  // and on the same account the document loads again, so the next save uses
  // the current revision. A save without a host returns false and sets a
  // "Connect to a server" error.
  void setHost(const std::shared_ptr<EditorHost> &host);
  // The seam setHost uses. Tests pass nodetool_documents_fake. `account` is
  // the host's base URL, token and user id, joined by newlines; empty keeps
  // the current account. `scope` is the base URL and user id, the draft scope;
  // empty uses `account`.
  void setDocuments(std::shared_ptr<nodetool::documents::Documents> documents, const QString &account = {}, const QString &scope = {});
  // Fails a load that waits for a host, as when the host did not open.
  void failWaiting(const QString &message);
  // True while a host opens: a load without a host waits for it. Otherwise
  // it fails at once. false fails a waiting load.
  void expectHost(bool coming);
  QVariant result() const { return result_; }
  bool busy() const { return busy_; }
  QString error() const { return error_; }
  QString kind() const { return kind_; }
  QString name() const;
  Q_INVOKABLE bool load(const QString &id);
  Q_INVOKABLE QByteArray documentBytes() const { return documentJson_; }
  Q_INVOKABLE bool saveStoryboard(const QJsonObject &storyboard, const QByteArray &document = {}); // json-boundary: QML StoryWorkspace tRPC payload
  Q_INVOKABLE bool saveScript(const QJsonObject &script, const QByteArray &document = {}); // json-boundary: QML StoryWorkspace tRPC payload
  // Adopts a revision saved by an auxiliary controller (such as
  // StoryboardRenderController) without a redundant reload round-trip.
  void adoptResult(const QJsonObject &resource, const QByteArray &document); // json-boundary: saved storyboard/script row
  // The board asks for these, and this window has no project browser or timeline.
  Q_INVOKABLE bool listContextResources(const QString &, bool = false) { return false; }
  Q_INVOKABLE bool assembleStoryboard(const QVariant &) { return false; }
  // Drafts stay per server, and no clip links documents here.
  Q_INVOKABLE QString draftScope() const { return scope_; }
  Q_INVOKABLE QVariantList linkedResources() const { return {}; }
signals:
  void changed();
private:
  nodetool::documents::DocumentKind documentKind() const;
  bool loadDocument(const QString &id);
  bool saveDocument(const QJsonObject &saved, const QByteArray &document); // json-boundary: document save input
  void finish(const QString &error);
  QString kind_;
  // The host's base URL and user id, so drafts stay per server and account.
  QString scope_;
  // Whether the constructor named a server or user.
  bool scopeGiven_ = false;
  // The account of the last host, empty before the first one.
  QString hostAccount_;
  // Shown after a reload that follows a dropped save.
  QString note_;
  // The id of a load asked for before a host arrived.
  QString pendingLoad_;
  bool hostComing_ = false;
  // The id of the load in flight, so a replaced host can run it again.
  QString loadingId_;
  // The id of the save in flight, so a replaced host can report it as lost.
  QString savingId_;
  QString error_;
  QVariant result_;
  QByteArray documentJson_;
  bool busy_ = false;
  // Shared with the host. Null without one.
  std::shared_ptr<nodetool::documents::Documents> documents_;
  // Owned. Delivers Documents completions on this object's thread.
  std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
  // The in-flight load or save. Declared after receiver_, so destroyed first.
  nodetool::Task task_;
};
} // namespace nodetool::node_editor
