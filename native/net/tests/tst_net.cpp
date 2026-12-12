#include "nodetool/net/client.h"
#include "nodetool/net/egress.h"
#include "nodetool/net/websocket.h"
#include "ws_outbound_queue.h"

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#else
#include <arpa/inet.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <clocale>
#include <cstdlib>
#include <ctime>
#include <new>

#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <future>
#include <iostream>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

using namespace nodetool;
using namespace nodetool::net;
using namespace std::chrono_literals;
using Clock = std::chrono::steady_clock;

namespace {

void require(bool ok, const std::string& message) {
    if (!ok) {
        throw std::runtime_error(message);
    }
}

double elapsedMs(Clock::duration d) {
    return std::chrono::duration<double, std::milli>(d).count();
}

Bytes bytesOf(std::string_view text) {
    std::vector<std::byte> out(text.size());
    if (!text.empty()) {
        std::memcpy(out.data(), text.data(), text.size());
    }
    return Bytes(std::move(out));
}

std::string stringOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};
}

std::string toLowerAscii(std::string_view s) {
    std::string out(s);
    std::ranges::transform(out, out.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
    });
    return out;
}

// Thread-safe manual Receiver for Op::then / Task tests.
class ManualReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override {
        {
            std::lock_guard lock(m_mutex);
            m_queue.push_back(std::move(fn));
        }
        m_cv.notify_all();
    }

    bool waitAndDrainOne(std::chrono::milliseconds timeout) {
        std::function<void()> fn;
        {
            std::unique_lock lock(m_mutex);
            if (!m_cv.wait_for(lock, timeout, [&] { return !m_queue.empty(); })) {
                return false;
            }
            fn = std::move(m_queue.front());
            m_queue.pop_front();
        }
        fn();
        return true;
    }

    std::size_t drainAll() {
        std::deque<std::function<void()>> batch;
        {
            std::lock_guard lock(m_mutex);
            batch.swap(m_queue);
        }
        for (auto& fn : batch) {
            fn();
        }
        return batch.size();
    }

private:
    std::mutex m_mutex;
    std::condition_variable m_cv;
    std::deque<std::function<void()>> m_queue;  // guarded by m_mutex
};

#ifdef _WIN32
using NativeSocket = SOCKET;
inline constexpr NativeSocket kInvalidSocket = INVALID_SOCKET;

class WinsockGuard {
public:
    WinsockGuard() {
        WSADATA data{};
        if (::WSAStartup(MAKEWORD(2, 2), &data) != 0) {
            throw std::runtime_error("WSAStartup failed");
        }
    }
    ~WinsockGuard() { (void)::WSACleanup(); }
    WinsockGuard(const WinsockGuard&) = delete;
    WinsockGuard& operator=(const WinsockGuard&) = delete;
};

void closeNativeSocket(NativeSocket fd) noexcept {
    if (fd != kInvalidSocket) {
        ::closesocket(fd);
    }
}

int pollNativeSocket(NativeSocket fd, short events, int timeoutMs) noexcept {
    WSAPOLLFD p{};
    p.fd = fd;
    p.events = events;
    return ::WSAPoll(&p, 1, timeoutMs);
}

int sendNativeSocket(NativeSocket fd, const char* data, std::size_t len, int flags) noexcept {
    return ::send(fd, data, static_cast<int>(len), flags);
}

int recvNativeSocket(NativeSocket fd, char* data, std::size_t len, int flags) noexcept {
    return ::recv(fd, data, static_cast<int>(len), flags);
}

void setEnvVar(const char* name, const char* value) {
    (void)::_putenv_s(name, value != nullptr ? value : "");
}
#else
using NativeSocket = int;
inline constexpr NativeSocket kInvalidSocket = -1;

class WinsockGuard {
public:
    WinsockGuard() = default;
    ~WinsockGuard() = default;
    WinsockGuard(const WinsockGuard&) = delete;
    WinsockGuard& operator=(const WinsockGuard&) = delete;
};

void closeNativeSocket(NativeSocket fd) noexcept {
    if (fd != kInvalidSocket) {
        ::close(fd);
    }
}

int pollNativeSocket(NativeSocket fd, short events, int timeoutMs) noexcept {
    pollfd p{fd, events, 0};
    return ::poll(&p, 1, timeoutMs);
}

ssize_t sendNativeSocket(NativeSocket fd, const char* data, std::size_t len, int flags) noexcept {
    return ::send(fd, data, len, flags);
}

ssize_t recvNativeSocket(NativeSocket fd, char* data, std::size_t len, int flags) noexcept {
    return ::recv(fd, data, len, flags);  // NOLINT(clang-analyzer-unix.BlockInCriticalSection): std::weak_ptr::lock is atomic refcount, not a mutex
}

void setEnvVar(const char* name, const char* value) {
    if (value != nullptr) {
        (void)::setenv(name, value, 1);
    } else {
        (void)::unsetenv(name);
    }
}
#endif

class ScopedEnvVar {
public:
    ScopedEnvVar(std::string name, std::optional<std::string> value) : m_name(std::move(name)) {
        if (const char* prev = std::getenv(m_name.c_str())) {
            m_previous = prev;
        }
        setEnvVar(m_name.c_str(), value ? value->c_str() : nullptr);
    }
    ScopedEnvVar(std::string name, std::string value)
        : ScopedEnvVar(std::move(name), std::optional<std::string>(std::move(value))) {}
    ~ScopedEnvVar() {
        setEnvVar(m_name.c_str(), m_previous ? m_previous->c_str() : nullptr);
    }
    ScopedEnvVar(const ScopedEnvVar&) = delete;
    ScopedEnvVar& operator=(const ScopedEnvVar&) = delete;

private:
    std::string m_name;
    std::optional<std::string> m_previous;
};

// RAII socket descriptor for the test loopback server.
class ScopedFd {
public:
    explicit ScopedFd(NativeSocket fd = kInvalidSocket) noexcept : m_fd(fd) {}
    ~ScopedFd() { reset(); }
    ScopedFd(const ScopedFd&) = delete;
    ScopedFd& operator=(const ScopedFd&) = delete;
    ScopedFd(ScopedFd&& other) noexcept : m_fd(std::exchange(other.m_fd, kInvalidSocket)) {}
    ScopedFd& operator=(ScopedFd&& other) noexcept {
        if (this != &other) {
            reset();
            m_fd = std::exchange(other.m_fd, kInvalidSocket);
        }
        return *this;
    }
    NativeSocket get() const noexcept { return m_fd; }
    bool valid() const noexcept { return m_fd != kInvalidSocket; }
    void reset() noexcept {
        if (m_fd != kInvalidSocket) {
            closeNativeSocket(m_fd);
            m_fd = kInvalidSocket;
        }
    }

private:
    NativeSocket m_fd = kInvalidSocket;
};

struct RecordedRequest {
    std::string method;
    std::string path;
    std::string body;
    std::vector<std::pair<std::string, std::string>> headers;  // lowercase names

    std::optional<std::string> header(std::string_view lowerName) const {
        for (const auto& [k, v] : headers) {
            if (k == lowerName) {
                return v;
            }
        }
        return std::nullopt;
    }
};

struct ServerConfig {
    std::string redirectOrigin;
    std::size_t bulkBytes = std::size_t{2} * 1024U * 1024U;
    std::size_t bulkChunkSize = std::size_t{16} * 1024U;
    bool ipv6 = false;
};

// Thread-safe loopback HTTP/1.1 test server.
// Owns its listener fd, accept thread, and per-connection worker threads;
// destructor stops accept loop and joins all threads before returning.
class LoopbackServer {
public:
    using Config = ServerConfig;

    explicit LoopbackServer(ServerConfig cfg = {})
        : m_state(std::make_shared<State>(std::move(cfg))) {
        if (m_state->config.ipv6) {
            m_state->listen = ScopedFd(::socket(AF_INET6, SOCK_STREAM, 0));
            require(m_state->listen.valid(), "loopback server: ipv6 socket failed");
            int one = 1;
            ::setsockopt(m_state->listen.get(), SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one),
                         sizeof(one));
#ifdef IPV6_V6ONLY
            ::setsockopt(m_state->listen.get(), IPPROTO_IPV6, IPV6_V6ONLY, reinterpret_cast<const char*>(&one),
                         sizeof(one));
#endif
            sockaddr_in6 addr{};
            addr.sin6_family = AF_INET6;
            addr.sin6_addr = in6addr_loopback;
            require(::bind(m_state->listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0,
                    "loopback server: ipv6 bind failed");
            require(::listen(m_state->listen.get(), 32) == 0, "loopback server: ipv6 listen failed");
            socklen_t len = sizeof(addr);
            require(::getsockname(m_state->listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) == 0,
                    "loopback server: ipv6 getsockname failed");
            m_port = ntohs(addr.sin6_port);
        } else {
            m_state->listen = ScopedFd(::socket(AF_INET, SOCK_STREAM, 0));
            require(m_state->listen.valid(), "loopback server: socket failed");
            int one = 1;
            ::setsockopt(m_state->listen.get(), SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one),
                         sizeof(one));
            sockaddr_in addr{};
            addr.sin_family = AF_INET;
            addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            require(::bind(m_state->listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0,
                    "loopback server: bind failed");
            require(::listen(m_state->listen.get(), 32) == 0, "loopback server: listen failed");
            socklen_t len = sizeof(addr);
            require(::getsockname(m_state->listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) == 0,
                    "loopback server: getsockname failed");
            m_port = ntohs(addr.sin_port);
        }
        m_accept = std::jthread([weak = std::weak_ptr<State>(m_state)](std::stop_token) {
            if (auto st = weak.lock()) {
                State::acceptLoop(st);
            }
        });
    }

    ~LoopbackServer() {
        m_state->stop.store(true);
        releaseGate();
        if (m_accept.joinable()) {
            m_accept.join();
        }
        m_state->listen.reset();
        std::vector<std::jthread> workers;
        {
            std::lock_guard lock(m_state->mutex);
            workers.swap(m_state->workers);
        }
        for (auto& w : workers) {
            if (w.joinable()) {
                w.join();
            }
        }
    }

    LoopbackServer(const LoopbackServer&) = delete;
    LoopbackServer& operator=(const LoopbackServer&) = delete;

    std::uint16_t port() const noexcept { return m_port; }
    std::string origin() const { return "http://127.0.0.1:" + std::to_string(m_port); }
    int acceptCount() const noexcept { return m_state->acceptCount.load(std::memory_order_relaxed); }

    std::vector<RecordedRequest> requests() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->requests;
    }

    std::optional<Clock::time_point> slowClosedAt() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->slowClosedAt;
    }

    bool waitGateEntered(std::chrono::milliseconds timeout) {
        std::unique_lock lock(m_state->gateMutex);
        return m_state->gateCv.wait_for(lock, timeout, [&] { return m_state->gateEntered; });
    }

    void releaseGate() {
        {
            std::lock_guard lock(m_state->gateMutex);
            m_state->gateReleased = true;
        }
        m_state->gateCv.notify_all();
    }

    void resetGate() {
        std::lock_guard lock(m_state->gateMutex);
        m_state->gateEntered = false;
        m_state->gateReleased = false;
    }

private:
    // Thread-safe server state shared between LoopbackServer and its accept/connection
    // worker threads via weak_ptr so no thread lambda ever captures a raw `this`.
    struct State {
        explicit State(Config cfg) : config(std::move(cfg)) {}

        Config config;
        ScopedFd listen;
        std::atomic<int> acceptCount{0};
        std::atomic<bool> stop{false};

        mutable std::mutex mutex;
        std::vector<std::jthread> workers;              // guarded by mutex
        std::vector<RecordedRequest> requests;          // guarded by mutex
        std::optional<Clock::time_point> slowClosedAt;  // guarded by mutex

        std::mutex gateMutex;
        std::condition_variable gateCv;
        bool gateEntered = false;   // guarded by gateMutex
        bool gateReleased = false;  // guarded by gateMutex

#ifdef MSG_NOSIGNAL
        static constexpr int kSendFlags = MSG_NOSIGNAL;
#else
        static constexpr int kSendFlags = 0;
#endif

        static bool sendAll(NativeSocket fd, std::string_view data) {
            std::size_t off = 0;
            while (off < data.size()) {
                const auto n = sendNativeSocket(fd, data.data() + off, data.size() - off, kSendFlags);
                if (n <= 0) {
                    return false;
                }
                off += static_cast<std::size_t>(n);
            }
            return true;
        }

        static bool sendChunk(NativeSocket fd, std::string_view payload) {
            char header[32];
            std::snprintf(header, sizeof(header), "%zx\r\n", payload.size());
            return sendAll(fd, header) && sendAll(fd, payload) && sendAll(fd, "\r\n");
        }

        static bool peerClosed(NativeSocket fd, int waitMs) {
            if (pollNativeSocket(fd, POLLIN, waitMs) <= 0) {
                return false;
            }
            char c = 0;
            return recvNativeSocket(fd, &c, 1, MSG_PEEK) <= 0;
        }

        static bool recvSome(NativeSocket fd, std::string& buf, const std::atomic<bool>& stopFlag) {
            while (!stopFlag.load()) {
                const int rc = pollNativeSocket(fd, POLLIN, 20);
                if (rc == 0) {
                    continue;
                }
                if (rc < 0) {
                    return false;
                }
                char tmp[8192];
                const auto n = recvNativeSocket(fd, tmp, sizeof(tmp), 0);
                if (n <= 0) {
                    return false;
                }
                buf.append(tmp, static_cast<std::size_t>(n));
                return true;
            }
            return false;
        }

        bool readChunkedBody(NativeSocket fd, std::string& buf, std::string& outBody) {
            for (;;) {
                auto lineEnd = buf.find("\r\n");
                while (lineEnd == std::string::npos) {
                    if (!recvSome(fd, buf, stop)) {
                        return false;
                    }
                    lineEnd = buf.find("\r\n");
                }
                const std::string sizeLine = buf.substr(0, lineEnd);
                buf.erase(0, lineEnd + 2);
                const std::size_t chunkSize = std::stoull(sizeLine, nullptr, 16);
                if (chunkSize == 0) {
                    while (buf.size() < 2) {
                        if (!recvSome(fd, buf, stop)) {
                            return false;
                        }
                    }
                    buf.erase(0, 2);
                    return true;
                }
                while (buf.size() < chunkSize + 2) {
                    if (!recvSome(fd, buf, stop)) {
                        return false;
                    }
                }
                outBody.append(buf.data(), chunkSize);
                buf.erase(0, chunkSize + 2);
            }
        }

        static void acceptLoop(const std::shared_ptr<State>& self) {
            while (!self->stop.load()) {
                if (pollNativeSocket(self->listen.get(), POLLIN, 20) <= 0) {
                    continue;
                }
                ScopedFd client(::accept(self->listen.get(), nullptr, nullptr));
                if (!client.valid()) {
                    return;
                }
                self->acceptCount.fetch_add(1, std::memory_order_relaxed);
                std::lock_guard lock(self->mutex);
                if (self->stop.load()) {
                    return;
                }
                self->workers.emplace_back(
                    [weak = std::weak_ptr<State>(self), owned = std::move(client)](std::stop_token) mutable {
                        if (auto st = weak.lock()) {
                            st->serve(owned.get());
                        }
                    });
            }
        }

        void serve(NativeSocket fd) {
#ifdef SO_NOSIGPIPE
            int one = 1;
            ::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, reinterpret_cast<const char*>(&one), sizeof(one));
#endif
            std::string buf;
            while (!stop.load()) {
                auto headerEnd = buf.find("\r\n\r\n");
                while (headerEnd == std::string::npos) {
                    if (!recvSome(fd, buf, stop)) {
                        return;
                    }
                    headerEnd = buf.find("\r\n\r\n");
                }
                RecordedRequest req;
                const std::string head = buf.substr(0, headerEnd);
                buf.erase(0, headerEnd + 4);
                auto lineEnd = head.find("\r\n");
                const std::string first = head.substr(0, lineEnd);
                const auto sp1 = first.find(' ');
                const auto sp2 = first.rfind(' ');
                if (sp1 == std::string::npos || sp2 == std::string::npos || sp2 <= sp1) {
                    return;
                }
                req.method = first.substr(0, sp1);
                req.path = first.substr(sp1 + 1, sp2 - sp1 - 1);

                std::size_t contentLength = 0;
                bool isChunked = false;
                while (lineEnd != std::string::npos) {
                    const auto next = head.find("\r\n", lineEnd + 2);
                    const std::string line =
                        head.substr(lineEnd + 2, next == std::string::npos ? std::string::npos : next - lineEnd - 2);
                    lineEnd = next;
                    const auto colon = line.find(':');
                    if (colon == std::string::npos) {
                        continue;
                    }
                    std::string name = toLowerAscii(line.substr(0, colon));
                    std::string value = line.substr(colon + 1);
                    while (!value.empty() && value.front() == ' ') {
                        value.erase(0, 1);
                    }
                    if (name == "content-length") {
                        contentLength = std::stoull(value);
                    }
                    if (name == "transfer-encoding" && toLowerAscii(value).find("chunked") != std::string::npos) {
                        isChunked = true;
                    }
                    req.headers.emplace_back(std::move(name), std::move(value));
                }
                if (isChunked) {
                    if (!readChunkedBody(fd, buf, req.body)) {
                        return;
                    }
                } else {
                    while (buf.size() < contentLength) {
                        if (!recvSome(fd, buf, stop)) {
                            return;
                        }
                    }
                    req.body = buf.substr(0, contentLength);
                    buf.erase(0, contentLength);
                }
                {
                    std::lock_guard lock(mutex);
                    requests.push_back(req);
                }
                if (!respond(fd, req)) {
                    return;
                }
            }
        }

        static bool sendFixed(NativeSocket fd,
                              int status,
                              std::string_view statusText,
                              std::string_view contentType,
                              std::string_view body,
                              bool headOnly = false,
                              std::string_view extraHeaders = {}) {
            std::string resp = "HTTP/1.1 " + std::to_string(status) + " " + std::string(statusText) +
                               "\r\nContent-Type: " + std::string(contentType) +
                               "\r\nContent-Length: " + std::to_string(body.size()) + "\r\n";
            if (!extraHeaders.empty()) {
                resp += extraHeaders;
            }
            resp += "\r\n";
            if (!headOnly) {
                resp += body;
            }
            return sendAll(fd, resp);
        }

        bool respond(NativeSocket fd, const RecordedRequest& req) {
            if (req.method == "CONNECT") {
                (void)sendAll(fd, "HTTP/1.1 200 Connection established\r\nX-Proxy-Connect: leaked\r\n\r\n");
                return false;
            }
            if (req.path == "/ready") {
                std::string extra = "X-NodeTool-Ready: 1\r\n";
                if (const auto nonce = req.header("x-nodetool-instance-nonce")) {
                    extra += "X-NodeTool-Instance-Proof: proof-" + *nonce + "\r\n";
                }
                return sendFixed(fd, 200, "OK", "application/json", R"({"ok":true})", req.method == "HEAD", extra);
            }
            if (req.path == "/ready-drop") {
                // Answers 200 OK without Connection: close, then abruptly closes the TCP socket
                // so Step 2 must detect the dropped socket and refuse to open a second connection.
                (void)sendFixed(fd, 200, "OK", "application/json", R"({"ok":true})", false,
                                "X-NodeTool-Ready: 1\r\n");
                return false;
            }
            if (req.path == "/ready-close") {
                (void)sendFixed(fd, 200, "OK", "application/json", R"({"ok":true})", false,
                                "X-NodeTool-Ready: 1\r\nConnection: close\r\n");
                return false;
            }
            if (req.path == "/mutate") {
                const std::string auth = req.header("authorization").value_or("");
                return sendFixed(fd, 200, "OK", "application/json",
                                 R"({"mutated":true,"auth":")" + auth + R"(","body":)" +
                                     (req.body.empty() ? R"("")" : req.body) + "}");
            }
            if (req.path == "/echo" || req.path.starts_with("/v1/echo") || req.path.starts_with("/prio/")) {
                std::string body = req.method + " " + req.path + " " + req.body;
                return sendFixed(fd, 200, "OK", "text/plain", body, req.method == "HEAD",
                                 "X-Echo-Method: " + req.method + "\r\n");
            }
            if (req.path == "/not-found") {
                return sendFixed(fd, 404, "Not Found", "text/plain", "missing");
            }
            if (req.path == "/stall") {
                const auto deadline = Clock::now() + 5s;
                while (Clock::now() < deadline && !stop.load()) {
                    if (peerClosed(fd, 15)) {
                        return false;
                    }
                }
                return sendFixed(fd, 200, "OK", "text/plain", "late");
            }
            if (req.path == "/stream-chunks") {
                if (!sendAll(fd, "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\n\r\n")) {
                    return false;
                }
                for (int i = 0; i < 5; ++i) {
                    if (!sendChunk(fd, "chunk-" + std::to_string(i) + ";")) {
                        return false;
                    }
                    std::this_thread::sleep_for(5ms);
                }
                return sendAll(fd, "0\r\n\r\n");
            }
            if (req.path == "/slow") {
                if (!sendAll(fd,
                             "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n")) {
                    return false;
                }
                if (!sendChunk(fd, "data: start\n\n")) {
                    return false;
                }
                const auto deadline = Clock::now() + 30s;
                while (Clock::now() < deadline && !stop.load()) {
                    if (!sendChunk(fd, "data: tick\n\n")) {
                        break;
                    }
                    if (peerClosed(fd, 10)) {
                        break;
                    }
                }
                {
                    std::lock_guard lock(mutex);
                    slowClosedAt = Clock::now();
                }
                return false;
            }
            if (req.path == "/bulk") {
                std::string header = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: " +
                                     std::to_string(config.bulkBytes) + "\r\n\r\n";
                if (!sendAll(fd, header)) {
                    return false;
                }
                std::size_t sent = 0;
                std::string block(config.bulkChunkSize, '\0');
                while (sent < config.bulkBytes && !stop.load()) {
                    const std::size_t n = std::min(config.bulkChunkSize, config.bulkBytes - sent);
                    for (std::size_t i = 0; i < n; ++i) {
                        block[i] = static_cast<char>((sent + i) % 251U);
                    }
                    if (!sendAll(fd, std::string_view(block.data(), n))) {
                        return false;
                    }
                    sent += n;
                }
                return true;
            }
            if (req.path == "/gate") {
                {
                    std::lock_guard lock(gateMutex);
                    gateEntered = true;
                }
                gateCv.notify_all();
                {
                    std::unique_lock lock(gateMutex);
                    gateCv.wait_for(lock, 10s, [&] { return gateReleased || stop.load(); });
                }
                return sendFixed(fd, 200, "OK", "text/plain", "gate-open");
            }
            if (req.path == "/redirect-same") {
                return sendFixed(fd, 307, "Temporary Redirect", "text/plain", "", false,
                                 "Location: /echo\r\n");
            }
            if (req.path == "/redirect-cross" && !config.redirectOrigin.empty()) {
                return sendFixed(fd, 307, "Temporary Redirect", "text/plain", "", false,
                                 "Location: " + config.redirectOrigin + "/echo\r\n");
            }
            if (req.path == "/redirect-cross-308" && !config.redirectOrigin.empty()) {
                return sendFixed(fd, 308, "Permanent Redirect", "text/plain", "", false,
                                 "Location: " + config.redirectOrigin + "/echo\r\n");
            }
            if (req.path.starts_with("/redirect-to?url=")) {
                const std::string target = req.path.substr(std::string_view("/redirect-to?url=").size());
                return sendFixed(fd, 302, "Found", "text/plain", "", false, "Location: " + target + "\r\n");
            }
            if (req.path == "/redirect-loop") {
                return sendFixed(fd, 307, "Temporary Redirect", "text/plain", "", false,
                                 "Location: /redirect-loop\r\n");
            }
            if (req.path == "/redirect-huge-body") {
                return sendFixed(fd, 302, "Found", "text/plain", std::string(1024U, 'R'), false,
                                 "Location: /redirect-target\r\nConnection: close\r\n");
            }
            if (req.path == "/redirect-small-body") {
                return sendFixed(fd, 302, "Found", "text/plain", std::string(32U, 'r'), false,
                                 "Location: /exact-64\r\n");
            }
            if (req.path == "/exact-64") {
                return sendFixed(fd, 200, "OK", "text/plain", std::string(64U, 'A'));
            }
            return sendFixed(fd, 200, "OK", "text/plain", "ok:" + req.path, req.method == "HEAD");
        }
    };

    // Shared between LoopbackServer and its accept/connection worker threads (weak_ptr).
    std::shared_ptr<State> m_state;
    std::uint16_t m_port = 0;
    std::jthread m_accept;
};

// ---------------------------------------------------------------- Test cases

void testBufferedGetPost() {
    LoopbackServer server;
    Client client;

    // GET + headers + status + framed
    {
        Request req;
        req.method = "GET";
        req.url = server.origin() + "/echo";
        req.headers = {{"X-Test-Header", "hello-net"}};
        auto res = client.send(std::move(req)).wait();
        require(res.has_value(), "GET failed: " + (res ? "" : res.error().message));
        require(res.value().head.status == 200, "GET status mismatch");
        require(res.value().head.statusText == "OK", "GET statusText mismatch");
        require(res.value().head.framed, "GET expected framed=true");
        require(res.value().head.header("x-echo-method") == std::optional<std::string_view>("GET"),
                "case-insensitive header lookup failed");
        require(stringOf(res.value().body) == "GET /echo ", "GET body mismatch: " + stringOf(res.value().body));
        const auto reqs = server.requests();
        require(!reqs.empty() && reqs.back().header("x-test-header") == std::optional<std::string>("hello-net"),
                "server did not receive custom request header");
    }

    // POST with JSON body
    {
        Request req;
        req.method = "POST";
        req.url = server.origin() + "/echo";
        req.headers = {{"Content-Type", "application/json"}};
        req.body = bytesOf(R"({"hello":"world"})");
        auto res = client.send(std::move(req)).wait();
        require(res.has_value(), "POST failed");
        require(res.value().head.status == 200, "POST status mismatch");
        require(stringOf(res.value().body) == R"(POST /echo {"hello":"world"})",
                "POST body mismatch: " + stringOf(res.value().body));
    }

    // HEAD
    {
        Request req;
        req.method = "HEAD";
        req.url = server.origin() + "/ready";
        auto res = client.send(std::move(req)).wait();
        require(res.has_value(), "HEAD failed");
        require(res.value().head.status == 200, "HEAD status mismatch");
        require(res.value().head.header("x-nodetool-ready") == std::optional<std::string_view>("1"),
                "HEAD missing ready header");
        require(res.value().body.empty(), "HEAD body must be empty");
    }

    // 404 is delivered as a valid HTTP Response, not a transport error
    {
        Request req;
        req.url = server.origin() + "/not-found";
        auto res = client.send(std::move(req)).wait();
        require(res.has_value(), "404 should succeed at transport layer");
        require(res.value().head.status == 404, "expected 404");
        require(stringOf(res.value().body) == "missing", "expected 404 body");
    }

    // maxResponseBytes limit
    {
        Request req;
        req.url = server.origin() + "/echo";
        req.maxResponseBytes = 4;
        auto res = client.send(std::move(req)).wait();
        require(!res.has_value() && res.error().code == Errc::Corrupt, "expected Corrupt for oversized response");
    }

    // T18 loopback /ready probe with loopbackOnly policy
    {
        auto policy = EgressPolicy::loopbackOnly({"/ready"});
        Request req;
        req.url = server.origin() + "/ready";
        req.egress = policy;
        req.timeout = 2000ms;
        auto res = client.send(std::move(req)).wait();
        require(res.has_value() && res.value().head.status == 200, "loopback /ready probe failed");
        require(stringOf(res.value().body) == R"({"ok":true})", "ready body mismatch");
    }
    std::cout << "buffered_get_post ok\n";
}

void testTimeouts() {
    LoopbackServer server;
    Client client;
    Request req;
    req.url = server.origin() + "/stall";
    req.timeout = 120ms;
    const auto t0 = Clock::now();
    auto res = client.send(std::move(req)).wait();
    const double ms = elapsedMs(Clock::now() - t0);
    require(!res.has_value(), "expected timeout failure");
    require(res.error().code == Errc::Timeout, "expected Errc::Timeout, got " + res.error().message);
    require(res.error().retryable, "timeout error should be retryable");
    require(ms < 1500.0, "timeout took too long: " + std::to_string(ms) + " ms");

    // A5R2-7: MultiPollFailureTracker distinguishes terminal vs bounded recoverable errors.
    {
        nodetool::net::detail::MultiPollFailureTracker tracker(3U);
        require(tracker.observe(nodetool::net::detail::MultiPollStatus::RecoverableError) ==
                    nodetool::net::detail::MultiPollAction::RetryAfterBackoff,
                "A5R2-7: 1st recoverable should retry");
        require(tracker.observe(nodetool::net::detail::MultiPollStatus::RecoverableError) ==
                    nodetool::net::detail::MultiPollAction::RetryAfterBackoff,
                "A5R2-7: 2nd recoverable should retry");
        require(tracker.observe(nodetool::net::detail::MultiPollStatus::Ok) == nodetool::net::detail::MultiPollAction::Continue,
                "A5R2-7: Ok should reset consecutive count");
        require(tracker.consecutiveErrors() == 0U, "A5R2-7: count not reset on Ok");
        require(tracker.observe(nodetool::net::detail::MultiPollStatus::TerminalError) == nodetool::net::detail::MultiPollAction::FailAndRecover,
                "A5R2-7: terminal error must fail immediately");
        require(tracker.observe(nodetool::net::detail::MultiPollStatus::RecoverableError) ==
                    nodetool::net::detail::MultiPollAction::RetryAfterBackoff,
                "A5R2-7: retry 1");
        require(tracker.observe(nodetool::net::detail::MultiPollStatus::RecoverableError) ==
                    nodetool::net::detail::MultiPollAction::RetryAfterBackoff,
                "A5R2-7: retry 2");
        require(tracker.observe(nodetool::net::detail::MultiPollStatus::RecoverableError) ==
                    nodetool::net::detail::MultiPollAction::FailAndRecover,
                "A5R2-7: 3rd consecutive recoverable must trigger FailAndRecover");
    }

    // A5R2-7: Persistent or terminal curl_multi_poll failures fail deadline-free Client
    // transfers promptly and rebuild curl_multi cleanly instead of looping forever.
    {
        // 0 = real libcurl poll, 1 = TerminalError, 2 = RecoverableError
        auto mode = std::make_shared<std::atomic<int>>(0);
        auto transientBudget = std::make_shared<std::atomic<int>>(0);
        nodetool::net::detail::ClientTestHooks hooks;
        hooks.pollHook = [mode, transientBudget]() -> std::optional<nodetool::net::detail::MultiPollStatus> {
            const int m = mode->load(std::memory_order_acquire);
            if (m == 1) {
                return nodetool::net::detail::MultiPollStatus::TerminalError;
            }
            if (m == 2) {
                return nodetool::net::detail::MultiPollStatus::RecoverableError;
            }
            int prev = transientBudget->load(std::memory_order_acquire);
            while (prev > 0 && !transientBudget->compare_exchange_weak(prev, prev - 1, std::memory_order_acq_rel)) {
            }
            if (prev > 0) {
                return nodetool::net::detail::MultiPollStatus::RecoverableError;
            }
            return std::nullopt;
        };
        Client hookedClient = nodetool::net::detail::makeClientWithTestHooksForTest(ClientOptions{}, std::move(hooks));

        // 1) Transient recoverable poll failures (< cap) recover and succeed.
        transientBudget->store(3, std::memory_order_release);
        {
            Request okReq;
            okReq.url = server.origin() + "/echo";
            auto okRes = hookedClient.send(std::move(okReq)).wait();
            require(okRes.has_value() && okRes.value().head.status == 200,
                    "A5R2-7: transient recoverable poll errors should recover");
        }

        // 2) Terminal poll failure fails a deadline-free /stall transfer promptly and rebuilds multi.
        {
            mode->store(1, std::memory_order_release);
            Request stallReq;
            stallReq.url = server.origin() + "/stall";
            const auto start = Clock::now();
            auto stallRes = hookedClient.send(std::move(stallReq)).wait();
            const double tookMs = elapsedMs(Clock::now() - start);
            require(!stallRes.has_value() && stallRes.error().code == Errc::Offline,
                    "A5R2-7: terminal poll error must fail deadline-free transfer with Offline");
            require(tookMs < 2000.0, "A5R2-7: terminal poll failure took too long: " + std::to_string(tookMs));

            mode->store(0, std::memory_order_release);
            Request afterReq;
            afterReq.url = server.origin() + "/echo";
            auto afterRes = hookedClient.send(std::move(afterReq)).wait();
            require(afterRes.has_value() && afterRes.value().head.status == 200,
                    "A5R2-7: Client unusable after terminal poll recovery");
        }

        // 3) Persistent recoverable poll failures hit the consecutive cap and fail promptly.
        {
            mode->store(2, std::memory_order_release);
            Request stallReq;
            stallReq.url = server.origin() + "/stall";
            const auto start = Clock::now();
            auto stallRes = hookedClient.send(std::move(stallReq)).wait();
            const double tookMs = elapsedMs(Clock::now() - start);
            require(!stallRes.has_value() && stallRes.error().code == Errc::Offline,
                    "A5R2-7: persistent recoverable poll errors must fail transfer with Offline");
            require(tookMs < 2000.0,
                    "A5R2-7: persistent recoverable poll failure took too long: " + std::to_string(tookMs));

            mode->store(0, std::memory_order_release);
            Request afterReq;
            afterReq.url = server.origin() + "/echo";
            auto afterRes = hookedClient.send(std::move(afterReq)).wait();
            require(afterRes.has_value() && afterRes.value().head.status == 200,
                    "A5R2-7: Client unusable after bounded recoverable poll recovery");
        }
    }

    std::cout << "timeouts ok (" << ms << " ms)\n";
}

void testStreamingResponse() {
    LoopbackServer server;
    Client client;

    // Push-based streaming via Client::stream
    {
        std::string collected;
        int headerStatus = 0;
        Request req;
        req.url = server.origin() + "/stream-chunks";
        StreamHandlers handlers;
        handlers.onHeaders = [&](const ResponseHead& head) {
            headerStatus = head.status;
            return true;
        };
        handlers.onData = [&](std::span<const std::byte> chunk, StreamControl) {
            collected.append(reinterpret_cast<const char*>(chunk.data()), chunk.size());
            return SinkAction::Continue;
        };
        auto res = client.stream(std::move(req), std::move(handlers)).wait();
        require(res.has_value(), "push stream failed");
        require(headerStatus == 200 && res.value().status == 200, "stream status mismatch");
        require(collected == "chunk-0;chunk-1;chunk-2;chunk-3;chunk-4;", "stream body mismatch: " + collected);
    }

    // onHeaders returning false aborts before any body bytes reach onData
    {
        std::atomic<int> dataCalls{0};
        Request req;
        req.url = server.origin() + "/stream-chunks";
        StreamHandlers handlers;
        handlers.onHeaders = [](const ResponseHead&) { return false; };
        handlers.onData = [&](std::span<const std::byte>, StreamControl) {
            dataCalls.fetch_add(1);
            return SinkAction::Continue;
        };
        auto res = client.stream(std::move(req), std::move(handlers)).wait();
        require(!res.has_value() && res.error().code == Errc::Cancelled, "expected Cancelled when onHeaders rejects");
        require(dataCalls.load() == 0, "onData must not run after onHeaders returns false");
    }

    // Pull-based streaming via Client::openStream
    {
        Request req;
        req.url = server.origin() + "/stream-chunks";
        auto stream = client.openStream(std::move(req));
        auto head = stream.waitHeaders();
        require(head.has_value() && head.value().status == 200, "openStream headers failed");
        std::string collected;
        for (;;) {
            auto chunk = stream.read();
            require(chunk.has_value(), "openStream read failed");
            if (chunk.value().empty()) {
                break;
            }
            collected += stringOf(chunk.value());
        }
        require(collected == "chunk-0;chunk-1;chunk-2;chunk-3;chunk-4;",
                "openStream body mismatch: " + collected);
    }

    // A5R2-4: Exceptions (including std::bad_alloc) thrown inside onData, onHeaders, or
    // bodyReader are caught inside the libcurl C callback boundary (never unwinding across
    // C frames), reported as Errc::Internal, and leave Client healthy.
    {
        Request req;
        req.url = server.origin() + "/stream-chunks";
        StreamHandlers handlers;
        handlers.onData = [](std::span<const std::byte>, StreamControl) -> SinkAction {
            throw std::bad_alloc();
        };
        auto res = client.stream(std::move(req), std::move(handlers)).wait();
        require(!res.has_value() && res.error().code == Errc::Internal,
                "A5R2-4: expected Errc::Internal when onData throws std::bad_alloc");
    }
    {
        std::atomic<int> dataCalls{0};
        Request req;
        req.url = server.origin() + "/stream-chunks";
        StreamHandlers handlers;
        handlers.onHeaders = [](const ResponseHead&) -> bool {
            throw std::bad_alloc();
        };
        handlers.onData = [&](std::span<const std::byte>, StreamControl) -> SinkAction {
            dataCalls.fetch_add(1, std::memory_order_relaxed);
            return SinkAction::Continue;
        };
        auto res = client.stream(std::move(req), std::move(handlers)).wait();
        require(!res.has_value() && res.error().code == Errc::Internal,
                "A5R2-4: expected Errc::Internal when onHeaders throws std::bad_alloc");
        require(dataCalls.load() == 0, "A5R2-4: onData must not run after throwing onHeaders");
    }
    {
        Request req;
        req.method = "POST";
        req.url = server.origin() + "/echo";
        req.contentLength = 16U;
        req.bodyReader = [](std::span<std::byte>, StreamControl) -> BodyReadResult {
            throw std::bad_alloc();
        };
        auto res = client.send(std::move(req)).wait();
        require(!res.has_value() && res.error().code == Errc::Internal,
                "A5R2-4: expected Errc::Internal when bodyReader throws std::bad_alloc");
    }
    {
        Request healthy;
        healthy.url = server.origin() + "/echo";
        auto res = client.send(std::move(healthy)).wait();
        require(res.has_value() && res.value().head.status == 200,
                "A5R2-4: Client unhealthy after callback exception");
    }
    std::cout << "streaming_response ok\n";
}

void testStreamingRequest() {
    LoopbackServer server;
    Client client;

    // Streaming POST with known contentLength + pause/resumeSend
    {
        const std::string payload = "streamed-upload-part-1::streamed-upload-part-2::done";
        std::size_t offset = 0;
        bool pausedOnce = false;
        std::jthread resumer;

        Request req;
        req.method = "POST";
        req.url = server.origin() + "/echo";
        req.headers = {{"Content-Type", "application/octet-stream"}};
        req.contentLength = payload.size();
        req.bodyReader = [&](std::span<std::byte> out, StreamControl control) -> BodyReadResult {
            if (offset >= payload.size()) {
                return {.bytes = 0, .eof = true};
            }
            if (offset > 0 && !pausedOnce) {
                pausedOnce = true;
                resumer = std::jthread([control](std::stop_token) {
                    std::this_thread::sleep_for(20ms);
                    control.resumeSend();
                });
                return {.pause = true};
            }
            const std::size_t n = std::min<std::size_t>({out.size(), std::size_t(16), payload.size() - offset});
            std::memcpy(out.data(), payload.data() + offset, n);
            offset += n;
            return {.bytes = n, .eof = (offset >= payload.size())};
        };

        auto res = client.send(std::move(req)).wait();
        if (resumer.joinable()) {
            resumer.join();
        }
        require(res.has_value() && res.value().head.status == 200,
                "streaming POST failed: " + (res ? "" : res.error().message));
        require(pausedOnce, "expected upload pause to trigger");
        require(stringOf(res.value().body) == "POST /echo " + payload,
                "streaming POST body mismatch: " + stringOf(res.value().body));
    }

    // Streaming chunked POST without contentLength
    {
        const std::string payload = "chunked-request-body-without-content-length";
        std::size_t offset = 0;
        Request req;
        req.method = "POST";
        req.url = server.origin() + "/echo";
        req.bodyReader = [&](std::span<std::byte> out, StreamControl) -> BodyReadResult {
            if (offset >= payload.size()) {
                return {.bytes = 0, .eof = true};
            }
            const std::size_t n = std::min<std::size_t>({out.size(), std::size_t(11), payload.size() - offset});
            std::memcpy(out.data(), payload.data() + offset, n);
            offset += n;
            return {.bytes = n, .eof = (offset >= payload.size())};
        };
        auto res = client.send(std::move(req)).wait();
        require(res.has_value() && res.value().head.status == 200, "chunked streaming POST failed");
        require(stringOf(res.value().body) == "POST /echo " + payload, "chunked streaming POST mismatch");
    }
    std::cout << "streaming_request ok\n";
}

void testBackpressure() {
    constexpr std::size_t kTotalBytes = std::size_t{2} * 1024U * 1024U;  // 2 MiB
    constexpr std::size_t kMaxBuffered = std::size_t{64} * 1024U;        // 64 KiB bound
    LoopbackServer server({.bulkBytes = kTotalBytes, .bulkChunkSize = std::size_t{16} * 1024U});
    Client client;

    // 1) Pull-based ResponseStream bounded back-pressure
    {
        Request req;
        req.url = server.origin() + "/bulk";
        auto stream = client.openStream(std::move(req), StreamOptions{.maxBufferedBytes = kMaxBuffered,
                                                                      .resumeThreshold = std::size_t{32} * 1024U});
        auto head = stream.waitHeaders();
        require(head.has_value() && head.value().status == 200, "bulk headers failed");

        // Stall consumer while server blasts 2 MiB; curl must pause and keep memory bounded.
        std::this_thread::sleep_for(120ms);
        require(stream.bufferedBytes() <= kMaxBuffered,
                "bufferedBytes exceeded cap during stall: " + std::to_string(stream.bufferedBytes()));
        require(client.stats().pausedCount > 0, "expected CURL_WRITEFUNC_PAUSE to trigger during stall");

        std::size_t received = 0;
        int chunksRead = 0;
        for (;;) {
            auto chunk = stream.read();
            require(chunk.has_value(), "bulk read error: " + (chunk ? "" : chunk.error().message));
            if (chunk.value().empty()) {
                break;
            }
            const auto view = chunk.value().view();
            for (std::size_t i = 0; i < view.size(); ++i) {
                const auto expected = static_cast<std::byte>((received + i) % 251U);
                require(view[i] == expected, "corrupted byte at offset " + std::to_string(received + i));
            }
            received += view.size();
            if (++chunksRead % 8 == 0) {
                std::this_thread::sleep_for(2ms);
            }
        }
        require(received == kTotalBytes, "incomplete bulk transfer: " + std::to_string(received));
        require(stream.peakBufferedBytes() <= kMaxBuffered,
                "peakBufferedBytes exceeded cap: " + std::to_string(stream.peakBufferedBytes()));
    }

    // 2) Push-based StreamHandlers explicit SinkAction::Pause + async StreamControl::resume
    {
        std::mutex m;
        std::size_t total = 0;
        int pauseTriggers = 0;
        bool busy = false;
        std::vector<std::jthread> resumeThreads;

        Request req;
        req.url = server.origin() + "/bulk";
        StreamHandlers handlers;
        handlers.onData = [&](std::span<const std::byte> chunk, StreamControl control) -> SinkAction {
            std::lock_guard lock(m);
            if (busy) {
                ++pauseTriggers;
                return SinkAction::Pause;
            }
            total += chunk.size();
            if (pauseTriggers < 3) {
                busy = true;
                resumeThreads.emplace_back([&, control](std::stop_token) {
                    std::this_thread::sleep_for(15ms);
                    {
                        std::lock_guard inner(m);
                        busy = false;
                    }
                    control.resume();
                });
            }
            return SinkAction::Continue;
        };
        auto res = client.stream(std::move(req), std::move(handlers)).wait();
        for (auto& t : resumeThreads) {
            if (t.joinable()) {
                t.join();
            }
        }
        require(res.has_value() && res.value().status == 200, "push backpressure stream failed");
        require(total == kTotalBytes, "push backpressure total mismatch: " + std::to_string(total));
        require(pauseTriggers > 0, "expected push SinkAction::Pause to fire");
    }

    std::cout << "backpressure ok (pauses=" << client.stats().pausedCount << ")\n";
}

void testCancelStopToken() {
    LoopbackServer server;
    Client client;

    // Cancel an in-flight ResponseStream via std::stop_token within 20 ms
    {
        std::stop_source stopSource;
        Request req;
        req.url = server.origin() + "/slow";
        auto stream = client.openStream(std::move(req), {}, stopSource.get_token());
        auto head = stream.waitHeaders();
        require(head.has_value() && head.value().status == 200, "slow stream headers failed");
        auto first = stream.read();
        require(first.has_value() && !first.value().empty(), "expected first slow chunk");

        Clock::time_point cancelAt;
        auto canceller = std::async(std::launch::async, [&] {
            std::this_thread::sleep_for(25ms);
            cancelAt = Clock::now();
            stopSource.request_stop();
        });

        Result<Bytes> last = Bytes{};
        for (;;) {
            last = stream.read();
            if (!last || last.value().empty()) {
                break;
            }
        }
        const auto doneAt = Clock::now();
        canceller.get();

        require(!last && last.error().code == Errc::Cancelled, "expected Cancelled from stop_token");
        const double cancelMs = elapsedMs(doneAt - cancelAt);
        require(cancelMs <= 20.0, "stop_token stream cancel took " + std::to_string(cancelMs) + " ms (> 20 ms)");

        std::optional<Clock::time_point> closed;
        for (int i = 0; i < 100 && !(closed = server.slowClosedAt()); ++i) {
            std::this_thread::sleep_for(2ms);
        }
        require(closed.has_value(), "server never saw socket close after cancel");
        std::cout << "cancel_stop_token (stream) ok: " << cancelMs << " ms\n";
    }

    // Cancel an in-flight buffered Op<Response>::wait(stop_token) within 20 ms
    {
        std::stop_source stopSource;
        Request req;
        req.url = server.origin() + "/slow";
        auto op = client.send(std::move(req), stopSource.get_token());
        Clock::time_point cancelAt;
        auto canceller = std::async(std::launch::async, [&] {
            std::this_thread::sleep_for(35ms);
            cancelAt = Clock::now();
            stopSource.request_stop();
        });
        auto res = std::move(op).wait();
        const auto doneAt = Clock::now();
        canceller.get();
        require(!res && res.error().code == Errc::Cancelled, "expected Cancelled from buffered stop_token");
        const double cancelMs = elapsedMs(doneAt - cancelAt);
        require(cancelMs <= 20.0, "stop_token buffered cancel took " + std::to_string(cancelMs) + " ms (> 20 ms)");
        std::cout << "cancel_stop_token (buffered) ok: " << cancelMs << " ms\n";
    }
}

void testCancelTask() {
    LoopbackServer server;
    Client client;
    auto receiver = std::make_shared<ManualReceiver>();

    // Task::cancel() cancels in-flight transfer within 20 ms
    {
        std::atomic<bool> gotFirstChunk{false};
        Request req;
        req.url = server.origin() + "/slow";
        StreamHandlers handlers;
        handlers.onData = [&](std::span<const std::byte>, StreamControl) {
            gotFirstChunk.store(true);
            return SinkAction::Continue;
        };

        std::optional<Result<ResponseHead>> delivered;
        auto task = client.stream(std::move(req), std::move(handlers))
                        .then(receiver, [&](Result<ResponseHead> r) { delivered.emplace(std::move(r)); });

        for (int i = 0; i < 100 && !gotFirstChunk.load(); ++i) {
            std::this_thread::sleep_for(2ms);
        }
        require(gotFirstChunk.load(), "never received first slow chunk");

        const auto cancelAt = Clock::now();
        task.cancel();
        require(receiver->waitAndDrainOne(500ms), "receiver never got cancel delivery");
        const double cancelMs = elapsedMs(Clock::now() - cancelAt);
        require(delivered.has_value() && !delivered->has_value() && delivered->error().code == Errc::Cancelled,
                "expected Cancelled from Task::cancel()");
        require(cancelMs <= 20.0, "Task::cancel() took " + std::to_string(cancelMs) + " ms (> 20 ms)");

        std::optional<Clock::time_point> closed;
        for (int i = 0; i < 100 && !(closed = server.slowClosedAt()); ++i) {
            std::this_thread::sleep_for(2ms);
        }
        require(closed.has_value(), "server did not observe socket close after Task::cancel()");
        std::cout << "cancel_task ok: " << cancelMs << " ms\n";
    }

    // Destroying Task silences delivery and cancels in-flight transfer
    {
        int deliveries = 0;
        {
            Request req;
            req.url = server.origin() + "/slow";
            auto task = client.send(std::move(req)).then(receiver, [&](Result<Response>) { ++deliveries; });
            std::this_thread::sleep_for(25ms);
        }
        std::this_thread::sleep_for(25ms);
        receiver->drainAll();
        require(deliveries == 0, "destroyed Task delivered callback");
    }
}

void testCancelQueued() {
    LoopbackServer server;
    Client client(ClientOptions{.maxConcurrent = 1});

    // Occupy the single concurrency slot with /gate
    Request gateReq;
    gateReq.url = server.origin() + "/gate";
    auto gateOp = client.send(std::move(gateReq));
    require(server.waitGateEntered(2000ms), "gate request never reached server");

    // Enqueue a second request and cancel it while still queued
    std::stop_source stopSource;
    Request queuedReq;
    queuedReq.url = server.origin() + "/echo";
    auto queuedOp = client.send(std::move(queuedReq), stopSource.get_token());

    const auto cancelAt = Clock::now();
    stopSource.request_stop();
    auto queuedRes = std::move(queuedOp).wait();
    const double cancelMs = elapsedMs(Clock::now() - cancelAt);
    require(!queuedRes && queuedRes.error().code == Errc::Cancelled, "queued cancel did not return Cancelled");
    require(cancelMs <= 20.0, "queued cancel took " + std::to_string(cancelMs) + " ms (> 20 ms)");

    server.releaseGate();
    auto gateRes = std::move(gateOp).wait();
    require(gateRes.has_value() && gateRes.value().head.status == 200, "gate request failed");

    // Verify /echo was never sent to the server
    for (const auto& r : server.requests()) {
        require(r.path != "/echo", "cancelled queued request reached server");
    }
    std::cout << "cancel_queued ok: " << cancelMs << " ms\n";
}

void testEgressPolicy() {
    LoopbackServer allowedServer;
    LoopbackServer disallowedServer;
    LoopbackServer redirectServer({.redirectOrigin = disallowedServer.origin()});

    // 1) Strict allowlist with path prefix + redirect blocking
    {
        OriginRule ruleA;
        ruleA.id = "api";
        ruleA.origins = {allowedServer.origin()};
        ruleA.pathPrefixes = {"/v1/"};

        OriginRule ruleRedir;
        ruleRedir.id = "redir";
        ruleRedir.origins = {redirectServer.origin()};

        auto policy = EgressPolicy::allowlist({ruleA, ruleRedir});
        Client client(ClientOptions{.egress = policy});

        // Allowed origin + allowed path prefix
        {
            Request req;
            req.url = allowedServer.origin() + "/v1/echo";
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "allowlisted URL failed");
        }
        // Allowed origin + disallowed path prefix
        {
            Request req;
            req.url = allowedServer.origin() + "/echo";
            auto res = client.send(std::move(req)).wait();
            require(!res && res.error().code == Errc::NotGranted, "disallowed path prefix must be refused");
        }
        // Path traversal attempt
        {
            Request req;
            req.url = allowedServer.origin() + "/v1/../echo";
            auto res = client.send(std::move(req)).wait();
            require(!res && res.error().code == Errc::NotGranted, "path traversal must be refused");
        }
        // Disallowed origin
        {
            Request req;
            req.url = disallowedServer.origin() + "/echo";
            auto res = client.send(std::move(req)).wait();
            require(!res && res.error().code == Errc::NotGranted, "disallowed origin must be refused");
        }
        // Allowed origin redirecting to disallowed origin must be refused on hop 1
        {
            Request req;
            req.url = redirectServer.origin() + "/redirect-cross";
            auto res = client.send(std::move(req)).wait();
            require(!res && res.error().code == Errc::NotGranted, "redirect to disallowed origin must be refused");
            require(disallowedServer.requests().empty(), "disallowed redirect target received a request");
        }
        // maxRedirects = 0 returns 307 without following
        {
            Request req;
            req.url = redirectServer.origin() + "/redirect-cross";
            req.maxRedirects = 0;
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 307, "maxRedirects=0 should return 307");
            require(disallowedServer.requests().empty(), "maxRedirects=0 must not follow redirect");
        }
        require(client.stats().refused >= 4, "expected refused counter >= 4");
    }

    // 2) PublicHttpsOnly refuses loopback, HTTP, private IPs, userinfo, non-HTTP schemes
    {
        auto policy = EgressPolicy::publicHttps();
        Client client(ClientOptions{.egress = policy});
        for (const std::string& bad : {
                 allowedServer.origin() + "/echo",
                 std::string("https://127.0.0.1/secret"),
                 std::string("https://10.0.0.1/secret"),
                 std::string("https://169.254.169.254/latest/meta-data/"),
                 std::string("https://localhost/secret"),
                 std::string("https://user:pass@example.com/"),
                 std::string("file:///etc/passwd"),
             }) {
            Request req;
            req.url = bad;
            auto res = client.send(std::move(req)).wait();
            require(!res && res.error().code == Errc::NotGranted, "PublicHttpsOnly must refuse: " + bad);
        }
    }

    // 3) Too many redirects fails cleanly
    {
        Client client;
        Request req;
        req.url = allowedServer.origin() + "/redirect-loop";
        req.maxRedirects = 2;
        auto res = client.send(std::move(req)).wait();
        require(!res && res.error().code == Errc::Invalid, "redirect loop must fail with Invalid");
    }
    std::cout << "egress_policy ok\n";
}

void testEgressIpTable() {
    for (const char* blocked : {
             "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1",
             "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.168.1.1", "198.18.0.1", "198.51.100.7",
             "203.0.113.9", "224.0.0.1", "240.0.0.1", "255.255.255.255",
             "::", "::1", "[::1]", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::7f00:1",
             "64:ff9b:1::808:808", "100::1", "2001::1", "2001:db8::1", "2002:7f00:1::",
             "fc00::1", "fd12::1", "fe80::1", "fe80::1%eth0", "[fe80::1%25eth0]", "fec0::1", "ff02::1"}) {
        require(isBlockedIpLiteral(blocked), std::string("expected blocked IP literal: ") + blocked);
    }
    for (const char* allowed : {
             "1.1.1.1", "8.8.8.8", "11.0.0.1", "100.63.255.255", "100.128.0.1", "172.15.255.255",
             "172.32.0.1", "192.169.0.1", "223.255.255.255", "::ffff:8.8.8.8", "64:ff9b::808:808",
             "2001:4860:4860::8888", "2606:4700::1111", "example.com"}) {
        require(!isBlockedIpLiteral(allowed), std::string("expected allowed host/IP: ") + allowed);
    }

    require(isLoopbackIpLiteral("127.0.0.1"), "127.0.0.1 is loopback");
    require(isLoopbackIpLiteral("::1"), "::1 is loopback");
    require(isLoopbackIpLiteral("[::1]"), "[::1] is loopback");
    require(isLoopbackIpLiteral("localhost"), "localhost is loopback");
    require(isLoopbackIpLiteral("sub.localhost"), "sub.localhost is loopback");
    require(!isLoopbackIpLiteral("8.8.8.8"), "8.8.8.8 is not loopback");

    require(originOf("HTTPS://API.OpenAI.COM:443/v1/models") == "https://api.openai.com", "originOf https:443");
    require(originOf("http://127.0.0.1:80/ready") == "http://127.0.0.1", "originOf http:80");
    require(originOf("http://[::1]:8080/ready") == "http://[::1]:8080", "originOf ipv6");
    require(originOf("https://user:pass@example.com/").empty(), "originOf rejects userinfo");

    require(resolveRedirectUrl("https://api.example.com/v1/chat", "/v2/chat") == "https://api.example.com/v2/chat",
            "resolveRedirectUrl relative path");
    require(resolveRedirectUrl("https://api.example.com/v1/chat", "https://other.example.com/ok") ==
                "https://other.example.com/ok",
            "resolveRedirectUrl absolute");

    sockaddr_in lo4{};
    lo4.sin_family = AF_INET;
    lo4.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    require(isLoopbackSocketAddress(reinterpret_cast<const sockaddr*>(&lo4)), "lo4 loopback");
    require(!isPublicSocketAddress(reinterpret_cast<const sockaddr*>(&lo4)), "lo4 not public");

    sockaddr_in pub4{};
    pub4.sin_family = AF_INET;
    inet_pton(AF_INET, "1.1.1.1", &pub4.sin_addr);
    require(isPublicSocketAddress(reinterpret_cast<const sockaddr*>(&pub4)), "pub4 public");
    require(!isLoopbackSocketAddress(reinterpret_cast<const sockaddr*>(&pub4)), "pub4 not loopback");

    // A5R2-3: Locale-independent ASCII 'A'-'Z' case folding (immune to Turkish tr_TR dotless-i).
    {
        auto checkAsciiFolding = [](const char* label) {
            require(nodetool::net::detail::toLowerAscii("I") == "i", std::string("A5R2-3 ") + label + ": 'I' must fold to 'i'");
            require(nodetool::net::detail::toLowerAscii("AUTHORIZATION") == "authorization",
                    std::string("A5R2-3 ") + label + ": AUTHORIZATION must fold to authorization");
            require(nodetool::net::detail::equalsIgnoreCaseAscii("Authorization", "AUTHORIZATION"),
                    std::string("A5R2-3 ") + label + ": Authorization vs AUTHORIZATION");
            require(isAuthHeaderName("Authorization"), std::string("A5R2-3 ") + label + ": Authorization");
            require(isAuthHeaderName("AUTHORIZATION"), std::string("A5R2-3 ") + label + ": AUTHORIZATION");
            require(isAuthHeaderName("X-API-KEY"), std::string("A5R2-3 ") + label + ": X-API-KEY");
            require(isAuthHeaderName("API-KEY"), std::string("A5R2-3 ") + label + ": API-KEY");

            ResponseHead head;
            head.headers = {{"Authorization", "Bearer tok"}, {"X-Api-Key", "k1"}};
            require(head.header("AUTHORIZATION") == std::optional<std::string_view>("Bearer tok"),
                    std::string("A5R2-3 ") + label + ": ResponseHead::header(AUTHORIZATION)");
            require(head.header("x-api-key") == std::optional<std::string_view>("k1"),
                    std::string("A5R2-3 ") + label + ": ResponseHead::header(x-api-key)");

            auto policy = EgressPolicy::publicHttps();
            const EgressRoute destRoute = policy->classify("https://other.example/resource");
            const std::vector<Header> reqHeaders = {
                {"AUTHORIZATION", "Bearer secret"},
                {"X-API-KEY", "secret-key"},
                {"X-Safe", "keep"},
            };
            const auto hopHeaders = policy->buildHopHeaders(
                destRoute, reqHeaders, true, std::nullopt, "https://origin.example");
            require(hopHeaders.size() == 1U && hopHeaders[0].name == "X-Safe",
                    std::string("A5R2-3 ") + label + ": cross-origin redirect must strip uppercase auth headers");
        };

        checkAsciiFolding("default-locale");

        // Test under Turkish locale as well whenever available on this host.
        // Single-threaded RAII guard restoring LC_CTYPE on exit.
        struct ScopedCLocale {
            std::string saved;
            bool active = false;
            explicit ScopedCLocale(const char* name) {
                if (const char* cur = std::setlocale(LC_CTYPE, nullptr); cur != nullptr) {
                    saved = cur;
                }
                if (std::setlocale(LC_CTYPE, name) != nullptr) {
                    active = true;
                }
            }
            ~ScopedCLocale() {
                if (active && !saved.empty()) {
                    (void)std::setlocale(LC_CTYPE, saved.c_str());
                }
            }
            ScopedCLocale(const ScopedCLocale&) = delete;
            ScopedCLocale& operator=(const ScopedCLocale&) = delete;
        };
        for (const char* trName : {"tr_TR.UTF-8", "tr_TR.ISO8859-9", "tr_TR"}) {
            ScopedCLocale tr(trName);
            if (tr.active) {
                checkAsciiFolding(trName);
                break;
            }
        }
    }

    std::cout << "egress_ip_table ok\n";
}

void testAuthInjection() {
    LoopbackServer targetServer;
    LoopbackServer authServer({.redirectOrigin = targetServer.origin()});

    // 1) Direct per-origin auth header injection (present on matching origin, absent on other & redirected origins)
    {
        OriginRule authRule;
        authRule.id = "primary";
        authRule.origins = {authServer.origin()};
        authRule.injectedHeaders = {
            {.name = "Authorization", .secretName = "PRIMARY_TOKEN", .valuePrefix = "Bearer "},
            {.name = "X-Api-Key", .value = "static-origin-key"},
        };

        OriginRule otherRule;
        otherRule.id = "secondary";
        otherRule.origins = {targetServer.origin()};

        auto policy = EgressPolicy::allowlist({authRule, otherRule});
        policy->setSecret("PRIMARY_TOKEN", "secret-token-123");

        Client client(ClientOptions{.egress = policy});

        // Matching origin receives injected auth headers
        {
            Request req;
            req.url = authServer.origin() + "/echo";
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "matching origin request failed");
            const auto reqs = authServer.requests();
            require(!reqs.empty(), "authServer received no request");
            require(reqs.back().header("authorization") == std::optional<std::string>("Bearer secret-token-123"),
                    "missing injected Authorization on matching origin");
            require(reqs.back().header("x-api-key") == std::optional<std::string>("static-origin-key"),
                    "missing injected X-Api-Key on matching origin");
        }

        // Same-origin redirect retains injected auth headers
        {
            Request req;
            req.url = authServer.origin() + "/redirect-same";
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "same-origin redirect failed");
            const auto reqs = authServer.requests();
            require(reqs.back().path == "/echo", "expected redirect to /echo");
            require(reqs.back().header("authorization") == std::optional<std::string>("Bearer secret-token-123"),
                    "same-origin redirect lost Authorization");
        }

        // Non-matching allowed origin does NOT receive authServer's injected headers
        {
            Request req;
            req.url = targetServer.origin() + "/echo";
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "non-matching origin request failed");
            const auto reqs = targetServer.requests();
            require(!reqs.empty(), "targetServer received no request");
            require(!reqs.back().header("authorization").has_value(),
                    "Authorization leaked to non-matching origin");
            require(!reqs.back().header("x-api-key").has_value(), "X-Api-Key leaked to non-matching origin");
        }

        // Cross-origin redirect from authServer -> targetServer MUST NOT leak any auth headers
        {
            const std::size_t beforeTarget = targetServer.requests().size();
            Request req;
            req.url = authServer.origin() + "/redirect-cross";
            req.headers = {{"Cookie", "session=secret-cookie"}};
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "cross-origin redirect failed");
            require(res.value().head.finalUrl == targetServer.origin() + "/echo", "finalUrl mismatch");
            const auto targetReqs = targetServer.requests();
            require(targetReqs.size() == beforeTarget + 1, "targetServer did not receive redirected request");
            require(!targetReqs.back().header("authorization").has_value(),
                    "Authorization leaked across cross-origin redirect");
            require(!targetReqs.back().header("x-api-key").has_value(),
                    "X-Api-Key leaked across cross-origin redirect");
            require(!targetReqs.back().header("cookie").has_value(),
                    "Cookie leaked across cross-origin redirect");
        }
    }

    // 2) Provider placeholder substitution + baseUrl rewrite + publicOnly isolation (T11 pattern)
    {
        OriginRule providerRule;
        providerRule.id = "openai";
        providerRule.origins = {"https://api.openai.com"};
        providerRule.baseUrl = authServer.origin();
        providerRule.secretName = "OPENAI_API_KEY";
        providerRule.authHeaders = {"authorization"};
        providerRule.keyPlaceholder = std::string(kKeyPlaceholder);

        EgressConfig cfg;
        cfg.publicMode = PublicEgressMode::AllowAll;
        cfg.allowLoopback = true;
        cfg.allowedSchemes = {"http", "https"};
        cfg.rules = {providerRule};

        auto policy = std::make_shared<EgressPolicy>(std::move(cfg));
        policy->setSecret("OPENAI_API_KEY", "sk-provider-real-secret");
        Client client(ClientOptions{.egress = policy});

        // BaseUrl rewrite + placeholder substitution + dropping non-auth placeholder header
        {
            Request req;
            req.url = "https://api.openai.com/echo";
            req.headers = {
                {"Authorization", "Bearer " + std::string(kKeyPlaceholder)},
                {"X-Sneaky-Leak", std::string(kKeyPlaceholder)},
            };
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "provider baseUrl request failed");
            const auto reqs = authServer.requests();
            require(reqs.back().header("authorization") == std::optional<std::string>("Bearer sk-provider-real-secret"),
                    "provider key was not substituted");
            require(!reqs.back().header("x-sneaky-leak").has_value(),
                    "non-auth header carrying placeholder must be dropped");
        }

        // Cross-origin redirect from provider -> public targetServer never leaks provider key
        {
            const std::size_t beforeTarget = targetServer.requests().size();
            Request req;
            req.url = "https://api.openai.com/redirect-cross";
            req.headers = {{"Authorization", "Bearer " + std::string(kKeyPlaceholder)}};
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "provider redirect failed");
            const auto targetReqs = targetServer.requests();
            require(targetReqs.size() == beforeTarget + 1, "targetServer missing redirect");
            require(!targetReqs.back().header("authorization").has_value(),
                    "provider key leaked across redirect");
        }

        // publicOnly request never matches provider rule and never injects key
        {
            Request req;
            req.url = authServer.origin() + "/echo";
            req.publicOnly = true;
            req.headers = {{"Authorization", "Bearer " + std::string(kKeyPlaceholder)}};
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "publicOnly request failed");
            const auto reqs = authServer.requests();
            require(!reqs.back().header("authorization").has_value(),
                    "publicOnly request must drop placeholder and never inject key");
        }
    }

    std::cout << "auth_injection ok\n";
}

void testPriorityOrder() {
    LoopbackServer server;
    Client client(ClientOptions{.maxConcurrent = 1});

    // Occupy the single slot with /gate
    Request gateReq;
    gateReq.url = server.origin() + "/gate";
    auto gateOp = client.send(std::move(gateReq));
    require(server.waitGateEntered(2000ms), "priority gate never entered");

    // Enqueue lowest priority first, then Default, then Interactive.
    std::vector<Op<Response>> ops;
    auto submit = [&](Priority prio, const std::string& label) {
        Request req;
        req.url = server.origin() + "/prio/" + label;
        req.priority = prio;
        ops.push_back(client.send(std::move(req)));
    };

    submit(Priority::Background, "bg-1");
    submit(Priority::Background, "bg-2");
    submit(Priority::Default, "def-1");
    submit(Priority::Default, "def-2");
    submit(Priority::Interactive, "int-1");
    submit(Priority::Interactive, "int-2");

    // Give worker a brief moment to settle, then release gate.
    std::this_thread::sleep_for(20ms);
    server.releaseGate();

    auto gateRes = std::move(gateOp).wait();
    require(gateRes.has_value(), "gate op failed");
    for (auto& op : ops) {
        auto r = std::move(op).wait();
        require(r.has_value() && r.value().head.status == 200, "priority op failed");
    }

    std::vector<std::string> order;
    for (const auto& r : server.requests()) {
        if (r.path.starts_with("/prio/")) {
            order.push_back(r.path.substr(6));
        }
    }
    const std::vector<std::string> expected = {"int-1", "int-2", "def-1", "def-2", "bg-1", "bg-2"};
    require(order == expected, "priority order mismatch");
    std::cout << "priority_order ok\n";
}

void testShutdownInflight() {
    LoopbackServer server;
    Client client(ClientOptions{.maxConcurrent = 2});

    std::vector<Op<Response>> ops;
    for (int i = 0; i < 4; ++i) {
        Request req;
        req.url = server.origin() + "/slow";
        ops.push_back(client.send(std::move(req)));
    }
    std::this_thread::sleep_for(30ms);

    const auto status = client.shutdown(Clock::now() + 2s);
    require(status == ShutdownStatus::Complete, "shutdown did not complete cleanly");

    for (auto& op : ops) {
        auto res = std::move(op).wait();
        require(!res && res.error().code == Errc::Cancelled, "in-flight op not cancelled on shutdown");
    }

    // Submissions after shutdown fail immediately with Cancelled.
    Request afterReq;
    afterReq.url = server.origin() + "/echo";
    auto afterRes = client.send(std::move(afterReq)).wait();
    require(!afterRes && afterRes.error().code == Errc::Cancelled, "post-shutdown send must return Cancelled");
    std::cout << "shutdown_inflight ok\n";
}

// N-7: A stricter per-request or publicOnly EgressPolicy must not bypass
// resolved-IP validation by reusing a pooled keep-alive socket admitted under
// a more permissive policy.
void testEgressPoolIsolation() {
    LoopbackServer server;

    auto makePermissive = [] {
        EgressConfig cfg;
        cfg.publicMode = PublicEgressMode::AllowAll;
        cfg.allowedSchemes = {"http"};
        cfg.allowLoopback = true;
        cfg.urlAllowed = [](std::string_view) { return true; };
        cfg.addressAllowed = [](const sockaddr*) { return true; };
        return std::make_shared<EgressPolicy>(std::move(cfg));
    };
    auto makeStrictAddress = [] {
        EgressConfig cfg;
        cfg.publicMode = PublicEgressMode::AllowAll;
        cfg.allowedSchemes = {"http"};
        cfg.allowLoopback = true;
        cfg.urlAllowed = [](std::string_view) { return true; };
        cfg.addressAllowed = [](const sockaddr*) { return false; };
        return std::make_shared<EgressPolicy>(std::move(cfg));
    };

    // 1) Client default permissive -> per-request strict address policy must still refuse.
    {
        Client client(ClientOptions{.egress = makePermissive()});
        {
            Request req;
            req.url = server.origin() + "/echo";
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "initial permissive request failed");
        }
        {
            Request req;
            req.url = server.origin() + "/echo";
            req.egress = makeStrictAddress();
            auto res = client.send(std::move(req)).wait();
            require(!res && res.error().code == Errc::NotGranted,
                    "stricter per-request EgressPolicy bypassed address check via pooled socket");
        }
    }

    // 2) Client default strict -> per-request permissive must not poison pool for subsequent default request.
    {
        Client client(ClientOptions{.egress = makeStrictAddress()});
        {
            Request req;
            req.url = server.origin() + "/echo";
            req.egress = makePermissive();
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "per-request permissive request failed");
        }
        {
            Request req;
            req.url = server.origin() + "/echo";
            auto res = client.send(std::move(req)).wait();
            require(!res && res.error().code == Errc::NotGranted,
                    "default strict EgressPolicy reused socket poisoned by per-request permissive policy");
        }
    }

    // 3) Same EgressPolicy: rule allows loopback, publicOnly hits public route whose addressAllowed refuses.
    {
        OriginRule rule;
        rule.id = "local-rule";
        rule.origins = {server.origin()};
        EgressConfig cfg;
        cfg.publicMode = PublicEgressMode::AllowAll;
        cfg.allowedSchemes = {"http"};
        cfg.rules = {rule};
        cfg.urlAllowed = [](std::string_view) { return true; };
        cfg.addressAllowed = [](const sockaddr*) { return false; };
        auto policy = std::make_shared<EgressPolicy>(std::move(cfg));
        Client client(ClientOptions{.egress = policy});
        {
            Request req;
            req.url = server.origin() + "/echo";
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "rule request failed");
        }
        {
            Request req;
            req.url = server.origin() + "/echo";
            req.publicOnly = true;
            auto res = client.send(std::move(req)).wait();
            require(!res && res.error().code == Errc::NotGranted,
                    "publicOnly request reused socket admitted under OriginRule");
        }
    }

    std::cout << "egress_pool_isolation ok\n";
}

// N-8: Placeholder substitution must require sameOrigin (not only sameRule),
// and cross-origin redirects must strip the rule's declared credential headers.
void testEgressSameRuleCrossOrigin() {
    LoopbackServer serverB;
    LoopbackServer serverA({.redirectOrigin = serverB.origin()});

    OriginRule multiOriginRule;
    multiOriginRule.id = "multi";
    multiOriginRule.origins = {serverA.origin(), serverB.origin()};
    multiOriginRule.secretName = "MULTI_SECRET";
    multiOriginRule.authHeaders = {"authorization", "x-vendor-cred"};
    multiOriginRule.keyPlaceholder = std::string(kKeyPlaceholder);

    auto policy = EgressPolicy::allowlist({multiOriginRule});
    policy->setSecret("MULTI_SECRET", "sk-multi-origin-top-secret");

    Client client(ClientOptions{.egress = policy});
    Request req;
    req.url = serverA.origin() + "/redirect-cross";
    req.headers = {
        {"Authorization", "Bearer " + std::string(kKeyPlaceholder)},
        {"X-Vendor-Cred", "caller-custom-secret"},
        {"X-Safe-Header", "keep-me"},
    };
    auto res = client.send(std::move(req)).wait();
    require(res.has_value() && res.value().head.status == 200,
            "multi-origin same-rule redirect failed: " + (res ? "" : res.error().message));

    const auto aReqs = serverA.requests();
    require(!aReqs.empty(), "serverA received no request");
    require(aReqs.back().header("authorization") == std::optional<std::string>("Bearer sk-multi-origin-top-secret"),
            "initial origin did not get substituted secret");

    const auto bReqs = serverB.requests();
    require(!bReqs.empty(), "serverB received no redirected request");
    require(!bReqs.back().header("authorization").has_value(),
            "N-8: real secret leaked to second origin in same OriginRule");
    require(!bReqs.back().header("x-vendor-cred").has_value(),
            "N-8: rule-declared credential header leaked across origin change");
    require(bReqs.back().header("x-safe-header") == std::optional<std::string>("keep-me"),
            "non-credential header was unexpectedly stripped");

    std::cout << "egress_same_rule_cross_origin ok\n";
}

// N-9: Configured scheme list (protocols/allowedSchemes) must be enforced
// independently of a custom urlAllowed predicate.
void testEgressSchemeWithUrlAllowed() {
    LoopbackServer server;

    // 1) Explicit allowedSchemes = {"https"} with permissive urlAllowed rejects http://
    {
        EgressConfig cfg;
        cfg.publicMode = PublicEgressMode::PublicHttpsOnly;
        cfg.allowedSchemes = {"https"};
        cfg.urlAllowed = [](std::string_view) { return true; };
        auto policy = std::make_shared<EgressPolicy>(std::move(cfg));

        const EgressRoute route = policy->classify(server.origin() + "/echo");
        require(route.kind == EgressRoute::Kind::Refused,
                "N-9: http URL was accepted despite allowedSchemes={'https'}");

        Client client(ClientOptions{.egress = policy});
        Request req;
        req.url = server.origin() + "/echo";
        auto res = client.send(std::move(req)).wait();
        require(!res && res.error().code == Errc::NotGranted,
                "N-9: Client did not refuse http URL under https-only allowedSchemes");
    }

    // 2) PublicHttpsOnly with empty allowedSchemes and permissive urlAllowed still rejects http://
    {
        EgressConfig cfg;
        cfg.publicMode = PublicEgressMode::PublicHttpsOnly;
        cfg.urlAllowed = [](std::string_view) { return true; };
        auto policy = std::make_shared<EgressPolicy>(std::move(cfg));

        const EgressRoute route = policy->classify(server.origin() + "/echo");
        require(route.kind == EgressRoute::Kind::Refused,
                "N-9: http URL was accepted under PublicHttpsOnly with empty allowedSchemes");
    }

    std::cout << "egress_scheme_with_url_allowed ok\n";
}

// N-10: Cross-origin 307/308 redirects must drop buffered request bodies and
// entity headers so secrets in POST bodies are not forwarded cross-origin.
void testRedirectCrossOriginBody() {
    LoopbackServer serverB;
    LoopbackServer serverA({.redirectOrigin = serverB.origin()});

    EgressConfig cfg;
    cfg.publicMode = PublicEgressMode::AllowAll;
    cfg.allowedSchemes = {"http"};
    cfg.allowLoopback = true;
    auto policy = std::make_shared<EgressPolicy>(std::move(cfg));
    Client client(ClientOptions{.egress = policy});

    for (const char* path : {"/redirect-cross", "/redirect-cross-308"}) {
        const std::size_t beforeB = serverB.requests().size();
        Request req;
        req.method = "POST";
        req.url = serverA.origin() + path;
        req.publicOnly = true;
        req.headers = {
            {"Content-Type", "application/json"},
            {"Content-Encoding", "identity"},
            {"Content-Language", "en"},
            {"Content-Location", "/orig"},
            {"X-Trace", "ok"},
        };
        req.body = bytesOf(R"({"secret":"must-not-cross-origin"})");
        auto res = client.send(std::move(req)).wait();
        require(res.has_value() && res.value().head.status == 200,
                std::string("cross-origin POST redirect failed for ") + path + ": " +
                    (res ? "" : res.error().message));
        const auto bReqs = serverB.requests();
        require(bReqs.size() == beforeB + 1, "serverB did not receive redirected request");
        require(bReqs.back().body.empty(),
                std::string("N-10: cross-origin redirect leaked POST body: ") + bReqs.back().body);
        require(!bReqs.back().header("content-type").has_value(),
                "N-10: cross-origin redirect leaked Content-Type");
        require(!bReqs.back().header("content-encoding").has_value(),
                "N-10: cross-origin redirect leaked Content-Encoding");
        require(!bReqs.back().header("content-language").has_value(),
                "N-10: cross-origin redirect leaked Content-Language");
        require(!bReqs.back().header("content-location").has_value(),
                "N-10: cross-origin redirect leaked Content-Location");
        require(bReqs.back().header("x-trace") == std::optional<std::string>("ok"),
                "non-entity header was unexpectedly stripped");
    }

    // Same-origin 307 POST still preserves buffered body and Content-Type.
    {
        Request req;
        req.method = "POST";
        req.url = serverA.origin() + "/redirect-same";
        req.publicOnly = true;
        req.headers = {{"Content-Type", "application/json"}};
        req.body = bytesOf(R"({"same":"origin"})");
        auto res = client.send(std::move(req)).wait();
        require(res.has_value() && res.value().head.status == 200, "same-origin 307 POST failed");
        require(stringOf(res.value().body) == R"(POST /echo {"same":"origin"})",
                "same-origin 307 POST lost body: " + stringOf(res.value().body));
    }

    std::cout << "redirect_cross_origin_body ok\n";
}

// N-11: Proxy CONNECT 200 headers must be suppressed so they never reach
// onHeaders or shadow origin response headers.
void testProxyConnectHeaders() {
    LoopbackServer proxy;
    ScopedEnvVar envProxy("https_proxy", proxy.origin());

    std::atomic<bool> sawHeaders{false};
    int seenStatus = 0;
    {
        Client client(ClientOptions{.useSystemProxy = true});
        Request req;
        req.url = "https://connect-test.invalid/resource";
        req.timeout = 2000ms;
        StreamHandlers handlers;
        handlers.onHeaders = [&](const ResponseHead& head) {
            sawHeaders.store(true);
            seenStatus = head.status;
            return true;
        };
        auto res = client.stream(std::move(req), std::move(handlers)).wait();
        require(!res.has_value(), "expected TLS failure after mock CONNECT proxy closed");
    }
    const auto reqs = proxy.requests();
    require(!reqs.empty() && reqs.front().method == "CONNECT",
            "proxy did not receive CONNECT request");
    require(!sawHeaders.load(),
            "N-11: proxy CONNECT headers leaked to onHeaders (status=" + std::to_string(seenStatus) + ")");
    std::cout << "proxy_connect_headers ok\n";
}

// N-12: Destroying Client with active pooled keep-alive sockets must tear down
// curl_multi while counters is guaranteed alive (ASan+UBSan+TSan).
void testKeepAliveShutdownLifetime() {
    LoopbackServer server;
    {
        Client client;
        for (int i = 0; i < 3; ++i) {
            Request req;
            req.url = server.origin() + "/echo";
            auto res = client.send(std::move(req)).wait();
            require(res.has_value() && res.value().head.status == 200, "keepalive request failed");
        }
        const auto status = client.shutdown(Clock::now() + 2s);
        require(status == ShutdownStatus::Complete, "keepalive shutdown timed out");
        require(client.stats().socketsClosed >= 1,
                "N-12: pooled keep-alive sockets were not closed before shutdown returned");
    }
    std::cout << "keepalive_shutdown_lifetime ok\n";
}

// N-13: Dropping the last std::shared_ptr<Client> inside a stream callback
// running on the net worker thread must not self-join deadlock.
void testSelfDropShutdown() {
    LoopbackServer server;
    std::promise<void> donePromise;
    auto doneFuture = donePromise.get_future();

    std::jthread runner([&](std::stop_token) {
        auto client = std::make_shared<Client>();
        auto holder = std::make_shared<std::shared_ptr<Client>>(client);

        Request req;
        req.url = server.origin() + "/stream-chunks";
        StreamHandlers handlers;
        handlers.onData = [holder](std::span<const std::byte>, StreamControl) -> SinkAction {
            holder->reset();  // Drops the last shared_ptr<Client> on the net worker thread!
            return SinkAction::Abort;
        };
        auto op = client->stream(std::move(req), std::move(handlers));
        client.reset();  // Only `holder` inside `onData` owns Client now.
        (void)std::move(op).wait();
        donePromise.set_value();
    });

    if (doneFuture.wait_for(2s) != std::future_status::ready) {
        std::cerr << "FAIL: N-13 self-join deadlock when dropping last shared_ptr<Client> in stream callback\n";
        std::_Exit(1);
    }
    runner.join();
    // Give detached worker a brief moment to finish unwinding before server teardown.
    std::this_thread::sleep_for(30ms);
    std::cout << "self_drop_shutdown ok\n";
}

// N-24 / FA-6: Pull stream ResponseStream enforces maxBufferedBytes with a
// floor of kMinStreamBufferedBytes (CURL_MAX_WRITE_SIZE = 16 KiB).
void testSmallStreamBufferBound() {
    constexpr std::size_t kTotalBytes = std::size_t{256} * 1024U;
    constexpr std::size_t kFloorCap = kMinStreamBufferedBytes;
    static_assert(kFloorCap == 16384U);
    LoopbackServer server({.bulkBytes = kTotalBytes, .bulkChunkSize = std::size_t{16} * 1024U});
    Client client;

    // 1) Exact 16 KiB floor bound
    {
        Request req;
        req.url = server.origin() + "/bulk";
        auto stream = client.openStream(std::move(req), StreamOptions{.maxBufferedBytes = kFloorCap,
                                                                      .resumeThreshold = kFloorCap / 2});
        auto head = stream.waitHeaders();
        require(head.has_value() && head.value().status == 200, "floor cap bulk headers failed");

        std::this_thread::sleep_for(80ms);
        require(stream.bufferedBytes() <= kFloorCap,
                "FA-6: bufferedBytes exceeded 16 KiB floor cap on initial chunk: " +
                    std::to_string(stream.bufferedBytes()));

        std::size_t received = 0;
        for (;;) {
            auto chunk = stream.read();
            require(chunk.has_value(), "floor cap read failed");
            if (chunk.value().empty()) {
                break;
            }
            const auto view = chunk.value().view();
            for (std::size_t i = 0; i < view.size(); ++i) {
                require(view[i] == static_cast<std::byte>((received + i) % 251U), "corrupted byte");
            }
            received += view.size();
        }
        require(received == kTotalBytes, "floor cap incomplete transfer: " + std::to_string(received));
        require(stream.peakBufferedBytes() <= kFloorCap,
                "FA-6: peakBufferedBytes exceeded 16 KiB floor cap: " + std::to_string(stream.peakBufferedBytes()));
    }

    // 2) Sub-minimum bound (128 bytes) clamps cleanly to 16 KiB without livelocking.
    {
        Request req;
        req.url = server.origin() + "/bulk";
        auto stream = client.openStream(std::move(req), StreamOptions{.maxBufferedBytes = 128U});
        auto head = stream.waitHeaders();
        require(head.has_value() && head.value().status == 200, "sub-min cap headers failed");
        std::size_t received = 0;
        for (;;) {
            auto chunk = stream.read();
            require(chunk.has_value(), "sub-min cap read failed");
            if (chunk.value().empty()) {
                break;
            }
            received += chunk.value().size();
        }
        require(received == kTotalBytes, "sub-min cap incomplete transfer");
        require(stream.peakBufferedBytes() <= kFloorCap,
                "FA-6: sub-min cap peakBufferedBytes exceeded 16 KiB floor: " +
                    std::to_string(stream.peakBufferedBytes()));
    }

    std::cout << "small_stream_buffer_bound ok\n";
}

// ---------------------------------------------------------------- PinnedExchange tests

void testPinnedExchangeHappyPath() {
    LoopbackServer server;
    Client client;

    // 1) Pure two-step pinned exchange: Step 1 GET /ready (no bearer) -> Step 2 POST /mutate (with bearer)
    //    both execute on the exact same server-side TCP socket (acceptCount == 1).
    {
        Request probe;
        probe.method = "GET";
        probe.url = server.origin() + "/ready";
        probe.headers = {{"x-nodetool-instance-nonce", "nonce-abc123"}};

        bool builderCalled = false;
        auto op = client.pinnedExchange(
            std::move(probe),
            [&](const Response& ready) -> Result<Request> {
                builderCalled = true;
                if (ready.head.status != 200) {
                    return Error{Errc::WrongServer, "unexpected ready status", {}};
                }
                if (ready.head.header("x-nodetool-instance-proof") !=
                    std::optional<std::string_view>("proof-nonce-abc123")) {
                    return Error{Errc::WrongServer, "missing or invalid proof", {}};
                }
                if (!ready.head.framed) {
                    return Error{Errc::Offline, "unframed ready response", {}, true};
                }
                Request step2;
                step2.method = "POST";
                step2.url = server.origin() + "/mutate";
                step2.headers = {
                    {"Authorization", "Bearer top-secret-token"},
                    {"Content-Type", "application/json"},
                };
                step2.body = bytesOf(R"({"op":"save"})");
                return step2;
            });

        auto res = std::move(op).wait();
        require(builderCalled, "buildNext was not called");
        require(res.has_value(), "pinnedExchange happy path failed: " + (res ? "" : res.error().message));
        require(res.value().head.status == 200, "Step 2 status mismatch");
        require(stringOf(res.value().body).find("Bearer top-secret-token") != std::string::npos,
                "Step 2 response missing echoed auth");
        require(stringOf(res.value().body).find(R"("op":"save")") != std::string::npos,
                "Step 2 response missing mutation payload");

        require(server.acceptCount() == 1,
                "expected Step 1 and Step 2 on exact same TCP socket (acceptCount=1), got " +
                    std::to_string(server.acceptCount()));
        const auto reqs = server.requests();
        require(reqs.size() == 2, "expected exactly 2 requests on server");
        require(reqs[0].path == "/ready" && !reqs[0].header("authorization").has_value(),
                "Step 1 must not send bearer credentials");
        require(reqs[0].header("x-nodetool-instance-nonce") == std::optional<std::string>("nonce-abc123"),
                "Step 1 missing nonce header");
        require(reqs[1].path == "/mutate" &&
                    reqs[1].header("authorization") == std::optional<std::string>("Bearer top-secret-token"),
                "Step 2 missing bearer credentials");
    }

    // 2) Isolation from Client's shared keep-alive pool:
    //    A prior pooled Client::send opens connection #2; pinnedExchange must open a fresh
    //    dedicated connection #3 (never reusing connection #2), run both steps on #3, and
    //    close #3 on completion.
    {
        Request pooled;
        pooled.url = server.origin() + "/echo";
        auto pooledRes = client.send(std::move(pooled)).wait();
        require(pooledRes.has_value() && pooledRes.value().head.status == 200, "pooled warm-up failed");
        const int acceptsBeforePinned = server.acceptCount();
        const auto closedBefore = client.stats().socketsClosed;

        Request probe;
        probe.url = server.origin() + "/ready";
        auto res = client
                       .pinnedExchange(std::move(probe),
                                       [&](const Response&) -> Result<Request> {
                                           Request step2;
                                           step2.method = "POST";
                                           step2.url = server.origin() + "/mutate";
                                           step2.headers = {{"Authorization", "Bearer isolated-token"}};
                                           step2.body = bytesOf(R"({"isolated":true})");
                                           return step2;
                                       })
                       .wait();
        require(res.has_value() && res.value().head.status == 200,
                "isolated pinnedExchange failed: " + (res ? "" : res.error().message));
        require(server.acceptCount() == acceptsBeforePinned + 1,
                "pinnedExchange must open exactly 1 fresh isolated connection for both steps");
        require(client.stats().socketsClosed > closedBefore,
                "pinnedExchange did not close its isolated socket on completion");
    }

    std::cout << "pinned_exchange_happy_path ok\n";
}

void testPinnedExchangeValidationReject() {
    LoopbackServer server;
    Client client;

    Request probe;
    probe.url = server.origin() + "/ready";
    probe.headers = {{"x-nodetool-instance-nonce", "check-me"}};

    auto res = client
                   .pinnedExchange(std::move(probe),
                                   [](const Response& ready) -> Result<Request> {
                                       require(ready.head.status == 200, "expected probe 200");
                                       return Error{Errc::WrongServer, "instance proof mismatch", {}};
                                   })
                   .wait();

    require(!res.has_value(), "validation reject must fail");
    require(res.error().code == Errc::WrongServer,
            "expected WrongServer, got: " + res.error().message);
    const auto reqs = server.requests();
    require(reqs.size() == 1 && reqs[0].path == "/ready",
            "Step 2 must never be sent when buildNext returns Error");
    require(server.acceptCount() == 1, "unexpected extra socket opened on validation reject");
    std::cout << "pinned_exchange_validation_reject ok\n";
}

void testPinnedExchangeDropGuard() {
    // Case A: Server closes TCP socket immediately after Step 1 WITHOUT Connection: close header.
    // The server listener remains active, ready to accept a replacement socket if libcurl dared open one.
    {
        LoopbackServer server;
        Client client;

        Request probe;
        probe.url = server.origin() + "/ready-drop";

        auto res = client
                       .pinnedExchange(std::move(probe),
                                       [&](const Response& ready) -> Result<Request> {
                                           require(ready.head.status == 200, "expected /ready-drop 200");
                                           // Give server thread a brief moment to close the TCP socket so FIN arrives.
                                           std::this_thread::sleep_for(25ms);
                                           Request step2;
                                           step2.method = "POST";
                                           step2.url = server.origin() + "/mutate";
                                           step2.headers = {{"Authorization", "Bearer must-never-leak"}};
                                           step2.body = bytesOf(R"({"secret":true})");
                                           return step2;
                                       })
                       .wait();

        require(!res.has_value(), "Step 2 must fail when server dropped connection after Step 1");
        require(res.error().code == Errc::Offline,
                "expected Errc::Offline on dropped pinned connection, got: " + res.error().message);
        require(server.acceptCount() == 1,
                "HIJACK GUARD VIOLATED: Step 2 opened a second TCP connection (acceptCount=" +
                    std::to_string(server.acceptCount()) + ")");
        const auto reqs = server.requests();
        require(reqs.size() == 1 && reqs[0].path == "/ready-drop",
                "HIJACK GUARD VIOLATED: Step 2 bytes reached server");
    }

    // Case B: Server sends explicit Connection: close on Step 1.
    {
        LoopbackServer server;
        Client client;

        Request probe;
        probe.url = server.origin() + "/ready-close";
        auto res = client
                       .pinnedExchange(std::move(probe),
                                       [&](const Response&) -> Result<Request> {
                                           Request step2;
                                           step2.method = "POST";
                                           step2.url = server.origin() + "/mutate";
                                           step2.headers = {{"Authorization", "Bearer must-never-leak-2"}};
                                           return step2;
                                       })
                       .wait();
        require(!res.has_value() && res.error().code == Errc::Offline,
                "expected Errc::Offline when Step 1 returned Connection: close");
        require(server.acceptCount() == 1,
                "HIJACK GUARD VIOLATED on Connection: close (acceptCount=" +
                    std::to_string(server.acceptCount()) + ")");
    }

    std::cout << "pinned_exchange_drop_guard ok\n";
}

void testPinnedExchangeCancel() {
    LoopbackServer server;
    Client client;

    // 1) Cancel via std::stop_token during Step 1 (/stall) within 20 ms.
    {
        std::stop_source stopSource;
        Request probe;
        probe.url = server.origin() + "/stall";
        auto op = client.pinnedExchange(
            std::move(probe),
            [&](const Response&) -> Result<Request> { return Request{.url = server.origin() + "/mutate"}; },
            stopSource.get_token());

        std::this_thread::sleep_for(30ms);
        const auto cancelAt = Clock::now();
        stopSource.request_stop();
        auto res = std::move(op).wait();
        const double cancelMs = elapsedMs(Clock::now() - cancelAt);
        require(!res.has_value() && res.error().code == Errc::Cancelled,
                "expected Errc::Cancelled on Step 1 stop_token cancel");
        require(cancelMs <= 20.0, "pinnedExchange Step 1 cancel took " + std::to_string(cancelMs) + " ms (> 20 ms)");
    }

    // 2) Cancel via std::stop_token during Step 2 (/stall) within 20 ms.
    {
        std::stop_source stopSource;
        std::atomic<bool> step2Started{false};
        Request probe;
        probe.url = server.origin() + "/ready";
        auto op = client.pinnedExchange(
            std::move(probe),
            [&](const Response&) -> Result<Request> {
                step2Started.store(true);
                return Request{.url = server.origin() + "/stall"};
            },
            stopSource.get_token());

        for (int i = 0; i < 100 && !step2Started.load(); ++i) {
            std::this_thread::sleep_for(2ms);
        }
        require(step2Started.load(), "Step 2 never started");
        std::this_thread::sleep_for(20ms);

        const auto cancelAt = Clock::now();
        stopSource.request_stop();
        auto res = std::move(op).wait();
        const double cancelMs = elapsedMs(Clock::now() - cancelAt);
        require(!res.has_value() && res.error().code == Errc::Cancelled,
                "expected Errc::Cancelled on Step 2 stop_token cancel");
        require(cancelMs <= 20.0, "pinnedExchange Step 2 cancel took " + std::to_string(cancelMs) + " ms (> 20 ms)");
    }

    std::cout << "pinned_exchange_cancel ok\n";
}

// ---------------------------------------------------------------- RFC 6455 loopback WS test server

std::array<std::uint8_t, 20> sha1Digest(std::string_view input) {
    std::array<std::uint32_t, 5> h = {
        0x67452301U, 0xEFCDAB89U, 0x98BADCFEU, 0x10325476U, 0xC3D2E1F0U,
    };

    std::vector<std::uint8_t> msg(input.size());
    if (!input.empty()) {
        std::memcpy(msg.data(), input.data(), input.size());
    }
    const std::uint64_t bitLen = static_cast<std::uint64_t>(msg.size()) * 8U;
    msg.push_back(0x80U);
    while ((msg.size() % 64U) != 56U) {
        msg.push_back(0x00U);
    }
    for (int i = 7; i >= 0; --i) {
        msg.push_back(static_cast<std::uint8_t>((bitLen >> static_cast<unsigned>(i * 8)) & 0xFFU));
    }

    for (std::size_t chunk = 0; chunk < msg.size(); chunk += 64U) {
        std::array<std::uint32_t, 80> w{};
        for (std::size_t i = 0; i < 16U; ++i) {
            const std::size_t off = chunk + i * 4U;
            w[i] = (static_cast<std::uint32_t>(msg[off]) << 24U) |
                   (static_cast<std::uint32_t>(msg[off + 1U]) << 16U) |
                   (static_cast<std::uint32_t>(msg[off + 2U]) << 8U) |
                   static_cast<std::uint32_t>(msg[off + 3U]);
        }
        for (std::size_t i = 16U; i < 80U; ++i) {
            w[i] = std::rotl(w[i - 3U] ^ w[i - 8U] ^ w[i - 14U] ^ w[i - 16U], 1);
        }

        std::uint32_t a = h[0];
        std::uint32_t b = h[1];
        std::uint32_t c = h[2];
        std::uint32_t d = h[3];
        std::uint32_t e = h[4];

        for (std::size_t i = 0; i < 80U; ++i) {
            std::uint32_t f = 0;
            std::uint32_t k = 0;
            if (i < 20U) {
                f = (b & c) | ((~b) & d);
                k = 0x5A827999U;
            } else if (i < 40U) {
                f = b ^ c ^ d;
                k = 0x6ED9EBA1U;
            } else if (i < 60U) {
                f = (b & c) | (b & d) | (c & d);
                k = 0x8F1BBCDCU;
            } else {
                f = b ^ c ^ d;
                k = 0xCA62C1D6U;
            }
            const std::uint32_t temp = std::rotl(a, 5) + f + e + k + w[i];
            e = d;
            d = c;
            c = std::rotl(b, 30);
            b = a;
            a = temp;
        }
        h[0] += a;
        h[1] += b;
        h[2] += c;
        h[3] += d;
        h[4] += e;
    }

    std::array<std::uint8_t, 20> out{};
    for (std::size_t i = 0; i < 5U; ++i) {
        out[i * 4U] = static_cast<std::uint8_t>((h[i] >> 24U) & 0xFFU);
        out[i * 4U + 1U] = static_cast<std::uint8_t>((h[i] >> 16U) & 0xFFU);
        out[i * 4U + 2U] = static_cast<std::uint8_t>((h[i] >> 8U) & 0xFFU);
        out[i * 4U + 3U] = static_cast<std::uint8_t>(h[i] & 0xFFU);
    }
    return out;
}

std::string base64Encode(std::span<const std::uint8_t> data) {
    static constexpr char kTable[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((data.size() + 2U) / 3U) * 4U);
    for (std::size_t i = 0; i < data.size(); i += 3U) {
        const std::uint32_t b0 = data[i];
        const bool has1 = (i + 1U < data.size());
        const bool has2 = (i + 2U < data.size());
        const std::uint32_t b1 = has1 ? data[i + 1U] : 0U;
        const std::uint32_t b2 = has2 ? data[i + 2U] : 0U;
        const std::uint32_t triple = (b0 << 16U) | (b1 << 8U) | b2;
        out.push_back(kTable[(triple >> 18U) & 0x3FU]);
        out.push_back(kTable[(triple >> 12U) & 0x3FU]);
        out.push_back(has1 ? kTable[(triple >> 6U) & 0x3FU] : '=');
        out.push_back(has2 ? kTable[triple & 0x3FU] : '=');
    }
    return out;
}

std::string computeWsAccept(std::string_view key) {
    const std::string combined = std::string(key) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    const auto digest = sha1Digest(combined);
    return base64Encode(digest);
}

// Thread-safe minimal RFC 6455 loopback WebSocket test server.
// Shares worker-accessed state via std::shared_ptr<ServerState> so accept and
// connection worker threads capture std::weak_ptr (native/AGENTS.md rule 12).
// Destructor stops the accept loop and joins every thread before returning.
class LoopbackWsServer {
public:
    LoopbackWsServer() : m_state(std::make_shared<ServerState>()) {
        m_state->listen = ScopedFd(::socket(AF_INET, SOCK_STREAM, 0));
        require(m_state->listen.valid(), "ws server: socket failed");
        int one = 1;
        ::setsockopt(m_state->listen.get(), SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one), sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        require(::bind(m_state->listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0,
                "ws server: bind failed");
        require(::listen(m_state->listen.get(), 32) == 0, "ws server: listen failed");
        socklen_t len = sizeof(addr);
        require(::getsockname(m_state->listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) == 0,
                "ws server: getsockname failed");
        m_port = ntohs(addr.sin_port);
        std::weak_ptr<ServerState> weakState = m_state;
        m_accept = std::jthread([weakState](std::stop_token) { ServerState::acceptLoop(weakState); });
    }

    ~LoopbackWsServer() {
        if (m_state) {
            m_state->stop.store(true);
        }
        if (m_accept.joinable()) {
            m_accept.join();
        }
        if (m_state) {
            m_state->listen.reset();
            std::vector<std::jthread> workers;
            {
                std::lock_guard lock(m_state->mutex);
                workers.swap(m_state->workers);
            }
            for (auto& w : workers) {
                if (w.joinable()) {
                    w.join();
                }
            }
        }
    }

    LoopbackWsServer(const LoopbackWsServer&) = delete;
    LoopbackWsServer& operator=(const LoopbackWsServer&) = delete;

    std::uint16_t port() const noexcept { return m_port; }
    std::string wsOrigin() const { return "ws://127.0.0.1:" + std::to_string(m_port); }
    int acceptCount() const noexcept { return m_state->acceptCount.load(std::memory_order_relaxed); }

    std::vector<RecordedRequest> upgrades() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->upgrades;
    }

    std::vector<std::pair<std::uint16_t, std::string>> receivedCloses() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->receivedCloses;
    }

    std::vector<std::pair<std::uint8_t, std::vector<std::uint8_t>>> waitRecordedFrames(
        std::size_t minCount, std::chrono::milliseconds timeout) const {
        std::unique_lock lock(m_state->mutex);
        (void)m_state->framesCv.wait_for(lock, timeout, [&] {
            return m_state->recordedFrames.size() >= minCount;
        });
        return m_state->recordedFrames;
    }

    void clearRecordedFrames() const {
        std::lock_guard lock(m_state->mutex);
        m_state->recordedFrames.clear();
    }

private:
#ifdef MSG_NOSIGNAL
    static constexpr int kSendFlags = MSG_NOSIGNAL;
#else
    static constexpr int kSendFlags = 0;
#endif

    struct WsFrame {
        bool fin = true;
        std::uint8_t opcode = 0;
        std::vector<std::uint8_t> payload;
    };

    static bool sendAll(NativeSocket fd, const void* data, std::size_t len) {
        const auto* bytes = static_cast<const char*>(data);
        std::size_t off = 0;
        while (off < len) {
            const auto n = sendNativeSocket(fd, bytes + off, len - off, kSendFlags);
            if (n <= 0) {
                return false;
            }
            off += static_cast<std::size_t>(n);
        }
        return true;
    }

    static bool sendTextRaw(NativeSocket fd, std::string_view s) {
        return sendAll(fd, s.data(), s.size());
    }

    static bool sendRawWsFrame(NativeSocket fd,
                               std::uint8_t b0,
                               bool masked,
                               const void* payload,
                               std::size_t len) {
        std::vector<std::uint8_t> hdr;
        hdr.reserve(14);
        hdr.push_back(b0);
        const std::uint8_t maskBit = masked ? 0x80U : 0x00U;
        if (len < 126U) {
            hdr.push_back(static_cast<std::uint8_t>(maskBit | static_cast<std::uint8_t>(len)));
        } else if (len <= 0xFFFFU) {
            hdr.push_back(static_cast<std::uint8_t>(maskBit | 126U));
            hdr.push_back(static_cast<std::uint8_t>((len >> 8U) & 0xFFU));
            hdr.push_back(static_cast<std::uint8_t>(len & 0xFFU));
        } else {
            hdr.push_back(static_cast<std::uint8_t>(maskBit | 127U));
            const std::uint64_t l64 = static_cast<std::uint64_t>(len);
            for (int shift = 56; shift >= 0; shift -= 8) {
                hdr.push_back(static_cast<std::uint8_t>((l64 >> static_cast<unsigned>(shift)) & 0xFFU));
            }
        }
        const std::array<std::uint8_t, 4> maskKey = {0x12U, 0x34U, 0x56U, 0x78U};
        if (masked) {
            hdr.insert(hdr.end(), maskKey.begin(), maskKey.end());
        }
        if (!sendAll(fd, hdr.data(), hdr.size())) {
            return false;
        }
        if (len > 0) {
            if (masked) {
                std::vector<std::uint8_t> maskedPayload(len);
                const auto* src = static_cast<const std::uint8_t*>(payload);
                for (std::size_t i = 0; i < len; ++i) {
                    maskedPayload[i] = static_cast<std::uint8_t>(src[i] ^ maskKey[i & 3U]);
                }
                return sendAll(fd, maskedPayload.data(), maskedPayload.size());
            }
            return sendAll(fd, payload, len);
        }
        return true;
    }

    static bool sendWsFrame(NativeSocket fd,
                            bool fin,
                            std::uint8_t opcode,
                            const void* payload,
                            std::size_t len) {
        return sendRawWsFrame(fd, static_cast<std::uint8_t>((fin ? 0x80U : 0x00U) | (opcode & 0x0FU)), false, payload,
                              len);
    }

    static bool sendCloseFrame(NativeSocket fd, std::uint16_t code, std::string_view reason) {
        std::vector<std::uint8_t> payload(2U + reason.size());
        const auto codeU = static_cast<unsigned int>(code);
        payload[0] = static_cast<std::uint8_t>((codeU >> 8U) & 0xFFU);
        payload[1] = static_cast<std::uint8_t>(codeU & 0xFFU);
        if (!reason.empty()) {
            std::memcpy(payload.data() + 2U, reason.data(), reason.size());
        }
        return sendWsFrame(fd, true, 0x8U, payload.data(), payload.size());
    }

    // Shared between LoopbackWsServer, its accept thread, and per-connection worker threads
    // so threads capture std::weak_ptr<ServerState> instead of raw `this`.
    struct ServerState {
        ScopedFd listen;
        std::atomic<int> acceptCount{0};
        std::atomic<bool> stop{false};

        mutable std::mutex mutex;
        std::vector<std::jthread> workers;                                   // guarded by mutex
        std::vector<RecordedRequest> upgrades;                               // guarded by mutex
        std::vector<std::pair<std::uint16_t, std::string>> receivedCloses;   // guarded by mutex
        std::vector<std::pair<std::uint8_t, std::vector<std::uint8_t>>> recordedFrames;  // guarded by mutex
        std::condition_variable framesCv;

        bool recvExact(NativeSocket fd, std::vector<std::uint8_t>& buf, std::size_t need) const {
            while (buf.size() < need) {
                if (stop.load()) {
                    return false;
                }
                const int rc = pollNativeSocket(fd, POLLIN, 20);
                if (rc == 0) {
                    continue;
                }
                if (rc < 0) {
                    return false;
                }
                char tmp[8192];
                const auto n = recvNativeSocket(fd, tmp, sizeof(tmp), 0);
                if (n <= 0) {
                    return false;
                }
                const std::size_t old = buf.size();
                buf.resize(old + static_cast<std::size_t>(n));
                std::memcpy(buf.data() + old, tmp, static_cast<std::size_t>(n));
            }
            return true;
        }

        std::optional<WsFrame> readWsFrame(NativeSocket fd, std::vector<std::uint8_t>& buf) const {
            if (!recvExact(fd, buf, 2U)) {
                return std::nullopt;
            }
            const std::uint8_t b0 = buf[0];
            const std::uint8_t b1 = buf[1];
            const bool fin = (b0 & 0x80U) != 0;
            const std::uint8_t opcode = static_cast<std::uint8_t>(b0 & 0x0FU);
            const bool masked = (b1 & 0x80U) != 0;
            std::uint64_t len = static_cast<std::uint64_t>(b1 & 0x7FU);
            std::size_t headerLen = 2U;

            if (len == 126U) {
                if (!recvExact(fd, buf, headerLen + 2U)) {
                    return std::nullopt;
                }
                len = (static_cast<std::uint64_t>(buf[headerLen]) << 8U) | buf[headerLen + 1U];
                headerLen += 2U;
            } else if (len == 127U) {
                if (!recvExact(fd, buf, headerLen + 8U)) {
                    return std::nullopt;
                }
                len = 0;
                for (std::size_t i = 0; i < 8U; ++i) {
                    len = (len << 8U) | buf[headerLen + i];
                }
                headerLen += 8U;
            }

            std::array<std::uint8_t, 4> maskKey{};
            if (masked) {
                if (!recvExact(fd, buf, headerLen + 4U)) {
                    return std::nullopt;
                }
                std::memcpy(maskKey.data(), buf.data() + headerLen, 4U);
                headerLen += 4U;
            }

            if (!recvExact(fd, buf, headerLen + static_cast<std::size_t>(len))) {
                return std::nullopt;
            }

            WsFrame frame;
            frame.fin = fin;
            frame.opcode = opcode;
            frame.payload.resize(static_cast<std::size_t>(len));
            for (std::size_t i = 0; i < frame.payload.size(); ++i) {
                const std::uint8_t raw = buf[headerLen + i];
                frame.payload[i] = masked ? static_cast<std::uint8_t>(raw ^ maskKey[i & 3U]) : raw;
            }
            buf.erase(buf.begin(), buf.begin() + static_cast<std::ptrdiff_t>(headerLen + frame.payload.size()));
            return frame;
        }

        void recordCloseFromClient(const WsFrame& frame) {
            std::uint16_t code = 1005U;
            std::string reason;
            if (frame.payload.size() >= 2U) {
                const auto hi = static_cast<unsigned int>(frame.payload[0]);
                const auto lo = static_cast<unsigned int>(frame.payload[1]);
                code = static_cast<std::uint16_t>((hi << 8U) | lo);
                if (frame.payload.size() > 2U) {
                    reason.assign(reinterpret_cast<const char*>(frame.payload.data() + 2U), frame.payload.size() - 2U);
                }
            }
            std::lock_guard lock(mutex);
            receivedCloses.emplace_back(code, std::move(reason));
        }

        void waitAndRecordClientClose(NativeSocket fd, std::vector<std::uint8_t>& buf) {
            while (auto f = readWsFrame(fd, buf)) {
                if (f->opcode == 0x8U) {
                    recordCloseFromClient(*f);
                    return;
                }
            }
        }

        static void acceptLoop(std::weak_ptr<ServerState> weakState) {
            for (;;) {
                NativeSocket listenFd = kInvalidSocket;
                {
                    auto state = weakState.lock();
                    if (!state || state->stop.load()) {
                        return;
                    }
                    listenFd = state->listen.get();
                }
                if (pollNativeSocket(listenFd, POLLIN, 20) <= 0) {
                    continue;
                }
                auto state = weakState.lock();
                if (!state || state->stop.load()) {
                    return;
                }
                ScopedFd client(::accept(state->listen.get(), nullptr, nullptr));
                if (!client.valid()) {
                    return;
                }
                state->acceptCount.fetch_add(1, std::memory_order_relaxed);
                std::lock_guard lock(state->mutex);
                if (state->stop.load()) {
                    return;
                }
                state->workers.emplace_back([weakWorker = weakState, owned = std::move(client)](std::stop_token) mutable {
                    if (auto locked = weakWorker.lock()) {
                        locked->serve(owned.get());
                    }
                });
            }
        }

        void serve(NativeSocket fd) {
#ifdef SO_NOSIGPIPE
            int one = 1;
            ::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, reinterpret_cast<const char*>(&one), sizeof(one));
#endif
            std::vector<std::uint8_t> buf;
            std::size_t headerEnd = std::string::npos;
            while (headerEnd == std::string::npos) {
                if (!recvExact(fd, buf, buf.size() + 1U)) {
                    return;
                }
                const std::string_view view(reinterpret_cast<const char*>(buf.data()), buf.size());
                headerEnd = view.find("\r\n\r\n");
            }

            const std::string head(reinterpret_cast<const char*>(buf.data()), headerEnd);
            buf.erase(buf.begin(), buf.begin() + static_cast<std::ptrdiff_t>(headerEnd + 4U));

            RecordedRequest req;
            auto lineEnd = head.find("\r\n");
            const std::string first = head.substr(0, lineEnd);
            const auto sp1 = first.find(' ');
            const auto sp2 = first.rfind(' ');
            if (sp1 == std::string::npos || sp2 == std::string::npos || sp2 <= sp1) {
                return;
            }
            req.method = first.substr(0, sp1);
            req.path = first.substr(sp1 + 1, sp2 - sp1 - 1);
            while (lineEnd != std::string::npos) {
                const auto next = head.find("\r\n", lineEnd + 2);
                const std::string line =
                    head.substr(lineEnd + 2, next == std::string::npos ? std::string::npos : next - lineEnd - 2);
                lineEnd = next;
                const auto colon = line.find(':');
                if (colon == std::string::npos) {
                    continue;
                }
                std::string name = toLowerAscii(line.substr(0, colon));
                std::string value = line.substr(colon + 1);
                while (!value.empty() && value.front() == ' ') {
                    value.erase(0, 1);
                }
                req.headers.emplace_back(std::move(name), std::move(value));
            }

            {
                std::lock_guard lock(mutex);
                upgrades.push_back(req);
            }

            if (req.path == "/ws/stall-handshake") {
                const auto deadline = Clock::now() + 5s;
                while (Clock::now() < deadline && !stop.load()) {
                    if (pollNativeSocket(fd, POLLIN, 15) > 0) {
                        char c = 0;
                        if (recvNativeSocket(fd, &c, 1, MSG_PEEK) <= 0) {
                            return;
                        }
                    }
                }
                return;
            }

            const auto wsKey = req.header("sec-websocket-key");
            if (!wsKey.has_value()) {
                (void)sendTextRaw(fd, "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
                return;
            }

            if (req.path == "/ws/bad-accept") {
                const std::string badResp = "HTTP/1.1 101 Switching Protocols\r\n"
                                            "Upgrade: websocket\r\n"
                                            "Connection: Upgrade\r\n"
                                            "Sec-WebSocket-Accept: AAAAAAAAAAAAAAAAAAAAAAAAAAA=\r\n\r\n";
                (void)sendTextRaw(fd, badResp);
                return;
            }
            if (req.path == "/ws/bad-protocol") {
                const std::string badResp = "HTTP/1.1 101 Switching Protocols\r\n"
                                            "Upgrade: websocket\r\n"
                                            "Connection: Upgrade\r\n"
                                            "Sec-WebSocket-Accept: " +
                                            computeWsAccept(*wsKey) +
                                            "\r\n"
                                            "Sec-WebSocket-Protocol: unoffered.proto\r\n\r\n";
                (void)sendTextRaw(fd, badResp);
                return;
            }
            if (req.path == "/ws/bad-extensions") {
                const std::string badResp = "HTTP/1.1 101 Switching Protocols\r\n"
                                            "Upgrade: websocket\r\n"
                                            "Connection: Upgrade\r\n"
                                            "Sec-WebSocket-Accept: " +
                                            computeWsAccept(*wsKey) +
                                            "\r\n"
                                            "Sec-WebSocket-Extensions: permessage-deflate\r\n\r\n";
                (void)sendTextRaw(fd, badResp);
                return;
            }
            if (req.path == "/ws/malformed-status-101x") {
                const std::string badResp = "HTTP/1.1 101x Switching Protocols\r\n"
                                            "Upgrade: websocket\r\n"
                                            "Connection: Upgrade\r\n"
                                            "Sec-WebSocket-Accept: " +
                                            computeWsAccept(*wsKey) + "\r\n\r\n";
                (void)sendTextRaw(fd, badResp);
                return;
            }
            if (req.path == "/ws/oversized-header") {
                std::string hdr = "HTTP/1.1 101 Switching Protocols\r\n"
                                  "Upgrade: websocket\r\n"
                                  "Connection: Upgrade\r\n"
                                  "Sec-WebSocket-Accept: " +
                                  computeWsAccept(*wsKey) + "\r\n";
                const std::string padLine = "X-Pad: " + std::string(1000U, 'z') + "\r\n";
                while (hdr.size() + 2U <= nodetool::net::detail::kWsMaxHandshakeHeaderBytes) {
                    hdr += padLine;
                }
                hdr += "\r\n";
                (void)sendTextRaw(fd, hdr);
                return;
            }
            if (req.path == "/ws/large-header-coalesced") {
                // ~63 KiB valid upgrade response coalesced in the same write with a 4 KiB WS frame.
                std::string hdr = "HTTP/1.1 101 Switching Protocols\r\n"
                                  "Upgrade: websocket\r\n"
                                  "Connection: Upgrade\r\n"
                                  "Sec-WebSocket-Accept: " +
                                  computeWsAccept(*wsKey) + "\r\n";
                const std::string padLine = "X-Pad: " + std::string(1000U, 'p') + "\r\n";
                for (int i = 0; i < 63; ++i) {
                    hdr += padLine;
                }
                hdr += "\r\n";
                std::vector<std::uint8_t> combined(hdr.begin(), hdr.end());
                constexpr std::size_t kFrameLen = 4096U;
                combined.push_back(0x81U);  // FIN + Text
                combined.push_back(126U);
                combined.push_back(static_cast<std::uint8_t>((kFrameLen >> 8U) & 0xFFU));
                combined.push_back(static_cast<std::uint8_t>(kFrameLen & 0xFFU));
                for (std::size_t i = 0; i < kFrameLen; ++i) {
                    combined.push_back(static_cast<std::uint8_t>('A' + (i % 26U)));
                }
                if (!sendAll(fd, combined.data(), combined.size())) {
                    return;
                }
                while (auto f = readWsFrame(fd, buf)) {
                    if (f->opcode == 0x8U) {
                        (void)sendWsFrame(fd, true, 0x8U, f->payload.data(), f->payload.size());
                        return;
                    }
                }
                return;
            }

            std::string resp = "HTTP/1.1 101 Switching Protocols\r\n"
                               "Upgrade: websocket\r\n"
                               "Connection: Upgrade\r\n"
                               "Sec-WebSocket-Accept: " +
                               computeWsAccept(*wsKey) + "\r\n";
            if (const auto proto = req.header("sec-websocket-protocol")) {
                const auto comma = proto->find(',');
                const std::string chosen = comma == std::string::npos ? *proto : proto->substr(0, comma);
                resp += "Sec-WebSocket-Protocol: " + chosen + "\r\n";
            }
            resp += "\r\n";
            if (!sendTextRaw(fd, resp)) {
                return;
            }

            if (req.path == "/ws/fragmented") {
                // Send 3-fragment text message with an interleaved server PING between frag 1 and frag 2.
                const std::string p1 = "part1-";
                const std::string p2 = "part2-";
                const std::string p3 = "part3";
                const std::string pingData = "hb";
                if (!sendWsFrame(fd, false, 0x1U, p1.data(), p1.size())) return;
                if (!sendWsFrame(fd, true, 0x9U, pingData.data(), pingData.size())) return;
                if (!sendWsFrame(fd, false, 0x0U, p2.data(), p2.size())) return;
                if (!sendWsFrame(fd, true, 0x0U, p3.data(), p3.size())) return;

                // Wait for client's automatic PONG echoing "hb".
                auto pongFrame = readWsFrame(fd, buf);
                if (!pongFrame || pongFrame->opcode != 0xAU ||
                    std::string(reinterpret_cast<const char*>(pongFrame->payload.data()), pongFrame->payload.size()) !=
                        pingData) {
                    return;
                }

                // Send 2-fragment binary message with arbitrary bytes (including 0x00, 0xFF).
                const std::array<std::uint8_t, 4> b1 = {0x82U, 0x00U, 0xA3U, 0xFFU};
                const std::array<std::uint8_t, 4> b2 = {0x10U, 0x20U, 0x30U, 0x40U};
                if (!sendWsFrame(fd, false, 0x2U, b1.data(), b1.size())) return;
                if (!sendWsFrame(fd, true, 0x0U, b2.data(), b2.size())) return;

                // Wait for client close.
                while (auto f = readWsFrame(fd, buf)) {
                    if (f->opcode == 0x8U) {
                        (void)sendWsFrame(fd, true, 0x8U, f->payload.data(), f->payload.size());
                        return;
                    }
                }
                return;
            }

            if (req.path == "/ws/ping-test") {
                const std::string payload = "ping-42";
                if (!sendWsFrame(fd, true, 0x9U, payload.data(), payload.size())) return;
                auto pong = readWsFrame(fd, buf);
                if (pong && pong->opcode == 0xAU &&
                    std::string(reinterpret_cast<const char*>(pong->payload.data()), pong->payload.size()) == payload) {
                    const std::string ok = "pong-ok";
                    (void)sendWsFrame(fd, true, 0x1U, ok.data(), ok.size());
                }
                while (auto f = readWsFrame(fd, buf)) {
                    if (f->opcode == 0x8U) {
                        (void)sendWsFrame(fd, true, 0x8U, f->payload.data(), f->payload.size());
                        return;
                    }
                }
                return;
            }

            if (req.path == "/ws/oversized") {
                std::vector<std::uint8_t> big(2048U, static_cast<std::uint8_t>('X'));
                (void)sendWsFrame(fd, true, 0x1U, big.data(), big.size());
                waitAndRecordClientClose(fd, buf);
                return;
            }

            if (req.path == "/ws/abrupt") {
                const std::string hi = "hello";
                (void)sendWsFrame(fd, true, 0x1U, hi.data(), hi.size());
                std::this_thread::sleep_for(20ms);
                return;  // Abrupt TCP close without WebSocket CLOSE frame.
            }

            if (req.path == "/ws/server-close") {
                (void)sendCloseFrame(fd, 1001U, "going away");
                waitAndRecordClientClose(fd, buf);
                return;
            }

            if (req.path == "/ws/close-drop-no-ack") {
                waitAndRecordClientClose(fd, buf);
                return;  // Drop TCP without sending a peer CLOSE frame.
            }

            if (req.path == "/ws/close-silent") {
                // Keep socket open without reading or replying until test server shuts down.
                const auto deadline = Clock::now() + 5s;
                while (Clock::now() < deadline && !stop.load()) {
                    std::this_thread::sleep_for(20ms);
                }
                return;
            }

            if (req.path == "/ws/proto/masked-server") {
                const std::string hi = "bad";
                (void)sendRawWsFrame(fd, 0x81U, true, hi.data(), hi.size());
                waitAndRecordClientClose(fd, buf);
                return;
            }
            if (req.path == "/ws/proto/rsv-nonzero") {
                const std::string hi = "bad";
                (void)sendRawWsFrame(fd, static_cast<std::uint8_t>(0x80U | 0x40U | 0x1U), false, hi.data(), hi.size());
                waitAndRecordClientClose(fd, buf);
                return;
            }
            if (req.path == "/ws/proto/frag-control") {
                const std::string p = "p";
                (void)sendRawWsFrame(fd, 0x09U, false, p.data(), p.size());  // FIN=0 PING
                waitAndRecordClientClose(fd, buf);
                return;
            }
            if (req.path == "/ws/proto/oversized-control") {
                std::vector<std::uint8_t> bigPing(126U, static_cast<std::uint8_t>('p'));
                (void)sendRawWsFrame(fd, 0x89U, false, bigPing.data(), bigPing.size());
                waitAndRecordClientClose(fd, buf);
                return;
            }
            if (req.path == "/ws/proto/interleaved-data") {
                const std::string p1 = "first";
                const std::string p2 = "second";
                (void)sendWsFrame(fd, false, 0x1U, p1.data(), p1.size());  // Start fragmented text
                (void)sendWsFrame(fd, true, 0x1U, p2.data(), p2.size());   // Illegal new text frame before FIN
                waitAndRecordClientClose(fd, buf);
                return;
            }
            if (req.path == "/ws/proto/unexpected-cont") {
                const std::string p = "orphan";
                (void)sendWsFrame(fd, true, 0x0U, p.data(), p.size());  // Continuation without active message
                waitAndRecordClientClose(fd, buf);
                return;
            }
            if (req.path == "/ws/proto/close-1byte") {
                const std::uint8_t oneByte = 0x03U;
                (void)sendWsFrame(fd, true, 0x8U, &oneByte, 1U);
                waitAndRecordClientClose(fd, buf);
                return;
            }
            if (req.path == "/ws/proto/close-bad-code") {
                (void)sendCloseFrame(fd, 1006U, "");
                waitAndRecordClientClose(fd, buf);
                return;
            }
            if (req.path == "/ws/proto/close-bad-utf8") {
                const std::array<std::uint8_t, 5> badClose = {0x03U, 0xE8U, 0xFFU, 0xFEU, 0x80U};  // 1000 + bad UTF-8
                (void)sendWsFrame(fd, true, 0x8U, badClose.data(), badClose.size());
                waitAndRecordClientClose(fd, buf);
                return;
            }
            if (req.path == "/ws/proto/text-bad-utf8") {
                const std::array<std::uint8_t, 5> badText = {'o', 'k', 0xEDU, 0xA0U, 0x80U};  // UTF-16 surrogate
                (void)sendWsFrame(fd, true, 0x1U, badText.data(), badText.size());
                waitAndRecordClientClose(fd, buf);
                return;
            }
            if (req.path == "/ws/many-small-frames") {
                std::vector<std::uint8_t> burst;
                burst.reserve(std::size_t{200} * std::size_t{8});
                for (int i = 0; i < 200; ++i) {
                    const std::string msg = "m" + std::to_string(i);
                    burst.push_back(0x81U);
                    burst.push_back(static_cast<std::uint8_t>(msg.size()));
                    burst.insert(burst.end(), msg.begin(), msg.end());
                }
                (void)sendAll(fd, burst.data(), burst.size());
                while (auto f = readWsFrame(fd, buf)) {
                    if (f->opcode == 0x8U) {
                        recordCloseFromClient(*f);
                        (void)sendWsFrame(fd, true, 0x8U, f->payload.data(), f->payload.size());
                        return;
                    }
                }
                return;
            }

            if (req.path == "/ws/ping-1byte") {
                const std::string payload = "x";
                if (!sendWsFrame(fd, true, 0x9U, payload.data(), payload.size())) return;
                auto pong = readWsFrame(fd, buf);
                if (pong && pong->opcode == 0xAU) {
                    {
                        std::lock_guard lock(mutex);
                        recordedFrames.emplace_back(pong->opcode, pong->payload);
                    }
                    framesCv.notify_all();
                    const std::string ok = "pong-1byte-ok";
                    (void)sendWsFrame(fd, true, 0x1U, ok.data(), ok.size());
                }
                while (auto f = readWsFrame(fd, buf)) {
                    if (f->opcode == 0x8U) {
                        recordCloseFromClient(*f);
                        (void)sendWsFrame(fd, true, 0x8U, f->payload.data(), f->payload.size());
                        return;
                    }
                }
                return;
            }

            if (req.path == "/ws/partial-write-ping" || req.path == "/ws/partial-write-close") {
                // The buffer stays larger than one loopback segment (64 KiB on Linux). A smaller
                // one, set after the handshake, makes Linux drop segments that the client sent
                // into the window it saw before, and the drain then waits on retransmit timers.
                // The cap also stops receive autotuning, so the 8 MiB frame is always in flight
                // when the server replies.
                int rcvBuf = 128 * 1024;
                (void)::setsockopt(fd, SOL_SOCKET, SO_RCVBUF, reinterpret_cast<const char*>(&rcvBuf), sizeof(rcvBuf));
                // Wait for the client's 2-byte "go" trigger frame, then stop reading briefly so
                // the client's large binary frame fills the loopback socket buffers mid-frame.
                auto goFrame = readWsFrame(fd, buf);
                if (!goFrame) {
                    return;
                }
                std::this_thread::sleep_for(100ms);
                if (req.path == "/ws/partial-write-ping") {
                    const std::string pingPayload = "p1";
                    if (!sendWsFrame(fd, true, 0x9U, pingPayload.data(), pingPayload.size())) {
                        return;
                    }
                } else {
                    if (!sendCloseFrame(fd, 1000U, "peer-close")) {
                        return;
                    }
                }
                // Now drain all frames sent by the client and record their exact wire order and payloads.
                while (auto f = readWsFrame(fd, buf)) {
                    const std::uint8_t op = f->opcode;
                    if (op == 0x8U) {
                        recordCloseFromClient(*f);
                    }
                    {
                        std::lock_guard lock(mutex);
                        recordedFrames.emplace_back(op, f->payload);
                    }
                    framesCv.notify_all();
                    if (op == 0x8U) {
                        if (req.path == "/ws/partial-write-ping") {
                            (void)sendWsFrame(fd, true, 0x8U, f->payload.data(), f->payload.size());
                        }
                        return;
                    }
                }
                return;
            }

            if (req.path == "/ws/close-stalled-reply" || req.path == "/ws/bad-frame-stalled-reply") {
                int rcvBuf = 4096;
                (void)::setsockopt(fd, SOL_SOCKET, SO_RCVBUF, reinterpret_cast<const char*>(&rcvBuf), sizeof(rcvBuf));
                auto goFrame = readWsFrame(fd, buf);
                if (!goFrame) {
                    return;
                }
                // Pause briefly so the client's large binary frame fills the loopback send buffer.
                std::this_thread::sleep_for(100ms);
                if (req.path == "/ws/close-stalled-reply") {
                    if (!sendCloseFrame(fd, 1000U, "peer-close")) {
                        return;
                    }
                } else {
                    // Send a masked server frame (RFC 6455 protocol violation -> pending Errc::Corrupt).
                    const std::string bad = "bad";
                    if (!sendRawWsFrame(fd, 0x81U, true, bad.data(), bad.size())) {
                        return;
                    }
                }
                // Stop reading completely so the client's Close reply blocks on POLLOUT.
                const auto deadline = Clock::now() + 5s;
                while (Clock::now() < deadline && !stop.load()) {
                    std::this_thread::sleep_for(20ms);
                }
                return;
            }

            // Default /ws/echo loop.
            std::vector<std::uint8_t> assembled;
            std::uint8_t assembledOpcode = 0;
            bool assembling = false;
            while (auto frame = readWsFrame(fd, buf)) {
                if (frame->opcode == 0x8U) {
                    recordCloseFromClient(*frame);
                    (void)sendWsFrame(fd, true, 0x8U, frame->payload.data(), frame->payload.size());
                    return;
                }
                if (frame->opcode == 0x9U) {
                    if (!sendWsFrame(fd, true, 0xAU, frame->payload.data(), frame->payload.size())) {
                        return;
                    }
                    continue;
                }
                if (frame->opcode == 0xAU) {
                    continue;
                }
                if (frame->opcode == 0x1U || frame->opcode == 0x2U) {
                    assembledOpcode = frame->opcode;
                    assembled = std::move(frame->payload);
                    assembling = !frame->fin;
                    if (frame->fin) {
                        if (!sendWsFrame(fd, true, assembledOpcode, assembled.data(), assembled.size())) {
                            return;
                        }
                        assembled.clear();
                    }
                } else if (frame->opcode == 0x0U && assembling) {
                    assembled.insert(assembled.end(), frame->payload.begin(), frame->payload.end());
                    if (frame->fin) {
                        assembling = false;
                        if (!sendWsFrame(fd, true, assembledOpcode, assembled.data(), assembled.size())) {
                            return;
                        }
                        assembled.clear();
                    }
                }
            }
        }
    };

    // Shared between LoopbackWsServer and its accept/connection worker threads (weak_ptr).
    std::shared_ptr<ServerState> m_state;
    std::uint16_t m_port = 0;
    std::jthread m_accept;
};

// ---------------------------------------------------------------- WebSocket tests

void testWsTextBinaryEcho() {
    // Verify RFC 6455 Sec-WebSocket-Accept vector directly.
    require(computeWsAccept("dGhlIHNhbXBsZSBub25jZQ==") == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
            "RFC 6455 SHA-1/Base64 test vector mismatch");

    LoopbackWsServer server;
    Client client;

    std::mutex mu;
    std::condition_variable cv;
    bool opened = false;
    ResponseHead openHead;
    std::deque<WsMessage> messages;
    std::optional<Error> error;

    WsRequest req;
    req.url = server.wsOrigin() + "/ws/echo";
    req.protocols = {"nodetool.msgpack.v1", "json"};
    req.maxSendQueueBytes = std::size_t{256} * 1024U;

    WsHandlers handlers;
    handlers.onOpen = [&](const ResponseHead& head) {
        {
            std::lock_guard lock(mu);
            opened = true;
            openHead = head;
        }
        cv.notify_all();
    };
    handlers.onMessage = [&](WsMessage msg) {
        {
            std::lock_guard lock(mu);
            messages.push_back(std::move(msg));
        }
        cv.notify_all();
    };
    handlers.onError = [&](Error err) {
        {
            std::lock_guard lock(mu);
            error = std::move(err);
        }
        cv.notify_all();
    };

    auto ws = client.connectWebSocket(std::move(req), std::move(handlers));

    auto waitFor = [&](auto pred) {
        std::unique_lock lock(mu);
        return cv.wait_for(lock, 3s, pred);
    };

    require(waitFor([&] { return opened || error.has_value(); }), "WS never opened");
    require(!error.has_value(), "WS open error: " + (error ? error->message : std::string()));
    require(openHead.status == 101, "expected HTTP 101, got " + std::to_string(openHead.status));
    require(openHead.header("sec-websocket-protocol") == std::optional<std::string_view>("nodetool.msgpack.v1"),
            "subprotocol negotiation mismatch");

    // 1) UTF-8 JSON text echo
    const std::string jsonMsg = R"({"type":"resource.changed","id":"abc123def456"})";
    require(ws.sendText(jsonMsg).has_value(), "sendText failed");
    require(waitFor([&] { return !messages.empty() || error.has_value(); }), "text echo timeout");
    {
        std::lock_guard lock(mu);
        require(!messages.empty(), "missing text echo");
        require(messages.front().kind == WsFrameKind::Text, "expected WsFrameKind::Text");
        require(stringOf(messages.front().payload) == jsonMsg, "text echo payload mismatch");
        messages.pop_front();
    }

    // 2) Binary MsgPack-like echo (with embedded nulls and high bytes)
    const std::vector<std::byte> msgpack = {
        std::byte{0x82}, std::byte{0xA4}, std::byte{0x74}, std::byte{0x79}, std::byte{0x70}, std::byte{0x65},
        std::byte{0x00}, std::byte{0xFF}, std::byte{0xDE}, std::byte{0xAD}, std::byte{0xBE}, std::byte{0xEF},
    };
    require(ws.sendBinary(msgpack).has_value(), "sendBinary failed");
    require(waitFor([&] { return !messages.empty() || error.has_value(); }), "binary echo timeout");
    {
        std::lock_guard lock(mu);
        require(!messages.empty(), "missing binary echo");
        require(messages.front().kind == WsFrameKind::Binary, "expected WsFrameKind::Binary");
        const auto view = messages.front().payload.view();
        require(view.size() == msgpack.size() && std::memcmp(view.data(), msgpack.data(), msgpack.size()) == 0,
                "binary echo payload mismatch");
        messages.pop_front();
    }

    // 3) Large 128 KiB binary frame echo (exercises multi-chunk recv & CURLWS_OFFSET send)
    std::vector<std::byte> largeBin(std::size_t{128} * 1024U);
    for (std::size_t i = 0; i < largeBin.size(); ++i) {
        largeBin[i] = static_cast<std::byte>((i * 31U + 7U) & 0xFFU);
    }
    require(ws.sendBinary(Bytes(largeBin)).has_value(), "large sendBinary failed");
    require(waitFor([&] { return !messages.empty() || error.has_value(); }), "large binary echo timeout");
    {
        std::lock_guard lock(mu);
        require(!messages.empty() && messages.front().kind == WsFrameKind::Binary, "missing large binary echo");
        const auto view = messages.front().payload.view();
        require(view.size() == largeBin.size() && std::memcmp(view.data(), largeBin.data(), largeBin.size()) == 0,
                "large binary echo corrupted");
        messages.pop_front();
    }

    // 4) Outbound send queue back-pressure (exceeds maxSendQueueBytes -> Errc::Busy)
    std::vector<std::byte> tooBig(std::size_t{300} * 1024U, std::byte{0x42});
    auto busyRes = ws.sendBinary(tooBig);
    require(!busyRes.has_value() && busyRes.error().code == Errc::Busy,
            "expected Errc::Busy when exceeding maxSendQueueBytes");

    require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "WS shutdown failed");
    std::cout << "ws_text_binary_echo ok\n";
}

void testWsFragmentedAndLimit() {
    LoopbackWsServer server;
    Client client;

    // 1) Multi-frame fragmented text + interleaved PING/PONG + multi-frame fragmented binary
    {
        std::mutex mu;
        std::condition_variable cv;
        std::vector<WsMessage> received;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/fragmented";

        WsHandlers handlers;
        handlers.onMessage = [&](WsMessage msg) {
            {
                std::lock_guard lock(mu);
                received.push_back(std::move(msg));
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return received.size() >= 2 || error.has_value(); }),
                    "fragmented messages never arrived");
        }
        require(!error.has_value(), "fragmented WS error: " + (error ? error->message : std::string()));
        require(received.size() == 2, "expected 2 reassembled messages");
        require(received[0].kind == WsFrameKind::Text && stringOf(received[0].payload) == "part1-part2-part3",
                "fragmented text reassembly mismatch: " + stringOf(received[0].payload));
        require(received[1].kind == WsFrameKind::Binary, "expected fragmented binary message");
        const std::array<std::byte, 8> expectedBin = {
            std::byte{0x82}, std::byte{0x00}, std::byte{0xA3}, std::byte{0xFF},
            std::byte{0x10}, std::byte{0x20}, std::byte{0x30}, std::byte{0x40},
        };
        const auto view = received[1].payload.view();
        require(view.size() == expectedBin.size() &&
                    std::memcmp(view.data(), expectedBin.data(), expectedBin.size()) == 0,
                "fragmented binary reassembly mismatch");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "fragmented WS shutdown failed");
    }

    // 2) Dedicated server PING -> automatic client PONG echo verification
    {
        std::mutex mu;
        std::condition_variable cv;
        std::string reply;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/ping-test";
        WsHandlers handlers;
        handlers.onMessage = [&](WsMessage msg) {
            {
                std::lock_guard lock(mu);
                reply = stringOf(msg.payload);
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return !reply.empty() || error.has_value(); }),
                    "ping-test never received pong confirmation");
        }
        require(!error.has_value() && reply == "pong-ok", "ping/pong roundtrip failed");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "ping-test shutdown failed");
    }

    // 3) maxMessageBytes limit rejection
    {
        std::mutex mu;
        std::condition_variable cv;
        bool gotMessage = false;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/oversized";
        req.maxMessageBytes = 512U;

        WsHandlers handlers;
        handlers.onMessage = [&](WsMessage) {
            {
                std::lock_guard lock(mu);
                gotMessage = true;
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return error.has_value() || gotMessage; }),
                    "oversized WS did not fail");
        }
        require(!gotMessage, "oversized WS message must not be delivered to onMessage");
        require(error.has_value() && error->code == Errc::Corrupt,
                "expected Errc::Corrupt for oversized WS message");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "oversized WS shutdown failed");
    }

    std::cout << "ws_fragmented_and_limit ok\n";
}

void testWsEgressAndAuth() {
    LoopbackWsServer allowedServer;
    LoopbackWsServer blockedServer;

    // 1) Allowlist rule with per-origin auth header injection
    {
        OriginRule rule;
        rule.id = "ws-backend";
        rule.origins = {allowedServer.wsOrigin()};
        rule.pathPrefixes = {"/ws/"};
        rule.injectedHeaders = {
            {.name = "Authorization", .secretName = "WS_TOKEN", .valuePrefix = "Bearer "},
            {.name = "X-Api-Key", .value = "ws-static-key"},
        };

        auto policy = EgressPolicy::allowlist({rule});
        policy->setSecret("WS_TOKEN", "ws-secret-999");
        Client client(ClientOptions{.egress = policy});

        // Allowed origin connects and receives injected auth headers
        {
            std::mutex mu;
            std::condition_variable cv;
            bool opened = false;
            std::optional<Error> error;

            WsRequest req;
            req.url = allowedServer.wsOrigin() + "/ws/echo";
            WsHandlers handlers;
            handlers.onOpen = [&](const ResponseHead&) {
                {
                    std::lock_guard lock(mu);
                    opened = true;
                }
                cv.notify_all();
            };
            handlers.onError = [&](Error err) {
                {
                    std::lock_guard lock(mu);
                    error = std::move(err);
                }
                cv.notify_all();
            };

            auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
            {
                std::unique_lock lock(mu);
                require(cv.wait_for(lock, 3s, [&] { return opened || error.has_value(); }),
                        "allowed WS never opened");
            }
            require(opened && !error.has_value(), "allowed WS failed: " + (error ? error->message : ""));
            const auto ups = allowedServer.upgrades();
            require(!ups.empty(), "allowedServer recorded no upgrade");
            require(ups.back().header("authorization") == std::optional<std::string>("Bearer ws-secret-999"),
                    "WS upgrade missing injected Authorization");
            require(ups.back().header("x-api-key") == std::optional<std::string>("ws-static-key"),
                    "WS upgrade missing injected X-Api-Key");
            (void)ws.shutdown(Clock::now() + 2s);
        }

        // Disallowed origin refused before connecting
        {
            std::mutex mu;
            std::condition_variable cv;
            std::optional<Error> error;

            WsRequest req;
            req.url = blockedServer.wsOrigin() + "/ws/echo";
            WsHandlers handlers;
            handlers.onError = [&](Error err) {
                {
                    std::lock_guard lock(mu);
                    error = std::move(err);
                }
                cv.notify_all();
            };
            auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
            {
                std::unique_lock lock(mu);
                require(cv.wait_for(lock, 3s, [&] { return error.has_value(); }),
                        "disallowed WS origin did not fail");
            }
            require(error.has_value() && error->code == Errc::NotGranted,
                    "expected NotGranted for disallowed ws:// origin");
            require(blockedServer.acceptCount() == 0, "disallowed WS origin received a TCP connection");
            (void)ws.shutdown(Clock::now() + 2s);
        }
    }

    // 2) PublicHttpsOnly permits public wss:// and refuses cleartext ws:// and loopback wss://
    {
        auto policy = EgressPolicy::publicHttps();
        const EgressRoute pubWss = policy->classify("wss://api.example.com/ws");
        require(pubWss.kind == EgressRoute::Kind::Public && !pubWss.allowHttp,
                "PublicHttpsOnly must permit public wss://");
        require(policy->classify("ws://api.example.com/ws").kind == EgressRoute::Kind::Refused,
                "PublicHttpsOnly must refuse cleartext ws://");
        require(policy->classify("wss://127.0.0.1/ws").kind == EgressRoute::Kind::Refused,
                "PublicHttpsOnly must refuse loopback wss://");

        // Verify Client::send refuses wss:// even though EgressPolicy allows wss://
        Client client(ClientOptions{.egress = policy});
        Request httpReq;
        httpReq.url = "wss://api.example.com/ws";
        auto httpRes = client.send(std::move(httpReq)).wait();
        require(!httpRes.has_value() && httpRes.error().code == Errc::NotGranted,
                "Client::send must refuse wss:// URL");
    }

    // 3) loopbackOnly permits loopback ws:// matching path prefix, and socket-level addressAllowed blocks IP
    {
        auto loPolicy = EgressPolicy::loopbackOnly({"/ws/"});
        require(loPolicy->classify(allowedServer.wsOrigin() + "/ws/echo").kind == EgressRoute::Kind::Public,
                "loopbackOnly must permit loopback ws:// under allowed prefix");
        require(loPolicy->classify(allowedServer.wsOrigin() + "/other").kind == EgressRoute::Kind::Refused,
                "loopbackOnly must refuse loopback ws:// outside path prefix");

        EgressConfig strictAddrCfg;
        strictAddrCfg.publicMode = PublicEgressMode::AllowAll;
        strictAddrCfg.allowedSchemes = {"ws"};
        strictAddrCfg.allowLoopback = true;
        strictAddrCfg.urlAllowed = [](std::string_view) { return true; };
        strictAddrCfg.addressAllowed = [](const sockaddr*) { return false; };
        auto strictAddr = std::make_shared<EgressPolicy>(std::move(strictAddrCfg));

        std::mutex mu;
        std::condition_variable cv;
        std::optional<Error> error;
        WsRequest req;
        req.url = blockedServer.wsOrigin() + "/ws/echo";
        req.egress = strictAddr;
        WsHandlers handlers;
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };
        auto ws = WebSocket::connect(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return error.has_value(); }),
                    "addressAllowed=false did not fail");
        }
        require(error.has_value() && error->code == Errc::NotGranted,
                "expected NotGranted when addressAllowed rejects WS socket");
        require(blockedServer.acceptCount() == 0, "blocked WS IP still connected");
        (void)ws.shutdown(Clock::now() + 2s);
    }

    std::cout << "ws_egress_and_auth ok\n";
}

void testWsCloseAndDisconnect() {
    LoopbackWsServer server;
    Client client;

    // 1) Client-initiated clean close handshake
    {
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        bool closed = false;
        std::uint16_t closedCode = 0;
        std::string closedReason;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/echo";
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        handlers.onClose = [&](std::uint16_t code, std::string reason) {
            {
                std::lock_guard lock(mu);
                closed = true;
                closedCode = code;
                closedReason = std::move(reason);
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened || error.has_value(); }), "close test open failed");
        }
        ws.close(1000U, "bye");
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return closed || error.has_value(); }), "clean close timeout");
        }
        require(closed && !error.has_value(), "clean close failed");
        require(closedCode == 1000U && closedReason == "bye",
                "close code/reason mismatch: " + std::to_string(closedCode) + " " + closedReason);
        const auto closes = server.receivedCloses();
        require(!closes.empty() && closes.back().first == 1000U && closes.back().second == "bye",
                "server did not receive client CLOSE frame");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "shutdown after close failed");
    }

    // 2) Server-initiated clean close handshake
    {
        std::mutex mu;
        std::condition_variable cv;
        bool closed = false;
        std::uint16_t closedCode = 0;
        std::string closedReason;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/server-close";
        WsHandlers handlers;
        handlers.onClose = [&](std::uint16_t code, std::string reason) {
            {
                std::lock_guard lock(mu);
                closed = true;
                closedCode = code;
                closedReason = std::move(reason);
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return closed || error.has_value(); }), "server close timeout");
        }
        require(closed && !error.has_value(), "server-initiated close failed");
        require(closedCode == 1001U && closedReason == "going away", "server close code/reason mismatch");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "shutdown after server close failed");
    }

    // 3) Abrupt server TCP disconnect delivers greeting then onError(Offline)
    {
        std::mutex mu;
        std::condition_variable cv;
        std::string greeting;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/abrupt";
        WsHandlers handlers;
        handlers.onMessage = [&](WsMessage msg) {
            {
                std::lock_guard lock(mu);
                greeting = stringOf(msg.payload);
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return error.has_value(); }),
                    "abrupt disconnect never reported onError");
        }
        require(greeting == "hello", "missing greeting before abrupt disconnect");
        require(error.has_value() && error->code == Errc::Offline, "expected Errc::Offline on abrupt WS disconnect");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "shutdown after abrupt disconnect failed");
    }

    std::cout << "ws_close_and_disconnect ok\n";
}

void testWsCancelStopToken() {
    LoopbackWsServer server;
    Client client;

    // 1) Cancel connected idle WebSocket via stop_token within 20 ms
    {
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        std::optional<Error> error;
        std::stop_source stopSource;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/echo";
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers), stopSource.get_token());
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened || error.has_value(); }), "cancel test open failed");
        }
        require(opened && !error.has_value(), "cancel test failed to open");

        const auto cancelAt = Clock::now();
        stopSource.request_stop();
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 500ms, [&] { return error.has_value(); }), "WS cancel never delivered");
        }
        const double cancelMs = elapsedMs(Clock::now() - cancelAt);
        require(error.has_value() && error->code == Errc::Cancelled, "expected Errc::Cancelled");
        require(cancelMs <= 20.0, "WS active cancel took " + std::to_string(cancelMs) + " ms (> 20 ms)");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "WS shutdown after cancel failed");
    }

    // 2) Cancel stalled handshake via stop_token within 20 ms
    {
        std::mutex mu;
        std::condition_variable cv;
        std::optional<Error> error;
        std::stop_source stopSource;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/stall-handshake";
        WsHandlers handlers;
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers), stopSource.get_token());
        std::this_thread::sleep_for(30ms);

        const auto cancelAt = Clock::now();
        stopSource.request_stop();
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 500ms, [&] { return error.has_value(); }), "WS handshake cancel never delivered");
        }
        const double cancelMs = elapsedMs(Clock::now() - cancelAt);
        require(error.has_value() && error->code == Errc::Cancelled, "expected Errc::Cancelled on handshake cancel");
        require(cancelMs <= 20.0, "WS handshake cancel took " + std::to_string(cancelMs) + " ms (> 20 ms)");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "WS handshake cancel shutdown failed");
    }

    std::cout << "ws_cancel_stop_token ok\n";
}

// Self-drop and close/shutdown-from-callback on the WS worker thread must never self-join
// deadlock or race (verified under TSAN_OPTIONS=ignore_noninstrumented_modules=0).
void testWsSelfDropAndCallbackClose() {
    LoopbackWsServer server;

    struct WsSlot {
        std::mutex mu;
        std::condition_variable cv;
        std::shared_ptr<WebSocket> ws;
        bool published = false;
    };

    // 1) Dropping the last shared_ptr<WebSocket> inside onMessage
    {
        std::promise<void> donePromise;
        auto doneFuture = donePromise.get_future();

        std::jthread runner([&](std::stop_token) {
            auto slot = std::make_shared<WsSlot>();
            auto triggered = std::make_shared<std::promise<void>>();
            auto triggeredFuture = triggered->get_future();

            WsRequest req;
            req.url = server.wsOrigin() + "/ws/echo";
            WsHandlers handlers;
            handlers.onMessage = [slot, triggered](WsMessage) {
                std::shared_ptr<WebSocket> owned;
                {
                    std::unique_lock lock(slot->mu);
                    slot->cv.wait(lock, [&] { return slot->published; });
                    owned = std::move(slot->ws);
                }
                owned.reset();  // Drops the last shared_ptr<WebSocket> on the WS worker thread!
                triggered->set_value();
            };

            auto ws = std::make_shared<WebSocket>(WebSocket::connect(std::move(req), std::move(handlers)));
            require(ws->sendText("trigger-self-drop").has_value(), "self-drop sendText failed");
            {
                std::lock_guard lock(slot->mu);
                slot->ws = std::move(ws);  // Only `slot->ws` owns WebSocket now.
                slot->published = true;
            }
            slot->cv.notify_all();

            require(triggeredFuture.wait_for(3s) == std::future_status::ready, "self-drop onMessage never fired");
            donePromise.set_value();
        });

        if (doneFuture.wait_for(3s) != std::future_status::ready) {
            std::cerr << "FAIL: WS self-drop deadlock when dropping last shared_ptr<WebSocket> in onMessage\n";
            std::_Exit(1);
        }
        runner.join();
        std::this_thread::sleep_for(30ms);
    }

    // 2) Calling close() and shutdown() from inside onMessage
    {
        std::promise<void> donePromise;
        auto doneFuture = donePromise.get_future();

        std::jthread runner([&](std::stop_token) {
            auto slot = std::make_shared<WsSlot>();
            auto triggered = std::make_shared<std::promise<void>>();
            auto triggeredFuture = triggered->get_future();

            WsRequest req;
            req.url = server.wsOrigin() + "/ws/echo";
            WsHandlers handlers;
            handlers.onMessage = [slot, triggered](WsMessage) {
                std::shared_ptr<WebSocket> wsRef;
                {
                    std::unique_lock lock(slot->mu);
                    slot->cv.wait(lock, [&] { return slot->published; });
                    wsRef = slot->ws;
                }
                if (wsRef) {
                    wsRef->close(1000U, "from-callback");
                    const auto st = wsRef->shutdown(Clock::now() + 1s);
                    require(st == ShutdownStatus::Complete, "shutdown-from-callback did not return Complete");
                }
                triggered->set_value();
            };

            auto ws = std::make_shared<WebSocket>(WebSocket::connect(std::move(req), std::move(handlers)));
            require(ws->sendText("trigger-callback-shutdown").has_value(), "callback-shutdown sendText failed");
            {
                std::lock_guard lock(slot->mu);
                slot->ws = ws;
                slot->published = true;
            }
            slot->cv.notify_all();

            require(triggeredFuture.wait_for(3s) == std::future_status::ready,
                    "callback-shutdown onMessage never fired");
            {
                std::lock_guard lock(slot->mu);
                slot->ws.reset();
            }
            ws.reset();
            donePromise.set_value();
        });

        if (doneFuture.wait_for(3s) != std::future_status::ready) {
            std::cerr << "FAIL: WS deadlock calling close/shutdown from inside onMessage\n";
            std::_Exit(1);
        }
        runner.join();
        std::this_thread::sleep_for(30ms);
    }

    // 3) Dropping last shared_ptr<WebSocket> inside onOpen
    {
        std::promise<void> donePromise;
        auto doneFuture = donePromise.get_future();

        std::jthread runner([&](std::stop_token) {
            auto slot = std::make_shared<WsSlot>();
            auto triggered = std::make_shared<std::promise<void>>();
            auto triggeredFuture = triggered->get_future();

            WsRequest req;
            req.url = server.wsOrigin() + "/ws/echo";
            WsHandlers handlers;
            handlers.onOpen = [slot, triggered](const ResponseHead&) {
                std::shared_ptr<WebSocket> owned;
                {
                    std::unique_lock lock(slot->mu);
                    slot->cv.wait(lock, [&] { return slot->published; });
                    owned = std::move(slot->ws);
                }
                owned.reset();  // Drops last shared_ptr<WebSocket> inside onOpen!
                triggered->set_value();
            };

            auto ws = std::make_shared<WebSocket>(WebSocket::connect(std::move(req), std::move(handlers)));
            {
                std::lock_guard lock(slot->mu);
                slot->ws = std::move(ws);
                slot->published = true;
            }
            slot->cv.notify_all();

            require(triggeredFuture.wait_for(3s) == std::future_status::ready, "self-drop onOpen never fired");
            donePromise.set_value();
        });

        if (doneFuture.wait_for(3s) != std::future_status::ready) {
            std::cerr << "FAIL: WS self-drop deadlock inside onOpen\n";
            std::_Exit(1);
        }
        runner.join();
        std::this_thread::sleep_for(30ms);
    }

    std::cout << "ws_self_drop_and_callback_close ok\n";
}

// A1-1: Permissive Step 1 probe followed by stricter Step 2 EgressPolicy must validate
// the recorded connected peer address BEFORE sending Step 2 bytes or credentials.
void testPinnedExchangeEgressStep2() {
    LoopbackServer server;
    Client client;

    // 1) Step 2 has custom addressAllowed returning false
    {
        EgressConfig strictCfg;
        strictCfg.publicMode = PublicEgressMode::AllowAll;
        strictCfg.allowedSchemes = {"http"};
        strictCfg.allowLoopback = true;
        strictCfg.urlAllowed = [](std::string_view) { return true; };
        strictCfg.addressAllowed = [](const sockaddr*) { return false; };
        auto strictPolicy = std::make_shared<EgressPolicy>(std::move(strictCfg));

        Request probe;
        probe.url = server.origin() + "/ready";
        auto res = client
                       .pinnedExchange(std::move(probe),
                                       [&](const Response& ready) -> Result<Request> {
                                           require(ready.head.status == 200, "A1-1: probe failed");
                                           Request step2;
                                           step2.method = "POST";
                                           step2.url = server.origin() + "/mutate";
                                           step2.headers = {{"Authorization", "Bearer must-not-send"}};
                                           step2.body = bytesOf(R"({"secret":"leak"})");
                                           step2.egress = strictPolicy;
                                           return step2;
                                       })
                       .wait();
        require(!res.has_value() && res.error().code == Errc::NotGranted,
                "A1-1: expected NotGranted when Step 2 addressAllowed rejects connected peer, got: " +
                    (res ? std::string("OK") : res.error().message));
        const auto reqs = server.requests();
        require(reqs.size() == 1 && reqs[0].path == "/ready",
                "A1-1: Step 2 bytes reached server despite disallowed peer IP");
        require(client.stats().refused >= 1, "A1-1: refused counter was not incremented");
    }

    // 2) Step 2 has allowLoopback = false with urlAllowed = true (URL passes classify, peer IP fails isAddressAllowed)
    {
        LoopbackServer server2;
        EgressConfig noLoopbackCfg;
        noLoopbackCfg.publicMode = PublicEgressMode::AllowAll;
        noLoopbackCfg.allowedSchemes = {"http"};
        noLoopbackCfg.allowLoopback = false;
        noLoopbackCfg.allowPrivateIp = false;
        noLoopbackCfg.urlAllowed = [](std::string_view) { return true; };
        auto noLoopbackPolicy = std::make_shared<EgressPolicy>(std::move(noLoopbackCfg));

        Request probe;
        probe.url = server2.origin() + "/ready";
        auto res = client
                       .pinnedExchange(std::move(probe),
                                       [&](const Response&) -> Result<Request> {
                                           Request step2;
                                           step2.method = "POST";
                                           step2.url = server2.origin() + "/mutate";
                                           step2.headers = {{"Authorization", "Bearer must-not-send-2"}};
                                           step2.body = bytesOf(R"({"secret":2})");
                                           step2.egress = noLoopbackPolicy;
                                           return step2;
                                       })
                       .wait();
        require(!res.has_value() && res.error().code == Errc::NotGranted,
                "A1-1: expected NotGranted when Step 2 allowLoopback=false rejects 127.0.0.1 peer");
        require(server2.requests().size() == 1, "A1-1: Step 2 leaked to loopback peer");
    }

    // 3) A1R-10: Throwing addressAllowed predicate on Step 2 fails cleanly without sending
    //    follow-up bytes or terminating the worker thread, and subsequent transfers still work.
    {
        LoopbackServer server3;
        EgressConfig throwCfg;
        throwCfg.publicMode = PublicEgressMode::AllowAll;
        throwCfg.allowedSchemes = {"http"};
        throwCfg.allowLoopback = true;
        throwCfg.allowPrivateIp = true;
        throwCfg.urlAllowed = [](std::string_view) { return true; };
        throwCfg.addressAllowed = [](const sockaddr*) -> bool {
            throw std::runtime_error("address policy boom");
        };
        auto throwPolicy = std::make_shared<EgressPolicy>(std::move(throwCfg));

        Request probe;
        probe.url = server3.origin() + "/ready";
        auto res = client
                       .pinnedExchange(std::move(probe),
                                       [&](const Response&) -> Result<Request> {
                                           Request step2;
                                           step2.method = "POST";
                                           step2.url = server3.origin() + "/mutate";
                                           step2.headers = {{"Authorization", "Bearer must-not-send-throw"}};
                                           step2.body = bytesOf(R"({"secret":"throw"})");
                                           step2.egress = throwPolicy;
                                           return step2;
                                       })
                       .wait();
        require(!res.has_value() && res.error().code == Errc::NotGranted,
                "A1R-10: expected NotGranted when Step 2 addressAllowed throws, got: " +
                    (res ? std::string("OK") : res.error().message));
        require(server3.requests().size() == 1 && server3.requests()[0].path == "/ready",
                "A1R-10: Step 2 bytes reached server despite throwing addressAllowed");

        // Also verify throwing addressAllowed in ordinary Client::send (onOpenSocket) fails cleanly.
        Request normalThrow;
        normalThrow.url = server3.origin() + "/echo";
        normalThrow.egress = throwPolicy;
        auto normalThrowRes = client.send(std::move(normalThrow)).wait();
        require(!normalThrowRes.has_value() && normalThrowRes.error().code == Errc::NotGranted,
                "A1R-10: expected NotGranted when ordinary onOpenSocket addressAllowed throws");

        // Worker thread is still healthy and processes a subsequent request cleanly.
        Request healthy;
        healthy.url = server3.origin() + "/ready";
        auto healthyRes = client.send(std::move(healthy)).wait();
        require(healthyRes.has_value() && healthyRes.value().head.status == 200,
                "A1R-10: worker thread unusable after throwing addressAllowed");
    }

    std::cout << "pinned_exchange_egress_step2 ok\n";
}

// A1-13, A1R-19 & A5R2-8: Closing a failed candidate socket must NOT mark the
// surviving pinned socket lost. Uses two controlled IPv4 loopback candidates via
// CURLOPT_RESOLVE where candidate #1 reliably fails connect before candidate #2
// connects to 127.0.0.1, working identically on IPv4-only and dual-stack hosts.
void testPinnedExchangeCandidateSocketClose() {
    LoopbackServer server;
    nodetool::net::detail::ClientTestHooks hooks;
    hooks.resolveEntries = {
        "pinned-cand.test:" + std::to_string(server.port()) + ":127.0.0.2,127.0.0.1",
    };
    hooks.failFirstPinnedCandidateConnect = true;
    Client client = nodetool::net::detail::makeClientWithTestHooksForTest(ClientOptions{}, std::move(hooks));

    const std::string pinnedOrigin = "http://pinned-cand.test:" + std::to_string(server.port());
    Request probe;
    probe.url = pinnedOrigin + "/ready";
    probe.headers = {{"x-nodetool-instance-nonce", "cand-v4"}};

    std::uint64_t closedBeforeStep2 = 0;
    auto res = client
                   .pinnedExchange(std::move(probe),
                                   [&](const Response& ready) -> Result<Request> {
                                       require(ready.head.status == 200, "A5R2-8: probe failed");
                                       closedBeforeStep2 = client.stats().socketsClosed;
                                       Request step2;
                                       step2.method = "POST";
                                       step2.url = pinnedOrigin + "/mutate";
                                       step2.headers = {{"Authorization", "Bearer candidate-ok"}};
                                       step2.body = bytesOf(R"({"ipv4":true})");
                                       return step2;
                                   })
                   .wait();

    require(res.has_value() && res.value().head.status == 200,
            "A5R2-8: pinnedExchange failed after candidate socket close: " + (res ? "" : res.error().message));
    require(server.acceptCount() == 1,
            "A5R2-8: expected exactly 1 accepted TCP socket, got " + std::to_string(server.acceptCount()));
    require(server.requests().size() == 2, "A5R2-8: expected both Step 1 and Step 2 on surviving socket");
    require(closedBeforeStep2 >= 1,
            "A5R2-8: expected losing candidate #1 socket to close before Step 2 (got " +
                std::to_string(closedBeforeStep2) + ")");
    require(client.stats().socketsClosed >= closedBeforeStep2 + 1,
            "A5R2-8: expected surviving pinned socket to close after Step 2");
    std::cout << "pinned_exchange_candidate_socket_close ok\n";
}

// A1-26: BodyReader abort in either Step 1 or Step 2 of pinnedExchange maps to Errc::Cancelled.
void testPinnedExchangeBodyReaderAbort() {
    LoopbackServer server;
    Client client;

    // 1) Step 1 bodyReader aborts
    {
        Request probe;
        probe.method = "POST";
        probe.url = server.origin() + "/echo";
        probe.bodyReader = [](std::span<std::byte>, StreamControl) -> BodyReadResult {
            return {.abort = true};
        };
        auto res = client
                       .pinnedExchange(std::move(probe),
                                       [&](const Response&) -> Result<Request> {
                                           return Request{.url = server.origin() + "/mutate"};
                                       })
                       .wait();
        require(!res.has_value() && res.error().code == Errc::Cancelled,
                "A1-26: expected Errc::Cancelled when Step 1 bodyReader aborts, got: " +
                    (res ? std::string("OK") : res.error().message));
    }

    // 2) Step 2 bodyReader aborts
    {
        Request probe;
        probe.url = server.origin() + "/ready";
        auto res = client
                       .pinnedExchange(std::move(probe),
                                       [&](const Response&) -> Result<Request> {
                                           Request step2;
                                           step2.method = "POST";
                                           step2.url = server.origin() + "/mutate";
                                           step2.bodyReader = [](std::span<std::byte>, StreamControl) -> BodyReadResult {
                                               return {.abort = true};
                                           };
                                           return step2;
                                       })
                       .wait();
        require(!res.has_value() && res.error().code == Errc::Cancelled,
                "A1-26: expected Errc::Cancelled when Step 2 bodyReader aborts, got: " +
                    (res ? std::string("OK") : res.error().message));
    }

    std::cout << "pinned_exchange_body_reader_abort ok\n";
}

// A1-2, A1-3, A1-19, A1-20: Host & forbidden upgrade header stripping, proxy + EgressPolicy
// SSRF boundary consistency, HTTP CONNECT tunnel for ws://, and optional useSystemProxy override.
void testWsHostAndProxyPolicy() {
    // 1) A1-2: Caller-supplied Host and forbidden upgrade/hop-by-hop headers are stripped;
    //    Host is derived strictly from the classified URL so injected credentials stay bound to it.
    {
        LoopbackWsServer wsServer;
        OriginRule rule;
        rule.id = "ws-host-guard";
        rule.origins = {wsServer.wsOrigin()};
        rule.pathPrefixes = {"/ws/"};
        rule.injectedHeaders = {
            {.name = "Authorization", .secretName = "HOST_TOKEN", .valuePrefix = "Bearer "},
        };
        auto policy = EgressPolicy::allowlist({rule});
        policy->setSecret("HOST_TOKEN", "bound-secret");
        Client client(ClientOptions{.egress = policy});

        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        std::optional<Error> error;

        WsRequest req;
        req.url = wsServer.wsOrigin() + "/ws/echo";
        req.headers = {
            {"Host", "evil.virtualhost.invalid"},
            {"Sec-WebSocket-Extensions", "permessage-deflate"},
            {"Upgrade", "h2c"},
            {"Connection", "keep-alive"},
            {"Transfer-Encoding", "chunked"},
            {"X-Safe-Header", "keep-me"},
        };
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened || error.has_value(); }), "A1-2: WS did not open");
        }
        require(opened && !error.has_value(), "A1-2: WS failed: " + (error ? error->message : ""));
        const auto ups = wsServer.upgrades();
        require(!ups.empty(), "A1-2: no upgrade recorded");
        const std::string expectedHost = "127.0.0.1:" + std::to_string(wsServer.port());
        require(ups.back().header("host") == std::optional<std::string>(expectedHost),
                "A1-2: Host header was spoofed: " + ups.back().header("host").value_or("<missing>"));
        require(!ups.back().header("sec-websocket-extensions").has_value(),
                "A1-2: caller Sec-WebSocket-Extensions was not stripped");
        require(!ups.back().header("transfer-encoding").has_value(),
                "A1-2: caller Transfer-Encoding was not stripped");
        require(ups.back().header("authorization") == std::optional<std::string>("Bearer bound-secret"),
                "A1-2: missing injected Authorization");
        require(ups.back().header("x-safe-header") == std::optional<std::string>("keep-me"),
                "A1-2: safe header was dropped");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-2: shutdown failed");
    }

    // 2) A1-3 & A1R-18: When EgressPolicy restricts destination IPs, proxy is disabled for both
    //    HTTP and WS via CURLOPT_PROXY="". Use a policy that EXPLICITLY permits the test proxy's
    //    127.0.0.1 loopback address while restricting non-loopback destination IPs, proving that
    //    CURLOPT_PROXY="" genuinely bypasses the proxy rather than relying on onOpenSocket rejecting
    //    the proxy IP.
    {
        LoopbackServer proxy;
        ScopedEnvVar envHttp("http_proxy", proxy.origin());
        ScopedEnvVar envHttps("https_proxy", proxy.origin());
        ScopedEnvVar envAll("ALL_PROXY", proxy.origin());

        EgressConfig proxyPermittingCfg;
        proxyPermittingCfg.publicMode = PublicEgressMode::AllowAll;
        proxyPermittingCfg.allowedSchemes = {"http", "https", "ws", "wss"};
        proxyPermittingCfg.allowLoopback = true;
        proxyPermittingCfg.allowPrivateIp = false;
        proxyPermittingCfg.addressAllowed = [](const sockaddr* addr) {
            return isLoopbackSocketAddress(addr);
        };
        auto policy = std::make_shared<EgressPolicy>(std::move(proxyPermittingCfg));

        // Sanity check: the socket callback WOULD allow connecting to the loopback proxy.
        sockaddr_in proxyAddr{};
        proxyAddr.sin_family = AF_INET;
        proxyAddr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        proxyAddr.sin_port = htons(proxy.port());
        const auto checkRoute = policy->classify("https://ssrf-proxy-bypass.invalid/test");
        require(checkRoute.kind == EgressRoute::Kind::Public, "A1R-18: expected public route");
        require(policy->isAddressAllowed(checkRoute, reinterpret_cast<const sockaddr*>(&proxyAddr)),
                "A1R-18: policy must permit test proxy loopback IP to prove CURLOPT_PROXY=\"\" bypass");

        Client client(ClientOptions{.useSystemProxy = true, .egress = policy});

        // HTTP with destination-IP restriction + useSystemProxy=true must NOT contact proxy
        Request httpReq;
        httpReq.url = "https://ssrf-proxy-bypass.invalid/test";
        httpReq.connectTimeout = 1000ms;
        httpReq.timeout = 1000ms;
        auto httpRes = client.send(std::move(httpReq)).wait();
        require(!httpRes.has_value(), "A1-3: expected direct DNS failure for .invalid");
        require(proxy.acceptCount() == 0,
                "A1-3: HTTP bypassed EgressPolicy destination-IP restriction via system proxy");

        // WS with destination-IP restriction + useSystemProxy=true must NOT contact proxy
        std::mutex mu;
        std::condition_variable cv;
        std::optional<Error> error;
        WsRequest wsReq;
        wsReq.url = "wss://ssrf-proxy-bypass.invalid/ws";
        wsReq.connectTimeout = 1000ms;
        WsHandlers handlers;
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };
        auto ws = client.connectWebSocket(std::move(wsReq), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return error.has_value(); }), "A1-3: WS did not fail");
        }
        require(proxy.acceptCount() == 0,
                "A1-3: WebSocket bypassed EgressPolicy destination-IP restriction via system proxy");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-3: WS shutdown failed");
    }

    // 3) A1-19 & A1-20: With egress==nullptr and ClientOptions::useSystemProxy=true:
    //    - nullopt inherits true and sends HTTP CONNECT tunnel for cleartext ws://
    //    - explicit false overrides ClientOptions::useSystemProxy=true and does NOT contact proxy
    {
        LoopbackServer proxy;
        ScopedEnvVar clearNoProxy("no_proxy", std::nullopt);
        ScopedEnvVar clearNoProxyUpper("NO_PROXY", std::nullopt);
        ScopedEnvVar envHttp("http_proxy", proxy.origin());
        ScopedEnvVar envHttpUpper("HTTP_PROXY", proxy.origin());
        ScopedEnvVar envHttps("https_proxy", proxy.origin());
        ScopedEnvVar envHttpsUpper("HTTPS_PROXY", proxy.origin());
        ScopedEnvVar envAll("ALL_PROXY", proxy.origin());
        ScopedEnvVar envAllLower("all_proxy", proxy.origin());

        Client client(ClientOptions{.useSystemProxy = true});

        // Inherit true (std::nullopt) -> sends CONNECT tunnel for ws://
        {
            std::mutex mu;
            std::condition_variable cv;
            std::optional<Error> error;
            WsRequest req;
            req.url = "ws://ws-tunnel-test.invalid:8080/chat";
            req.connectTimeout = 1500ms;
            WsHandlers handlers;
            handlers.onError = [&](Error err) {
                {
                    std::lock_guard lock(mu);
                    error = std::move(err);
                }
                cv.notify_all();
            };
            auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
            {
                std::unique_lock lock(mu);
                require(cv.wait_for(lock, 3s, [&] { return error.has_value(); }), "A1-19: tunnel test did not end");
            }
            require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-19: shutdown failed");
        }
        const auto reqs = proxy.requests();
        require(!reqs.empty() && reqs.front().method == "CONNECT",
                "A1-19: cleartext ws:// through HTTP proxy did not establish CONNECT tunnel");
        const int acceptsAfterTunnel = proxy.acceptCount();

        // Explicit useSystemProxy = false overrides ClientOptions::useSystemProxy = true
        {
            std::mutex mu;
            std::condition_variable cv;
            std::optional<Error> error;
            WsRequest req;
            req.url = "ws://ws-no-proxy-override.invalid:8080/chat";
            req.useSystemProxy = false;
            req.connectTimeout = 1000ms;
            WsHandlers handlers;
            handlers.onError = [&](Error err) {
                {
                    std::lock_guard lock(mu);
                    error = std::move(err);
                }
                cv.notify_all();
            };
            auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
            {
                std::unique_lock lock(mu);
                require(cv.wait_for(lock, 3s, [&] { return error.has_value(); }), "A1-20: override test did not end");
            }
            require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-20: shutdown failed");
        }
        require(proxy.acceptCount() == acceptsAfterTunnel,
                "A1-20: explicit WsRequest::useSystemProxy=false still contacted system proxy");
    }

    // 4) A4-3: Client::pinnedExchange MUST disable proxies (CURLOPT_PROXY="") on BOTH Step 1 and Step 2
    //    even when ClientOptions::useSystemProxy = true and proxy env vars are set on a non-loopback target.
    {
        LoopbackServer proxy;
        ScopedEnvVar clearNoProxy("no_proxy", std::nullopt);
        ScopedEnvVar clearNoProxyUpper("NO_PROXY", std::nullopt);
        ScopedEnvVar envHttp("http_proxy", proxy.origin());
        ScopedEnvVar envHttpUpper("HTTP_PROXY", proxy.origin());
        ScopedEnvVar envHttps("https_proxy", proxy.origin());
        ScopedEnvVar envHttpsUpper("HTTPS_PROXY", proxy.origin());
        ScopedEnvVar envAll("ALL_PROXY", proxy.origin());
        ScopedEnvVar envAllLower("all_proxy", proxy.origin());

        Client client(ClientOptions{.useSystemProxy = true});

        // Sanity check: ordinary Client::send to non-loopback target DOES contact the system proxy.
        {
            Request probeSanity;
            probeSanity.url = "http://pinned-proxy-sanity.invalid/check";
            probeSanity.connectTimeout = 1500ms;
            probeSanity.timeout = 1500ms;
            (void)client.send(std::move(probeSanity)).wait();
            require(proxy.acceptCount() >= 1, "A4-3 sanity: ordinary send did not contact mock proxy");
        }
        const int acceptsBeforePinned = proxy.acceptCount();

        // Step 1 on a non-loopback target must bypass proxy completely (proxy acceptCount unchanged).
        {
            Request step1;
            step1.url = "http://pinned-proxy-step1.invalid/ready";
            step1.connectTimeout = 1000ms;
            step1.timeout = 1000ms;
            bool builtStep2 = false;
            auto res = client
                           .pinnedExchange(
                               std::move(step1),
                               [&](const Response&) -> Result<Request> {
                                   builtStep2 = true;
                                   return Error{Errc::Internal, "should not run", {}};
                               })
                           .wait();
            require(!res.has_value(), "A4-3: expected direct DNS failure for non-loopback Step 1");
            require(!builtStep2, "A4-3: Step 2 builder should not run after Step 1 failure");
            require(proxy.acceptCount() == acceptsBeforePinned,
                    "A4-3: pinnedExchange Step 1 contacted system proxy");
        }

        // A4R2-18: Step 1 AND Step 2 targeting the SAME non-loopback hostname (resolved to
        // loopback via CURLOPT_RESOLVE) must both bypass the system proxy (proxy receives 0
        // connections) and succeed directly against the origin on one pinned TCP socket.
        // Test BOTH with an explicit EgressPolicy allowing that test origin AND with egress==nullptr.
        for (const bool withPolicy : {true, false}) {
            LoopbackServer target;
            const std::string host = "pinned-proxy-same-origin.test";
            const std::string origin = "http://" + host + ":" + std::to_string(target.port());

            ClientOptions opts;
            opts.useSystemProxy = true;
            if (withPolicy) {
                OriginRule rule;
                rule.id = "pinned-same-origin-test";
                rule.origins = {origin};
                rule.allowLoopback = true;
                opts.egress = EgressPolicy::allowlist({rule});
            }

            nodetool::net::detail::ClientTestHooks hooks;
            hooks.resolveEntries = {
                host + ":" + std::to_string(target.port()) + ":127.0.0.1",
            };
            Client pinnedClient =
                nodetool::net::detail::makeClientWithTestHooksForTest(std::move(opts), std::move(hooks));

            const std::size_t proxyReqsBeforeControl = proxy.requests().size();
            // A4R3-18: Positive proxy control against the EXACT pinned hostname and port
            // proves that inherited no_proxy/NO_PROXY is NOT masking proxy bypass.
            {
                Request controlReq;
                controlReq.url = origin + "/ready";
                controlReq.connectTimeout = 1500ms;
                controlReq.timeout = 1500ms;
                // When withPolicy is false, pinnedClient itself has no IP-restricting egress
                // policy and must route ordinary send() to the exact host:port via the proxy.
                // When withPolicy is true, rule.allowPrivateIp==false intentionally disables
                // proxies on ordinary send(), so verify via the unpolicied proxy client.
                auto& controlClient = withPolicy ? client : pinnedClient;
                (void)controlClient.send(std::move(controlReq)).wait();
                const auto proxyReqs = proxy.requests();
                require(proxyReqs.size() > proxyReqsBeforeControl && proxyReqs.back().path == origin + "/ready",
                        "A4R3-18: positive proxy control against exact pinned host:port did not contact proxy");
                require(target.acceptCount() == 0,
                        "A4R3-18: positive proxy control should not connect directly to origin");
            }

            const int proxyBefore = proxy.acceptCount();
            const std::size_t proxyReqsBefore = proxy.requests().size();
            Request step1;
            step1.url = origin + "/ready";
            step1.connectTimeout = 1500ms;
            step1.timeout = 1500ms;
            bool builtStep2 = false;
            auto res = pinnedClient
                           .pinnedExchange(
                               std::move(step1),
                               [&](const Response& ready) -> Result<Request> {
                                   require(ready.head.status == 200, "A4R2-18: Step 1 probe did not return 200");
                                   builtStep2 = true;
                                   Request step2;
                                   step2.method = "POST";
                                   step2.url = origin + "/trpc";
                                   step2.headers = {{"Authorization", "Bearer pinned-direct"}};
                                   step2.body = bytesOf(R"({"direct":true})");
                                   step2.connectTimeout = 1500ms;
                                   step2.timeout = 1500ms;
                                   return step2;
                               })
                           .wait();
            require(builtStep2, "A4R2-18: expected Step 2 builder to run");
            require(res.has_value() && res.value().head.status == 200,
                    "A4R2-18: same-origin non-loopback pinnedExchange failed: " +
                        (res ? std::to_string(res.value().head.status) : res.error().message));
            require(target.acceptCount() == 1,
                    "A4R2-18: expected 1 direct TCP connection to origin, got " +
                        std::to_string(target.acceptCount()));
            require(target.requests().size() == 2,
                    "A4R2-18: expected both Step 1 and Step 2 to reach origin directly");
            require(proxy.acceptCount() == proxyBefore && proxy.requests().size() == proxyReqsBefore,
                    "A4R2-18: same-origin non-loopback pinnedExchange contacted system proxy");
            require(pinnedClient.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete,
                    "A4R2-18: pinnedClient shutdown failed");
        }
    }

    std::cout << "ws_host_and_proxy_policy ok\n";
}

// A1-8 & A1-14: Verify HTTP 101 upgrade headers (Sec-WebSocket-Accept, Sec-WebSocket-Protocol,
// Sec-WebSocket-Extensions) before invoking onOpen, and enforce handshakeDeadline.
void testWsUpgradeValidation() {
    LoopbackWsServer server;
    Client client;

    auto expectUpgradeRejected = [&](std::string_view path, std::vector<std::string> protocols, Errc wantErrc) {
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + std::string(path);
        req.protocols = std::move(protocols);
        if (wantErrc == Errc::Timeout) {
            req.connectTimeout = 150ms;
        }
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened || error.has_value(); }),
                    "A1-8: upgrade validation timed out for " + std::string(path));
        }
        require(!opened, "A1-8: onOpen must NOT fire for invalid upgrade at " + std::string(path));
        require(error.has_value() && error->code == wantErrc,
                "A1-8: unexpected error for " + std::string(path) + ": " +
                    (error ? error->message : std::string("none")));
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-8: shutdown failed");
    };

    expectUpgradeRejected("/ws/bad-accept", {}, Errc::Corrupt);
    expectUpgradeRejected("/ws/bad-protocol", {}, Errc::Corrupt);
    expectUpgradeRejected("/ws/bad-protocol", {"offered.proto"}, Errc::Corrupt);
    expectUpgradeRejected("/ws/bad-extensions", {}, Errc::Corrupt);
    expectUpgradeRejected("/ws/malformed-status-101x", {}, Errc::Corrupt);
    expectUpgradeRejected("/ws/stall-handshake", {}, Errc::Timeout);
    expectUpgradeRejected("/ws/oversized-header", {}, Errc::Corrupt);

    // A5R2-10: Deterministic chunk-split tests of the production upgrade header parser
    // crossing 65,536 bytes:
    // 1) \r\n\r\n ends at exact 65,536 bytes while the final chunk crosses 65,536 bytes
    //    carrying 4,096 coalesced WebSocket frame bytes -> Complete, trailing bytes preserved.
    // 2) \r\n\r\n ends at 65,534 bytes fed in 4 KiB chunks crossing 65,536 -> Complete,
    //    trailing coalesced frame bytes preserved.
    // 3) \r\n\r\n ends at 65,537 bytes (beyond 64 KiB) -> TooLarge.
    // 4) 65,537 bytes without \r\n\r\n -> TooLarge.
    {
        auto toByteVec = [](std::string_view sv) {
            std::vector<std::byte> out(sv.size());
            if (!sv.empty()) {
                std::memcpy(out.data(), sv.data(), sv.size());
            }
            return out;
        };

        std::string frameBytes(4096U, '\0');
        for (std::size_t i = 0; i < frameBytes.size(); ++i) {
            frameBytes[i] = static_cast<char>('a' + (i % 26U));
        }

        // Case 1: Header ends at exact 65,536 bytes (\r\n\r\n split across chunk boundary)
        // plus 4 KiB trailing coalesced frame bytes crossing 65,536 to 69,632 bytes.
        {
            constexpr std::size_t kCap = nodetool::net::detail::kWsMaxHandshakeHeaderBytes;
            std::string wire(kCap - 4U, 'H');
            wire += "\r\n\r\n";
            wire += frameBytes;
            const auto bytes = toByteVec(wire);

            std::vector<std::byte> rawRecvBuf;
            std::size_t headerEnd = std::string::npos;
            const auto s1 = nodetool::net::detail::appendWsUpgradeHeaderChunk(
                rawRecvBuf, std::span<const std::byte>(bytes.data(), kCap - 2U), headerEnd, kCap);
            require(s1 == nodetool::net::detail::WsUpgradeHeaderStep::NeedMore,
                    "A5R2-10: split \\r\\n\\r\\n at 65534 must return NeedMore");
            const auto s2 = nodetool::net::detail::appendWsUpgradeHeaderChunk(
                rawRecvBuf, std::span<const std::byte>(bytes.data() + (kCap - 2U), bytes.size() - (kCap - 2U)),
                headerEnd, kCap);
            require(s2 == nodetool::net::detail::WsUpgradeHeaderStep::Complete,
                    "A5R2-10: header ending at exact 65536 with coalesced frame beyond 64 KiB must succeed");
            require(headerEnd == kCap - 4U, "A5R2-10: wrong headerEnd offset at exact 64 KiB");
            const std::size_t tailOffset = headerEnd + 4U;
            require(rawRecvBuf.size() - tailOffset == frameBytes.size(),
                    "A5R2-10: trailing coalesced frame length mismatch");
            require(std::memcmp(rawRecvBuf.data() + tailOffset, frameBytes.data(), frameBytes.size()) == 0,
                    "A5R2-10: trailing coalesced frame bytes corrupted");
        }

        // Case 2: 3000-byte prescribed chunk splits where header ends at 65,534 and the
        // 22nd chunk jumps from 63,000 to 66,000 bytes (crossing 65,536) with coalesced frame bytes.
        {
            constexpr std::size_t kCap = nodetool::net::detail::kWsMaxHandshakeHeaderBytes;
            std::string wire(kCap - 6U, 'P');
            wire += "\r\n\r\n";
            wire += frameBytes;
            const auto bytes = toByteVec(wire);

            std::vector<std::byte> rawRecvBuf;
            std::size_t headerEnd = std::string::npos;
            nodetool::net::detail::WsUpgradeHeaderStep lastStep = nodetool::net::detail::WsUpgradeHeaderStep::NeedMore;
            for (std::size_t off = 0; off < bytes.size(); off += 3000U) {
                const std::size_t len = std::min<std::size_t>(3000U, bytes.size() - off);
                lastStep = nodetool::net::detail::appendWsUpgradeHeaderChunk(
                    rawRecvBuf, std::span<const std::byte>(bytes.data() + off, len), headerEnd, kCap);
                if (lastStep != nodetool::net::detail::WsUpgradeHeaderStep::NeedMore) {
                    break;
                }
            }
            require(lastStep == nodetool::net::detail::WsUpgradeHeaderStep::Complete,
                    "A5R2-10: 3000-byte chunk split crossing 65536 with header inside 64 KiB must succeed");
            require(headerEnd == kCap - 6U, "A5R2-10: wrong headerEnd for 3000-byte split");
            const std::size_t tailOffset = headerEnd + 4U;
            require(rawRecvBuf.size() > kCap, "A5R2-10: test chunk did not cross 65536 bytes");
            require(std::memcmp(rawRecvBuf.data() + tailOffset, frameBytes.data(), rawRecvBuf.size() - tailOffset) == 0,
                    "A5R2-10: trailing coalesced bytes after 3000-byte split corrupted");
        }

        // Case 3: \r\n\r\n itself ends at 65,537 bytes (1 byte beyond 64 KiB) -> TooLarge.
        {
            constexpr std::size_t kCap = nodetool::net::detail::kWsMaxHandshakeHeaderBytes;
            std::string wire(kCap - 3U, 'X');
            wire += "\r\n\r\n";
            wire += frameBytes;
            const auto bytes = toByteVec(wire);

            std::vector<std::byte> rawRecvBuf;
            std::size_t headerEnd = std::string::npos;
            const auto s1 = nodetool::net::detail::appendWsUpgradeHeaderChunk(
                rawRecvBuf, std::span<const std::byte>(bytes.data(), kCap - 1U), headerEnd, kCap);
            require(s1 == nodetool::net::detail::WsUpgradeHeaderStep::NeedMore, "A5R2-10: pre-cap chunk should need more");
            const auto s2 = nodetool::net::detail::appendWsUpgradeHeaderChunk(
                rawRecvBuf, std::span<const std::byte>(bytes.data() + (kCap - 1U), bytes.size() - (kCap - 1U)),
                headerEnd, kCap);
            require(s2 == nodetool::net::detail::WsUpgradeHeaderStep::TooLarge,
                    "A5R2-10: header terminating at 65537 bytes must be rejected as TooLarge");
        }

        // Case 4: > 64 KiB with no \r\n\r\n -> TooLarge.
        {
            constexpr std::size_t kCap = nodetool::net::detail::kWsMaxHandshakeHeaderBytes;
            const auto bytes = toByteVec(std::string(kCap + 1U, 'N'));
            std::vector<std::byte> rawRecvBuf;
            std::size_t headerEnd = std::string::npos;
            const auto s = nodetool::net::detail::appendWsUpgradeHeaderChunk(
                rawRecvBuf, std::span<const std::byte>(bytes.data(), bytes.size()), headerEnd, kCap);
            require(s == nodetool::net::detail::WsUpgradeHeaderStep::TooLarge,
                    "A5R2-10: 65537 bytes without terminator must be rejected as TooLarge");
        }
    }

    // A5R-15: ~63 KiB valid upgrade response coalesced in the same TCP read with a 4 KiB
    // first WebSocket frame must succeed and deliver the complete 4 KiB message immediately.
    {
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        std::string firstMsg;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/large-header-coalesced";
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        handlers.onMessage = [&](WsMessage msg) {
            {
                std::lock_guard lock(mu);
                firstMsg = stringOf(msg.payload);
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        bool openedSnap = false;
        std::string msgSnap;
        std::optional<Error> errSnap;
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return !firstMsg.empty() || error.has_value(); }),
                    "A5R-15: timed out waiting for coalesced 4 KiB first frame");
            openedSnap = opened;
            msgSnap = firstMsg;
            errSnap = error;
        }
        require(openedSnap && !errSnap.has_value(),
                "A5R-15: large header + coalesced frame failed: " + (errSnap ? errSnap->message : std::string()));
        std::string expected(4096U, '\0');
        for (std::size_t i = 0; i < expected.size(); ++i) {
            expected[i] = static_cast<char>('A' + (i % 26U));
        }
        require(msgSnap == expected,
                "A5R-15: coalesced 4 KiB first frame payload mismatch (size=" + std::to_string(msgSnap.size()) + ")");
        ws.close(1000U, "ok");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A5R-15: shutdown failed");
    }

    // A5R2-7: WebSocket terminal and persistent recoverable curl_multi_poll failures
    // fail promptly via onError instead of spinning indefinitely.
    for (const nodetool::net::detail::MultiPollStatus injectStatus :
         {nodetool::net::detail::MultiPollStatus::TerminalError, nodetool::net::detail::MultiPollStatus::RecoverableError}) {
        auto failActive = std::make_shared<std::atomic<bool>>(false);
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/echo";
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            failActive->store(true, std::memory_order_release);
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };
        auto hook = [failActive, injectStatus]() -> std::optional<nodetool::net::detail::MultiPollStatus> {
            if (failActive->load(std::memory_order_acquire)) {
                return injectStatus;
            }
            return std::nullopt;
        };
        auto ws = nodetool::net::detail::connectWebSocketWithPollHookForTest(std::move(req), std::move(handlers), std::move(hook));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return error.has_value(); }),
                    "A5R2-7: WebSocket did not fail promptly on simulated curl_multi_poll failure");
        }
        require(opened, "A5R2-7: WebSocket should have opened before injecting poll error");
        require(error.has_value() && error->code == Errc::Offline,
                "A5R2-7: expected Errc::Offline on WebSocket poll failure");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A5R2-7: WS shutdown failed");
    }

    std::cout << "ws_upgrade_validation ok\n";
}

// A1-11: Throwing callbacks (onMessage, onOpen, onClose, and even a second exception in onError)
// must never escape std::jthread or call std::terminate; sockets and waiters clean up cleanly.
void testWsThrowingHandlers() {
    LoopbackWsServer server;
    Client client;

    // 1) onMessage throws std::runtime_error -> onError receives Errc::Internal
    {
        std::mutex mu;
        std::condition_variable cv;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/echo";
        WsHandlers handlers;
        handlers.onMessage = [](WsMessage) {
            throw std::runtime_error("msgpack decode failure");
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        require(ws.sendText("trigger-throw").has_value(), "A1-11: sendText failed");
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return error.has_value(); }), "A1-11: onError never fired");
        }
        require(error.has_value() && error->code == Errc::Internal &&
                    error->message.find("msgpack decode failure") != std::string::npos,
                "A1-11: unexpected error from throwing onMessage: " + (error ? error->message : ""));
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-11: shutdown failed");
    }

    // 2) onMessage throws AND onError ALSO throws -> caught cleanly, no std::terminate
    {
        std::atomic<bool> onErrorEntered{false};
        std::mutex mu;
        std::condition_variable cv;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/echo";
        WsHandlers handlers;
        handlers.onMessage = [](WsMessage) {
            throw std::runtime_error("first boom");
        };
        handlers.onError = [&](Error) {
            {
                std::lock_guard lock(mu);
                onErrorEntered.store(true);
            }
            cv.notify_all();
            throw std::runtime_error("second boom inside onError");
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        require(ws.sendText("double-throw").has_value(), "A1-11: double-throw sendText failed");
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return onErrorEntered.load(); }), "A1-11: double-throw never entered");
        }
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-11: double-throw shutdown failed");
    }

    // 3) onOpen throws -> onError receives Errc::Internal
    {
        std::mutex mu;
        std::condition_variable cv;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/echo";
        WsHandlers handlers;
        handlers.onOpen = [](const ResponseHead&) {
            throw std::runtime_error("open boom");
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return error.has_value(); }), "A1-11: onOpen error never fired");
        }
        require(error.has_value() && error->code == Errc::Internal, "A1-11: expected Internal for throwing onOpen");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-11: onOpen shutdown failed");
    }

    // 4) onClose throws -> caught cleanly, no std::terminate
    {
        std::mutex mu;
        std::condition_variable cv;
        bool closeEntered = false;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/server-close";
        WsHandlers handlers;
        handlers.onClose = [&](std::uint16_t, std::string) {
            {
                std::lock_guard lock(mu);
                closeEntered = true;
            }
            cv.notify_all();
            throw std::runtime_error("close boom");
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return closeEntered; }), "A1-11: onClose never fired");
        }
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-11: onClose shutdown failed");
    }

    std::cout << "ws_throwing_handlers ok\n";
}

// A1-15 & A1-16: Strict RFC 6455 frame decoding, Close payload/code validation, strict
// RFC 3629 UTF-8 validation on Text & Close reasons, and UTF-8 boundary close truncation.
void testWsProtocolAndUtf8Validation() {
    LoopbackWsServer server;
    Client client;

    auto expectProtocolError = [&](std::string_view path, std::uint16_t wantCloseCode) {
        const std::size_t closesBefore = server.receivedCloses().size();
        std::mutex mu;
        std::condition_variable cv;
        bool gotMessage = false;
        bool gotClose = false;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + std::string(path);
        WsHandlers handlers;
        handlers.onMessage = [&](WsMessage) {
            {
                std::lock_guard lock(mu);
                gotMessage = true;
            }
            cv.notify_all();
        };
        handlers.onClose = [&](std::uint16_t, std::string) {
            {
                std::lock_guard lock(mu);
                gotClose = true;
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return error.has_value() || gotMessage || gotClose; }),
                    "A1-15/16: timed out waiting for error on " + std::string(path));
        }
        require(!gotMessage, "A1-15/16: invalid frame delivered to onMessage on " + std::string(path));
        require(!gotClose, "A1-15/16: invalid close delivered to onClose on " + std::string(path));
        require(error.has_value() && error->code == Errc::Corrupt,
                "A1-15/16: expected Errc::Corrupt on " + std::string(path));
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-15/16: shutdown failed");

        // Wait briefly for server worker to record the client's Close frame.
        for (int i = 0; i < 50 && server.receivedCloses().size() <= closesBefore; ++i) {
            std::this_thread::sleep_for(5ms);
        }
        const auto closes = server.receivedCloses();
        require(closes.size() > closesBefore && closes.back().first == wantCloseCode,
                "A1-15/16: expected client close code " + std::to_string(wantCloseCode) + " for " +
                    std::string(path) + ", got " +
                    (closes.size() > closesBefore ? std::to_string(closes.back().first) : std::string("none")));
    };

    expectProtocolError("/ws/proto/masked-server", 1002U);
    expectProtocolError("/ws/proto/rsv-nonzero", 1002U);
    expectProtocolError("/ws/proto/frag-control", 1002U);
    expectProtocolError("/ws/proto/oversized-control", 1002U);
    expectProtocolError("/ws/proto/interleaved-data", 1002U);
    expectProtocolError("/ws/proto/unexpected-cont", 1002U);
    expectProtocolError("/ws/proto/close-1byte", 1002U);
    expectProtocolError("/ws/proto/close-bad-code", 1002U);
    expectProtocolError("/ws/proto/close-bad-utf8", 1007U);
    expectProtocolError("/ws/proto/text-bad-utf8", 1007U);

    // Outbound Close reason > 123 bytes with 3-byte UTF-8 '€' (E2 82 AC) straddling byte 123
    // must truncate cleanly to 121 bytes without splitting the multibyte character.
    {
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        bool closed = false;
        std::uint16_t closedCode = 0;
        std::string closedReason;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/echo";
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        handlers.onClose = [&](std::uint16_t code, std::string reason) {
            {
                std::lock_guard lock(mu);
                closed = true;
                closedCode = code;
                closedReason = std::move(reason);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened; }), "A1-16: utf8 trunc open failed");
        }
        const std::string longReason = std::string(121U, 'a') + "\xE2\x82\xAC" + "tail";
        ws.close(1000U, longReason);
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return closed; }), "A1-16: utf8 trunc close timed out");
        }
        require(closedCode == 1000U, "A1-16: expected close 1000");
        require(closedReason == std::string(121U, 'a'),
                "A1-16: close reason split UTF-8 codepoint (len=" + std::to_string(closedReason.size()) + ")");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-16: utf8 trunc shutdown failed");
    }

    std::cout << "ws_protocol_and_utf8_validation ok\n";
}

// A1-17, A1-18, A1-21, A1-22: Abnormal 1006 on unacknowledged close/timeout, read cursor
// batch decoding, and per-frame overhead + maxSendQueueFrames bounds on empty frames.
void testWsCloseTimeoutAndQueueBounds() {
    LoopbackWsServer server;
    Client client;

    // 1) A1-18: Peer drops TCP without sending a CLOSE frame after client calls close(1000)
    //    -> client must report 1006 (abnormal closure), NOT 1000.
    {
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        bool closed = false;
        std::uint16_t closedCode = 0;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/close-drop-no-ack";
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        handlers.onClose = [&](std::uint16_t code, std::string) {
            {
                std::lock_guard lock(mu);
                closed = true;
                closedCode = code;
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened; }), "A1-18: drop-no-ack open failed");
        }
        ws.close(1000U, "bye");
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return closed; }), "A1-18: drop-no-ack close timed out");
        }
        require(closedCode == 1006U,
                "A1-18: expected abnormal 1006 on EOF before peer close, got " + std::to_string(closedCode));
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-18: drop-no-ack shutdown failed");
    }

    // 2) A1-18: Peer stops reading / never sends CLOSE after client calls close(1000)
    //    -> close deadline starts at close() request and reports 1006 without hanging.
    {
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        bool closed = false;
        std::uint16_t closedCode = 0;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/close-silent";
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        handlers.onClose = [&](std::uint16_t code, std::string) {
            {
                std::lock_guard lock(mu);
                closed = true;
                closedCode = code;
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened; }), "A1-18: silent close open failed");
        }
        ws.close(1000U, "bye");
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 4s, [&] { return closed; }), "A1-18: silent close hung past deadline");
        }
        require(closedCode == 1006U,
                "A1-18: expected abnormal 1006 on close handshake timeout, got " + std::to_string(closedCode));
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-18: silent close shutdown failed");
    }

    // 3) A1-21: Burst of 200 small frames decoded cleanly via read cursor (rawRecvOffset).
    {
        std::mutex mu;
        std::condition_variable cv;
        std::vector<std::string> got;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/many-small-frames";
        WsHandlers handlers;
        handlers.onMessage = [&](WsMessage msg) {
            {
                std::lock_guard lock(mu);
                got.push_back(stringOf(msg.payload));
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return got.size() >= 200U || error.has_value(); }),
                    "A1-21: many-small-frames did not arrive");
        }
        require(!error.has_value() && got.size() == 200U, "A1-21: burst frame count mismatch");
        for (int i = 0; i < 200; ++i) {
            require(got[static_cast<std::size_t>(i)] == "m" + std::to_string(i), "A1-21: burst frame corrupted");
        }
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-21: shutdown failed");
    }

    // 4) A1-22: Empty frames count per-frame overhead (16 B) and obey maxSendQueueFrames.
    {
        // Use stalled handshake so worker does not drain sendQueue while we test queue limits.
        WsRequest req;
        req.url = server.wsOrigin() + "/ws/stall-handshake";
        req.maxSendQueueBytes = 64U;
        req.maxSendQueueFrames = 1000U;
        auto ws = client.connectWebSocket(std::move(req), {});
        int accepted = 0;
        for (int i = 0; i < 10; ++i) {
            auto r = ws.sendText("");
            if (r.has_value()) {
                ++accepted;
            } else {
                require(r.error().code == Errc::Busy, "A1-22: expected Errc::Busy on byte overhead limit");
                break;
            }
        }
        require(accepted == 4, "A1-22: expected 4 empty frames at 64 B / 16 B overhead, got " + std::to_string(accepted));
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-22: byte-limit shutdown failed");
    }
    {
        WsRequest req;
        req.url = server.wsOrigin() + "/ws/stall-handshake";
        req.maxSendQueueBytes = 65536U;
        req.maxSendQueueFrames = 8U;
        auto ws = client.connectWebSocket(std::move(req), {});
        int accepted = 0;
        for (int i = 0; i < 20; ++i) {
            auto r = ws.sendText("");
            if (r.has_value()) {
                ++accepted;
            } else {
                require(r.error().code == Errc::Busy, "A1-22: expected Errc::Busy on maxSendQueueFrames limit");
                break;
            }
        }
        require(accepted == 8, "A1-22: expected 8 empty frames at maxSendQueueFrames=8, got " + std::to_string(accepted));
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1-22: frame-limit shutdown failed");
    }

    // 5) A1R-12: Dedicated bounded coalescing Pong slot responds to a 1-byte Ping even when
    //    maxSendQueueBytes is tiny (16 bytes, smaller than 16 B overhead + 1 B payload).
    {
        server.clearRecordedFrames();
        std::mutex mu;
        std::condition_variable cv;
        std::string gotMsg;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/ping-1byte";
        req.maxSendQueueBytes = 16U;
        req.maxSendQueueFrames = 1U;
        WsHandlers handlers;
        handlers.onMessage = [&](WsMessage msg) {
            {
                std::lock_guard lock(mu);
                gotMsg = stringOf(msg.payload);
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        std::string gotMsgSnap;
        std::optional<Error> errorSnap;
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return !gotMsg.empty() || error.has_value(); }),
                    "A1R-12: timed out waiting for server confirmation of 1-byte Pong");
            gotMsgSnap = gotMsg;
            errorSnap = error;
        }
        require(!errorSnap.has_value() && gotMsgSnap == "pong-1byte-ok",
                "A1R-12: expected pong-1byte-ok with maxSendQueueBytes=16, got: " +
                    (errorSnap ? errorSnap->message : gotMsgSnap));
        const auto frames = server.waitRecordedFrames(1U, 1000ms);
        require(!frames.empty() && frames[0].first == 0xAU && frames[0].second.size() == 1U &&
                    frames[0].second[0] == static_cast<std::uint8_t>('x'),
                "A1R-12: server did not receive exact 1-byte Pong payload 'x'");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A1R-12: shutdown failed");
    }

    std::cout << "ws_close_timeout_and_queue_bounds ok\n";
}

// A1R-11: Partial-write ordering with peer Ping and peer Close: an in-flight partially-written
// frame MUST finish intact on the wire before any Pong or Close reply is sent, and unstarted
// queued data frames are dropped on peer Close.
void testWsPartialWriteOrder() {
    LoopbackWsServer server;
    Client client;

    // Larger than the send and receive buffers of a loopback socket together (Linux lets
    // the send buffer grow to 8 MiB), so the frame is partly written when the peer replies.
    constexpr std::size_t kBigSize = std::size_t{8} * 1024U * 1024U;
    std::vector<std::byte> bigPayload(kBigSize);
    for (std::size_t i = 0; i < kBigSize; ++i) {
        bigPayload[i] = static_cast<std::byte>((i * 31U + 7U) & 0xFFU);
    }

    auto matchesBigPayload = [&](const std::vector<std::uint8_t>& got) -> bool {
        if (got.size() != kBigSize) {
            return false;
        }
        for (std::size_t i = 0; i < kBigSize; ++i) {
            if (got[i] != std::to_integer<std::uint8_t>(bigPayload[i])) {
                return false;
            }
        }
        return true;
    };

    // 1) Server sends Ping while 8 MiB binary frame is partially written -> server must receive
    //    the complete, uncorrupted 8 MiB binary frame first, followed by Pong("p1").
    {
        server.clearRecordedFrames();
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/partial-write-ping";
        req.maxSendQueueBytes = std::size_t{16} * 1024U * 1024U;
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        bool openedSnap = false;
        std::optional<Error> errorSnap;
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened || error.has_value(); }), "A1R-11: ping open failed");
            openedSnap = opened;
            errorSnap = error;
        }
        require(openedSnap && !errorSnap.has_value(), "A1R-11: ping connect error");
        require(ws.sendText("go").has_value(), "A1R-11: send go failed");
        require(ws.sendBinary(bigPayload).has_value(), "A1R-11: send big binary failed");

        const auto frames = server.waitRecordedFrames(2U, 5000ms);
        require(frames.size() >= 2U, "A1R-11: expected binary + Pong frames, got " + std::to_string(frames.size()));
        require(frames[0].first == 0x2U && matchesBigPayload(frames[0].second),
                "A1R-11: in-flight binary frame was corrupted or reordered around Ping");
        require(frames[1].first == 0xAU && frames[1].second.size() == 2U && frames[1].second[0] == 'p' &&
                    frames[1].second[1] == '1',
                "A1R-11: expected Pong('p1') immediately after in-flight binary frame");
        ws.close(1000U, "done");
        require(ws.shutdown(Clock::now() + 3s) == ShutdownStatus::Complete, "A1R-11: ping shutdown failed");
    }

    // 2) Server sends Close(1000, "peer-close") while 8 MiB binary frame is partially written
    //    and another frame is queued behind it -> server receives complete 8 MiB binary frame
    //    then Close(1000), NEVER the dropped trailing frame; client receives onClose(1000).
    {
        server.clearRecordedFrames();
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        bool closed = false;
        std::uint16_t closedCode = 0;
        std::string closedReason;
        std::optional<Error> error;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/partial-write-close";
        req.maxSendQueueBytes = std::size_t{16} * 1024U * 1024U;
        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        handlers.onClose = [&](std::uint16_t code, std::string reason) {
            {
                std::lock_guard lock(mu);
                closed = true;
                closedCode = code;
                closedReason = std::move(reason);
            }
            cv.notify_all();
        };
        handlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                error = std::move(err);
            }
            cv.notify_all();
        };

        auto ws = client.connectWebSocket(std::move(req), std::move(handlers));
        bool openedSnap = false;
        std::optional<Error> openErrorSnap;
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened || error.has_value(); }), "A1R-11: close open failed");
            openedSnap = opened;
            openErrorSnap = error;
        }
        require(openedSnap && !openErrorSnap.has_value(), "A1R-11: close connect error");
        require(ws.sendText("go").has_value(), "A1R-11: send go failed");
        require(ws.sendBinary(bigPayload).has_value(), "A1R-11: send big binary failed");
        (void)ws.sendText("must-be-dropped-after-peer-close");

        const auto frames = server.waitRecordedFrames(2U, 5000ms);
        bool closedSnap = false;
        std::uint16_t closedCodeSnap = 0;
        std::string closedReasonSnap;
        std::optional<Error> closeErrorSnap;
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 5s, [&] { return closed || error.has_value(); }),
                    "A1R-11: client onClose did not fire");
            closedSnap = closed;
            closedCodeSnap = closedCode;
            closedReasonSnap = closedReason;
            closeErrorSnap = error;
        }
        require(!closeErrorSnap.has_value() && closedSnap && closedCodeSnap == 1000U &&
                    closedReasonSnap == "peer-close",
                "A1R-11: unexpected close outcome: " +
                    (closeErrorSnap ? closeErrorSnap->message : closedReasonSnap));
        require(frames.size() == 2U,
                "A1R-11: expected exactly 2 frames (binary + Close), got " + std::to_string(frames.size()));
        require(frames[0].first == 0x2U && matchesBigPayload(frames[0].second),
                "A1R-11: in-flight binary frame was corrupted or dropped on peer Close");
        require(frames[1].first == 0x8U && frames[1].second.size() >= 2U &&
                    ((static_cast<unsigned>(frames[1].second[0]) << 8U) | frames[1].second[1]) == 1000U,
                "A1R-11: expected Close(1000) frame immediately after in-flight binary frame");
        require(ws.shutdown(Clock::now() + 3s) == ShutdownStatus::Complete, "A1R-11: close shutdown failed");
    }

    std::cout << "ws_partial_write_order ok\n";
}

// A5R-2 & A5R-3: Outbound WebSocket frame sendStarted semantics (TLS requires retrying the exact
// same buffer/length even after CURLE_AGAIN with sent == 0) and bounded in-flight Pong slot.
void testWsOutboundSendStartedAndPongBound() {
    using nodetool::net::detail::OutboundFrame;
    using nodetool::net::detail::OutboundKind;
    using nodetool::net::detail::WsOutboundQueue;

    auto makeBytes = [](std::string_view s) {
        std::vector<std::byte> out(s.size());
        std::memcpy(out.data(), s.data(), s.size());
        return out;
    };

    // 1) A5R-2: Once markFrontSendStarted() is called (even with offset == 0 after CURLE_AGAIN),
    //    neither an incoming Ping nor a peer Close may preempt or drop the front frame; the exact
    //    buffer pointer and remaining length stay intact until sent.
    {
        WsOutboundQueue q;
        q.pushBack(OutboundFrame{
            .kind = OutboundKind::Binary,
            .data = makeBytes("tls-frame-1"),
            .offset = 0,
            .countedBytes = 11U,
            .countedFrame = true,
            .wireEncoded = true,
        });
        q.pushBack(OutboundFrame{
            .kind = OutboundKind::Text,
            .data = makeBytes("queued-frame-2"),
            .offset = 0,
            .countedBytes = 14U,
            .countedFrame = true,
            .wireEncoded = true,
        });

        q.markFrontSendStarted();
        const std::byte* firstPtr = q.front().data.data();
        const std::size_t firstLen = q.front().data.size();
        require(q.front().offset == 0 && q.front().sendStarted,
                "A5R-2: expected sendStarted=true at offset==0");

        // Incoming Ping must NOT move a Pong ahead of the sendStarted frame.
        require(q.enqueuePong(makeBytes("p1"), false), "A5R-2: enqueuePong failed");
        q.promotePendingPong(false);
        require(q.front().kind == OutboundKind::Binary && q.front().data.data() == firstPtr &&
                    q.front().data.size() == firstLen,
                "A5R-2: Pong preempted a sendStarted frame at offset==0");
        require(!q.hasInFlightPong() && q.hasPendingPong(),
                "A5R-2: Pong should remain pending until sendStarted frame finishes");

        // Peer Close must NOT discard the sendStarted frame at offset==0, only trailing unstarted frames.
        const auto dropped = q.beginCloseDrain(false, makeBytes("close-reply"));
        require(dropped.bytes == 14U && dropped.frames == 1U,
                "A5R-2: expected only unstarted trailing frame to be dropped on close drain");
        require(q.size() == 2U && q.front().kind == OutboundKind::Binary &&
                    q.front().data.data() == firstPtr && q.front().data.size() == firstLen,
                "A5R-2: sendStarted frame at offset==0 was discarded or moved on peer Close");

        const auto finished = q.popFront();
        require(finished.kind == OutboundKind::Binary && q.front().kind == OutboundKind::Close,
                "A5R-2: Close reply must follow the completed sendStarted frame");
    }

    // 2) A5R-3: When a promoted Pong stalls at offset == 0 (sendStarted == true), repeated Pings
    //    ONLY replace pendingPongPayload and NEVER grow the outbound deque unboundedly.
    {
        WsOutboundQueue q;
        q.pushBack(OutboundFrame{
            .kind = OutboundKind::Text,
            .data = makeBytes("user-msg"),
            .offset = 0,
            .countedBytes = 8U,
            .countedFrame = true,
            .wireEncoded = true,
        });

        require(q.enqueuePong(makeBytes("ping-0"), false), "A5R-3: initial enqueuePong failed");
        q.promotePendingPong(false);
        require(q.hasInFlightPong() && !q.hasPendingPong(), "A5R-3: first Pong should be in-flight");
        require(q.size() == 2U && q.front().kind == OutboundKind::Pong,
                "A5R-3: first Pong should sit at front ahead of unstarted user frame");

        // First send attempt stalls with CURLE_AGAIN, sent == 0.
        q.markFrontSendStarted();
        const std::byte* pongPtr = q.front().data.data();

        // 100 more Pings arrive while the first Pong is stalled at offset == 0.
        for (int i = 1; i <= 100; ++i) {
            require(q.enqueuePong(makeBytes("ping-" + std::to_string(i)), false), "A5R-3: coalesce failed");
            q.promotePendingPong(false);
            require(q.size() == 2U, "A5R-3: outbound deque grew while Pong was already in flight");
            require(q.front().kind == OutboundKind::Pong && q.front().data.data() == pongPtr,
                    "A5R-3: in-flight Pong buffer changed during stall");
        }
        require(q.hasInFlightPong() && q.hasPendingPong(),
                "A5R-3: expected exactly 1 in-flight Pong + 1 pending Pong");

        // Completing the in-flight Pong clears hasInFlightPong and lets the single latest coalesced
        // Pong ("ping-100") promote ahead of the still-unstarted user frame.
        const auto donePong = q.popFront();
        require(donePong.kind == OutboundKind::Pong && !q.hasInFlightPong(),
                "A5R-3: hasInFlightPong must clear when Pong pops");
        q.promotePendingPong(false);
        require(q.hasInFlightPong() && !q.hasPendingPong() && q.size() == 2U,
                "A5R-3: latest coalesced Pong did not promote after in-flight Pong completed");
        const std::string latestPayload(reinterpret_cast<const char*>(q.front().data.data()), q.front().data.size());
        require(latestPayload == "ping-100", "A5R-3: expected latest Pong payload ping-100, got " + latestPayload);
    }

    std::cout << "ws_outbound_send_started_and_pong_bound ok\n";
}

// A5a-3: Enforce maxResponseBytes on every HTTP hop including discarded 3xx redirect bodies,
// resetting the per-hop byte counter when each new HTTP status line begins.
void testRedirectBodyMaxResponseBytes() {
    LoopbackServer server;
    Client client;

    // 1) 302 with 1024-byte body exceeds maxResponseBytes=64 -> fails immediately without
    //    following the redirect to /redirect-target.
    {
        Request req;
        req.url = server.origin() + "/redirect-huge-body";
        req.maxRedirects = 5;
        req.maxResponseBytes = 64;
        auto res = client.send(std::move(req)).wait();
        require(!res.has_value() && res.error().code == Errc::Corrupt,
                "A5a-3: expected Corrupt for 302 body exceeding maxResponseBytes, got: " +
                    (res ? std::string("OK") : res.error().message));
        const auto reqs = server.requests();
        require(reqs.size() == 1U && reqs[0].path == "/redirect-huge-body",
                "A5a-3: redirect was followed despite oversized 302 body");
    }

    // 2) 302 with 32-byte body redirecting to 200 with 64-byte body succeeds when
    //    maxResponseBytes=64 because the per-hop counter resets on each hop.
    {
        Request req;
        req.url = server.origin() + "/redirect-small-body";
        req.maxRedirects = 5;
        req.maxResponseBytes = 64;
        auto res = client.send(std::move(req)).wait();
        require(res.has_value() && res.value().head.status == 200 && res.value().body.size() == 64U,
                "A5a-3: per-hop counter did not reset after small 302 body: " +
                    (res ? std::to_string(res.value().body.size()) : res.error().message));
    }

    std::cout << "redirect_body_max_response_bytes ok\n";
}

// A5a-2: Request::deadline expires queued transfers before admission without hitting the server
// and clamps CURLOPT_TIMEOUT_MS on admitted transfers.
void testQueuedDeadlineExpiry() {
    LoopbackServer server;
    Client client(ClientOptions{.maxConcurrent = 6});

    // Occupy all 6 concurrency slots with gated transfers.
    std::vector<Op<Response>> blockers;
    std::stop_source blockersStop;
    blockers.reserve(6U);
    for (int i = 0; i < 6; ++i) {
        Request req;
        req.url = server.origin() + "/gate";
        req.timeout = 10s;
        blockers.push_back(client.send(std::move(req), blockersStop.get_token()));
    }
    const auto waitStart = Clock::now();
    while (server.requests().size() < 6U && Clock::now() - waitStart < 3s) {
        std::this_thread::sleep_for(5ms);
    }
    require(server.requests().size() == 6U, "A5a-2: expected 6 active transfers occupying pool");

    // 7th request has a short wall-clock deadline and must expire while queued without ever
    // hitting the server.
    Request queued;
    queued.url = server.origin() + "/echo";
    queued.timeout = 5s;
    queued.deadline = Clock::now() + 80ms;
    const auto t0 = Clock::now();
    auto res = client.send(std::move(queued)).wait();
    const double ms = elapsedMs(Clock::now() - t0);
    require(!res.has_value() && res.error().code == Errc::Timeout,
            "A5a-2: expected Errc::Timeout for queued request past deadline, got: " +
                (res ? std::string("OK") : res.error().message));
    require(ms < 1000.0, "A5a-2: queued deadline expiry took too long: " + std::to_string(ms) + " ms");

    const auto reqs = server.requests();
    for (const auto& r : reqs) {
        require(r.path != "/echo", "A5a-2: expired queued request still reached the server");
    }

    server.releaseGate();
    for (auto& op : blockers) {
        auto r = std::move(op).wait();
        require(r.has_value() && r.value().head.status == 200, "A5a-2: blocker transfer failed");
    }

    // Admitted transfer with a short deadline clamps CURLOPT_TIMEOUT_MS below request.timeout.
    {
        Request slow;
        slow.url = server.origin() + "/stall";
        slow.timeout = 10s;
        slow.deadline = Clock::now() + 120ms;
        const auto s0 = Clock::now();
        auto slowRes = client.send(std::move(slow)).wait();
        const double slowMs = elapsedMs(Clock::now() - s0);
        require(!slowRes.has_value() && slowRes.error().code == Errc::Timeout,
                "A5a-2: expected Errc::Timeout when admitted deadline expires");
        require(slowMs < 1500.0, "A5a-2: admitted deadline clamp took too long: " + std::to_string(slowMs) + " ms");
    }

    std::cout << "queued_deadline_expiry ok\n";
}

// A5R-4 & A5R-13: A 30-day monotonic deadline (> INT32_MAX ms) on a queued request must clamp in
// 64-bit before narrowing to int/long so curl_multi_poll never receives a negative timeout or
// busy-loops; also verify Request positional aggregate init keeps deadline at the end (A5R-13).
void testQueuedLongDeadlineNoBusyLoop() {
    // A5R-13 compile-time check: positional aggregate initialization with `deadline` appended last.
    {
        const Request positional{"GET", "http://127.0.0.1/check", {}, {}, {}, std::nullopt, Priority::Default,
                                 false, 5, std::nullopt, std::nullopt, kDefaultMaxResponseBytes, nullptr,
                                 std::nullopt};
        require(positional.method == "GET" && !positional.deadline.has_value(),
                "A5R-13: Request positional aggregate initializer broke");
    }

    // A5R2-5: saturatingDeadline avoids steady_clock::duration overflow for milliseconds::max().
    {
        const auto now = Clock::now();
        require(nodetool::net::detail::saturatingDeadline(now, std::chrono::milliseconds::max()) == Clock::time_point::max(),
                "A5R2-5: saturatingDeadline(now, max) must saturate at time_point::max()");
        require(nodetool::net::detail::saturatingDeadline(Clock::time_point::max(), 1ms) == Clock::time_point::max(),
                "A5R2-5: saturatingDeadline(max, 1ms) must saturate at time_point::max()");
        require(nodetool::net::detail::saturatingDeadline(now, 0ms) == now,
                "A5R2-5: saturatingDeadline(now, 0ms) must return now");
        require(nodetool::net::detail::saturatingDeadline(now, std::chrono::milliseconds{-5}) == now,
                "A5R2-5: saturatingDeadline(now, negative) must return now");
        require(nodetool::net::detail::saturatingDeadline(now, 500ms) == now + 500ms,
                "A5R2-5: saturatingDeadline(now, 500ms) must equal now + 500ms");

        // End-to-end WebSocket check passing milliseconds::max() for both connectTimeout and pingInterval.
        LoopbackWsServer wsServer;
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        std::string echoed;
        std::optional<Error> wsErr;

        WsRequest wsReq;
        wsReq.url = wsServer.wsOrigin() + "/ws/echo";
        wsReq.connectTimeout = std::chrono::milliseconds::max();
        wsReq.pingInterval = std::chrono::milliseconds::max();
        WsHandlers wsHandlers;
        wsHandlers.onOpen = [&](const ResponseHead&) {
            {
                std::lock_guard lock(mu);
                opened = true;
            }
            cv.notify_all();
        };
        wsHandlers.onMessage = [&](WsMessage msg) {
            {
                std::lock_guard lock(mu);
                echoed = stringOf(msg.payload);
            }
            cv.notify_all();
        };
        wsHandlers.onError = [&](Error err) {
            {
                std::lock_guard lock(mu);
                wsErr = std::move(err);
            }
            cv.notify_all();
        };
        auto ws = WebSocket::connect(std::move(wsReq), std::move(wsHandlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened || wsErr.has_value(); }),
                    "A5R2-5: WebSocket with milliseconds::max() timed out");
            require(opened && !wsErr.has_value(),
                    "A5R2-5: WebSocket with milliseconds::max() failed: " + (wsErr ? wsErr->message : ""));
        }
        require(ws.sendText("max-ms-ok").has_value(), "A5R2-5: sendText failed");
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return !echoed.empty() || wsErr.has_value(); }),
                    "A5R2-5: WebSocket echo timed out");
            require(!wsErr.has_value(),
                    "A5R2-5: WebSocket error during echo: " + (wsErr ? wsErr->message : ""));
            require(echoed == "max-ms-ok", "A5R2-5: WebSocket echo mismatch");
        }
        ws.close(1000U, "ok");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A5R2-5: WS shutdown failed");
    }

    // A5R2-6: curlTimeoutOptionMs disables CURLOPT_TIMEOUT_MS (returns 0) when duration
    // exceeds `long` max (e.g. 30-day deadline on 32-bit long Windows), letting the worker's
    // 64-bit monotonic deadline enforce cancellation instead of prematurely cutting at 24.86 days.
    {
        constexpr auto k30Days = std::chrono::hours(24 * 30);
        constexpr auto kInt32MaxMs = std::chrono::milliseconds(std::numeric_limits<std::int32_t>::max());
        require(nodetool::net::detail::curlTimeoutOptionMs<std::int32_t>(k30Days) == 0,
                "A5R2-6: 30-day timeout must disable 32-bit long CURLOPT_TIMEOUT_MS");
        require(nodetool::net::detail::curlTimeoutOptionMs<std::int32_t>(kInt32MaxMs) == std::numeric_limits<std::int32_t>::max(),
                "A5R2-6: INT32_MAX ms must still pass through on 32-bit long");
        require(nodetool::net::detail::curlTimeoutOptionMs<std::int64_t>(k30Days) ==
                    std::chrono::duration_cast<std::chrono::milliseconds>(k30Days).count(),
                "A5R2-6: 30-day timeout fits in 64-bit long");
        require(nodetool::net::detail::curlTimeoutOptionMs<std::int64_t>(std::chrono::milliseconds::max()) == 0,
                "A5R2-6: milliseconds::max() must disable CURLOPT_TIMEOUT_MS");
        require(nodetool::net::detail::curlTimeoutOptionMs<std::int32_t>(0ms) == 0,
                "A5R2-6: zero timeout must map to 0");
    }

    LoopbackServer server;
    Client client(ClientOptions{.maxConcurrent = 1});

    Request blocker;
    blocker.url = server.origin() + "/gate";
    blocker.timeout = 10s;
    auto blockerOp = client.send(std::move(blocker));
    require(server.waitGateEntered(3000ms), "A5R-4: blocker never entered gate");

    // 30 days = 2,592,000,000 ms > INT32_MAX (2,147,483,647 ms).
    Request queued;
    queued.url = server.origin() + "/echo";
    queued.deadline = Clock::now() + std::chrono::hours(24 * 30);
    auto queuedOp = client.send(std::move(queued));

    auto cpuTimeMs = []() -> double {
#ifdef _WIN32
        FILETIME creation{};
        FILETIME exit{};
        FILETIME kernel{};
        FILETIME user{};
        if (!::GetProcessTimes(::GetCurrentProcess(), &creation, &exit, &kernel, &user)) {
            throw std::runtime_error("A5R2-9: GetProcessTimes failed");
        }
        auto fileTimeToU64 = [](const FILETIME& ft) noexcept -> std::uint64_t {
            return (static_cast<std::uint64_t>(ft.dwHighDateTime) << 32U) |
                   static_cast<std::uint64_t>(ft.dwLowDateTime);
        };
        const std::uint64_t total100Ns = fileTimeToU64(kernel) + fileTimeToU64(user);
        return static_cast<double>(total100Ns) / 10000.0;
#else
        rusage ru{};
        if (::getrusage(RUSAGE_SELF, &ru) != 0) {
            return 0.0;
        }
        const double userMs = static_cast<double>(ru.ru_utime.tv_sec) * 1000.0 +
                              static_cast<double>(ru.ru_utime.tv_usec) / 1000.0;
        const double sysMs = static_cast<double>(ru.ru_stime.tv_sec) * 1000.0 +
                             static_cast<double>(ru.ru_stime.tv_usec) / 1000.0;
        return userMs + sysMs;
#endif
    };

    const double cpuBefore = cpuTimeMs();
    std::this_thread::sleep_for(300ms);
    const double cpuDeltaMs = cpuTimeMs() - cpuBefore;
    require(cpuDeltaMs < 150.0,
            "A5R-4: worker busy-looped on 30-day queued deadline (cpuDeltaMs=" + std::to_string(cpuDeltaMs) + ")");

    server.releaseGate();
    auto blockerRes = std::move(blockerOp).wait();
    auto queuedRes = std::move(queuedOp).wait();
    require(blockerRes.has_value() && blockerRes.value().head.status == 200, "A5R-4: blocker failed");
    require(queuedRes.has_value() && queuedRes.value().head.status == 200, "A5R-4: 30-day queued request failed");

    std::cout << "queued_long_deadline_no_busyloop ok (cpuMs=" << cpuDeltaMs << ")\n";
}

// A5R3 closure tests covering A5R3-2, A5R3-3, A5R3-4, A5R3-5, A5R3-6, A5R3-7,
// A5R3-8, A5R3-9, A5R3-13, and A5R3-14.
void testA5R3Closure() {
    // 1) A5R3-14: saturatingDeadline handles negative steady_clock ticks and sub-ms remainders accurately.
    {
        const auto minTp = Clock::time_point::min();
        const auto negOne = Clock::time_point{Clock::duration{-1}};
        require(nodetool::net::detail::saturatingDeadline(minTp, 1ms) == minTp + 1ms,
                "A5R3-14: minTp + 1ms must not overflow or saturate");
        require(nodetool::net::detail::saturatingDeadline(negOne, 1ms) == negOne + 1ms,
                "A5R3-14: negative tick + 1ms must equal exact sum");
        require(nodetool::net::detail::saturatingDeadline(minTp, std::chrono::milliseconds::max()) ==
                    Clock::time_point::max(),
                "A5R3-14: minTp + milliseconds::max() must saturate at time_point::max()");
        if constexpr (std::chrono::steady_clock::period::den > 1000) {
            const auto oneAndHalfMsLeft = Clock::time_point::max() - std::chrono::microseconds{1500};
            const auto after1ms = nodetool::net::detail::saturatingDeadline(oneAndHalfMsLeft, 1ms);
            require(after1ms == Clock::time_point::max() - std::chrono::microseconds{500},
                    "A5R3-14: sub-ms remainder must not saturate prematurely on +1ms");
            const auto after2ms = nodetool::net::detail::saturatingDeadline(oneAndHalfMsLeft, 2ms);
            require(after2ms == Clock::time_point::max(),
                    "A5R3-14: +2ms with 1.5ms remaining must saturate at max()");
        }
        const auto exact1msLeft = Clock::time_point::max() - 1ms;
        require(nodetool::net::detail::saturatingDeadline(exact1msLeft, 1ms) == Clock::time_point::max(),
                "A5R3-14: exact 1ms remaining + 1ms must equal max()");
        // Cross from INT64_MIN into positive ticks without signed overflow (10^13 ms = 10^19 ns on ns clock).
        if constexpr (std::is_same_v<Clock::duration, std::chrono::nanoseconds>) {
            constexpr std::int64_t kTenTrillionMs = 10'000'000'000'000LL;
            const auto crossed =
                nodetool::net::detail::saturatingDeadline(minTp, std::chrono::milliseconds{kTenTrillionMs});
            require(crossed > Clock::time_point{} && crossed < Clock::time_point::max(),
                    "A5R3-14: crossing from min() into positive ticks must not saturate or wrap");
        }
    }

    // 2) A5R3-6: mergeOverflowTimeoutDeadline tightens time_point::max() and longer deadlines.
    {
        const auto now = Clock::now();
        constexpr auto k30Days = std::chrono::hours(24 * 30);
        constexpr auto k60Days = std::chrono::hours(24 * 60);
        constexpr auto k10Days = std::chrono::hours(24 * 10);
        require(nodetool::net::detail::mergeOverflowTimeoutDeadline(std::nullopt, now, k30Days) == now + k30Days,
                "A5R3-6: nullopt deadline should adopt 30-day timeout");
        require(nodetool::net::detail::mergeOverflowTimeoutDeadline(Clock::time_point::max(), now, k30Days) ==
                    now + k30Days,
                "A5R3-6: time_point::max() deadline must tighten to 30-day timeout");
        require(nodetool::net::detail::mergeOverflowTimeoutDeadline(now + k60Days, now, k30Days) == now + k30Days,
                "A5R3-6: 60-day deadline must tighten to 30-day timeout");
        require(nodetool::net::detail::mergeOverflowTimeoutDeadline(now + k10Days, now, k30Days) == now + k10Days,
                "A5R3-6: shorter 10-day deadline must remain preserved");
    }

    // 3) A5R3-7: clampConnectTimeoutOptionMs clamps positive durations to [1, max] (never 0 / 300s default).
    {
        constexpr auto k30Days = std::chrono::hours(24 * 30);
        require(nodetool::net::detail::clampConnectTimeoutOptionMs<std::int32_t>(0ms) == 0,
                "A5R3-7: 0ms connectTimeout maps to 0");
        require(nodetool::net::detail::clampConnectTimeoutOptionMs<std::int32_t>(std::chrono::milliseconds{-5}) == 0,
                "A5R3-7: negative connectTimeout maps to 0");
        require(nodetool::net::detail::clampConnectTimeoutOptionMs<std::int32_t>(1ms) == 1,
                "A5R3-7: 1ms connectTimeout maps to 1");
        require(nodetool::net::detail::clampConnectTimeoutOptionMs<std::int32_t>(k30Days) ==
                    std::numeric_limits<std::int32_t>::max(),
                "A5R3-7: 30-day connectTimeout on 32-bit long must clamp to INT32_MAX, not 0");
        require(nodetool::net::detail::clampConnectTimeoutOptionMs<std::int64_t>(std::chrono::milliseconds::max()) ==
                    std::numeric_limits<std::int64_t>::max(),
                "A5R3-7: milliseconds::max() connectTimeout must clamp to INT64_MAX, not 0");

        LoopbackServer server;
        Client client;
        Request req;
        req.url = server.origin() + "/echo";
        req.connectTimeout = std::chrono::milliseconds::max();
        req.timeout = std::chrono::milliseconds::max();
        req.deadline = Clock::time_point::max();
        auto res = client.send(std::move(req)).wait();
        require(res.has_value() && res.value().head.status == 200,
                "A5R3-7: HTTP send with milliseconds::max() connectTimeout failed: " +
                    (res ? "" : res.error().message));
    }

    // 4) A5R3-13: curl_slist_append failure on CURLOPT_RESOLVE fails cleanly with Errc::Internal and zero leaks.
    {
        LoopbackServer server;
        nodetool::net::detail::ClientTestHooks hooks;
        hooks.resolveEntries = {
            "resolve-a.test:" + std::to_string(server.port()) + ":127.0.0.1",
            "resolve-b.test:" + std::to_string(server.port()) + ":127.0.0.1",
        };
        hooks.failResolveAppend = true;
        Client client = nodetool::net::detail::makeClientWithTestHooksForTest(ClientOptions{}, std::move(hooks));
        Request req;
        req.url = "http://resolve-a.test:" + std::to_string(server.port()) + "/echo";
        auto res = client.send(std::move(req)).wait();
        require(!res.has_value() && res.error().code == Errc::Internal,
                "A5R3-13: expected Errc::Internal when CURLOPT_RESOLVE curl_slist_append fails");
    }

    // 5) A5R3-3: Pinned exchange completion after bodyReader std::bad_alloc in BOTH Step 1 and Step 2.
    {
        LoopbackServer server;
        Client client;
        // 5a) Step 1 (Probe) bodyReader throws std::bad_alloc.
        {
            Request probe;
            probe.method = "POST";
            probe.url = server.origin() + "/echo";
            probe.contentLength = 16U;
            probe.bodyReader = [](std::span<std::byte>, StreamControl) -> BodyReadResult {
                throw std::bad_alloc();
            };
            bool step2Called = false;
            auto res = client.pinnedExchange(
                                 std::move(probe),
                                 [&](const Response&) -> Result<Request> {
                                     step2Called = true;
                                     return Error{Errc::Internal, "unexpected", {}, false};
                                 })
                           .wait();
            require(!res.has_value() && res.error().code == Errc::Internal,
                    "A5R3-3: pinned Step 1 bad_alloc must fail with Errc::Internal");
            require(!step2Called, "A5R3-3: Step 2 builder must not run after Step 1 bad_alloc");
        }
        // 5b) Step 2 (FollowUp) bodyReader throws std::bad_alloc.
        {
            Request probe;
            probe.url = server.origin() + "/echo";
            auto res = client.pinnedExchange(
                                 std::move(probe),
                                 [&](const Response&) -> Result<Request> {
                                     Request step2;
                                     step2.method = "POST";
                                     step2.url = server.origin() + "/echo";
                                     step2.contentLength = 16U;
                                     step2.bodyReader = [](std::span<std::byte>, StreamControl) -> BodyReadResult {
                                         throw std::bad_alloc();
                                     };
                                     return step2;
                                 })
                           .wait();
            require(!res.has_value() && res.error().code == Errc::Internal,
                    "A5R3-3: pinned Step 2 bad_alloc must fail with Errc::Internal");
        }
        // Verify client remains healthy afterwards.
        Request after;
        after.url = server.origin() + "/echo";
        auto afterRes = client.send(std::move(after)).wait();
        require(afterRes.has_value() && afterRes.value().head.status == 200,
                "A5R3-3: client unhealthy after pinned bad_alloc");
    }

    // 6) A5R3-4: Failed onPinnedSocket insertion causes curl_multi_socket_action error;
    //    both timer-action (call 1) and socket-action (call 2) paths fail promptly instead of hanging.
    for (int failOnCall : {1, 2}) {
        LoopbackServer server;
        nodetool::net::detail::ClientTestHooks hooks;
        hooks.failPinnedSocketInsertOnCall = failOnCall;
        Client client = nodetool::net::detail::makeClientWithTestHooksForTest(ClientOptions{}, std::move(hooks));
        Request probe;
        probe.url = server.origin() + "/echo";
        const auto start = Clock::now();
        auto res = client.pinnedExchange(
                             std::move(probe),
                             [&](const Response&) -> Result<Request> {
                                 Request step2;
                                 step2.url = server.origin() + "/echo";
                                 return step2;
                             })
                       .wait();
        const double tookMs = elapsedMs(Clock::now() - start);
        require(!res.has_value() && res.error().code == Errc::Internal,
                "A5R3-4 (call=" + std::to_string(failOnCall) + "): expected Errc::Internal");
        require(tookMs < 2000.0,
                "A5R3-4 (call=" + std::to_string(failOnCall) + "): pinned transfer hung (" + std::to_string(tookMs) +
                    " ms)");
    }

    // 7) A5R3-2 & A5R3-5: Shutdown racing with curl_multi rebuild after terminal poll failure
    //    must drain and cancel every queued operation (never strand Op::wait()).
    {
        LoopbackServer server;
        auto mode = std::make_shared<std::atomic<int>>(0);
        auto inRebuildMu = std::make_shared<std::mutex>();
        auto inRebuildCv = std::make_shared<std::condition_variable>();
        auto enteredRebuild = std::make_shared<bool>(false);
        auto releaseRebuild = std::make_shared<bool>(false);

        nodetool::net::detail::ClientTestHooks hooks;
        hooks.pollHook = [mode]() -> std::optional<nodetool::net::detail::MultiPollStatus> {
            if (mode->load(std::memory_order_acquire) == 1) {
                return nodetool::net::detail::MultiPollStatus::TerminalError;
            }
            return std::nullopt;
        };
        hooks.onBeforeMultiRebuild = [inRebuildMu, inRebuildCv, enteredRebuild, releaseRebuild]() {
            std::unique_lock lock(*inRebuildMu);
            *enteredRebuild = true;
            inRebuildCv->notify_all();
            (void)inRebuildCv->wait_for(lock, 3s, [&] { return *releaseRebuild; });
        };

        Client client =
            nodetool::net::detail::makeClientWithTestHooksForTest(ClientOptions{.maxConcurrent = 1}, std::move(hooks));

        Request activeReq;
        activeReq.url = server.origin() + "/gate";
        auto activeOp = client.send(std::move(activeReq));
        require(server.waitGateEntered(3000ms), "A5R3-2: active transfer never entered gate");

        // Queue two pending transfers behind the active slot.
        Request q1;
        q1.url = server.origin() + "/echo";
        auto q1Op = client.send(std::move(q1));
        Request q2;
        q2.url = server.origin() + "/echo";
        auto q2Op = client.send(std::move(q2));

        // Trigger terminal poll failure so active fails and worker enters multi rebuild with pending queued.
        mode->store(1, std::memory_order_release);
        {
            std::unique_lock lock(*inRebuildMu);
            require(inRebuildCv->wait_for(lock, 3s, [&] { return *enteredRebuild; }),
                    "A5R3-2: worker did not enter multi rebuild");
        }

        // Start shutdown from another thread while worker is paused inside rebuild.
        std::atomic<bool> shutdownStarted{false};
        std::atomic<ShutdownStatus> shutdownStatus{ShutdownStatus::TimedOut};
        std::jthread shutdownThread([&] {
            shutdownStarted.store(true, std::memory_order_release);
            shutdownStatus.store(client.shutdown(Clock::now() + 3s), std::memory_order_release);
        });
        while (!shutdownStarted.load(std::memory_order_acquire)) {
            std::this_thread::yield();
        }
        // Give shutdown() a brief moment to set state->stopping before releasing the rebuild hook.
        std::this_thread::sleep_for(30ms);
        {
            std::lock_guard lock(*inRebuildMu);
            *releaseRebuild = true;
        }
        inRebuildCv->notify_all();

        server.releaseGate();
        auto activeRes = std::move(activeOp).wait();
        auto q1Res = std::move(q1Op).wait();
        auto q2Res = std::move(q2Op).wait();
        shutdownThread.join();

        require(!activeRes.has_value() && activeRes.error().code == Errc::Offline,
                "A5R3-2: active transfer should fail with Offline on terminal poll error");
        require(!q1Res.has_value() && q1Res.error().code == Errc::Cancelled,
                "A5R3-2: queued transfer #1 must fail with Cancelled during rebuild shutdown race");
        require(!q2Res.has_value() && q2Res.error().code == Errc::Cancelled,
                "A5R3-2: queued transfer #2 must fail with Cancelled during rebuild shutdown race");
        require(shutdownStatus.load(std::memory_order_acquire) == ShutdownStatus::Complete,
                "A5R3-2: client.shutdown() did not complete");
    }

    // 8) A5R3-8: Idle terminal poll error waits on queueCv without rebuilding; repeated broken
    //    poll failures across queued work bound consecutive rebuilds without busy-spinning.
    {
        auto pollCalls = std::make_shared<std::atomic<int>>(0);
        auto rebuildCalls = std::make_shared<std::atomic<int>>(0);
        nodetool::net::detail::ClientTestHooks hooks;
        hooks.pollHook = [pollCalls]() -> std::optional<nodetool::net::detail::MultiPollStatus> {
            pollCalls->fetch_add(1, std::memory_order_relaxed);
            return nodetool::net::detail::MultiPollStatus::TerminalError;
        };
        hooks.onBeforeMultiRebuild = [rebuildCalls]() {
            rebuildCalls->fetch_add(1, std::memory_order_relaxed);
        };

        Client idleClient = nodetool::net::detail::makeClientWithTestHooksForTest(ClientOptions{}, std::move(hooks));
        std::this_thread::sleep_for(150ms);
        require(pollCalls->load(std::memory_order_relaxed) == 1,
                "A5R3-8: idle worker must not spin calling curl_multi_poll after terminal error (calls=" +
                    std::to_string(pollCalls->load()) + ")");
        require(rebuildCalls->load(std::memory_order_relaxed) == 0,
                "A5R3-8: idle worker must not rebuild curl_multi with zero work (rebuilds=" +
                    std::to_string(rebuildCalls->load()) + ")");
        require(idleClient.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete,
                "A5R3-8: idle client shutdown failed");
        require(rebuildCalls->load(std::memory_order_relaxed) == 0,
                "A5R3-8: shutdown from idle wait must not rebuild curl_multi");
    }
    {
        LoopbackServer server;
        auto rebuildCalls = std::make_shared<std::atomic<int>>(0);
        nodetool::net::detail::ClientTestHooks hooks;
        hooks.pollHook = []() -> std::optional<nodetool::net::detail::MultiPollStatus> {
            return nodetool::net::detail::MultiPollStatus::TerminalError;
        };
        hooks.onBeforeMultiRebuild = [rebuildCalls]() {
            rebuildCalls->fetch_add(1, std::memory_order_relaxed);
        };
        Client brokenClient =
            nodetool::net::detail::makeClientWithTestHooksForTest(ClientOptions{.maxConcurrent = 1}, std::move(hooks));
        std::vector<Op<Response>> ops;
        ops.reserve(12U);
        for (int i = 0; i < 12; ++i) {
            Request r;
            r.url = server.origin() + "/stall";
            ops.push_back(brokenClient.send(std::move(r)));
        }
        for (auto& op : ops) {
            auto r = std::move(op).wait();
            require(!r.has_value() && (r.error().code == Errc::Offline || r.error().code == Errc::Cancelled),
                    "A5R3-8: broken poll client must fail queued ops promptly");
        }
        require(rebuildCalls->load(std::memory_order_relaxed) <= 9,
                "A5R3-8: consecutive rebuilds were not bounded (" + std::to_string(rebuildCalls->load()) + ")");
        require(brokenClient.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete,
                "A5R3-8: broken client shutdown failed");
    }

    // 9) A5R3-9: Terminal poll failure while Close reply is blocked on POLLOUT reports
    //    Errc::Offline for peer Close (not clean onClose), while preserving any pending protocol error.
    {
        LoopbackWsServer wsServer;
        constexpr std::size_t kBigSize = std::size_t{4} * 1024U * 1024U;
        std::vector<std::byte> bigPayload(kBigSize, std::byte{0x5AU});

        // 9a) Valid peer Close blocked on POLLOUT -> terminal poll failure must deliver Errc::Offline.
        {
            auto injectTerminal = std::make_shared<std::atomic<bool>>(false);
            std::mutex mu;
            std::condition_variable cv;
            bool opened = false;
            bool closed = false;
            std::optional<Error> gotErr;

            WsRequest req;
            req.url = wsServer.wsOrigin() + "/ws/close-stalled-reply";
            req.maxSendQueueBytes = std::size_t{16} * 1024U * 1024U;
            WsHandlers handlers;
            handlers.onOpen = [&](const ResponseHead&) {
                {
                    std::lock_guard lock(mu);
                    opened = true;
                }
                cv.notify_all();
            };
            handlers.onClose = [&](std::uint16_t, std::string) {
                {
                    std::lock_guard lock(mu);
                    closed = true;
                }
                cv.notify_all();
            };
            handlers.onError = [&](Error err) {
                {
                    std::lock_guard lock(mu);
                    gotErr = std::move(err);
                }
                cv.notify_all();
            };

            auto ws = nodetool::net::detail::connectWebSocketWithPollHookForTest(
                std::move(req), std::move(handlers),
                [injectTerminal]() -> std::optional<nodetool::net::detail::MultiPollStatus> {
                    if (injectTerminal->load(std::memory_order_acquire)) {
                        return nodetool::net::detail::MultiPollStatus::TerminalError;
                    }
                    return std::nullopt;
                });

            {
                std::unique_lock lock(mu);
                require(cv.wait_for(lock, 3s, [&] { return opened || gotErr.has_value(); }),
                        "A5R3-9a: WS open timed out");
                require(opened && !gotErr.has_value(), "A5R3-9a: WS open failed");
            }
            require(ws.sendText("go").has_value(), "A5R3-9a: send go failed");
            require(ws.sendBinary(bigPayload).has_value(), "A5R3-9a: send big binary failed");

            // Wait until peer Close triggers beginQueuedCloseDrain (marking state->closed = true).
            const auto waitDrainDeadline = Clock::now() + 3s;
            while (Clock::now() < waitDrainDeadline) {
                if (!ws.sendText("probe").has_value()) {
                    break;
                }
                std::this_thread::sleep_for(10ms);
            }
            injectTerminal->store(true, std::memory_order_release);

            {
                std::unique_lock lock(mu);
                require(cv.wait_for(lock, 3s, [&] { return closed || gotErr.has_value(); }),
                        "A5R3-9a: timed out waiting for terminal callback");
                require(!closed, "A5R3-9a: must NOT deliver clean peer onClose when poll failed before Close reply");
                require(gotErr.has_value() && gotErr->code == Errc::Offline,
                        "A5R3-9a: expected Errc::Offline on terminal poll failure during Close reply");
            }
            require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A5R3-9a: WS shutdown failed");
        }

        // 9b) Malformed peer frame (pending protocol error) blocked on POLLOUT -> preserves Errc::Corrupt.
        {
            auto injectTerminal = std::make_shared<std::atomic<bool>>(false);
            std::mutex mu;
            std::condition_variable cv;
            bool opened = false;
            bool closed = false;
            std::optional<Error> gotErr;

            WsRequest req;
            req.url = wsServer.wsOrigin() + "/ws/bad-frame-stalled-reply";
            req.maxSendQueueBytes = std::size_t{16} * 1024U * 1024U;
            WsHandlers handlers;
            handlers.onOpen = [&](const ResponseHead&) {
                {
                    std::lock_guard lock(mu);
                    opened = true;
                }
                cv.notify_all();
            };
            handlers.onClose = [&](std::uint16_t, std::string) {
                {
                    std::lock_guard lock(mu);
                    closed = true;
                }
                cv.notify_all();
            };
            handlers.onError = [&](Error err) {
                {
                    std::lock_guard lock(mu);
                    gotErr = std::move(err);
                }
                cv.notify_all();
            };

            auto ws = nodetool::net::detail::connectWebSocketWithPollHookForTest(
                std::move(req), std::move(handlers),
                [injectTerminal]() -> std::optional<nodetool::net::detail::MultiPollStatus> {
                    if (injectTerminal->load(std::memory_order_acquire)) {
                        return nodetool::net::detail::MultiPollStatus::TerminalError;
                    }
                    return std::nullopt;
                });

            {
                std::unique_lock lock(mu);
                require(cv.wait_for(lock, 3s, [&] { return opened || gotErr.has_value(); }),
                        "A5R3-9b: WS open timed out");
                require(opened && !gotErr.has_value(), "A5R3-9b: WS open failed");
            }
            require(ws.sendText("go").has_value(), "A5R3-9b: send go failed");
            require(ws.sendBinary(bigPayload).has_value(), "A5R3-9b: send big binary failed");

            const auto waitDrainDeadline = Clock::now() + 3s;
            while (Clock::now() < waitDrainDeadline) {
                if (!ws.sendText("probe").has_value()) {
                    break;
                }
                std::this_thread::sleep_for(10ms);
            }
            injectTerminal->store(true, std::memory_order_release);

            {
                std::unique_lock lock(mu);
                require(cv.wait_for(lock, 3s, [&] { return closed || gotErr.has_value(); }),
                        "A5R3-9b: timed out waiting for terminal callback");
                require(!closed, "A5R3-9b: must NOT deliver onClose on protocol error");
                require(gotErr.has_value() && gotErr->code == Errc::Corrupt,
                        "A5R3-9b: expected pending protocol error Errc::Corrupt to be preserved");
            }
            require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "A5R3-9b: WS shutdown failed");
        }
    }

    std::cout << "a5r3_closure ok\n";
}

}  // namespace

// A shutdown that timed out leaves the destructor bounded: it detaches the
// stalled worker instead of waiting for it without a deadline.
void testWsDestructorAfterTimedOutShutdown() {
    LoopbackWsServer server;
    struct Gate {
        std::mutex mu;
        std::condition_variable cv;
        bool stall = false;
        bool stalled = false;
    };
    auto gate = std::make_shared<Gate>();
    std::mutex mu;
    std::condition_variable cv;
    bool opened = false;
    WsRequest req;
    req.url = server.wsOrigin() + "/ws/echo";
    WsHandlers handlers;
    handlers.onOpen = [&](const ResponseHead&) {
        {
            std::lock_guard lock(mu);
            opened = true;
        }
        cv.notify_all();
    };
    auto ws = std::make_unique<WebSocket>(nodetool::net::detail::connectWebSocketWithPollHookForTest(
        std::move(req), std::move(handlers), [gate]() -> std::optional<nodetool::net::detail::MultiPollStatus> {
            std::unique_lock lock(gate->mu);
            if (gate->stall) {
                gate->stalled = true;
                gate->cv.notify_all();
                gate->cv.wait(lock, [&] { return !gate->stall; });
            }
            return std::nullopt;
        }));
    {
        std::unique_lock lock(mu);
        require(cv.wait_for(lock, 3s, [&] { return opened; }), "ws open timed out");
    }
    {
        std::unique_lock lock(gate->mu);
        gate->stall = true;
        require(gate->cv.wait_for(lock, 3s, [&] { return gate->stalled; }), "worker did not stall");
    }
    require(ws->shutdown(Clock::now() + 50ms) == ShutdownStatus::TimedOut, "stalled shutdown did not time out");
    std::jthread release([gate] {
        std::this_thread::sleep_for(1500ms);
        {
            std::lock_guard lock(gate->mu);
            gate->stall = false;
        }
        gate->cv.notify_all();
    });
    const auto begin = Clock::now();
    ws.reset();
    require(Clock::now() - begin < 500ms, "destructor waited for a stalled worker after a timed-out shutdown");
}

// NET-1: Cross-origin redirect bounce (A -> B -> A) must never re-attach credentials,
// placeholder secrets, or rule-injected headers on the return hop to A.
void testRedirectBounceCredentials() {
    // 1) With EgressPolicy (placeholder auth, rule-declared credential header, and injected secret header).
    {
        LoopbackServer serverA;
        LoopbackServer serverB;

        OriginRule ruleA;
        ruleA.id = "origin-a";
        ruleA.origins = {serverA.origin()};
        ruleA.secretName = "ORIGIN_A_SECRET";
        ruleA.authHeaders = {"authorization", "x-vendor-cred"};
        ruleA.keyPlaceholder = std::string(kKeyPlaceholder);
        ruleA.injectedHeaders = {
            InjectedHeader{.name = "X-Injected-Secret", .secretName = "ORIGIN_A_INJECTED", .valuePrefix = "tok="},
        };

        OriginRule ruleB;
        ruleB.id = "origin-b";
        ruleB.origins = {serverB.origin()};

        auto policy = EgressPolicy::allowlist({ruleA, ruleB});
        policy->setSecret("ORIGIN_A_SECRET", "sk-origin-a-placeholder-secret");
        policy->setSecret("ORIGIN_A_INJECTED", "sk-origin-a-injected-secret");

        Client client(ClientOptions{.egress = policy});
        Request req;
        req.url = serverA.origin() + "/redirect-to?url=" + serverB.origin() + "/redirect-to?url=" + serverA.origin() +
                  "/echo";
        req.headers = {
            {"Authorization", "Bearer " + std::string(kKeyPlaceholder)},
            {"X-Vendor-Cred", "caller-custom-secret"},
            {"X-Safe-Header", "keep-me"},
        };
        auto res = client.send(std::move(req)).wait();
        require(res.has_value() && res.value().head.status == 200,
                "NET-1 egress bounce failed: " + (res ? "" : res.error().message));

        const auto aReqs = serverA.requests();
        require(aReqs.size() == 2, "NET-1 expected 2 requests to serverA (initial + bounce)");
        require(aReqs[0].header("authorization") == std::optional<std::string>("Bearer sk-origin-a-placeholder-secret"),
                "NET-1 initial hop to A did not receive substituted secret");
        require(aReqs[0].header("x-vendor-cred") == std::optional<std::string>("caller-custom-secret"),
                "NET-1 initial hop to A did not receive caller credential header");
        require(aReqs[0].header("x-injected-secret") == std::optional<std::string>("tok=sk-origin-a-injected-secret"),
                "NET-1 initial hop to A did not receive injected secret");

        const auto bReqs = serverB.requests();
        require(bReqs.size() == 1, "NET-1 expected 1 request to serverB");
        require(!bReqs[0].header("authorization").has_value(), "NET-1 leaked Authorization to B");
        require(!bReqs[0].header("x-vendor-cred").has_value(), "NET-1 leaked X-Vendor-Cred to B");
        require(!bReqs[0].header("x-injected-secret").has_value(), "NET-1 leaked injected secret to B");
        require(bReqs[0].header("x-safe-header") == std::optional<std::string>("keep-me"),
                "NET-1 dropped safe header on B");

        // Bounce back to A must remain credential-free.
        require(!aReqs[1].header("authorization").has_value(),
                "NET-1 bounce A->B->A re-attached Authorization header");
        require(!aReqs[1].header("x-vendor-cred").has_value(),
                "NET-1 bounce A->B->A re-attached rule credential header");
        require(!aReqs[1].header("x-injected-secret").has_value(),
                "NET-1 bounce A->B->A re-injected rule secret header");
        require(aReqs[1].header("x-safe-header") == std::optional<std::string>("keep-me"),
                "NET-1 dropped safe header on bounce back to A");
    }

    // 2) Without EgressPolicy (default Client path).
    {
        LoopbackServer serverA;
        LoopbackServer serverB;
        Client client;
        Request req;
        req.url = serverA.origin() + "/redirect-to?url=" + serverB.origin() + "/redirect-to?url=" + serverA.origin() +
                  "/echo";
        req.headers = {
            {"Authorization", "Bearer raw-caller-token"},
            {"Cookie", "session=secret-cookie"},
            {"X-Safe-Header", "keep-me"},
        };
        auto res = client.send(std::move(req)).wait();
        require(res.has_value() && res.value().head.status == 200,
                "NET-1 default client bounce failed: " + (res ? "" : res.error().message));

        const auto aReqs = serverA.requests();
        require(aReqs.size() == 2, "NET-1 default expected 2 requests to serverA");
        require(aReqs[0].header("authorization") == std::optional<std::string>("Bearer raw-caller-token"),
                "NET-1 default initial hop missing Authorization");
        require(aReqs[0].header("cookie") == std::optional<std::string>("session=secret-cookie"),
                "NET-1 default initial hop missing Cookie");
        require(!aReqs[1].header("authorization").has_value(),
                "NET-1 default bounce A->B->A re-attached Authorization");
        require(!aReqs[1].header("cookie").has_value(),
                "NET-1 default bounce A->B->A re-attached Cookie");
        require(aReqs[1].header("x-safe-header") == std::optional<std::string>("keep-me"),
                "NET-1 default dropped safe header on bounce");
    }
    std::cout << "redirect_bounce_credentials ok\n";
}

// NET-7: WebSocket heartbeat must time out stalled peers that never answer Ping,
// while staying healthy when peers reply with Pong.
void testWsHeartbeatPongTimeout() {
    LoopbackWsServer server;

    // 1) Silent peer ignores Ping -> fails promptly with retryable Errc::Timeout.
    {
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        std::optional<Error> err;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/close-silent";
        req.pingInterval = 40ms;
        req.pongTimeout = 60ms;

        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            std::lock_guard lock(mu);
            opened = true;
            cv.notify_all();
        };
        handlers.onError = [&](Error e) {
            std::lock_guard lock(mu);
            err = std::move(e);
            cv.notify_all();
        };

        const auto start = Clock::now();
        auto ws = WebSocket::connect(std::move(req), std::move(handlers));
        std::optional<Error> receivedErr;
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened; }), "NET-7 silent ws did not open");
            require(cv.wait_for(lock, 2s, [&] { return err.has_value(); }),
                    "NET-7 stalled WebSocket never timed out on missing Pong");
            receivedErr = err;
        }
        const double tookMs = elapsedMs(Clock::now() - start);
        if (!receivedErr.has_value()) {
            throw std::runtime_error("NET-7 stalled WebSocket never timed out on missing Pong");
        }
        require(receivedErr->code == Errc::Timeout && receivedErr->retryable,
                "NET-7 expected retryable Errc::Timeout, got: " + receivedErr->message);
        require(tookMs < 1500.0, "NET-7 pong timeout took too long: " + std::to_string(tookMs) + " ms");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "NET-7 silent ws shutdown failed");
    }

    // 2) Live peer replies with Pong -> stays connected across multiple ping intervals.
    {
        std::mutex mu;
        std::condition_variable cv;
        bool opened = false;
        std::optional<Error> err;
        std::string echoed;

        WsRequest req;
        req.url = server.wsOrigin() + "/ws/echo";
        req.pingInterval = 35ms;
        req.pongTimeout = 70ms;

        WsHandlers handlers;
        handlers.onOpen = [&](const ResponseHead&) {
            std::lock_guard lock(mu);
            opened = true;
            cv.notify_all();
        };
        handlers.onMessage = [&](WsMessage msg) {
            std::lock_guard lock(mu);
            echoed.assign(reinterpret_cast<const char*>(msg.payload.view().data()), msg.payload.size());
            cv.notify_all();
        };
        handlers.onError = [&](Error e) {
            std::lock_guard lock(mu);
            err = std::move(e);
            cv.notify_all();
        };

        auto ws = WebSocket::connect(std::move(req), std::move(handlers));
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 3s, [&] { return opened; }), "NET-7 live ws did not open");
        }
        // Let multiple ping/pong cycles complete.
        std::this_thread::sleep_for(180ms);
        require(ws.sendText("alive").has_value(), "NET-7 live ws send failed after heartbeats");
        {
            std::unique_lock lock(mu);
            require(cv.wait_for(lock, 2s, [&] { return !echoed.empty() || err.has_value(); }),
                    "NET-7 live ws did not echo after heartbeats");
        }
        require(!err.has_value(), "NET-7 live ws errored despite Pongs: " + (err ? err->message : ""));
        require(echoed == "alive", "NET-7 live ws echo mismatch");
        require(ws.shutdown(Clock::now() + 2s) == ShutdownStatus::Complete, "NET-7 live ws shutdown failed");
    }

    std::cout << "ws_heartbeat_pong_timeout ok\n";
}

int main(int argc, char** argv) {
    try {
        [[maybe_unused]] WinsockGuard winsock;
        const std::string filter = argc > 1 ? argv[1] : "all";
        auto run = [&](std::string_view name, auto fn) {
            if (filter == "all" || filter == name) {
                fn();
            }
        };
        run("buffered_get_post", testBufferedGetPost);
        run("timeouts", testTimeouts);
        run("streaming_response", testStreamingResponse);
        run("streaming_request", testStreamingRequest);
        run("backpressure", testBackpressure);
        run("cancel_stop_token", testCancelStopToken);
        run("cancel_task", testCancelTask);
        run("cancel_queued", testCancelQueued);
        run("egress_policy", testEgressPolicy);
        run("egress_ip_table", testEgressIpTable);
        run("auth_injection", testAuthInjection);
        run("priority_order", testPriorityOrder);
        run("shutdown_inflight", testShutdownInflight);
        run("egress_pool_isolation", testEgressPoolIsolation);
        run("egress_same_rule_cross_origin", testEgressSameRuleCrossOrigin);
        run("egress_scheme_with_url_allowed", testEgressSchemeWithUrlAllowed);
        run("redirect_cross_origin_body", testRedirectCrossOriginBody);
        run("proxy_connect_headers", testProxyConnectHeaders);
        run("keepalive_shutdown_lifetime", testKeepAliveShutdownLifetime);
        run("self_drop_shutdown", testSelfDropShutdown);
        run("small_stream_buffer_bound", testSmallStreamBufferBound);
        run("pinned_exchange_happy_path", testPinnedExchangeHappyPath);
        run("pinned_exchange_validation_reject", testPinnedExchangeValidationReject);
        run("pinned_exchange_drop_guard", testPinnedExchangeDropGuard);
        run("pinned_exchange_cancel", testPinnedExchangeCancel);
        run("ws_text_binary_echo", testWsTextBinaryEcho);
        run("ws_fragmented_and_limit", testWsFragmentedAndLimit);
        run("ws_egress_and_auth", testWsEgressAndAuth);
        run("ws_close_and_disconnect", testWsCloseAndDisconnect);
        run("ws_cancel_stop_token", testWsCancelStopToken);
        run("ws_self_drop_and_callback_close", testWsSelfDropAndCallbackClose);
        run("pinned_exchange_egress_step2", testPinnedExchangeEgressStep2);
        run("pinned_exchange_candidate_socket_close", testPinnedExchangeCandidateSocketClose);
        run("pinned_exchange_body_reader_abort", testPinnedExchangeBodyReaderAbort);
        run("ws_host_and_proxy_policy", testWsHostAndProxyPolicy);
        run("ws_upgrade_validation", testWsUpgradeValidation);
        run("ws_throwing_handlers", testWsThrowingHandlers);
        run("ws_protocol_and_utf8_validation", testWsProtocolAndUtf8Validation);
        run("ws_close_timeout_and_queue_bounds", testWsCloseTimeoutAndQueueBounds);
        run("ws_partial_write_order", testWsPartialWriteOrder);
        run("ws_outbound_send_started_and_pong_bound", testWsOutboundSendStartedAndPongBound);
        run("ws_destructor_after_timed_out_shutdown", testWsDestructorAfterTimedOutShutdown);
        run("redirect_body_max_response_bytes", testRedirectBodyMaxResponseBytes);
        run("queued_deadline_expiry", testQueuedDeadlineExpiry);
        run("queued_long_deadline_no_busyloop", testQueuedLongDeadlineNoBusyLoop);
        run("a5r3_closure", testA5R3Closure);
        run("redirect_bounce_credentials", testRedirectBounceCredentials);
        run("ws_heartbeat_pong_timeout", testWsHeartbeatPongTimeout);
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL: " << e.what() << "\n";
        return 1;
    }
}
