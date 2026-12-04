#include "nodetool/net/client.h"
#include "nodetool/net/egress.h"
#include "nodetool/net/websocket.h"

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <cstdlib>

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
    return ::recv(fd, data, len, flags);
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
    ScopedEnvVar(std::string name, std::string value) : m_name(std::move(name)) {
        if (const char* prev = std::getenv(m_name.c_str())) {
            m_previous = prev;
        }
        setEnvVar(m_name.c_str(), value.c_str());
    }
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
};

// Thread-safe loopback HTTP/1.1 test server.
// Owns its listener fd, accept thread, and per-connection worker threads;
// destructor stops accept loop and joins all threads before returning.
class LoopbackServer {
public:
    using Config = ServerConfig;

    explicit LoopbackServer(ServerConfig cfg = {}) : m_config(std::move(cfg)) {
        m_listen = ScopedFd(::socket(AF_INET, SOCK_STREAM, 0));
        require(m_listen.valid(), "loopback server: socket failed");
        int one = 1;
        ::setsockopt(m_listen.get(), SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one), sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        require(::bind(m_listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0,
                "loopback server: bind failed");
        require(::listen(m_listen.get(), 32) == 0, "loopback server: listen failed");
        socklen_t len = sizeof(addr);
        require(::getsockname(m_listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) == 0,
                "loopback server: getsockname failed");
        m_port = ntohs(addr.sin_port);
        m_accept = std::jthread([this](std::stop_token) { acceptLoop(); });
    }

    ~LoopbackServer() {
        m_stop.store(true);
        releaseGate();
        if (m_accept.joinable()) {
            m_accept.join();
        }
        m_listen.reset();
        std::vector<std::jthread> workers;
        {
            std::lock_guard lock(m_mutex);
            workers.swap(m_workers);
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
    int acceptCount() const noexcept { return m_acceptCount.load(std::memory_order_relaxed); }

    std::vector<RecordedRequest> requests() const {
        std::lock_guard lock(m_mutex);
        return m_requests;
    }

    std::optional<Clock::time_point> slowClosedAt() const {
        std::lock_guard lock(m_mutex);
        return m_slowClosedAt;
    }

    bool waitGateEntered(std::chrono::milliseconds timeout) {
        std::unique_lock lock(m_gateMutex);
        return m_gateCv.wait_for(lock, timeout, [&] { return m_gateEntered; });
    }

    void releaseGate() {
        {
            std::lock_guard lock(m_gateMutex);
            m_gateReleased = true;
        }
        m_gateCv.notify_all();
    }

    void resetGate() {
        std::lock_guard lock(m_gateMutex);
        m_gateEntered = false;
        m_gateReleased = false;
    }

private:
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

    static bool recvSome(NativeSocket fd, std::string& buf, const std::atomic<bool>& stop) {
        while (!stop.load()) {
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
                if (!recvSome(fd, buf, m_stop)) {
                    return false;
                }
                lineEnd = buf.find("\r\n");
            }
            const std::string sizeLine = buf.substr(0, lineEnd);
            buf.erase(0, lineEnd + 2);
            const std::size_t chunkSize = std::stoull(sizeLine, nullptr, 16);
            if (chunkSize == 0) {
                while (buf.size() < 2) {
                    if (!recvSome(fd, buf, m_stop)) {
                        return false;
                    }
                }
                buf.erase(0, 2);
                return true;
            }
            while (buf.size() < chunkSize + 2) {
                if (!recvSome(fd, buf, m_stop)) {
                    return false;
                }
            }
            outBody.append(buf.data(), chunkSize);
            buf.erase(0, chunkSize + 2);
        }
    }

    void acceptLoop() {
        while (!m_stop.load()) {
            if (pollNativeSocket(m_listen.get(), POLLIN, 20) <= 0) {
                continue;
            }
            const NativeSocket clientFd = ::accept(m_listen.get(), nullptr, nullptr);
            if (clientFd == kInvalidSocket) {
                return;
            }
            m_acceptCount.fetch_add(1, std::memory_order_relaxed);
            std::lock_guard lock(m_mutex);
            m_workers.emplace_back([this, clientFd](std::stop_token) {
                ScopedFd owned(clientFd);
                serve(owned.get());
            });
        }
    }

    void serve(NativeSocket fd) {
#ifdef SO_NOSIGPIPE
        int one = 1;
        ::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, reinterpret_cast<const char*>(&one), sizeof(one));
#endif
        std::string buf;
        while (!m_stop.load()) {
            auto headerEnd = buf.find("\r\n\r\n");
            while (headerEnd == std::string::npos) {
                if (!recvSome(fd, buf, m_stop)) {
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
                    if (!recvSome(fd, buf, m_stop)) {
                        return;
                    }
                }
                req.body = buf.substr(0, contentLength);
                buf.erase(0, contentLength);
            }
            {
                std::lock_guard lock(m_mutex);
                m_requests.push_back(req);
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
            while (Clock::now() < deadline && !m_stop.load()) {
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
            if (!sendAll(fd, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n")) {
                return false;
            }
            if (!sendChunk(fd, "data: start\n\n")) {
                return false;
            }
            const auto deadline = Clock::now() + 30s;
            while (Clock::now() < deadline && !m_stop.load()) {
                if (!sendChunk(fd, "data: tick\n\n")) {
                    break;
                }
                if (peerClosed(fd, 10)) {
                    break;
                }
            }
            {
                std::lock_guard lock(m_mutex);
                m_slowClosedAt = Clock::now();
            }
            return false;
        }
        if (req.path == "/bulk") {
            std::string header = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: " +
                                 std::to_string(m_config.bulkBytes) + "\r\n\r\n";
            if (!sendAll(fd, header)) {
                return false;
            }
            std::size_t sent = 0;
            std::string block(m_config.bulkChunkSize, '\0');
            while (sent < m_config.bulkBytes && !m_stop.load()) {
                const std::size_t n = std::min(m_config.bulkChunkSize, m_config.bulkBytes - sent);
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
                std::lock_guard lock(m_gateMutex);
                m_gateEntered = true;
            }
            m_gateCv.notify_all();
            {
                std::unique_lock lock(m_gateMutex);
                m_gateCv.wait_for(lock, 10s, [&] { return m_gateReleased || m_stop.load(); });
            }
            return sendFixed(fd, 200, "OK", "text/plain", "gate-open");
        }
        if (req.path == "/redirect-same") {
            return sendFixed(fd, 307, "Temporary Redirect", "text/plain", "", false,
                             "Location: /echo\r\n");
        }
        if (req.path == "/redirect-cross" && !m_config.redirectOrigin.empty()) {
            return sendFixed(fd, 307, "Temporary Redirect", "text/plain", "", false,
                             "Location: " + m_config.redirectOrigin + "/echo\r\n");
        }
        if (req.path == "/redirect-cross-308" && !m_config.redirectOrigin.empty()) {
            return sendFixed(fd, 308, "Permanent Redirect", "text/plain", "", false,
                             "Location: " + m_config.redirectOrigin + "/echo\r\n");
        }
        if (req.path == "/redirect-loop") {
            return sendFixed(fd, 307, "Temporary Redirect", "text/plain", "", false,
                             "Location: /redirect-loop\r\n");
        }
        return sendFixed(fd, 200, "OK", "text/plain", "ok:" + req.path, req.method == "HEAD");
    }

    Config m_config;
    ScopedFd m_listen;
    std::uint16_t m_port = 0;
    std::atomic<int> m_acceptCount{0};
    std::atomic<bool> m_stop{false};
    std::jthread m_accept;

    mutable std::mutex m_mutex;
    std::vector<std::jthread> m_workers;              // guarded by m_mutex
    std::vector<RecordedRequest> m_requests;          // guarded by m_mutex
    std::optional<Clock::time_point> m_slowClosedAt;  // guarded by m_mutex

    std::mutex m_gateMutex;
    std::condition_variable m_gateCv;
    bool m_gateEntered = false;   // guarded by m_gateMutex
    bool m_gateReleased = false;  // guarded by m_gateMutex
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
// Owns its listener socket, accept thread, and per-connection worker threads;
// destructor stops accept loop and joins every thread before returning.
class LoopbackWsServer {
public:
    LoopbackWsServer() {
        m_listen = ScopedFd(::socket(AF_INET, SOCK_STREAM, 0));
        require(m_listen.valid(), "ws server: socket failed");
        int one = 1;
        ::setsockopt(m_listen.get(), SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one), sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        require(::bind(m_listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0,
                "ws server: bind failed");
        require(::listen(m_listen.get(), 32) == 0, "ws server: listen failed");
        socklen_t len = sizeof(addr);
        require(::getsockname(m_listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) == 0,
                "ws server: getsockname failed");
        m_port = ntohs(addr.sin_port);
        m_accept = std::jthread([this](std::stop_token) { acceptLoop(); });
    }

    ~LoopbackWsServer() {
        m_stop.store(true);
        if (m_accept.joinable()) {
            m_accept.join();
        }
        m_listen.reset();
        std::vector<std::jthread> workers;
        {
            std::lock_guard lock(m_mutex);
            workers.swap(m_workers);
        }
        for (auto& w : workers) {
            if (w.joinable()) {
                w.join();
            }
        }
    }

    LoopbackWsServer(const LoopbackWsServer&) = delete;
    LoopbackWsServer& operator=(const LoopbackWsServer&) = delete;

    std::uint16_t port() const noexcept { return m_port; }
    std::string wsOrigin() const { return "ws://127.0.0.1:" + std::to_string(m_port); }
    int acceptCount() const noexcept { return m_acceptCount.load(std::memory_order_relaxed); }

    std::vector<RecordedRequest> upgrades() const {
        std::lock_guard lock(m_mutex);
        return m_upgrades;
    }

    std::vector<std::pair<std::uint16_t, std::string>> receivedCloses() const {
        std::lock_guard lock(m_mutex);
        return m_receivedCloses;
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

    static bool sendWsFrame(NativeSocket fd,
                            bool fin,
                            std::uint8_t opcode,
                            const void* payload,
                            std::size_t len) {
        std::vector<std::uint8_t> hdr;
        hdr.reserve(10);
        hdr.push_back(static_cast<std::uint8_t>((fin ? 0x80U : 0x00U) | (opcode & 0x0FU)));
        if (len < 126U) {
            hdr.push_back(static_cast<std::uint8_t>(len));
        } else if (len <= 0xFFFFU) {
            hdr.push_back(126U);
            hdr.push_back(static_cast<std::uint8_t>((len >> 8U) & 0xFFU));
            hdr.push_back(static_cast<std::uint8_t>(len & 0xFFU));
        } else {
            hdr.push_back(127U);
            const std::uint64_t l64 = static_cast<std::uint64_t>(len);
            for (int shift = 56; shift >= 0; shift -= 8) {
                hdr.push_back(static_cast<std::uint8_t>((l64 >> static_cast<unsigned>(shift)) & 0xFFU));
            }
        }
        if (!sendAll(fd, hdr.data(), hdr.size())) {
            return false;
        }
        if (len > 0 && !sendAll(fd, payload, len)) {
            return false;
        }
        return true;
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

    bool recvExact(NativeSocket fd, std::vector<std::uint8_t>& buf, std::size_t need) const {
        while (buf.size() < need) {
            if (m_stop.load()) {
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

    void acceptLoop() {
        while (!m_stop.load()) {
            if (pollNativeSocket(m_listen.get(), POLLIN, 20) <= 0) {
                continue;
            }
            const NativeSocket clientFd = ::accept(m_listen.get(), nullptr, nullptr);
            if (clientFd == kInvalidSocket) {
                return;
            }
            m_acceptCount.fetch_add(1, std::memory_order_relaxed);
            std::lock_guard lock(m_mutex);
            m_workers.emplace_back([this, clientFd](std::stop_token) {
                ScopedFd owned(clientFd);
                serve(owned.get());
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
            std::lock_guard lock(m_mutex);
            m_upgrades.push_back(req);
        }

        if (req.path == "/ws/stall-handshake") {
            const auto deadline = Clock::now() + 5s;
            while (Clock::now() < deadline && !m_stop.load()) {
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
            (void)readWsFrame(fd, buf);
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
            (void)readWsFrame(fd, buf);
            return;
        }

        // Default /ws/echo loop.
        std::vector<std::uint8_t> assembled;
        std::uint8_t assembledOpcode = 0;
        bool assembling = false;
        while (auto frame = readWsFrame(fd, buf)) {
            if (frame->opcode == 0x8U) {
                std::uint16_t code = 1005U;
                std::string reason;
                if (frame->payload.size() >= 2U) {
                    const auto hi = static_cast<unsigned int>(frame->payload[0]);
                    const auto lo = static_cast<unsigned int>(frame->payload[1]);
                    code = static_cast<std::uint16_t>((hi << 8U) | lo);
                    if (frame->payload.size() > 2U) {
                        reason.assign(reinterpret_cast<const char*>(frame->payload.data() + 2U),
                                      frame->payload.size() - 2U);
                    }
                }
                {
                    std::lock_guard lock(m_mutex);
                    m_receivedCloses.emplace_back(code, reason);
                }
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

    ScopedFd m_listen;
    std::uint16_t m_port = 0;
    std::atomic<int> m_acceptCount{0};
    std::atomic<bool> m_stop{false};
    std::jthread m_accept;

    mutable std::mutex m_mutex;
    std::vector<std::jthread> m_workers;                                     // guarded by m_mutex
    std::vector<RecordedRequest> m_upgrades;                                 // guarded by m_mutex
    std::vector<std::pair<std::uint16_t, std::string>> m_receivedCloses;     // guarded by m_mutex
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

}  // namespace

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
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL: " << e.what() << "\n";
        return 1;
    }
}
