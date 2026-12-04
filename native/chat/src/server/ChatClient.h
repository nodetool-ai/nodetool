#pragma once
#include <QJsonObject>
#include <QObject>
#include <QTemporaryDir>
#include <QUrl>
#include <nodetool/core/result.h>
#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>
#include <nodetool/net/websocket.h>
#include <nodetool/qt/receiver.h>
#include "backend/ChatBackend.h"
#include <functional>
#include <map>
#include <memory>
#include <stop_token>
namespace nt::chat {
// GUI thread only (QObject affinity). HTTP and WebSocket I/O runs on
// nodetool::net::Client and nodetool::net::WebSocket worker threads; callbacks
// marshal back onto this object's Qt thread through nodetool::qt::Receiver.
class ChatClient : public QObject {
  Q_OBJECT
  Q_DISABLE_COPY_MOVE(ChatClient)
public:
  using Callback = std::function<void(QJsonValue, QString)>;
  explicit ChatClient(QObject *parent = nullptr);
  ~ChatClient() override;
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
  struct InFlightRequest {
    std::stop_source stop;
    nodetool::Task task;
    QString uploadId;
  };

  ChatBackend *m_backend = nullptr;
  std::unique_ptr<QTemporaryDir> m_mediaFiles;
  // Shared between ChatClient, nodetool::Op::then() weak receiver references,
  // and WebSocket worker closures whose lifetimes cross threads.
  std::shared_ptr<nodetool::qt::Receiver> m_receiver;
  // Immutable egress policy shared across in-flight nodetool::net requests and
  // the WebSocket worker thread.
  std::shared_ptr<const nodetool::net::EgressPolicy> m_egress;
  std::unique_ptr<nodetool::net::Client> m_client;
  std::stop_source m_wsStop;
  nodetool::net::WebSocket m_socket;
  std::map<quint64, InFlightRequest> m_inFlight;
  QUrl m_base;
  QString m_token;
  quint64 m_epoch = 0;
  quint64 m_nextRequestId = 0;
  bool m_ready = false;
  int m_mediaRequests = 0;
  QString m_openProject = QStringLiteral("default");

  nodetool::net::Client &ensureClient();
  std::shared_ptr<const nodetool::net::EgressPolicy> currentEgress() const;
  void teardownConnection();
  void receive(const QByteArray &);
  void receiveBinary(const QByteArray &);
  void acknowledgeMode();
  void sendOpenProject();
};
} // namespace nt::chat
