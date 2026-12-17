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
#include <atomic>
#include <cstddef>
#include <functional>
#include <map>
#include <memory>
#include <stop_token>
namespace nt::chat {
inline constexpr std::size_t kDefaultMaxWsQueueBytes =
    std::size_t{16} * 1024U * 1024U;
inline constexpr std::size_t kDefaultMaxWsQueueMessages = 8192U;

// Thread-safe per-connection inbound WebSocket GUI-queue budget.
// Synchronized via atomic counters; shared between ChatClient, the WebSocket
// worker thread, and RAII guards owned by queued GUI-thread closures.
struct WsQueueBudget {
  std::size_t maxBytes = kDefaultMaxWsQueueBytes;
  std::size_t maxMessages = kDefaultMaxWsQueueMessages;
  std::atomic<std::size_t> pendingBytes{0};
  std::atomic<std::size_t> pendingMessages{0};
  std::atomic<bool> overflowed{false};

  WsQueueBudget(std::size_t bytesLimit, std::size_t messageLimit) noexcept
      : maxBytes(bytesLimit), maxMessages(messageLimit) {}

  bool tryAcquire(std::size_t bytes) noexcept {
    if (overflowed.load(std::memory_order_acquire)) {
      return false;
    }
    auto curMsgs = pendingMessages.load(std::memory_order_relaxed);
    while (true) {
      if (curMsgs >= maxMessages) {
        return false;
      }
      if (pendingMessages.compare_exchange_weak(
              curMsgs, curMsgs + 1U, std::memory_order_acq_rel,
              std::memory_order_relaxed)) {
        break;
      }
    }
    auto curBytes = pendingBytes.load(std::memory_order_relaxed);
    while (true) {
      if (bytes > maxBytes || curBytes > maxBytes - bytes) {
        pendingMessages.fetch_sub(1U, std::memory_order_acq_rel);
        return false;
      }
      if (pendingBytes.compare_exchange_weak(
              curBytes, curBytes + bytes, std::memory_order_acq_rel,
              std::memory_order_relaxed)) {
        return true;
      }
    }
  }

  void release(std::size_t bytes) noexcept {
    pendingBytes.fetch_sub(bytes, std::memory_order_acq_rel);
    pendingMessages.fetch_sub(1U, std::memory_order_acq_rel);
  }
};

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
  void setWsQueueLimitsForTest(std::size_t maxBytes, std::size_t maxMessages) {
    m_maxWsQueueBytes = maxBytes;
    m_maxWsQueueMessages = maxMessages;
  }
  std::shared_ptr<const WsQueueBudget> wsQueueBudgetForTest() const {
    return m_wsBudget;
  }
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
  // Shared between ChatClient, the WebSocket worker thread, and RAII guards
  // owned by queued GUI callbacks whose lifetimes cross threads.
  std::shared_ptr<WsQueueBudget> m_wsBudget;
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
  std::size_t m_maxWsQueueBytes = kDefaultMaxWsQueueBytes;
  std::size_t m_maxWsQueueMessages = kDefaultMaxWsQueueMessages;
  bool m_ready = false;
  int m_mediaRequests = 0;
  QString m_openProject = QStringLiteral("default");

  nodetool::net::Client &ensureClient();
  std::shared_ptr<nodetool::qt::Receiver> ensureReceiver();
  std::shared_ptr<const nodetool::net::EgressPolicy> currentEgress() const;
  void teardownConnection();
  void receive(const QByteArray &);
  void receiveBinary(const QByteArray &);
  void acknowledgeMode();
  void sendOpenProject();
};
} // namespace nt::chat
