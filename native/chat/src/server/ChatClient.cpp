#include "ChatClient.h"
#include <QBuffer>
#include <QDesktopServices>
#include <QFile>
#include <QFileInfo>
#include <QHash>
#include <QImageReader>
#include <QJsonDocument>
#include <QMimeDatabase>
#include <QPointer>
#include <QUuid>
#include <algorithm>
#include <chrono>
#include <cstddef>
#include <cstring>
#include <filesystem>
#include <string>
#include <string_view>
#include <system_error>
#include <utility>
#include <vector>
#ifndef _WIN32
#include <sys/stat.h>
#endif

namespace nt::chat {
namespace {

constexpr std::uint64_t kMaxFrameBytes = std::uint64_t{8} * 1024U * 1024U;
constexpr std::uint64_t kMaxRpcResponseBytes = std::uint64_t{8} * 1024U * 1024U;
constexpr std::uint64_t kMaxUploadFileBytes = std::uint64_t{32} * 1024U * 1024U;
constexpr std::uint64_t kMaxUploadResponseBytes = std::uint64_t{1024} * 1024U;
constexpr std::uint64_t kMaxDownloadMediaBytes = std::uint64_t{32} * 1024U * 1024U;
constexpr std::uint64_t kMaxFetchMediaBytes = std::uint64_t{16} * 1024U * 1024U;
constexpr qsizetype kMaxDataUriBytes = qsizetype{2} * 1024 * 1024;
constexpr std::size_t kUploadProgressStepBytes = std::size_t{64} * 1024U;

bool isLoopbackHost(const QString &host) {
  return host.compare(u"localhost", Qt::CaseInsensitive) == 0 ||
         host == u"127.0.0.1" || host == u"::1";
}

bool isSameHttpOrigin(const QUrl &url, const QUrl &server) {
  const auto httpScheme = [](const QString &scheme) {
    return scheme == u"wss" ? QStringLiteral("https")
         : scheme == u"ws"  ? QStringLiteral("http")
                            : scheme;
  };
  const QString scheme = httpScheme(url.scheme());
  if (scheme != httpScheme(server.scheme()) ||
      (scheme != u"http" && scheme != u"https") || url.host().isEmpty() ||
      url.host().compare(server.host(), Qt::CaseInsensitive) != 0) {
    return false;
  }
  const int defaultPort = scheme == u"https" ? 443 : 80;
  return url.port(defaultPort) == server.port(defaultPort);
}

// Sets `Authorization: Bearer <token>` only on a request to the connected
// server's origin, with ws and wss counted as http and https.
void attachServerToken(std::vector<nodetool::net::Header> &headers,
                       const QUrl &url, const QUrl &server,
                       const QString &token) {
  if (token.isEmpty() || !isSameHttpOrigin(url, server)) {
    return;
  }
  headers.push_back({"Authorization", "Bearer " + token.toStdString()});
}

std::shared_ptr<const nodetool::net::EgressPolicy> buildServerEgress(const QUrl &base) {
  if ((base.scheme() != u"http" && base.scheme() != u"https") ||
      base.host().isEmpty()) {
    return nodetool::net::EgressPolicy::allowlist({});
  }
  if (isLoopbackHost(base.host())) {
    return nodetool::net::EgressPolicy::loopbackOnly();
  }
  auto httpOriginUrl = base;
  httpOriginUrl.setPath(QString{});
  httpOriginUrl.setQuery(QString{});
  httpOriginUrl.setFragment(QString{});
  auto wsOriginUrl = httpOriginUrl;
  wsOriginUrl.setScheme(base.scheme() == u"https" ? QStringLiteral("wss")
                                                  : QStringLiteral("ws"));
  nodetool::net::OriginRule rule;
  rule.id = "chat-server";
  rule.origins = {
      httpOriginUrl.toString(QUrl::FullyEncoded).toStdString(),
      wsOriginUrl.toString(QUrl::FullyEncoded).toStdString(),
  };
  rule.allowPrivateIp = true;
  return nodetool::net::EgressPolicy::allowlist({std::move(rule)});
}

nodetool::Bytes toBytes(const QByteArray &data) {
  std::vector<std::byte> bytes(static_cast<std::size_t>(data.size()));
  if (!bytes.empty()) {
    std::memcpy(bytes.data(), data.constData(), bytes.size());
  }
  return nodetool::Bytes(std::move(bytes));
}

QByteArray fromBytes(const nodetool::Bytes &bytes) {
  const auto view = bytes.view();
  return QByteArray(reinterpret_cast<const char *>(view.data()),
                    static_cast<qsizetype>(view.size()));
}

QString httpStatusError(const nodetool::net::ResponseHead &head) {
  if (!head.statusText.empty()) {
    return QStringLiteral("HTTP %1 %2")
        .arg(head.status)
        .arg(QString::fromStdString(head.statusText));
  }
  return QStringLiteral("HTTP %1").arg(head.status);
}

QString headerValue(const nodetool::net::ResponseHead &head,
                    std::string_view name) {
  const auto value = head.header(name);
  if (!value) {
    return {};
  }
  return QString::fromUtf8(value->data(), static_cast<qsizetype>(value->size()));
}

// Worker-thread only once handed to nodetool::net::Request::bodyReader.
struct UploadBodyState {
  std::vector<std::byte> payload;
  std::size_t offset = 0;
  std::size_t lastReported = 0;
};

// Thread-safe RAII lease over one WsQueueBudget reservation.
// Shared via std::shared_ptr because nodetool::qt::Receiver::post() takes
// std::function<void()>, which requires copyable callables. The destructor
// decrements the atomic budget exactly once when the queued callback finishes
// running or is destroyed/discarded on disconnect.
class WsQueueGuard {
public:
  WsQueueGuard(std::shared_ptr<WsQueueBudget> budget,
               std::size_t bytes) noexcept
      : m_budget(std::move(budget)), m_bytes(bytes) {}
  ~WsQueueGuard() {
    if (m_budget) {
      m_budget->release(m_bytes);
    }
  }
  WsQueueGuard(const WsQueueGuard &) = delete;
  WsQueueGuard &operator=(const WsQueueGuard &) = delete;
  WsQueueGuard(WsQueueGuard &&) = delete;
  WsQueueGuard &operator=(WsQueueGuard &&) = delete;

private:
  // Shared with ChatClient and the WebSocket worker thread across threads.
  std::shared_ptr<WsQueueBudget> m_budget;
  std::size_t m_bytes = 0;
};

} // namespace

ChatClient::ChatClient(QObject *parent)
    : QObject(parent), m_receiver(nodetool::qt::Receiver::create(this)) {}

ChatClient::~ChatClient() {
  teardownConnection();
  m_receiver.reset();
}

nodetool::net::Client &ChatClient::ensureClient() {
  if (!m_client) {
    nodetool::net::ClientOptions options;
    options.useSystemProxy = true;
    m_client = std::make_unique<nodetool::net::Client>(std::move(options));
  }
  return *m_client;
}

std::shared_ptr<nodetool::qt::Receiver> ChatClient::ensureReceiver() {
  if (!m_receiver) {
    m_receiver = nodetool::qt::Receiver::create(this);
  }
  return m_receiver;
}

std::shared_ptr<const nodetool::net::EgressPolicy> ChatClient::currentEgress() const {
  if (m_egress) {
    return m_egress;
  }
  return buildServerEgress(m_base);
}

void ChatClient::teardownConnection() {
  ++m_epoch;
  if (m_backend) {
    std::exchange(m_backend, nullptr)->close();
  }
  m_mediaFiles.reset();
  for (auto &[id, request] : m_inFlight) {
    (void)id;
    request.stop.request_stop();
  }
  m_inFlight.clear();
  m_mediaRequests = 0;
  m_ready = false;
  m_wsStop.request_stop();
  if (m_socket) {
    m_socket.shutdown();
    m_socket = {};
  }
  m_wsStop = {};
  if (m_client) {
    m_client->shutdown();
    m_client.reset();
  }
  m_receiver.reset();
  m_wsBudget.reset();
  m_egress.reset();
  m_base.clear();
  m_token.clear();
}

void ChatClient::connectToServer(const QUrl &base, const QString &token) {
  disconnectFromServer();
  if ((base.scheme() != "http" && base.scheme() != "https") ||
      base.host().isEmpty() || !base.userInfo().isEmpty()) {
    emit errorOccurred("Enter an HTTP or HTTPS server URL without credentials");
    return;
  }
  if (base.scheme() == "http" && !token.isEmpty() &&
      !isLoopbackHost(base.host())) {
    emit errorOccurred("Authentication requires HTTPS for remote servers");
    return;
  }
  m_base = base;
  m_token = token;
  m_egress = buildServerEgress(base);
  emit statusChanged("connecting");

  auto url = base;
  url.setScheme(base.scheme() == "https" ? "wss" : "ws");
  url.setPath("/ws");
  url.setQuery(QString{});
  url.setFragment({});

  nodetool::net::WsRequest request;
  request.url = url.toString(QUrl::FullyEncoded).toStdString();
  request.headers.push_back({"X-Nodetool-Client", "native-chat"});
  attachServerToken(request.headers, url, base, token);
  request.maxMessageBytes = static_cast<std::size_t>(kMaxFrameBytes);
  request.egress = m_egress;

  const auto epoch = m_epoch;
  const auto receiver = ensureReceiver();
  m_wsBudget = std::make_shared<WsQueueBudget>(m_maxWsQueueBytes,
                                               m_maxWsQueueMessages);
  const auto budget = m_wsBudget;
  std::stop_source wsStop;
  m_wsStop = wsStop;
  QPointer<ChatClient> self(this);

  nodetool::net::WsHandlers handlers;
  handlers.onOpen = [receiver, self, epoch,
                     budget](const nodetool::net::ResponseHead &) {
    if (budget->overflowed.load(std::memory_order_acquire)) {
      return;
    }
    receiver->post([self, epoch] {
      if (!self || epoch != self->m_epoch || !self->m_socket) {
        return;
      }
      const auto sent = self->m_socket.sendText(
          R"({"command":"set_mode","data":{"mode":"text"}})");
      if (!sent) {
        emit self->errorOccurred(QString::fromStdString(sent.error().message));
      }
    });
  };
  handlers.onMessage = [receiver, self, epoch, budget,
                        wsStop](nodetool::net::WsMessage msg) mutable {
    const std::size_t payloadBytes = msg.payload.size();
    if (!budget->tryAcquire(payloadBytes)) {
      if (!budget->overflowed.exchange(true, std::memory_order_acq_rel)) {
        wsStop.request_stop();
        receiver->post([self, epoch] {
          if (!self || epoch != self->m_epoch) {
            return;
          }
          self->m_ready = false;
          self->m_wsStop.request_stop();
          if (self->m_socket) {
            self->m_socket.shutdown();
            self->m_socket = {};
          }
          emit self->errorOccurred(
              QStringLiteral("Incoming chat message queue limit exceeded"));
          if (self && epoch == self->m_epoch) {
            emit self->statusChanged(QStringLiteral("disconnected"));
          }
        });
      }
      return;
    }
    // std::function (Receiver::post) requires copyable callables; the RAII
    // guard releases the atomic budget once when the queued closure finishes
    // or is discarded.
    auto guard = std::make_shared<WsQueueGuard>(budget, payloadBytes);
    auto bytes = fromBytes(msg.payload);
    const auto kind = msg.kind;
    receiver->post([self, epoch, kind, bytes = std::move(bytes),
                    guard = std::move(guard)] {
      (void)guard;
      if (!self || epoch != self->m_epoch) {
        return;
      }
      if (kind == nodetool::net::WsFrameKind::Binary) {
        self->receiveBinary(bytes);
      } else {
        self->receive(bytes);
      }
    });
  };
  handlers.onClose = [receiver, self, epoch, budget](std::uint16_t,
                                                     std::string) {
    if (budget->overflowed.load(std::memory_order_acquire)) {
      return;
    }
    receiver->post([self, epoch] {
      if (!self || epoch != self->m_epoch) {
        return;
      }
      self->m_ready = false;
      emit self->statusChanged("disconnected");
    });
  };
  handlers.onError = [receiver, self, epoch, budget](nodetool::Error error) {
    if (budget->overflowed.load(std::memory_order_acquire)) {
      return;
    }
    QString message = QString::fromStdString(error.message);
    if (message.isEmpty()) {
      message = QStringLiteral("WebSocket connection error");
    }
    receiver->post([self, epoch, message = std::move(message)] {
      if (!self || epoch != self->m_epoch) {
        return;
      }
      self->m_ready = false;
      emit self->errorOccurred(message);
      if (self && epoch == self->m_epoch) {
        emit self->statusChanged("disconnected");
      }
    });
  };

  m_socket = ensureClient().connectWebSocket(
      std::move(request), std::move(handlers), wsStop.get_token());
}

void ChatClient::useBackend(ChatBackend *backend) {
  disconnectFromServer();
  if (!backend) {
    return;
  }
  m_backend = backend;
  const auto epoch = m_epoch;
  backend->open([self = QPointer(this), epoch](const QJsonObject &event) {
    if (self && epoch == self->m_epoch) {
      emit self->eventReceived(event);
    }
  });
  m_ready = true;
  emit statusChanged("connected");
}

void ChatClient::disconnectFromServer() {
  teardownConnection();
  emit statusChanged("disconnected");
}

void ChatClient::receiveBinary(const QByteArray &bytes) {
  const auto fix = QByteArray::fromHex(
      "81a76d657373616765b04d6f64652073657420746f2074657874");
  const auto map = QByteArray::fromHex(
      "de0001a76d657373616765b04d6f64652073657420746f2074657874");
  if (bytes == fix || bytes == map) {
    acknowledgeMode();
  } else {
    emit errorOccurred(
        "Unexpected binary chat frame after text-mode negotiation");
  }
}

void ChatClient::receive(const QByteArray &bytes) {
  if (static_cast<std::uint64_t>(bytes.size()) > kMaxFrameBytes) {
    emit errorOccurred("Chat frame exceeds 8 MiB");
    return;
  }
  QJsonParseError error;
  auto doc = QJsonDocument::fromJson(bytes, &error);
  if (error.error != QJsonParseError::NoError || !doc.isObject()) {
    emit errorOccurred("Invalid chat JSON frame");
    return;
  }
  const auto event = doc.object();
  if (event["message"] == "Mode set to text") {
    acknowledgeMode();
    return;
  }
  if (event["type"] == "ping") {
    send({{"type", "pong"}});
    return;
  }
  emit eventReceived(event);
}

void ChatClient::acknowledgeMode() {
  m_ready = true;
  sendOpenProject();
  emit statusChanged("connected");
}

void ChatClient::setOpenProject(const QString &projectId) {
  const auto id = projectId.isEmpty() ? QStringLiteral("default") : projectId;
  if (id == m_openProject) {
    return;
  }
  m_openProject = id;
  if (m_ready) {
    sendOpenProject();
  }
}

void ChatClient::sendOpenProject() {
  send({{"command", "set_open_project"},
        {"data", QJsonObject{{"project_id", m_openProject}}}});
}

bool ChatClient::send(const QJsonObject &object) {
  if (!m_ready) {
    emit errorOccurred("Connect before sending. The prompt was not resent.");
    return false;
  }
  if (m_backend) {
    return m_backend->send(object);
  }
  if (!m_socket) {
    return false;
  }
  const auto json = QJsonDocument(object).toJson(QJsonDocument::Compact);
  const auto res = m_socket.sendText(
      std::string_view(json.constData(), static_cast<std::size_t>(json.size())));
  return res.has_value();
}

void ChatClient::cancelUpload(const QString &id) {
  std::vector<quint64> matching;
  for (const auto &[reqId, entry] : m_inFlight) {
    if (entry.uploadId == id) {
      matching.push_back(reqId);
    }
  }
  for (const auto reqId : matching) {
    if (auto it = m_inFlight.find(reqId); it != m_inFlight.end()) {
      it->second.stop.request_stop();
      it->second.task.cancel();
    }
  }
}

void ChatClient::upload(const QString &id, const QUrl &local, Callback callback,
                        std::function<void(qint64, qint64)> progress) {
  if (m_backend) {
    callback({}, "Uploads need a NodeTool server");
    return;
  }
  if (!local.isLocalFile()) {
    callback({}, "Choose a local file");
    return;
  }
  const QString localPath = local.toLocalFile();
  const QFileInfo fileInfo(localPath);
  std::error_code fsError;
  const bool regularFile =
      std::filesystem::is_regular_file(fileInfo.filesystemFilePath(), fsError);
  if (fsError || !regularFile || !fileInfo.isFile()) {
    callback({}, "File is unreadable or exceeds 32 MiB");
    return;
  }
  QFile file(localPath);
  if (!file.open(QIODevice::ReadOnly)) {
    callback({}, "File is unreadable or exceeds 32 MiB");
    return;
  }
#ifndef _WIN32
  struct stat st {};
  if (::fstat(file.handle(), &st) != 0 || !S_ISREG(st.st_mode)) {
    file.close();
    callback({}, "File is unreadable or exceeds 32 MiB");
    return;
  }
#endif
  if (file.size() < 0 ||
      static_cast<std::uint64_t>(file.size()) > kMaxUploadFileBytes) {
    file.close();
    callback({}, "File is unreadable or exceeds 32 MiB");
    return;
  }
  const auto fileBytes =
      file.read(static_cast<qint64>(kMaxUploadFileBytes + 1U));
  const auto readError = file.error();
  file.close();
  if (readError != QFileDevice::NoError ||
      static_cast<std::uint64_t>(fileBytes.size()) > kMaxUploadFileBytes) {
    callback({}, "File is unreadable or exceeds 32 MiB");
    return;
  }

  const auto name = QFileInfo(file.fileName()).fileName();
  const auto safeName =
      QString(name).replace('"', '_').replace('\r', '_').replace('\n', '_');
  const auto contentType =
      QMimeDatabase().mimeTypeForFile(file.fileName()).name();
  const auto boundary =
      QStringLiteral("----nodetool-%1")
          .arg(QUuid::createUuid().toString(QUuid::Id128));

  const QByteArray preamble =
      "--" + boundary.toUtf8() + "\r\n" +
      "Content-Disposition: form-data; name=\"file\"; filename=\"" +
      safeName.toUtf8() + "\"\r\n" +
      "Content-Type: " + contentType.toUtf8() + "\r\n\r\n";
  const QByteArray epilogue = "\r\n--" + boundary.toUtf8() + "--\r\n";

  // std::function (BodyReader) requires copyable callables; UploadBodyState is
  // touched exclusively on nodetool::net::Client's worker thread.
  auto bodyState = std::make_shared<UploadBodyState>();
  const std::size_t totalSize =
      static_cast<std::size_t>(preamble.size()) +
      static_cast<std::size_t>(fileBytes.size()) +
      static_cast<std::size_t>(epilogue.size());
  bodyState->payload.resize(totalSize);
  auto *dest = bodyState->payload.data();
  std::memcpy(dest, preamble.constData(), static_cast<std::size_t>(preamble.size()));
  dest += preamble.size();
  if (!fileBytes.isEmpty()) {
    std::memcpy(dest, fileBytes.constData(), static_cast<std::size_t>(fileBytes.size()));
    dest += fileBytes.size();
  }
  std::memcpy(dest, epilogue.constData(), static_cast<std::size_t>(epilogue.size()));

  const auto url = m_base.resolved(QUrl("/api/assets"));
  nodetool::net::Request request;
  request.method = "POST";
  request.url = url.toString(QUrl::FullyEncoded).toStdString();
  request.headers.push_back(
      {"Content-Type",
       "multipart/form-data; boundary=" + boundary.toStdString()});
  attachServerToken(request.headers, url, m_base, m_token);
  request.contentLength = static_cast<std::uint64_t>(totalSize);
  request.maxRedirects = 0;
  request.timeout = std::chrono::milliseconds(60000);
  request.maxResponseBytes = kMaxUploadResponseBytes;
  request.egress = currentEgress();

  const auto epoch = m_epoch;
  const auto requestId = ++m_nextRequestId;
  std::stop_source stopSource;
  const auto stopToken = stopSource.get_token();
  const auto receiver = ensureReceiver();
  QPointer<ChatClient> self(this);

  request.bodyReader = [bodyState = std::move(bodyState), receiver, self, epoch,
                        stopToken, progress = std::move(progress)](
                           std::span<std::byte> out,
                           nodetool::net::StreamControl) mutable
      -> nodetool::net::BodyReadResult {
    if (stopToken.stop_requested()) {
      return {.abort = true};
    }
    const std::size_t total = bodyState->payload.size();
    if (bodyState->offset >= total) {
      return {.bytes = 0, .eof = true};
    }
    const std::size_t chunk = std::min(out.size(), total - bodyState->offset);
    if (chunk > 0) {
      std::memcpy(out.data(), bodyState->payload.data() + bodyState->offset, chunk);
      bodyState->offset += chunk;
    }
    const bool done = bodyState->offset >= total;
    if (progress &&
        (done || bodyState->offset - bodyState->lastReported >= kUploadProgressStepBytes)) {
      bodyState->lastReported = bodyState->offset;
      const auto sent = static_cast<qint64>(bodyState->offset);
      const auto totalBytes = static_cast<qint64>(total);
      receiver->post([self, epoch, progress, sent, totalBytes] {
        if (self && epoch == self->m_epoch) {
          progress(sent, totalBytes);
        }
      });
    }
    return {.bytes = chunk, .eof = false};
  };

  auto task = ensureClient()
                  .send(std::move(request), stopToken)
                  .then(receiver,
                        [self, epoch, requestId,
                         callback = std::move(callback)](
                            nodetool::Result<nodetool::net::Response> result) {
                          if (!self) {
                            return;
                          }
                          self->m_inFlight.erase(requestId);
                          if (epoch != self->m_epoch) {
                            return;
                          }
                          if (!result) {
                            callback({},
                                     QString::fromStdString(result.error().message));
                            return;
                          }
                          const auto &response = result.value();
                          const auto body = fromBytes(response.body);
                          if (response.head.status < 200 ||
                              response.head.status >= 300 ||
                              static_cast<std::uint64_t>(body.size()) >
                                  kMaxUploadResponseBytes) {
                            callback({}, httpStatusError(response.head));
                            return;
                          }
                          callback(QJsonDocument::fromJson(body).object(), {});
                        });

  m_inFlight.emplace(
      requestId,
      InFlightRequest{std::move(stopSource), std::move(task), id});
}

void ChatClient::openMedia(const QUrl &input, Callback callback) {
  downloadMedia(input, [callback = std::move(callback)](
                           const QJsonValue &file, const QString &error) {
    if (!error.isEmpty()) {
      callback({}, error);
      return;
    }
    if (!QDesktopServices::openUrl(QUrl(file.toString()))) {
      callback({}, "No system media viewer available");
    } else {
      callback({}, {});
    }
  });
}

void ChatClient::downloadMedia(const QUrl &input, Callback callback) {
  if (m_backend) {
    callback({}, "Media needs a NodeTool server");
    return;
  }
  const auto url = m_base.resolved(input);
  if ((url.scheme() != "https" && url.scheme() != "http") ||
      !isSameHttpOrigin(url, m_base)) {
    callback({}, "Media must be served by the connected server");
    return;
  }
  if (m_mediaRequests >= 4) {
    callback({}, "Media downloads are busy. Try again.");
    return;
  }

  nodetool::net::Request request;
  request.method = "GET";
  request.url = url.toString(QUrl::FullyEncoded).toStdString();
  attachServerToken(request.headers, url, m_base, m_token);
  request.maxRedirects = 0;
  request.timeout = std::chrono::milliseconds(30000);
  request.maxResponseBytes = kMaxDownloadMediaBytes;
  request.egress = currentEgress();

  ++m_mediaRequests;
  const auto epoch = m_epoch;
  const auto requestId = ++m_nextRequestId;
  std::stop_source stopSource;
  const auto stopToken = stopSource.get_token();
  QPointer<ChatClient> self(this);

  auto task = ensureClient()
                  .send(std::move(request), stopToken)
                  .then(ensureReceiver(),
                        [self, epoch, requestId, // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ std::function storage owned by OpState
                         callback = std::move(callback)](
                            nodetool::Result<nodetool::net::Response> result) {
                          if (!self) {
                            return;
                          }
                          self->m_inFlight.erase(requestId);
                          if (epoch != self->m_epoch) {
                            return;
                          }
                          --self->m_mediaRequests;
                          if (!result) {
                            callback({},
                                     "Media unavailable or unsupported (32 MiB download limit)");
                            return;
                          }
                          const auto &response = result.value();
                          const auto bytes = fromBytes(response.body);
                          const auto mime = headerValue(response.head, "content-type")
                                                .section(';', 0, 0)
                                                .trimmed()
                                                .toLower();
                          const QHash<QString, QString> extensions{
                              {"audio/mpeg", ".mp3"}, {"audio/wav", ".wav"},
                              {"audio/ogg", ".ogg"},  {"audio/mp4", ".m4a"},
                              {"video/mp4", ".mp4"},  {"video/webm", ".webm"}};
                          if (response.head.status < 200 ||
                              response.head.status >= 300 ||
                              static_cast<std::uint64_t>(bytes.size()) >
                                  kMaxDownloadMediaBytes ||
                              !extensions.contains(mime)) {
                            callback({},
                                     "Media unavailable or unsupported (32 MiB download limit)");
                            return;
                          }
                          if (!self->m_mediaFiles) {
                            self->m_mediaFiles = std::make_unique<QTemporaryDir>();
                          }
                          const auto path = self->m_mediaFiles->filePath(
                              QUuid::createUuid().toString(QUuid::Id128) +
                              extensions[mime]);
                          QFile file(path);
                          if (!file.open(QIODevice::WriteOnly) ||
                              file.write(bytes) != bytes.size()) {
                            callback({}, "Could not save media");
                            return;
                          }
                          file.close();
                          callback(QUrl::fromLocalFile(path).toString(), {});
                        });

  m_inFlight.emplace(
      requestId,
      InFlightRequest{std::move(stopSource), std::move(task), {}});
}

void ChatClient::fetchMedia(const QUrl &input, Callback callback) {
  if (input.scheme() == "data") {
    const auto source = input.toString();
    if (source.size() > kMaxDataUriBytes) {
      callback({}, "Image preview too large");
      return;
    }
    const auto comma = source.indexOf(',');
    const auto bytes = QByteArray::fromBase64(source.mid(comma + 1).toLatin1());
    QBuffer buffer;
    buffer.setData(bytes);
    buffer.open(QIODevice::ReadOnly);
    QImageReader reader(&buffer);
    const auto size = reader.size();
    if (comma < 0 || source.size() > kMaxDataUriBytes ||
        (!source.startsWith("data:image/png;base64,") &&
         !source.startsWith("data:image/jpeg;base64,")) ||
        !size.isValid() || qint64(size.width()) * size.height() > 16000000) {
      callback({}, "Image preview unavailable");
      return;
    }
    callback(source, {});
    return;
  }
  if (m_backend) {
    callback({}, "Media needs a NodeTool server");
    return;
  }
  if (m_mediaRequests >= 4) {
    callback({}, "Too many image previews in flight");
    return;
  }
  const auto url = m_base.resolved(input);
  if (url.scheme() != "https" && url.scheme() != "http") {
    callback({}, "Unsupported media URL");
    return;
  }
  if (!isSameHttpOrigin(url, m_base)) {
    callback({}, "External media requires opening an explicit link");
    return;
  }

  nodetool::net::Request request;
  request.method = "GET";
  request.url = url.toString(QUrl::FullyEncoded).toStdString();
  attachServerToken(request.headers, url, m_base, m_token);
  request.maxRedirects = 0;
  request.timeout = std::chrono::milliseconds(30000);
  request.maxResponseBytes = kMaxFetchMediaBytes;
  request.egress = currentEgress();

  ++m_mediaRequests;
  const auto epoch = m_epoch;
  const auto requestId = ++m_nextRequestId;
  std::stop_source stopSource;
  const auto stopToken = stopSource.get_token();
  QPointer<ChatClient> self(this);

  auto task = ensureClient()
                  .send(std::move(request), stopToken)
                  .then(ensureReceiver(),
                        [self, epoch, requestId,
                         callback = std::move(callback)](
                            nodetool::Result<nodetool::net::Response> result) {
                          if (!self) {
                            return;
                          }
                          self->m_inFlight.erase(requestId);
                          if (epoch != self->m_epoch) {
                            return;
                          }
                          --self->m_mediaRequests;
                          if (!result) {
                            callback({}, "Image preview unavailable");
                            return;
                          }
                          const auto &response = result.value();
                          const auto bytes = fromBytes(response.body);
                          const auto mime =
                              headerValue(response.head, "content-type").trimmed();
                          QBuffer buffer;
                          buffer.setData(bytes);
                          buffer.open(QIODevice::ReadOnly);
                          QImageReader reader(&buffer);
                          const auto dimensions = reader.size();
                          if (response.head.status < 200 ||
                              response.head.status >= 300 ||
                              static_cast<std::uint64_t>(bytes.size()) >
                                  kMaxFetchMediaBytes ||
                              !mime.startsWith("image/", Qt::CaseInsensitive) ||
                              mime.contains("svg", Qt::CaseInsensitive) ||
                              !dimensions.isValid() ||
                              qint64(dimensions.width()) * dimensions.height() >
                                  16000000) {
                            callback({}, "Image preview unavailable");
                            return;
                          }
                          callback(QString("data:%1;base64,%2")
                                       .arg(mime,
                                            QString::fromLatin1(bytes.toBase64())),
                                   {});
                        });

  m_inFlight.emplace(
      requestId,
      InFlightRequest{std::move(stopSource), std::move(task), {}});
}

void ChatClient::call(const QString &procedure, QJsonObject input,
                      bool mutation, Callback callback) {
  const auto epoch = m_epoch;
  if (m_backend) {
    m_backend->call(procedure, input,
                    [self = QPointer(this), epoch,
                     callback = std::move(callback)](QJsonValue result,
                                                     QString error) {
                      if (self && epoch == self->m_epoch) {
                        callback(std::move(result), std::move(error));
                      }
                    });
    return;
  }
  auto url = m_base;
  url.setPath("/trpc/" + procedure);
  url.setQuery(QString{});
  url.setFragment({});
  const auto body = QJsonDocument(input).toJson(QJsonDocument::Compact);
  if (!mutation) {
    url.setQuery("input=" + QString::fromLatin1(QUrl::toPercentEncoding(
                                QString::fromUtf8(body))),
                 QUrl::StrictMode);
  }

  nodetool::net::Request request;
  request.method = mutation ? "POST" : "GET";
  request.url = url.toString(QUrl::FullyEncoded).toStdString();
  request.headers.push_back({"Content-Type", "application/json"});
  request.headers.push_back({"X-Nodetool-Client", "native-chat"});
  attachServerToken(request.headers, url, m_base, m_token);
  if (mutation) {
    request.body = toBytes(body);
  }
  request.maxRedirects = 0;
  request.timeout = std::chrono::milliseconds(30000);
  request.maxResponseBytes = kMaxRpcResponseBytes;
  request.egress = currentEgress();

  const auto requestId = ++m_nextRequestId;
  std::stop_source stopSource;
  const auto stopToken = stopSource.get_token();
  QPointer<ChatClient> self(this);

  auto task = ensureClient()
                  .send(std::move(request), stopToken)
                  .then(ensureReceiver(),
                        [self, epoch, requestId,
                         callback = std::move(callback)](
                            nodetool::Result<nodetool::net::Response> result) {
                          if (!self) {
                            return;
                          }
                          self->m_inFlight.erase(requestId);
                          if (epoch != self->m_epoch) {
                            return;
                          }
                          if (!result) {
                            if (result.error().code == nodetool::Errc::Corrupt &&
                                result.error().message ==
                                    "response body exceeds limit") {
                              callback({}, "Server response exceeds 8 MiB");
                            } else {
                              callback({}, QString::fromStdString(
                                               result.error().message));
                            }
                            return;
                          }
                          const auto &response = result.value();
                          const auto bytes = fromBytes(response.body);
                          if (static_cast<std::uint64_t>(bytes.size()) >
                              kMaxRpcResponseBytes) {
                            callback({}, "Server response exceeds 8 MiB");
                            return;
                          }
                          const auto root = QJsonDocument::fromJson(bytes).object();
                          if (root.contains("error")) {
                            callback({}, root["error"]
                                             .toObject()["message"]
                                             .toString("Server rejected request"));
                            return;
                          }
                          if (response.head.status < 200 ||
                              response.head.status >= 300) {
                            callback({}, httpStatusError(response.head));
                            return;
                          }
                          if (!root["result"].toObject().contains("data")) {
                            callback({}, "Invalid tRPC response");
                            return;
                          }
                          callback(root["result"].toObject()["data"], {});
                        });

  m_inFlight.emplace(
      requestId,
      InFlightRequest{std::move(stopSource), std::move(task), {}});
}

} // namespace nt::chat
