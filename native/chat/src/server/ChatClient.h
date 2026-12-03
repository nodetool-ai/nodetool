#pragma once
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QObject>
#include <QTemporaryDir>
#include <QWebSocket>
#include "backend/ChatBackend.h"
#include <functional>
#include <memory>
namespace nt::chat {
class ChatClient : public QObject {
  Q_OBJECT
public:
  using Callback = std::function<void(QJsonValue, QString)>;
  explicit ChatClient(QObject *parent = nullptr);
  void connectToServer(const QUrl &, const QString &);
  void disconnectFromServer();
  // Serves calls and commands from an in-process backend instead of a
  // server. The backend must outlive the client or be detached first.
  // connectToServer and disconnectFromServer detach it.
  void useBackend(ChatBackend *backend);
  void call(const QString &, QJsonObject, bool mutation, Callback);
  void upload(const QString &id, const QUrl &, Callback,
              std::function<void(qint64, qint64)> progress);
  void cancelUpload(const QString &id);
  void openMedia(const QUrl &, Callback);
  // Saves server media to a temporary file and reports its file URL. The
  // files live until the client is destroyed.
  void downloadMedia(const QUrl &, Callback);
  void fetchMedia(const QUrl &, Callback);
  bool send(const QJsonObject &);
  // Names the project whose folder the server watches for this connection.
  // Sent after every mode acknowledgement and on each change while ready.
  // An empty id names Personal ("default").
  void setOpenProject(const QString &projectId);
  QString openProject() const { return m_openProject; }
  bool ready() const { return m_ready; }
  QUrl baseUrl() const { return m_base; }
  QString token() const { return m_token; }
  quint64 epoch() const { return m_epoch; }
signals:
  void eventReceived(QJsonObject event);
  void statusChanged(QString status);
  void errorOccurred(QString error);

private:
  ChatBackend *m_backend = nullptr;
  std::unique_ptr<QTemporaryDir> m_mediaFiles;
  QNetworkAccessManager m_network;
  QWebSocket m_socket;
  QUrl m_base;
  QString m_token;
  quint64 m_epoch = 0;
  bool m_ready = false;
  int m_mediaRequests = 0;
  QString m_openProject = QStringLiteral("default");
  void receive(const QByteArray &);
  void acknowledgeMode();
  void sendOpenProject();
};
} // namespace nt::chat
