// Qt-free loopback HTTP tests for NetHttpTransport (nodetool_net).
#include "nodetool/account/account_session.h"
#include "nodetool/account/http_token_endpoint.h"
#include "nodetool/account/net_http_transport.h"
#include "nodetool/account/session_record.h"
#include "nodetool/account/storage.h"
#include "test_support.h"

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
using SocketFd = SOCKET;
constexpr SocketFd kInvalidSocket = INVALID_SOCKET;
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
using SocketFd = int;
constexpr SocketFd kInvalidSocket = -1;
#endif

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <future>
#include <memory>
#include <mutex>
#include <stop_token>
#include <string>
#include <thread>
#include <utility>
#include <vector>

using namespace nodetool::account;

namespace {

void closeSocket(SocketFd fd) noexcept {
  if (fd == kInvalidSocket) {
    return;
  }
#ifdef _WIN32
  ::closesocket(fd);
#else
  ::close(fd);
#endif
}

// Single-owner RAII wrapper for a socket file descriptor.
// Thread affinity: one owning thread until moved.
class ScopedSocket {
public:
  ScopedSocket() = default;
  explicit ScopedSocket(SocketFd fd) noexcept : fd_(fd) {}
  ~ScopedSocket() { reset(); }
  ScopedSocket(const ScopedSocket&) = delete;
  ScopedSocket& operator=(const ScopedSocket&) = delete;
  ScopedSocket(ScopedSocket&& other) noexcept : fd_(std::exchange(other.fd_, kInvalidSocket)) {}
  ScopedSocket& operator=(ScopedSocket&& other) noexcept {
    if (this != &other) {
      reset();
      fd_ = std::exchange(other.fd_, kInvalidSocket);
    }
    return *this;
  }

  SocketFd get() const noexcept { return fd_; }
  bool valid() const noexcept { return fd_ != kInvalidSocket; }
  void reset(SocketFd fd = kInvalidSocket) noexcept {
    if (fd_ != kInvalidSocket) {
      closeSocket(fd_);
    }
    fd_ = fd;
  }

private:
  SocketFd fd_ = kInvalidSocket;
};

bool pollReadable(SocketFd fd, int timeoutMs) {
#ifdef _WIN32
  WSAPOLLFD pfd{};
  pfd.fd = fd;
  pfd.events = POLLRDNORM;
  return ::WSAPoll(&pfd, 1, timeoutMs) > 0;
#else
  pollfd pfd{};
  pfd.fd = fd;
  pfd.events = POLLIN;
  return ::poll(&pfd, 1, timeoutMs) > 0;
#endif
}

bool sendAll(SocketFd fd, const char* data, std::size_t len) {
  std::size_t sent = 0;
  while (sent < len) {
    const auto n = ::send(fd, data + sent, len - sent, 0);
    if (n <= 0) {
      return false;
    }
    sent += static_cast<std::size_t>(n);
  }
  return true;
}

std::string toLowerAscii(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return s;
}

// Minimal loopback HTTP server on 127.0.0.1 for unit tests.
// Thread affinity: thread-safe. The server socket runs on `thread_`; `mutex_`
// guards recorded requests. Destructor requests stop and joins `thread_`.
class LoopbackHttpServer {
public:
  explicit LoopbackHttpServer(std::string response, std::chrono::milliseconds drip = {})
      : response_(std::move(response)), drip_(drip) {
    std::promise<uint16_t> ready;
    auto future = ready.get_future();
    thread_ = std::jthread([this, &ready](std::stop_token stop) { run(std::move(stop), ready); });
    port_ = future.get();
  }

  ~LoopbackHttpServer() {
    thread_.request_stop();
    if (thread_.joinable()) {
      thread_.join();
    }
  }
  LoopbackHttpServer(const LoopbackHttpServer&) = delete;
  LoopbackHttpServer& operator=(const LoopbackHttpServer&) = delete;

  uint16_t port() const noexcept { return port_; }
  std::string url(const std::string& path = "/") const {
    return "http://127.0.0.1:" + std::to_string(port_) + path;
  }

  std::string lastHead() {
    const std::lock_guard lock(mutex_);
    return lastHead_;
  }

  std::string lastBody() {
    const std::lock_guard lock(mutex_);
    return lastBody_;
  }

  int requests() {
    const std::lock_guard lock(mutex_);
    return requests_;
  }

private:
  void run(std::stop_token stop, std::promise<uint16_t>& ready) {
    ScopedSocket listener(::socket(AF_INET, SOCK_STREAM, 0));
    if (!listener.valid()) {
      ready.set_value(0);
      return;
    }
    int reuse = 1;
    (void)::setsockopt(listener.get(), SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&reuse), sizeof(reuse));
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = 0;
    if (::bind(listener.get(), reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) != 0 ||
        ::listen(listener.get(), 16) != 0) {
      ready.set_value(0);
      return;
    }
    socklen_t len = sizeof(addr);
    (void)::getsockname(listener.get(), reinterpret_cast<sockaddr*>(&addr), &len);
    ready.set_value(ntohs(addr.sin_port));

    std::vector<ScopedSocket> heldOpen;
    while (!stop.stop_requested()) {
      if (!pollReadable(listener.get(), 15)) {
        continue;
      }
      ScopedSocket client(::accept(listener.get(), nullptr, nullptr));
      if (!client.valid()) {
        continue;
      }
      if (response_.empty()) {
        // Silent server: accept TCP connection and never respond.
        heldOpen.push_back(std::move(client));
        continue;
      }
      std::string raw;
      std::size_t headerEnd = std::string::npos;
      const auto readDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
      while (!stop.stop_requested() && std::chrono::steady_clock::now() < readDeadline) {
        if (!pollReadable(client.get(), 20)) {
          continue;
        }
        char buf[4096];
        const auto n = ::recv(client.get(), buf, sizeof(buf), 0);
        if (n <= 0) {
          break;
        }
        raw.append(buf, static_cast<std::size_t>(n));
        headerEnd = raw.find("\r\n\r\n");
        if (headerEnd != std::string::npos) {
          // Read any Content-Length body if present.
          const std::string lowerHead = toLowerAscii(raw.substr(0, headerEnd));
          std::size_t expectedBody = 0;
          const std::string clKey = "content-length:";
          if (const auto pos = lowerHead.find(clKey); pos != std::string::npos) {
            const auto lineEnd = lowerHead.find("\r\n", pos);
            const std::string val = lowerHead.substr(pos + clKey.size(),
                                                     lineEnd == std::string::npos ? std::string::npos : lineEnd - (pos + clKey.size()));
            const auto firstDigit = val.find_first_of("0123456789");
            if (firstDigit != std::string::npos) {
              expectedBody = static_cast<std::size_t>(std::stoull(val.substr(firstDigit)));
            }
          }
          if (raw.size() >= headerEnd + 4 + expectedBody) {
            break;
          }
        }
      }
      if (headerEnd != std::string::npos) {
        const std::lock_guard lock(mutex_);
        lastHead_ = raw.substr(0, headerEnd);
        lastBody_ = raw.substr(headerEnd + 4);
        ++requests_;
      }
      if (drip_.count() > 0) {
        for (std::size_t i = 0; i < response_.size() && !stop.stop_requested(); ++i) {
          if (!sendAll(client.get(), &response_[i], 1)) {
            break;
          }
          std::this_thread::sleep_for(drip_);
        }
      } else {
        (void)sendAll(client.get(), response_.data(), response_.size());
      }
    }
  }

  const std::string response_;
  const std::chrono::milliseconds drip_;
  uint16_t port_ = 0;
  std::mutex mutex_;
  std::string lastHead_;
  std::string lastBody_;
  int requests_ = 0;
  std::jthread thread_;
};

uint16_t allocateClosedPort() {
  ScopedSocket sock(::socket(AF_INET, SOCK_STREAM, 0));
  if (!sock.valid()) {
    return 0;
  }
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = 0;
  if (::bind(sock.get(), reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) != 0) {
    return 0;
  }
  socklen_t len = sizeof(addr);
  (void)::getsockname(sock.get(), reinterpret_cast<sockaddr*>(&addr), &len);
  return ntohs(addr.sin_port);
}

void getAndPostWithHeadersAndAuth(account_test::TestContext& t) {
  LoopbackHttpServer getServer("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello");
  NetHttpTransport transport;

  HttpRequest getReq;
  getReq.method = "GET";
  getReq.url = getServer.url("/items?q=1");
  getReq.headers = {{"X-Custom", "value1"}};
  const HttpResponse getResp = transport.send(getReq);
  CHECK(getResp.status == 200);
  CHECK(getResp.body == "hello");
  const std::string getHead = toLowerAscii(getServer.lastHead());
  CHECK(getHead.rfind("get /items?q=1 http/1.1", 0) == 0);
  CHECK(getHead.find("x-custom: value1") != std::string::npos);

  LoopbackHttpServer postServer("HTTP/1.1 201 Created\r\nContent-Length: 7\r\nConnection: close\r\n\r\n{\"a\":1}");
  HttpRequest postReq;
  postReq.method = "POST";
  postReq.url = postServer.url("/trpc/x");
  postReq.headers = {{"Authorization", "Bearer t1"}, {"x-nodetool-protocol", "1"}, {"Content-Type", "application/json"}};
  postReq.body = R"({"hello":"world"})";
  const HttpResponse postResp = transport.send(postReq);
  CHECK(postResp.status == 201);
  CHECK(postResp.body == R"({"a":1})");
  const std::string postHead = toLowerAscii(postServer.lastHead());
  CHECK(postHead.rfind("post /trpc/x http/1.1", 0) == 0);
  CHECK(postHead.find("authorization: bearer t1") != std::string::npos);
  CHECK(postHead.find("x-nodetool-protocol: 1") != std::string::npos);
  CHECK(postServer.lastBody() == R"({"hello":"world"})");
}

void httpErrorStatusesPreserved(account_test::TestContext& t) {
  LoopbackHttpServer unauthorized("HTTP/1.1 401 Unauthorized\r\nContent-Length: 16\r\nConnection: close\r\n\r\n{\"error\":\"auth\"}");
  NetHttpTransport transport;
  HttpRequest req;
  req.url = unauthorized.url("/protected");
  const HttpResponse resp = transport.send(req);
  CHECK(resp.status == 401);
  CHECK(resp.body == R"({"error":"auth"})");
}

void neverFollowsRedirects(account_test::TestContext& t) {
  LoopbackHttpServer server(
      "HTTP/1.1 302 Found\r\nLocation: /elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  NetHttpTransport transport;
  HttpRequest req;
  req.url = server.url("/");
  req.timeout = std::chrono::seconds(2);
  const HttpResponse resp = transport.send(req);
  CHECK(resp.status == 302);
  CHECK(server.requests() == 1);
}

void enforcesRequiredOrigin(account_test::TestContext& t) {
  LoopbackHttpServer server("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
  NetHttpTransport transport;
  HttpRequest req;
  req.url = server.url("/trpc/secret");
  req.requiredOrigin = "https://nt.example";
  req.timeout = std::chrono::seconds(2);
  const HttpResponse resp = transport.send(req);
  CHECK(resp.status == 0);
  CHECK(server.requests() == 0);
}

void wallClockTimeoutAndUnreachable(account_test::TestContext& t) {
  NetHttpTransport transport;

  LoopbackHttpServer silent("");
  HttpRequest silentReq;
  silentReq.url = silent.url("/");
  silentReq.timeout = std::chrono::milliseconds(250);
  const auto silentStart = std::chrono::steady_clock::now();
  CHECK(transport.send(silentReq).status == 0);
  CHECK(std::chrono::steady_clock::now() - silentStart < std::chrono::seconds(2));

  LoopbackHttpServer drip("HTTP/1.1 200 OK\r\nContent-Length: 60\r\nConnection: close\r\n\r\n" + std::string(60, 'x'),
                          std::chrono::milliseconds(50));
  HttpRequest dripReq;
  dripReq.url = drip.url("/");
  dripReq.timeout = std::chrono::milliseconds(400);
  const auto dripStart = std::chrono::steady_clock::now();
  CHECK(transport.send(dripReq).status == 0);
  CHECK(std::chrono::steady_clock::now() - dripStart < std::chrono::seconds(2));

  const uint16_t closedPort = allocateClosedPort();
  CHECK(closedPort != 0);
  HttpRequest closedReq;
  closedReq.url = "http://127.0.0.1:" + std::to_string(closedPort) + "/";
  closedReq.timeout = std::chrono::seconds(2);
  CHECK(transport.send(closedReq).status == 0);
}

void truncatedBodyReturnsZero(account_test::TestContext& t) {
  LoopbackHttpServer cut("HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{\"a\":");
  NetHttpTransport transport;
  HttpRequest req;
  req.url = cut.url("/");
  req.timeout = std::chrono::seconds(2);
  CHECK(transport.send(req).status == 0);
}

void cancellationPreAndInFlight(account_test::TestContext& t) {
  LoopbackHttpServer server("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
  NetHttpTransport transport;

  // Pre-cancelled request is never sent.
  auto preCancel = std::make_shared<RequestCancel>();
  preCancel->cancel();
  HttpRequest preReq;
  preReq.url = server.url("/");
  preReq.cancel = preCancel;
  CHECK(transport.send(preReq).status == 0);
  CHECK(server.requests() == 0);

  // In-flight request aborts immediately on cancel.
  LoopbackHttpServer silent("");
  auto inFlightCancel = std::make_shared<RequestCancel>();
  HttpRequest silentReq;
  silentReq.url = silent.url("/");
  silentReq.timeout = std::chrono::seconds(30);
  silentReq.cancel = inFlightCancel;
  std::chrono::steady_clock::time_point cancelledAt;
  std::thread canceller([inFlightCancel, &cancelledAt] {
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    cancelledAt = std::chrono::steady_clock::now();
    inFlightCancel->cancel();
  });
  const HttpResponse resp = transport.send(silentReq);
  const auto finishedAt = std::chrono::steady_clock::now();
  canceller.join();
  CHECK(resp.status == 0);
  CHECK(finishedAt - cancelledAt < std::chrono::milliseconds(200));
}

void refreshUntilStoppedReturnsQuickly(account_test::TestContext& t) {
  LoopbackHttpServer silent("");
  const std::string origin = "https://127.0.0.1:" + std::to_string(silent.port());
  account_test::TempDir data;
  MemorySecretStore keychain;
  NetHttpTransport transport;
  HttpTokenEndpoint endpoint(transport, origin);
  AccountSessionOptions options;
  options.dataDir = data.path();
  options.serverOrigin = origin;
  options.userId = "u1";
  options.nowMs = [] { return int64_t{1'000'000}; };
  AccountSession session(keychain, endpoint, std::move(options));

  SessionRecord record;
  record.state = SessionState::SignedIn;
  record.generation = 1;
  record.refreshToken = "r1";
  record.accessToken = "a1";
  record.accessExpiresAtMs = 0;
  record.userId = "u1";
  CHECK(writeSessionRecord(keychain, session.keychainAccountName(), record));
  CHECK(writeGenerationFile(session.generationPath(), {1, SessionState::SignedIn}));

  std::stop_source stop;
  std::atomic<int64_t> returnedNs{0};
  RefreshOutcome outcome = RefreshOutcome::Refreshed;
  std::thread refresher([&] {
    outcome = session.refresh({}, stop.get_token());
    returnedNs = std::chrono::steady_clock::now().time_since_epoch().count();
  });
  std::this_thread::sleep_for(std::chrono::milliseconds(250));
  const auto stoppedAt = std::chrono::steady_clock::now();
  stop.request_stop();
  refresher.join();
  const auto took =
      std::chrono::steady_clock::time_point(std::chrono::steady_clock::duration(returnedNs.load())) - stoppedAt;
  CHECK(took < std::chrono::milliseconds(20));
  CHECK(outcome == RefreshOutcome::Offline);
  CHECK(readGenerationFile(session.generationPath()).generation == uint64_t{1});
}

void concurrentRequestsShareOneTransport(account_test::TestContext& t) {
  LoopbackHttpServer server("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
  NetHttpTransport transport;
  std::atomic<int> okCount{0};
  std::vector<std::thread> threads;
  constexpr int kWorkers = 4;
  threads.reserve(kWorkers);
  for (int i = 0; i < kWorkers; ++i) {
    threads.emplace_back([&transport, &server, &okCount, i] {
      HttpRequest req;
      req.url = server.url("/w/" + std::to_string(i));
      req.timeout = std::chrono::seconds(5);
      const HttpResponse resp = transport.send(req);
      if (resp.status == 200 && resp.body == "ok") {
        okCount.fetch_add(1, std::memory_order_relaxed);
      }
    });
  }
  for (auto& th : threads) {
    th.join();
  }
  CHECK(okCount.load() == kWorkers);
}

} // namespace

int main() {
  try {
    return account_test::runTests({
        {"getAndPostWithHeadersAndAuth", getAndPostWithHeadersAndAuth},
        {"httpErrorStatusesPreserved", httpErrorStatusesPreserved},
        {"neverFollowsRedirects", neverFollowsRedirects},
        {"enforcesRequiredOrigin", enforcesRequiredOrigin},
        {"wallClockTimeoutAndUnreachable", wallClockTimeoutAndUnreachable},
        {"truncatedBodyReturnsZero", truncatedBodyReturnsZero},
        {"cancellationPreAndInFlight", cancellationPreAndInFlight},
        {"refreshUntilStoppedReturnsQuickly", refreshUntilStoppedReturnsQuickly},
        {"concurrentRequestsShareOneTransport", concurrentRequestsShareOneTransport},
    });
  } catch (const std::exception& ex) {
    std::fprintf(stderr, "unhandled exception: %s\n", ex.what());
    return 1;
  } catch (...) {
    std::fprintf(stderr, "unhandled unknown exception\n");
    return 1;
  }
}
