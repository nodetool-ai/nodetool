#pragma once
#include <QJsonObject> // json-boundary: QML StoryWorkspace tRPC payload
#include <QNetworkAccessManager>
#include <QObject>
#include <QUrl>
#include <QVariant>

#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <nodetool/qt/receiver.h>

#include <memory>

namespace nodetool::node_editor {
class EditorHost;
// Loads one storyboard or script through <kind>.get and saves it through
// <kind>.update. It is the controller that a StoryWorkspace edits through.
class StoryDocumentSource final : public QObject {
  Q_OBJECT
  Q_PROPERTY(QVariant result READ result NOTIFY changed)
  Q_PROPERTY(bool busy READ busy NOTIFY changed)
  Q_PROPERTY(QString error READ error NOTIFY changed)
  Q_PROPERTY(QString name READ name NOTIFY changed)
public:
  // kind is "storyboards" or "scripts".
  StoryDocumentSource(QString kind, QUrl origin, QString token, QString user, QObject *parent = nullptr);
  // Loads and saves through the host's Documents while one is set. Null keeps
  // the HTTP client of the constructor (a server without a host) until A8.
  void setHost(const std::shared_ptr<EditorHost> &host);
  // The seam setHost uses. Tests pass nodetool_documents_fake.
  void setDocuments(std::shared_ptr<nodetool::documents::Documents> documents);
  QVariant result() const { return result_; }
  bool busy() const { return busy_; }
  QString error() const { return error_; }
  QString kind() const { return kind_; }
  QString name() const;
  Q_INVOKABLE bool load(const QString &id);
  Q_INVOKABLE bool saveStoryboard(const QJsonObject &storyboard); // json-boundary: QML StoryWorkspace tRPC payload
  Q_INVOKABLE bool saveScript(const QJsonObject &script); // json-boundary: QML StoryWorkspace tRPC payload
  // The board asks for these, and this window has no project browser or timeline.
  Q_INVOKABLE bool listContextResources(const QString &, bool = false) { return false; }
  Q_INVOKABLE bool assembleStoryboard(const QVariant &) { return false; }
  // Drafts stay per server, and no clip links documents here.
  Q_INVOKABLE QString draftScope() const { return origin_.toString() + QLatin1Char('\n') + user_; }
  Q_INVOKABLE QVariantList linkedResources() const { return {}; }
signals:
  void changed();
private:
  bool call(const QString &procedure, const QJsonObject &input, bool mutation); // json-boundary: tRPC HTTP wire boundary
  nodetool::documents::DocumentKind documentKind() const;
  bool loadDocument(const QString &id);
  bool saveDocument(const QJsonObject &saved, QJsonObject body); // json-boundary: document save input
  void finish(const QString &error);
  QNetworkAccessManager network_;
  QString kind_;
  QUrl origin_;
  QString token_, user_, error_;
  QVariant result_;
  bool busy_ = false;
  // Shared with the host. Null without one.
  std::shared_ptr<nodetool::documents::Documents> documents_;
  // Owned. Delivers Documents completions on this object's thread.
  std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
  // The in-flight load or save. Declared after receiver_, so destroyed first.
  nodetool::Task task_;
};
} // namespace nodetool::node_editor
