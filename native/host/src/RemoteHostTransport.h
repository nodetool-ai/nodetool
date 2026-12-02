#pragma once

#include "nodetool/graph_runner.h"
#include "nodetool/host.h"

#include <QHash>
#include <QNetworkAccessManager>
#include <QObject>
#include <QString>
#include <QStringView>
#include <QTimer>
#include <QUrl>
#include <QWebSocket>

#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>

namespace nodetool::host {

// Validates and normalizes an http/https NodeTool server base URL (stripping
// trailing slashes, query, and fragment; refusing embedded credentials).
QUrl normalizeServerBaseUrl(const QString& rawUrl);

// Maps a server `resource_change.resource_type` string (for example
// "storyboard", "timelinesequence", "imagedocument", "sketch") to the
// corresponding HostDb collection name, or empty string if unrecognized.
QString mapResourceTypeToCollection(QStringView resourceType);

// Converts between typed host::RawCallResponse and gr::ServiceCallResult so
// HostClient / HostCallResult / HostDbModel share one settlement path across
// local GraphRunner and remote HTTP/tRPC backends.
std::string errorCodeToString(ErrorCode code);
gr::ServiceCallResult toServiceCallResult(const RawCallResponse& raw);

// HTTP/tRPC Transport implementing `nodetool::host::Transport` against a remote
// or cloud NodeTool server (`/trpc/<router>.<procedure>`).
//
// Thread affinity:
// - `callAsync` and `cancel`: owning Qt UI thread only (the thread where the
//   transport is used with QNetworkAccessManager).
// - `callSync`: thread-safe (uses a call-local QNetworkAccessManager and
//   QEventLoop on the calling thread; reads only immutable URL/token config).
class RemoteHostTransport final : public Transport,
                                  public std::enable_shared_from_this<RemoteHostTransport> {
public:
  struct OperationState;

  RemoteHostTransport(std::string baseUrl, std::string authToken = {});
  ~RemoteHostTransport() override;
  RemoteHostTransport(const RemoteHostTransport&) = delete;
  RemoteHostTransport& operator=(const RemoteHostTransport&) = delete;

  [[nodiscard]] bool isValid() const noexcept { return m_baseUrl.isValid(); }
  [[nodiscard]] const QUrl& baseUrl() const noexcept { return m_baseUrl; }

  std::string backendName() const override { return "server-client"; }

  RawCallResponse callSync(std::string_view service, std::string_view requestJson,
                           std::chrono::milliseconds timeout) override;

  CancelToken callAsync(std::string_view service, std::string_view requestJson,
                        std::function<void(RawCallResponse)> callback) override;

  bool cancel(CancelToken token) override;

  void cancelAll();

private:
  void dispatchOperation(QNetworkAccessManager& nam, const std::shared_ptr<OperationState>& op,
                         std::string_view service, std::string_view requestJson,
                         int timeoutMs) const;

  const QUrl m_baseUrl;
  const QString m_authToken;

  // UI-thread-only async state.
  std::unique_ptr<QNetworkAccessManager> m_nam;
  uint64_t m_nextToken = 1;
  // Shared ownership is required because an in-flight multi-step HTTP
  // operation's QNetworkReply::finished continuations and the cancellation map
  // both reference the same OperationState until completion or cancellation.
  QHash<uint64_t, std::shared_ptr<OperationState>> m_ops;
};

// WebSocket observer for server `/ws` `resource_change` and `resource_resync`
// events in JSON text mode (`set_mode: "text"`).
//
// Thread affinity: UI thread only.
class RemoteResourceObserver : public QObject {
  Q_OBJECT

public:
  explicit RemoteResourceObserver(QObject* parent = nullptr);
  ~RemoteResourceObserver() override;
  RemoteResourceObserver(const RemoteResourceObserver&) = delete;
  RemoteResourceObserver& operator=(const RemoteResourceObserver&) = delete;

  void start(const QUrl& baseUrl, const QString& authToken);
  void stop();

  [[nodiscard]] bool connected() const noexcept { return m_textModeReady; }

signals:
  void connectedChanged();
  void collectionChanged(const QString& collection);
  void resyncRequested();

private slots:
  void onSocketConnected();
  void onSocketDisconnected();
  void onSocketError(QAbstractSocket::SocketError error);
  void onTextMessage(const QString& message);
  void onBinaryMessage(const QByteArray& bytes);
  void onReconnectTimeout();

private:
  void openSocket();
  void setTextModeReady(bool ready);
  void scheduleReconnect();

  QWebSocket m_socket;
  QTimer m_reconnectTimer;
  QUrl m_baseUrl;
  QString m_authToken;
  bool m_active = false;
  bool m_textModeReady = false;
  int m_reconnectDelayMs = 500;
};

}  // namespace nodetool::host
