// Qt-free loopback HTTP tests for NetHttpTransport (nodetool_net).
#include "nodetool/account/account_session.h"
#include "nodetool/account/http_token_endpoint.h"
#include "nodetool/account/net_http_transport.h"
#include "nodetool/account/session_record.h"
#include "nodetool/account/storage.h"
#include "test_support.h"

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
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
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <future>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <thread>
#include <utility>
#include <vector>

using namespace nodetool::account;

namespace {

// Process-lifetime Winsock initializer on Windows; no-op on POSIX.
// Thread affinity: main test thread only (constructed before any socket use).
class WinsockGuard {
public:
#ifdef _WIN32
  WinsockGuard() {
    WSADATA data{};
    if (::WSAStartup(MAKEWORD(2, 2), &data) != 0) {
      throw std::runtime_error("WSAStartup failed");
    }
  }
  ~WinsockGuard() { (void)::WSACleanup(); }
#else
  WinsockGuard() = default;
  ~WinsockGuard() = default;
#endif
  WinsockGuard(const WinsockGuard&) = delete;
  WinsockGuard& operator=(const WinsockGuard&) = delete;
};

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
#ifdef MSG_NOSIGNAL
  constexpr int kSendFlags = MSG_NOSIGNAL;
#else
  constexpr int kSendFlags = 0;
#endif
  std::size_t sent = 0;
  while (sent < len) {
#ifdef _WIN32
    const auto n = ::send(fd, data + sent, static_cast<int>(len - sent), kSendFlags);
#else
    const auto n = ::send(fd, data + sent, len - sent, kSendFlags);
#endif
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
// Thread affinity: thread-safe. Worker state lives in a shared_ptr<State> so the
// std::jthread never captures raw `this`. Destructor requests stop and joins `thread_`.
class LoopbackHttpServer {
public:
  explicit LoopbackHttpServer(std::string response, std::chrono::milliseconds drip = {})
      : state_(std::make_shared<State>(std::move(response), drip)) {
    std::promise<uint16_t> ready;
    auto future = ready.get_future();
    thread_ = std::jthread([state = state_, ready = std::move(ready)](std::stop_token stop) mutable {
      run(std::move(state), std::move(stop), std::move(ready));
    });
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
    const std::lock_guard lock(state_->mutex);
    return state_->lastHead;
  }

  std::string lastBody() {
    const std::lock_guard lock(state_->mutex);
    return state_->lastBody;
  }

  int requests() {
    const std::lock_guard lock(state_->mutex);
    return state_->requests;
  }

  bool waitForAccepted(int targetCount, std::chrono::milliseconds timeout) {
    std::unique_lock lock(state_->mutex);
    return state_->acceptedCv.wait_for(lock, timeout, [&] { return state_->accepted >= targetCount; });
  }

private:
  // Shared between LoopbackHttpServer handle (test thread) and its std::jthread worker
  // because the worker thread runs asynchronously without capturing raw `this`.
  // Thread affinity: thread-safe; `mutex` guards recorded fields and `accepted`.
  struct State {
    State(std::string resp, std::chrono::milliseconds d) : response(std::move(resp)), drip(d) {}

    const std::string response;
    const std::chrono::milliseconds drip;
    std::mutex mutex;
    std::condition_variable acceptedCv;
    std::string lastHead;  // guarded by mutex
    std::string lastBody;  // guarded by mutex
    int requests = 0;      // guarded by mutex
    int accepted = 0;      // guarded by mutex
  };

  static void run(std::shared_ptr<State> state, std::stop_token stop, std::promise<uint16_t> ready) {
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
#ifdef SO_NOSIGPIPE
      int noSigPipe = 1;
      (void)::setsockopt(client.get(), SOL_SOCKET, SO_NOSIGPIPE,
                         reinterpret_cast<const char*>(&noSigPipe), sizeof(noSigPipe));
#endif
      {
        const std::lock_guard lock(state->mutex);
        ++state->accepted;
      }
      state->acceptedCv.notify_all();
      if (state->response.empty()) {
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
        const std::lock_guard lock(state->mutex);
        state->lastHead = raw.substr(0, headerEnd);
        state->lastBody = raw.substr(headerEnd + 4);
        ++state->requests;
      }
      if (state->drip.count() > 0) {
        for (std::size_t i = 0; i < state->response.size() && !stop.stop_requested(); ++i) {
          if (!sendAll(client.get(), &state->response[i], 1)) {
            break;
          }
          std::this_thread::sleep_for(state->drip);
        }
      } else {
        (void)sendAll(client.get(), state->response.data(), state->response.size());
      }
    }
  }

  // Shared with worker thread so the thread never dereferences raw `this`.
  std::shared_ptr<State> state_;
  uint16_t port_ = 0;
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

// A5a-7: Duplicate headers with differing case apply case-insensitive last-value-wins replacement.
void duplicateHeadersCaseInsensitiveLastWins(account_test::TestContext& t) {
  LoopbackHttpServer server("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
  NetHttpTransport transport;

  HttpRequest req;
  req.method = "POST";
  req.url = server.url("/dedup");
  req.headers = {
      {"Authorization", "Bearer stale-token"},
      {"Content-Type", "text/plain"},
      {"X-Custom", "first"},
      {"authorization", "Bearer fresh-token"},
      {"CONTENT-TYPE", "application/json"},
      {"x-custom", "second"},
  };
  req.body = "{}";
  const HttpResponse resp = transport.send(req);
  CHECK(resp.status == 200);

  const std::string lowerHead = toLowerAscii(server.lastHead());
  CHECK(lowerHead.find("bearer stale-token") == std::string::npos);
  CHECK(lowerHead.find("authorization: bearer fresh-token") != std::string::npos);
  CHECK(lowerHead.find("content-type: text/plain") == std::string::npos);
  CHECK(lowerHead.find("content-type: application/json") != std::string::npos);
  CHECK(lowerHead.find("x-custom: first") == std::string::npos);
  CHECK(lowerHead.find("x-custom: second") != std::string::npos);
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

// A5a-2: When all 6 transport slots are occupied by slow transfers, a 7th request with a
// short timeout expires in the queue at its wall-clock deadline without ever hitting the server.
void queuedRequestExpiresAtDeadlineWithoutHittingServer(account_test::TestContext& t) {
  LoopbackHttpServer silent("");
  LoopbackHttpServer fast("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
  NetHttpTransport transport;

  auto blockersCancel = std::make_shared<RequestCancel>();
  constexpr int kPoolSlots = 6;
  std::vector<std::jthread> blockers;
  blockers.reserve(kPoolSlots);
  for (int i = 0; i < kPoolSlots; ++i) {
    blockers.emplace_back([&transport, url = silent.url("/hold/" + std::to_string(i)), blockersCancel] {
      HttpRequest req;
      req.url = url;
      req.timeout = std::chrono::seconds(10);
      req.cancel = blockersCancel;
      (void)transport.send(req);
    });
  }
  CHECK(silent.waitForAccepted(kPoolSlots, std::chrono::seconds(5)));

  HttpRequest seventh;
  seventh.url = fast.url("/should-not-hit");
  seventh.timeout = std::chrono::milliseconds(100);
  const auto t0 = std::chrono::steady_clock::now();
  const HttpResponse resp = transport.send(seventh);
  const auto elapsed = std::chrono::steady_clock::now() - t0;

  CHECK(resp.status == 0);
  CHECK(elapsed >= std::chrono::milliseconds(50));
  CHECK(elapsed < std::chrono::seconds(1));
  CHECK(fast.requests() == 0);

  blockersCancel->cancel();
  blockers.clear();
}

void truncatedBodyReturnsZero(account_test::TestContext& t) {
  LoopbackHttpServer cut("HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{\"a\":");
  NetHttpTransport transport;
  HttpRequest req;
  req.url = cut.url("/");
  req.timeout = std::chrono::seconds(2);
  CHECK(transport.send(req).status == 0);
}

// A5a-12: Wait for connection acceptance and confirm the operation is still pending before cancelling.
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

  // In-flight request aborts promptly on cancel after connection is accepted.
  LoopbackHttpServer silent("");
  auto inFlightCancel = std::make_shared<RequestCancel>();
  HttpRequest silentReq;
  silentReq.url = silent.url("/");
  silentReq.timeout = std::chrono::seconds(30);
  silentReq.cancel = inFlightCancel;

  std::atomic<bool> done{false};
  std::atomic<int64_t> finishedNs{0};
  HttpResponse resp;
  std::thread sender([&] {
    resp = transport.send(silentReq);
    finishedNs.store(std::chrono::steady_clock::now().time_since_epoch().count(), std::memory_order_release);
    done.store(true, std::memory_order_release);
  });

  CHECK(silent.waitForAccepted(1, std::chrono::seconds(5)));
  CHECK(!done.load(std::memory_order_acquire));
  const auto cancelledAt = std::chrono::steady_clock::now();
  inFlightCancel->cancel();
  sender.join();
  const auto finishedAt = std::chrono::steady_clock::time_point(
      std::chrono::steady_clock::duration(finishedNs.load(std::memory_order_acquire)));
  const auto elapsed = finishedAt - cancelledAt;
  CHECK(resp.status == 0);
  CHECK(elapsed >= std::chrono::milliseconds(0));
  CHECK(elapsed < std::chrono::milliseconds(50));
}

// A5a-12: Wait for silent server acceptance and confirm refresh is still pending before stopping.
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
  std::atomic<bool> done{false};
  std::atomic<int64_t> returnedNs{0};
  RefreshOutcome outcome = RefreshOutcome::Refreshed;
  std::thread refresher([&] {
    outcome = session.refresh({}, stop.get_token());
    returnedNs.store(std::chrono::steady_clock::now().time_since_epoch().count(), std::memory_order_release);
    done.store(true, std::memory_order_release);
  });
  CHECK(silent.waitForAccepted(1, std::chrono::seconds(5)));
  CHECK(!done.load(std::memory_order_acquire));
  const auto stoppedAt = std::chrono::steady_clock::now();
  stop.request_stop();
  refresher.join();
  const auto took =
      std::chrono::steady_clock::time_point(
          std::chrono::steady_clock::duration(returnedNs.load(std::memory_order_acquire))) -
      stoppedAt;
  CHECK(took >= std::chrono::milliseconds(0));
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

// A5R2-5: Passing std::chrono::milliseconds::max() as request timeout saturates
// the monotonic deadline without signed duration overflow.
void maxMillisecondsTimeoutSaturatesWithoutOverflow(account_test::TestContext& t) {
  LoopbackHttpServer server("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
  NetHttpTransport transport;
  HttpRequest req;
  req.url = server.url("/max-timeout");
  req.timeout = std::chrono::milliseconds::max();
  const HttpResponse resp = transport.send(req);
  CHECK(resp.status == 200);
  CHECK(resp.body == "ok");
}

} // namespace

int main() {
  try {
    [[maybe_unused]] const WinsockGuard winsock;
    return account_test::runTests({
        {"getAndPostWithHeadersAndAuth", getAndPostWithHeadersAndAuth},
        {"duplicateHeadersCaseInsensitiveLastWins", duplicateHeadersCaseInsensitiveLastWins},
        {"httpErrorStatusesPreserved", httpErrorStatusesPreserved},
        {"neverFollowsRedirects", neverFollowsRedirects},
        {"enforcesRequiredOrigin", enforcesRequiredOrigin},
        {"wallClockTimeoutAndUnreachable", wallClockTimeoutAndUnreachable},
        {"queuedRequestExpiresAtDeadlineWithoutHittingServer", queuedRequestExpiresAtDeadlineWithoutHittingServer},
        {"truncatedBodyReturnsZero", truncatedBodyReturnsZero},
        {"cancellationPreAndInFlight", cancellationPreAndInFlight},
        {"refreshUntilStoppedReturnsQuickly", refreshUntilStoppedReturnsQuickly},
        {"concurrentRequestsShareOneTransport", concurrentRequestsShareOneTransport},
        {"maxMillisecondsTimeoutSaturatesWithoutOverflow", maxMillisecondsTimeoutSaturatesWithoutOverflow},
    });
  } catch (const std::exception& ex) {
    std::fprintf(stderr, "unhandled exception: %s\n", ex.what());
    return 1;
  } catch (...) {
    std::fprintf(stderr, "unhandled unknown exception\n");
    return 1;
  }
}
