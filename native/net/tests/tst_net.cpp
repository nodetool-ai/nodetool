#include "nodetool/net/client.h"
#include "nodetool/net/egress.h"

#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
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

// RAII socket descriptor for the test loopback server.
class ScopedFd {
public:
    explicit ScopedFd(int fd = -1) noexcept : m_fd(fd) {}
    ~ScopedFd() { reset(); }
    ScopedFd(const ScopedFd&) = delete;
    ScopedFd& operator=(const ScopedFd&) = delete;
    ScopedFd(ScopedFd&& other) noexcept : m_fd(std::exchange(other.m_fd, -1)) {}
    ScopedFd& operator=(ScopedFd&& other) noexcept {
        if (this != &other) {
            reset();
            m_fd = std::exchange(other.m_fd, -1);
        }
        return *this;
    }
    int get() const noexcept { return m_fd; }
    void reset() noexcept {
        if (m_fd >= 0) {
            ::close(m_fd);
            m_fd = -1;
        }
    }

private:
    int m_fd = -1;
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
        require(m_listen.get() >= 0, "loopback server: socket failed");
        int one = 1;
        ::setsockopt(m_listen.get(), SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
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

    static bool sendAll(int fd, std::string_view data) {
        std::size_t off = 0;
        while (off < data.size()) {
            const auto n = ::send(fd, data.data() + off, data.size() - off, kSendFlags);
            if (n <= 0) {
                return false;
            }
            off += static_cast<std::size_t>(n);
        }
        return true;
    }

    static bool sendChunk(int fd, std::string_view payload) {
        char header[32];
        std::snprintf(header, sizeof(header), "%zx\r\n", payload.size());
        return sendAll(fd, header) && sendAll(fd, payload) && sendAll(fd, "\r\n");
    }

    static bool peerClosed(int fd, int waitMs) {
        pollfd p{fd, POLLIN, 0};
        if (::poll(&p, 1, waitMs) <= 0) {
            return false;
        }
        char c = 0;
        return ::recv(fd, &c, 1, MSG_PEEK) <= 0;
    }

    static bool recvSome(int fd, std::string& buf, const std::atomic<bool>& stop) {
        while (!stop.load()) {
            pollfd p{fd, POLLIN, 0};
            const int rc = ::poll(&p, 1, 20);
            if (rc == 0) {
                continue;
            }
            if (rc < 0) {
                return false;
            }
            char tmp[8192];
            const auto n = ::recv(fd, tmp, sizeof(tmp), 0);
            if (n <= 0) {
                return false;
            }
            buf.append(tmp, static_cast<std::size_t>(n));
            return true;
        }
        return false;
    }

    bool readChunkedBody(int fd, std::string& buf, std::string& outBody) {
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
            pollfd p{m_listen.get(), POLLIN, 0};
            if (::poll(&p, 1, 20) <= 0) {
                continue;
            }
            const int clientFd = ::accept(m_listen.get(), nullptr, nullptr);
            if (clientFd < 0) {
                return;
            }
            std::lock_guard lock(m_mutex);
            m_workers.emplace_back([this, clientFd](std::stop_token) {
                ScopedFd owned(clientFd);
                serve(owned.get());
            });
        }
    }

    void serve(int fd) {
#ifdef SO_NOSIGPIPE
        int one = 1;
        ::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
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

    static bool sendFixed(int fd,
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

    bool respond(int fd, const RecordedRequest& req) {
        if (req.path == "/ready") {
            return sendFixed(fd, 200, "OK", "application/json", R"({"ok":true})", req.method == "HEAD",
                             "X-NodeTool-Ready: 1\r\n");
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
        if (req.path == "/redirect-loop") {
            return sendFixed(fd, 307, "Temporary Redirect", "text/plain", "", false,
                             "Location: /redirect-loop\r\n");
        }
        return sendFixed(fd, 200, "OK", "text/plain", "ok:" + req.path, req.method == "HEAD");
    }

    Config m_config;
    ScopedFd m_listen;
    std::uint16_t m_port = 0;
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

}  // namespace

int main(int argc, char** argv) {
    try {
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
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL: " << e.what() << "\n";
        return 1;
    }
}
