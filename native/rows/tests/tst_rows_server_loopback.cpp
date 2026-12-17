// Server Rows against a loopback server answering in the NodeTool tRPC wire format.
#include <nodetool/documents/server.h>
#include <nodetool/rows/server.h>
#include <nodetool/rows/typed.h>
#include <nodetool/session/session.h>

#include <nlohmann/json.hpp>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <future>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

using namespace nodetool;
using namespace nodetool::rows;
using Json = nlohmann::json;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)

namespace {

std::string textOf(const Bytes& b) {
    const auto view = b.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};
}

std::string trimAscii(std::string_view s) {
    const auto first = s.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) return {};
    const auto last = s.find_last_not_of(" \t\r\n");
    return std::string(s.substr(first, last - first + 1));
}

int hexValue(char c) noexcept {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
}

std::string percentDecode(std::string_view encoded) {
    std::string out;
    out.reserve(encoded.size());
    for (std::size_t i = 0; i < encoded.size(); ++i) {
        if (encoded[i] == '%' && i + 2 < encoded.size()) {
            const int hi = hexValue(encoded[i + 1]);
            const int lo = hexValue(encoded[i + 2]);
            if (hi >= 0 && lo >= 0) {
                const unsigned decoded = (static_cast<unsigned>(hi) << 4U) | static_cast<unsigned>(lo);
                out.push_back(static_cast<char>(decoded));
                i += 2;
                continue;
            }
        }
        if (encoded[i] == '+') {
            out.push_back(' ');
        } else {
            out.push_back(encoded[i]);
        }
    }
    return out;
}

std::string queryParam(std::string_view target, std::string_view key) {
    const auto q = target.find('?');
    if (q == std::string_view::npos) return {};
    std::string_view query = target.substr(q + 1);
    while (!query.empty()) {
        const auto amp = query.find('&');
        const std::string_view part = query.substr(0, amp);
        const auto eq = part.find('=');
        if (eq != std::string_view::npos && part.substr(0, eq) == key) {
            return percentDecode(part.substr(eq + 1));
        }
        if (amp == std::string_view::npos) break;
        query.remove_prefix(amp + 1);
    }
    return {};
}

std::string pathOfTarget(std::string_view target) {
    const auto q = target.find('?');
    return std::string(target.substr(0, q));
}

std::string jsonString(const Json& obj, std::string_view key) {
    if (!obj.is_object()) return {};
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_string()) return {};
    return it->get<std::string>();
}

std::string toLowerAscii(std::string_view s) {
    std::string out(s);
    std::ranges::transform(out, out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

std::array<std::uint8_t, 20> sha1Digest(std::string_view input) {
    std::array<std::uint32_t, 5> h = {
        0x67452301U, 0xEFCDAB89U, 0x98BADCFEU, 0x10325476U, 0xC3D2E1F0U,
    };
    std::vector<std::uint8_t> msg(input.size());
    if (!input.empty()) std::memcpy(msg.data(), input.data(), input.size());
    const std::uint64_t bitLen = static_cast<std::uint64_t>(msg.size()) * 8U;
    msg.push_back(0x80U);
    while ((msg.size() % 64U) != 56U) msg.push_back(0x00U);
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
        std::uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
        for (std::size_t i = 0; i < 80U; ++i) {
            std::uint32_t f = 0, k = 0;
            if (i < 20U) { f = (b & c) | ((~b) & d); k = 0x5A827999U; }
            else if (i < 40U) { f = b ^ c ^ d; k = 0x6ED9EBA1U; }
            else if (i < 60U) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDCU; }
            else { f = b ^ c ^ d; k = 0xCA62C1D6U; }
            const std::uint32_t temp = std::rotl(a, 5) + f + e + k + w[i];
            e = d; d = c; c = std::rotl(b, 30); b = a; a = temp;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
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
    static constexpr char kTab[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((data.size() + 2U) / 3U) * 4U);
    for (std::size_t i = 0; i < data.size(); i += 3U) {
        const std::uint32_t b0 = data[i];
        const std::uint32_t b1 = (i + 1U < data.size()) ? data[i + 1U] : 0U;
        const std::uint32_t b2 = (i + 2U < data.size()) ? data[i + 2U] : 0U;
        const std::uint32_t triple = (b0 << 16U) | (b1 << 8U) | b2;
        out.push_back(kTab[(triple >> 18U) & 0x3FU]);
        out.push_back(kTab[(triple >> 12U) & 0x3FU]);
        out.push_back((i + 1U < data.size()) ? kTab[(triple >> 6U) & 0x3FU] : '=');
        out.push_back((i + 2U < data.size()) ? kTab[triple & 0x3FU] : '=');
    }
    return out;
}

std::string wsAcceptKey(std::string_view clientKey) {
    const auto digest = sha1Digest(std::string(clientKey) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    return base64Encode(digest);
}

std::string encodeServerWsText(std::string_view payload) {
    std::string frame;
    frame.push_back(static_cast<char>(0x81U));
    if (payload.size() < 126U) {
        frame.push_back(static_cast<char>(payload.size()));
    } else {
        frame.push_back(static_cast<char>(126U));
        frame.push_back(static_cast<char>((payload.size() >> 8U) & 0xFFU));
        frame.push_back(static_cast<char>(payload.size() & 0xFFU));
    }
    frame.append(payload);
    return frame;
}

class InlineReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override { fn(); }
    std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
};

struct Answer {
    int status = 0;
    std::string body;
};

Answer route(std::string_view path, const Json& input) {
    if (path == "/trpc/assets.get") {
        const auto id = jsonString(input, "id");
        if (id == "a1") return {200, R"({"result":{"data":{"id":"a1","name":"one.png"}}})"};
        if (id == "a2") return {200, R"({"result":{"data":{"id":"a2","name":"two.png"}}})"};
        if (id == "unauth") {
            return {401, R"({"error":{"message":"Unauthorized","data":{"code":"UNAUTHORIZED","httpStatus":401}}})"};
        }
        return {404, R"({"error":{"message":"Asset not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/assets.list") {
        // Real tRPC assets.list accepts page_size + cursor and returns { assets, next }.
        const int pageSize = (input.contains("page_size") && input["page_size"].is_number_integer())
                                 ? input["page_size"].get<int>()
                                 : 0;
        if (jsonString(input, "cursor") == "c1" && pageSize == 1) {
            return {200, R"({"result":{"data":{"assets":[{"id":"a2","name":"two.png"}],"next":null}}})"};
        }
        if (jsonString(input, "project_id") == "p1" && pageSize == 1) {
            return {200, R"({"result":{"data":{"assets":[{"id":"a1","name":"one.png"}],"next":"c1"}}})"};
        }
        if (jsonString(input, "project_id") == "p1") {
            return {200, R"({"result":{"data":{"assets":[{"id":"a1","name":"one.png"},{"id":"a2","name":"two.png"}],"next":null}}})"};
        }
        return {200, R"({"result":{"data":{"assets":[{"id":"a1"},{"id":"a2"}],"next":null}}})"};
    }
    if (path == "/trpc/workflows.list") {
        const int limit = (input.contains("limit") && input["limit"].is_number_integer())
                              ? input["limit"].get<int>()
                              : 0;
        if (jsonString(input, "cursor") == "wf1" && limit == 1) {
            return {200, R"({"result":{"data":{"workflows":[{"id":"w2"}],"next":null}}})"};
        }
        if (jsonString(input, "project_id") == "p1" && limit == 1) {
            return {200, R"({"result":{"data":{"workflows":[{"id":"w1"}],"next":"wf1"}}})"};
        }
        return {200, R"({"result":{"data":{"workflows":[],"next":null}}})"};
    }
    if (path == "/trpc/jobs.list") {
        const int limit = (input.contains("limit") && input["limit"].is_number_integer())
                              ? input["limit"].get<int>()
                              : 0;
        if (jsonString(input, "start_key") == "j1" && limit == 1) {
            return {200, R"({"result":{"data":{"jobs":[{"id":"j2"}],"next_start_key":null}}})"};
        }
        if (jsonString(input, "project_id") == "p1" && limit == 1) {
            return {200, R"({"result":{"data":{"jobs":[{"id":"j1"}],"next_start_key":"j1"}}})"};
        }
        return {200, R"({"result":{"data":{"jobs":[],"next_start_key":null}}})"};
    }
    if (path == "/trpc/timeline.list") {
        if (jsonString(input, "projectId") == "p1") {
            return {200, R"({"result":{"data":[{"id":"t1","projectId":"p1","name":"Main"}]}})"};
        }
        return {200, R"({"result":{"data":[]}})"};
    }
    if (path == "/trpc/workflows.get") {
        if (jsonString(input, "id") == "w1") {
            return {200, R"({"result":{"data":{"id":"w1","name":"Flow"}}})"};
        }
        return {404, R"({"error":{"message":"Workflow not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/jsScripts.get") {
        if (jsonString(input, "id") == "j1") {
            return {200, R"({"result":{"data":{"id":"j1","name":"A script"}}})"};
        }
        return {404, R"({"error":{"message":"JS script not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/applications.get") {
        if (jsonString(input, "id") == "a1") {
            return {200, R"({"result":{"data":{"id":"a1","name":"An app"}}})"};
        }
        return {404, R"({"error":{"message":"Application not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/timeline.get") {
        return {200, R"({"result":{"data":{"id":"t1","fps":24}}})"};
    }
    if (path == "/trpc/projects.get") {
        if (jsonString(input, "id") == "p1") {
            return {200,
                    R"({"result":{"data":{"id":"p1","name":"Server Project","kind":"spot","isPersonal":false,"archivedAt":null,"threadId":"th1","folder":null,"createdAt":"2026-12-01T00:00:00Z","updatedAt":"2026-12-01T00:00:01Z"}}})"};
        }
        return {404, R"({"error":{"message":"Project not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/projects.list") {
        return {200,
                R"({"result":{"data":[{"id":"p1","name":"Server Project","kind":"spot","isPersonal":false,"archivedAt":null,"threadId":"th1","folder":null,"createdAt":"2026-12-01T00:00:00Z","updatedAt":"2026-12-01T00:00:01Z"}]}})"};
    }
    if (path == "/trpc/jobs.get") {
        if (jsonString(input, "id") == "j1") {
            return {200,
                    R"({"result":{"data":{"id":"j1","user_id":"u1","project_id":"p1","job_type":"workflow","status":"running","workflow_id":"wf1","name":"Server Job"}}})"};
        }
        return {404, R"({"error":{"message":"Job not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/threads.get") {
        if (jsonString(input, "id") == "th1") {
            return {200,
                    R"({"result":{"data":{"id":"th1","user_id":"u1","project_id":"p1","title":"Server Thread","kind":"create","created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-01T00:00:02Z"}}})"};
        }
        return {404, R"({"error":{"message":"Thread not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/threads.list") {
        return {200,
                R"({"result":{"data":{"threads":[{"id":"th1","user_id":"u1","project_id":"p1","title":"Server Thread","kind":"create","created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-01T00:00:02Z"}],"next":"th-next"}}})"};
    }
    if (path == "/trpc/messages.get") {
        if (jsonString(input, "id") == "m1") {
            return {200,
                    R"({"result":{"data":{"type":"message","id":"m1","user_id":"u1","thread_id":"th1","role":"user","content":"Hello server","created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-01T00:00:03Z"}}})"};
        }
        return {404, R"({"error":{"message":"Message not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/messages.list") {
        return {200,
                R"({"result":{"data":{"messages":[{"type":"message","id":"m1","user_id":"u1","thread_id":"th1","role":"user","content":"Hello server","created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-01T00:00:03Z"}],"next":"m-next"}}})"};
    }
    return {404, R"({"error":{"message":"Not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
}

#ifdef _WIN32
using SocketHandle = SOCKET;
constexpr SocketHandle kInvalidSocket = INVALID_SOCKET;

class WinsockScope {
public:
    WinsockScope() {
        WSADATA wsa{};
        if (::WSAStartup(MAKEWORD(2, 2), &wsa) != 0) throw std::runtime_error("WSAStartup failed");
    }
    ~WinsockScope() { ::WSACleanup(); }
    WinsockScope(const WinsockScope&) = delete;
    WinsockScope& operator=(const WinsockScope&) = delete;
};

int pollSocket(SocketHandle fd, short events, int timeoutMs) noexcept {
    WSAPOLLFD pfd{};
    pfd.fd = fd;
    pfd.events = events;
    return ::WSAPoll(&pfd, 1, timeoutMs);
}
#else
using SocketHandle = int;
constexpr SocketHandle kInvalidSocket = -1;

struct WinsockScope {};

int pollSocket(SocketHandle fd, short events, int timeoutMs) noexcept {
    pollfd pfd{};
    pfd.fd = fd;
    pfd.events = events;
    return ::poll(&pfd, 1, timeoutMs);
}
#endif

// RAII socket descriptor for the test loopback server.
class ScopedFd {
public:
    explicit ScopedFd(SocketHandle fd = kInvalidSocket) noexcept : m_fd(fd) {}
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
    SocketHandle get() const noexcept { return m_fd; }
    bool valid() const noexcept { return m_fd != kInvalidSocket; }
    void reset() noexcept {
        if (m_fd != kInvalidSocket) {
#ifdef _WIN32
            ::closesocket(m_fd);
#else
            ::close(m_fd);
#endif
            m_fd = kInvalidSocket;
        }
    }

private:
    SocketHandle m_fd = kInvalidSocket;
};

// Thread-safe portable loopback HTTP/1.1 test server.
// Owns its listening socket, accept thread, and per-connection worker threads;
// destructor stops accept loop and joins every thread before returning.
class RouterServer {
public:
    explicit RouterServer(bool stall = false, std::string instanceSecret = {})
        : m_stall(stall), m_instanceSecret(std::move(instanceSecret)) {
        m_listen = ScopedFd(::socket(AF_INET, SOCK_STREAM, 0));
        if (!m_listen.valid()) throw std::runtime_error("LOOPBACK_UNAVAILABLE");
        int one = 1;
        ::setsockopt(m_listen.get(), SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one), sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (::bind(m_listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 ||
            ::listen(m_listen.get(), 32) != 0) {
            throw std::runtime_error("LOOPBACK_UNAVAILABLE");
        }
        socklen_t len = sizeof(addr);
        if (::getsockname(m_listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
            throw std::runtime_error("LOOPBACK_UNAVAILABLE");
        }
        m_port = ntohs(addr.sin_port);
        m_accept = std::jthread([this](std::stop_token) { acceptLoop(); });
    }

    RouterServer(const RouterServer&) = delete;
    RouterServer& operator=(const RouterServer&) = delete;

    ~RouterServer() {
        m_stop.store(true);
        if (m_accept.joinable()) m_accept.join();
        m_listen.reset();
        std::vector<std::jthread> workers;
        {
            std::lock_guard lock(m_mutex);
            workers.swap(m_workers);
        }
        for (auto& w : workers) {
            if (w.joinable()) w.join();
        }
    }

    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_port); }

    Json last() const {
        std::lock_guard lock(m_mutex);
        return m_last;
    }

    int wsConnections() const {
        std::lock_guard lock(m_mutex);
        return m_wsConnections;
    }
    int readyCount() const {
        std::lock_guard lock(m_mutex);
        return m_readyCount;
    }
    int sameConnProofQueries() const {
        std::lock_guard lock(m_mutex);
        return m_sameConnProofQueries;
    }
    int stalled() const {
        std::lock_guard lock(m_mutex);
        return m_stalled;
    }
    int stallsClosed() const {
        std::lock_guard lock(m_mutex);
        return m_stallsClosed;
    }
    bool sawAuthOnReady() const {
        std::lock_guard lock(m_mutex);
        return m_sawAuthOnReady;
    }

    void broadcastWsText(std::string_view payload) {
        const std::string frame = encodeServerWsText(payload);
        std::lock_guard lock(m_mutex);
        m_wsOutbound.push_back(frame);
        m_wsCv.notify_all();
    }

private:
#ifdef MSG_NOSIGNAL
    static constexpr int kSendFlags = MSG_NOSIGNAL;
#else
    static constexpr int kSendFlags = 0;
#endif

    static bool sendAll(SocketHandle fd, std::string_view data) {
        std::size_t off = 0;
        while (off < data.size()) {
#ifdef _WIN32
            const auto chunk = static_cast<int>(std::min<std::size_t>(data.size() - off, 65536));
            const auto n = ::send(fd, data.data() + off, chunk, kSendFlags);
#else
            const auto n = ::send(fd, data.data() + off, data.size() - off, kSendFlags);
#endif
            if (n <= 0) return false;
            off += static_cast<std::size_t>(n);
        }
        return true;
    }

    static bool recvSome(SocketHandle fd, std::string& buf, const std::atomic<bool>& stop) {
        while (!stop.load()) {
            const int rc = pollSocket(fd, POLLIN, 20);
            if (rc == 0) continue;
            if (rc < 0) return false;
            char tmp[8192];
#ifdef _WIN32
            const auto n = ::recv(fd, tmp, static_cast<int>(sizeof(tmp)), 0);
#else
            const auto n = ::recv(fd, tmp, sizeof(tmp), 0);
#endif
            if (n <= 0) return false;
            buf.append(tmp, static_cast<std::size_t>(n));
            return true;
        }
        return false;
    }

    void acceptLoop() {
        while (!m_stop.load()) {
            const int rc = pollSocket(m_listen.get(), POLLIN, 20);
            if (rc <= 0) continue;
            ScopedFd client(::accept(m_listen.get(), nullptr, nullptr));
            if (!client.valid()) continue;
#ifdef SO_NOSIGPIPE
            int one = 1;
            ::setsockopt(client.get(), SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
            std::lock_guard lock(m_mutex);
            m_workers.emplace_back([this, fd = std::move(client)](std::stop_token) mutable {
                handleClient(std::move(fd));
            });
        }
    }

    void handleClient(ScopedFd client) {
        std::string buffer;
        bool provedOnConn = false;
        while (!m_stop.load()) {
            auto end = buffer.find("\r\n\r\n");
            while (end == std::string::npos) {
                if (!recvSome(client.get(), buffer, m_stop)) return;
                end = buffer.find("\r\n\r\n");
            }
            const std::string head = buffer.substr(0, end);
            buffer.erase(0, end + 4);
            const std::size_t lineEnd = head.find("\r\n");
            const std::string requestLine = trimAscii(head.substr(0, lineEnd));
            const auto sp1 = requestLine.find(' ');
            const auto sp2 = sp1 == std::string::npos ? std::string::npos : requestLine.find(' ', sp1 + 1);
            const std::string target = (sp1 == std::string::npos || sp2 == std::string::npos)
                                           ? std::string{}
                                           : requestLine.substr(sp1 + 1, sp2 - sp1 - 1);

            const std::string path = pathOfTarget(target);
            std::string wsKey;
            std::string nonce;
            std::string auth;
            if (lineEnd != std::string::npos) {
                std::size_t pos = lineEnd + 2;
                while (pos < head.size()) {
                    const auto next = head.find("\r\n", pos);
                    const std::string_view line = std::string_view(head).substr(
                        pos, next == std::string::npos ? std::string::npos : next - pos);
                    if (const auto colon = line.find(':'); colon != std::string_view::npos) {
                        const std::string hdrName = toLowerAscii(trimAscii(line.substr(0, colon)));
                        const std::string hdrVal = trimAscii(line.substr(colon + 1));
                        if (hdrName == "sec-websocket-key") wsKey = hdrVal;
                        else if (hdrName == "x-nodetool-instance-nonce") nonce = hdrVal;
                        else if (hdrName == "authorization") auth = hdrVal;
                    }
                    if (next == std::string::npos) break;
                    pos = next + 2;
                }
            }
            if (!wsKey.empty() && path == "/ws") {
                const std::string upgrade =
                    "HTTP/1.1 101 Switching Protocols\r\n"
                    "Upgrade: websocket\r\n"
                    "Connection: Upgrade\r\n"
                    "Sec-WebSocket-Accept: " +
                    wsAcceptKey(wsKey) + "\r\n\r\n";
                if (!sendAll(client.get(), upgrade)) return;
                {
                    std::lock_guard lock(m_mutex);
                    ++m_wsConnections;
                    m_wsCv.notify_all();
                }
                // Wait for client's initial set_mode frame, acknowledge text mode, then pump queued server frames.
                (void)recvSome(client.get(), buffer, m_stop);
                if (!sendAll(client.get(), encodeServerWsText(R"({"message":"Mode set to text"})"))) return;
                std::size_t sentIndex = 0;
                while (!m_stop.load()) {
                    std::vector<std::string> pending;
                    {
                        std::unique_lock lock(m_mutex);
                        m_wsCv.wait_for(lock, std::chrono::milliseconds(20), [&] {
                            return m_stop.load() || sentIndex < m_wsOutbound.size();
                        });
                        while (sentIndex < m_wsOutbound.size()) {
                            pending.push_back(m_wsOutbound[sentIndex++]);
                        }
                    }
                    for (const auto& frame : pending) {
                        if (!sendAll(client.get(), frame)) return;
                    }
                    if (pollSocket(client.get(), POLLIN, 1) > 0) {
                        char tmp[64];
                        if (::recv(client.get(), tmp, sizeof(tmp), 0) <= 0) return;
                    }
                }
                return;
            }
            if (path == "/ready") {
                {
                    std::lock_guard lock(m_mutex);
                    ++m_readyCount;
                    if (!auth.empty()) m_sawAuthOnReady = true;
                }
                if (nonce.empty()) {
                    nonce = queryParam(target, "challenge");
                }
                std::string extra;
                if (!m_instanceSecret.empty() && !nonce.empty()) {
                    extra = "x-nodetool-instance-proof: " + session::hmacSha256Hex(m_instanceSecret, nonce) + "\r\n";
                    provedOnConn = true;
                }
                const std::string body = R"({"status":"ok"})";
                const std::string resp =
                    "HTTP/1.1 200 OK\r\nConnection: keep-alive\r\nContent-Type: application/json\r\n" + extra +
                    "Content-Length: " + std::to_string(body.size()) + "\r\n\r\n" + body;
                if (!sendAll(client.get(), resp)) return;
                continue;
            }
            if (provedOnConn) {
                std::lock_guard lock(m_mutex);
                ++m_sameConnProofQueries;
            }
            const std::string rawInput = queryParam(target, "input");
            const Json parsed = Json::parse(rawInput, nullptr, false);
            const Json input = (!parsed.is_discarded() && parsed.is_object()) ? parsed : Json::object();
            {
                std::lock_guard lock(m_mutex);
                m_last = input;
            }
            if (m_stall) {
                {
                    std::lock_guard lock(m_mutex);
                    ++m_stalled;
                }
                // Leave socket open until client closes or server shuts down.
                while (!m_stop.load()) {
                    const int rc = pollSocket(client.get(), POLLIN, 20);
                    if (rc > 0) {
                        char c = 0;
                        if (::recv(client.get(), &c, 1, MSG_PEEK) <= 0) {
                            std::lock_guard lock(m_mutex);
                            ++m_stallsClosed;
                            return;
                        }
                    }
                }
                return;
            }
            const Answer answer = route(path, input);
            const std::string resp =
                "HTTP/1.1 " + std::to_string(answer.status) +
                " Answer\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " +
                std::to_string(answer.body.size()) + "\r\n\r\n" + answer.body;
            (void)sendAll(client.get(), resp);
            return;
        }
    }

    const bool m_stall;
    const std::string m_instanceSecret;
    ScopedFd m_listen;
    std::uint16_t m_port = 0;
    std::atomic<bool> m_stop{false};
    mutable std::mutex m_mutex;
    std::condition_variable m_wsCv;
    int m_wsConnections = 0;                // guarded by m_mutex
    int m_readyCount = 0;                   // guarded by m_mutex
    int m_stalled = 0;                      // guarded by m_mutex
    int m_stallsClosed = 0;                 // guarded by m_mutex
    int m_sameConnProofQueries = 0;         // guarded by m_mutex
    bool m_sawAuthOnReady = false;          // guarded by m_mutex
    std::vector<std::string> m_wsOutbound;  // guarded by m_mutex
    Json m_last = Json::object();        // guarded by m_mutex
    std::vector<std::jthread> m_workers; // guarded by m_mutex
    std::jthread m_accept;
};

// Socket-free scripted Transport for protocol unit test.
class ScriptedTransport final : public server::Transport {
public:
    void send(server::Request request, server::Sink, server::Reply reply, std::stop_token) override {
        {
            std::lock_guard lock(m_mutex);
            m_last = request;
        }
        reply(server::Response{200, {{"content-type", "application/json"}},
                               R"({"result":{"data":{"id":"a1","name":"scripted.png"}}})", true});
    }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override { return ShutdownStatus::Complete; }
    void watchSession(std::function<bool()>, std::function<void()>) override {}
    server::Request last() const {
        std::lock_guard lock(m_mutex);
        return m_last;
    }

private:
    mutable std::mutex m_mutex;
    server::Request m_last;
};

void run(const std::string& name) {
    if (name == "transport") {
        auto transport = std::make_unique<ScriptedTransport>();
        auto* raw = transport.get();
        server::ServerOptions options;
        options.baseUrl = "https://api.example.test";
        options.accountKey = "acct-1";
        options.authorizer = [](std::stop_token) -> Result<server::Authorization> {
            return server::Authorization{"tok-rows", [] { return false; }};
        };
        options.transport = std::move(transport);
        RowGrants grants;
        grants.readRows = {Kind::Asset};
        auto opened = server::open(std::move(options), grants);
        CHECK(opened);
        auto rows = std::move(opened).value();
        auto res = rows->get(Kind::Asset, "a1").wait();
        CHECK(res && textOf(res.value()).find("scripted.png") != std::string::npos);
        CHECK(raw->last().headers.at("authorization") == "Bearer tok-rows");
        CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);

        // N-14: send() after shutdown must invoke Cancelled reply without holding mutex (re-entrant safe).
        {
            auto realTransport = server::makeTransport(2);
            CHECK(realTransport->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) ==
                  ShutdownStatus::Complete);
            auto done = std::make_shared<std::promise<bool>>();
            auto future = done->get_future();
            std::thread worker([rawT = realTransport.get(), done] {
                bool outerCancelled = false;
                bool innerCancelled = false;
                rawT->send(
                    server::Request{"http://127.0.0.1:1/trpc/assets.get", {}, Priority::Default, false, false, {}, {}},
                    [rawT, &outerCancelled, &innerCancelled](Result<server::Response> first) {
                        outerCancelled = !first && first.error().code == Errc::Cancelled;
                        rawT->send(
                            server::Request{"http://127.0.0.1:1/trpc/assets.get", {}, Priority::Default, false, false, {}, {}},
                            [&innerCancelled](Result<server::Response> second) {
                                innerCancelled = !second && second.error().code == Errc::Cancelled;
                            },
                            {});
                    },
                    {});
                done->set_value(outerCancelled && innerCancelled);
            });
            const bool finishedInTime = future.wait_for(std::chrono::milliseconds(300)) == std::future_status::ready;
            if (finishedInTime) {
                worker.join();
                CHECK(future.get());
            } else {
                worker.detach();
                CHECK(false && "re-entrant send() after shutdown deadlocked");
            }
        }

        // N-15a: slow signedOut callback must not break shutdown deadline.
        {
            struct Gate {
                std::mutex mutex;
                std::condition_variable cv;
                bool entered = false;
                bool release = false;
            };
            auto gate = std::make_shared<Gate>();
            auto realTransport = server::makeTransport(2);
            realTransport->watchSession(
                [gate]() -> bool {
                    std::unique_lock lock(gate->mutex);
                    gate->entered = true;
                    gate->cv.notify_all();
                    gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->release; });
                    return false;
                },
                {});
            {
                std::unique_lock lock(gate->mutex);
                CHECK(gate->cv.wait_for(lock, std::chrono::seconds(2), [&] { return gate->entered; }));
            }
            const auto start = std::chrono::steady_clock::now();
            const auto status = realTransport->shutdown(start + std::chrono::milliseconds(50));
            const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::steady_clock::now() - start);
            {
                std::lock_guard lock(gate->mutex);
                gate->release = true;
            }
            gate->cv.notify_all();
            CHECK(status == ShutdownStatus::TimedOut);
            CHECK(elapsed.count() < 300);
            // Wait for watcher to finish cleanly so detached thread exits before test returns.
            CHECK(realTransport->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
                  ShutdownStatus::Complete);
        }

        // N-15b: calling shutdown() from inside signedOut callback must not self-join deadlock.
        {
            auto realTransport = std::shared_ptr<server::Transport>(server::makeTransport(2));
            auto done = std::make_shared<std::promise<ShutdownStatus>>();
            auto future = done->get_future();
            auto called = std::make_shared<std::atomic<bool>>(false);
            std::weak_ptr<server::Transport> weakT = realTransport;
            realTransport->watchSession(
                [weakT, done, called]() -> bool {
                    if (!called->exchange(true)) {
                        if (auto t = weakT.lock()) {
                            done->set_value(t->shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(200)));
                        }
                    }
                    return false;
                },
                {});
            CHECK(future.wait_for(std::chrono::seconds(2)) == std::future_status::ready);
            CHECK(future.get() == ShutdownStatus::Complete);
            CHECK(realTransport->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
                  ShutdownStatus::Complete);
        }
        return;
    }

    if (name == "watch_shared_session") {
        RouterServer router(false);
        session::SessionOptions sOpts;
        sOpts.baseUrl = router.base();
        sOpts.feedPingInterval = std::chrono::milliseconds(0);
        auto created = session::ServerSession::create(std::move(sOpts));
        CHECK(created);
        auto sharedSession = std::move(created).value();

        // Open BOTH ServerDocuments and ServerRows on the SAME shared ServerSession!
        documents::server::ServerOptions docOpts;
        docOpts.session = sharedSession;
        documents::DocumentGrants docGrants;
        docGrants.ownerId = "u1";
        docGrants.readDocuments = docGrants.writeDocuments = {documents::DocumentKind::Timeline};
        auto openedDocs = documents::server::open(std::move(docOpts), docGrants);
        CHECK(openedDocs);
        auto docs = std::move(openedDocs).value();

        server::ServerOptions rowOpts;
        rowOpts.session = sharedSession;
        RowGrants rowGrants;
        rowGrants.ownerId = "u1";
        rowGrants.readRows = {Kind::Asset, Kind::Timeline};
        auto openedRows = server::open(std::move(rowOpts), rowGrants);
        CHECK(openedRows);
        auto rows = std::move(openedRows).value();

        auto rx = std::make_shared<InlineReceiver>();
        std::mutex evMutex;
        std::condition_variable evCv;
        std::vector<documents::DocumentEvent> docEvents;
        std::vector<RowEvent> rowEvents;

        auto docSub = docs->watch(documents::DocumentKind::Timeline, "tl-42", rx,
                                  [&](const documents::DocumentEvent& ev) {
                                      std::lock_guard lock(evMutex);
                                      docEvents.push_back(ev);
                                      evCv.notify_all();
                                  });
        auto rowSub = rows->watch(Kind::Asset, rx, [&](const RowEvent& ev) {
            std::lock_guard lock(evMutex);
            rowEvents.push_back(ev);
            evCv.notify_all();
        });

        // Push events for both domains and a resource_resync.
        router.broadcastWsText(
            R"({"type":"resource_change","resource_type":"timelinesequence","event":"updated",)"
            R"("resource":{"id":"tl-42","updated_at":"2026-12-04T12:00:00Z"},"schema_version":2,"writer_instance":"ed-1"})");
        router.broadcastWsText(
            R"({"type":"resource_change","resource_type":"asset","event":"created",)"
            R"("resource":{"id":"asset-7","updated_at":"2026-12-04T12:00:01Z"},"writer_instance":"ed-2"})");
        router.broadcastWsText(R"({"type":"resource_resync"})");

        {
            std::unique_lock lock(evMutex);
            // Expect initial Mode-set Resync [0], then domain event [1], then explicit Resync [2].
            CHECK(evCv.wait_for(lock, std::chrono::seconds(5),
                                [&] { return docEvents.size() >= 3 && rowEvents.size() >= 3; }));
            CHECK(docEvents[0].event == documents::ChangeEvent::Resync && docEvents[0].id.empty());
            CHECK(docEvents[1].kind == documents::DocumentKind::Timeline && docEvents[1].id == "tl-42" &&
                  docEvents[1].event == documents::ChangeEvent::Updated && docEvents[1].revision.schemaVersion == 2);
            CHECK(docEvents[2].event == documents::ChangeEvent::Resync && docEvents[2].id.empty());

            CHECK(rowEvents[0].event == ChangeEvent::Resync && rowEvents[0].id.empty());
            CHECK(rowEvents[1].kind == Kind::Asset && rowEvents[1].id == "asset-7" &&
                  rowEvents[1].event == ChangeEvent::Created && rowEvents[1].writerInstance == "ed-2");
            CHECK(rowEvents[2].event == ChangeEvent::Resync && rowEvents[2].id.empty());
        }
        // Both ServerDocuments::watch() and ServerRows::watch() shared ONE WebSocket connection!
        CHECK(router.wsConnections() == 1);

        // Shutting down docs does NOT break sharedSession; rows still shuts down cleanly, then sharedSession.
        CHECK(docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        CHECK(sharedSession->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
              ShutdownStatus::Complete);
        return;
    }

    if (name == "drop") {
        // Dropping a pending op stops its StopLink while the downstream callback may destroy that
        // link: the forwarded stop must not run on a freed stop state. Each phase proves that the
        // drop reached the parked stage instead of relying on a crash.
        // What this proves: each drop reaches the parked auth, transfer or identity stage, the stop
        // arrives there, and nothing crashes under the sanitizers. It does not prove that the
        // downstream callback destroyed the link inside the forwarded stop: timing decides that.
        // tst_core stop-link and stop-link-threads cover that order deterministically.
        auto waitFor = [](auto predicate) {
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
            while (!predicate()) {
                if (std::chrono::steady_clock::now() > deadline) return false;
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            return true;
        };
        RowGrants g;
        g.ownerId = "u1";
        g.readRows = {Kind::Asset};

        // 1. Auth link: the authorizer parks until the last waiter drops and cancels it.
        {
            RouterServer router;
            std::atomic<int> entered{0};
            std::atomic<int> cancelled{0};
            std::atomic<bool> parkAuth{true};
            server::ServerOptions opts;
            opts.baseUrl = router.base();
            opts.accountKey = "acct-1";
            opts.authorizer = [&](std::stop_token stop) -> Result<server::Authorization> {
                ++entered;
                while (parkAuth.load() && !stop.stop_requested()) std::this_thread::sleep_for(std::chrono::microseconds(50));
                if (stop.stop_requested()) {
                    ++cancelled;
                    return Error{Errc::Cancelled, "cancelled", {}};
                }
                return server::Authorization{"tok-rows", [] { return false; }};
            };
            auto opened = server::open(std::move(opts), g);
            CHECK(opened);
            auto rows = std::move(opened).value();
            for (int i = 0; i < 50; ++i) {
                const int before = cancelled.load();
                {
                    auto dropped = rows->get(Kind::Asset, "a1");
                    CHECK(waitFor([&] { return entered.load() > i; }));
                }
                CHECK(waitFor([&] { return cancelled.load() > before; }));
            }
            parkAuth = false;
            auto one = rows->get(Kind::Asset, "a1").wait();
            CHECK(one && textOf(one.value()).find("one.png") != std::string::npos);
            CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        }

        // 2. Transfer link: the request reaches a stalled server and the drop closes its socket.
        {
            RouterServer router(true);
            server::ServerOptions opts;
            opts.baseUrl = router.base();
            opts.token = "tok-rows";
            auto opened = server::open(std::move(opts), g);
            CHECK(opened);
            auto rows = std::move(opened).value();
            for (int i = 0; i < 20; ++i) {
                {
                    auto dropped = rows->get(Kind::Asset, "a1");
                    CHECK(waitFor([&] { return router.stalled() > i; }));
                }
                CHECK(waitFor([&] { return router.stallsClosed() > i; }));
            }
            CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        }

        // 3. Identity link: a pinned query passes /ready, stalls, and the drop closes its socket.
        {
            const std::string kSecret = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
            RouterServer router(true, kSecret);
            server::ServerOptions opts;
            opts.baseUrl = router.base();
            opts.token = "tok-rows";
            opts.expectedInstance = kSecret;
            auto opened = server::open(std::move(opts), g);
            CHECK(opened);
            auto rows = std::move(opened).value();
            for (int i = 0; i < 20; ++i) {
                {
                    auto dropped = rows->get(Kind::Asset, "a1");
                    CHECK(waitFor([&] { return router.stalled() > i; }));
                }
                CHECK(waitFor([&] { return router.stallsClosed() > i; }));
            }
            CHECK(router.readyCount() >= 20);
            CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        }
        return;
    }

    if (name == "pinned") {
        // A4-2: Pinned ServerRows routes HTTP queries through pinnedIdentityExchange (/ready?challenge=),
        // inherits expectedInstance from ServerSession, rejects conflicting pin at open(),
        // and refuses /ws bearer exposure on pinned sessions.
        const std::string kSecret = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
        RouterServer router(false, kSecret);

        // 1. Direct ServerOptions::expectedInstance proves /ready before queries on the same socket.
        {
            server::ServerOptions opts;
            opts.baseUrl = router.base();
            opts.token = "tok-pinned-rows";
            opts.expectedInstance = kSecret;
            RowGrants g;
            g.ownerId = "u1";
            g.readRows = {Kind::Asset};
            auto opened = server::open(std::move(opts), g);
            CHECK(opened);
            auto rows = std::move(opened).value();
            auto res = rows->get(Kind::Asset, "a1").wait();
            CHECK(res && textOf(res.value()).find("one.png") != std::string::npos);
            CHECK(router.readyCount() == 1);
            CHECK(router.sameConnProofQueries() == 1);
            CHECK(!router.sawAuthOnReady());
            CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
                  ShutdownStatus::Complete);
        }

        // 2. Wrong expectedInstance fails with WrongServer WITHOUT sending the query.
        {
            const int queriesBefore = router.sameConnProofQueries();
            server::ServerOptions opts;
            opts.baseUrl = router.base();
            opts.token = "tok-pinned-rows";
            opts.expectedInstance = "0000000000000000000000000000000000000000000000000000000000000000";
            RowGrants g;
            g.ownerId = "u1";
            g.readRows = {Kind::Asset};
            auto opened = server::open(std::move(opts), g);
            CHECK(opened);
            auto rows = std::move(opened).value();
            auto res = rows->get(Kind::Asset, "a1").wait();
            CHECK(!res && res.error().code == Errc::WrongServer);
            CHECK(router.sameConnProofQueries() == queriesBefore);
            CHECK(!router.sawAuthOnReady());
            CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
                  ShutdownStatus::Complete);
        }

        // 3. Shared ServerSession: conflicting pin fails open() with Invalid; empty pin inherits & uses /ready;
        //    pinned session refuses /ws connection.
        {
            session::SessionOptions sOpts;
            sOpts.baseUrl = router.base();
            sOpts.token = "tok-shared-pin";
            sOpts.expectedInstance = kSecret;
            auto created = session::ServerSession::create(std::move(sOpts));
            CHECK(created);
            auto sharedSession = std::move(created).value();

            RowGrants g;
            g.ownerId = "u1";
            g.readRows = {Kind::Asset};

            server::ServerOptions conflictOpts;
            conflictOpts.session = sharedSession;
            conflictOpts.expectedInstance = "conflicting-secret";
            auto conflict = server::open(std::move(conflictOpts), g);
            CHECK(!conflict && conflict.error().code == Errc::Invalid);

            server::ServerOptions inheritOpts;
            inheritOpts.session = sharedSession;
            auto opened = server::open(std::move(inheritOpts), g);
            CHECK(opened);
            auto rows = std::move(opened).value();

            const int queriesBefore = router.sameConnProofQueries();
            auto res = rows->get(Kind::Asset, "a1").wait();
            CHECK(res && textOf(res.value()).find("one.png") != std::string::npos);
            CHECK(router.sameConnProofQueries() == queriesBefore + 1);
            CHECK(!router.sawAuthOnReady());

            auto rx = std::make_shared<InlineReceiver>();
            auto sub = rows->watch(Kind::Asset, rx, [](const RowEvent&) {});
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
            CHECK(router.wsConnections() == 0);

            CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
                  ShutdownStatus::Complete);
            CHECK(sharedSession->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
                  ShutdownStatus::Complete);
        }
        return;
    }

    RouterServer router(name == "shutdown");
    server::ServerOptions options;
    options.baseUrl = router.base();
    RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {Kind::Asset, Kind::Workflow, Kind::Timeline};
    if (name == "listpage") {
        grants.readRows.push_back(Kind::Job);
    }
    if (name == "typed") {
        grants.readRows.push_back(Kind::Project);
        grants.readRows.push_back(Kind::Job);
        grants.readRows.push_back(Kind::Thread);
        grants.readRows.push_back(Kind::Message);
    }
    grants.readDocuments = {DocumentKind::Workflow, DocumentKind::Timeline, DocumentKind::JsScript,
                            DocumentKind::Application};
    auto opened = server::open(std::move(options), grants);
    CHECK(opened);
    auto rows = std::move(opened).value();
    CHECK(rows->backend() == "server");
    CHECK(rows->instanceId().size() == 32);

    if (name == "get") {
        auto one = rows->get(Kind::Asset, "a1").wait();
        CHECK(one && textOf(one.value()).find("one.png") != std::string::npos);
        auto missing = rows->get(Kind::Asset, "none").wait();
        CHECK(missing && textOf(missing.value()) == "null");
    } else if (name == "getmany") {
        const std::vector<std::string> ids = {"a2", "missing", "a1"};
        auto many = rows->getMany(Kind::Asset, ids).wait();
        CHECK(many);
        const std::string body = textOf(many.value());
        CHECK(body.find("two.png") != std::string::npos && body.find("one.png") != std::string::npos);
        CHECK(body.find("two.png") < body.find("one.png"));
    } else if (name == "list") {
        auto listed = rows->list(Kind::Asset, R"({"project_id":"p1"})").wait();
        CHECK(listed && textOf(listed.value()).find("one.png") != std::string::npos);
        CHECK(jsonString(router.last(), "project_id") == "p1");
    } else if (name == "listpage") {
        // Assets: page_size + cursor -> next
        ListOptions opts;
        opts.projectId = "p1";
        opts.limit = 1;
        auto p1 = rows->listPage(Kind::Asset, opts).wait();
        CHECK(p1 && p1.value().hasMore && p1.value().nextCursor == "c1");
        CHECK(textOf(p1.value().body).find("one.png") != std::string::npos);
        opts.cursor = p1.value().nextCursor;
        auto p2 = rows->listPage(Kind::Asset, opts).wait();
        CHECK(p2 && !p2.value().hasMore && p2.value().nextCursor.empty());
        CHECK(textOf(p2.value().body).find("two.png") != std::string::npos);

        // Workflows: limit + cursor -> next
        ListOptions wfOpts;
        wfOpts.projectId = "p1";
        wfOpts.limit = 1;
        auto wf1 = rows->listPage(Kind::Workflow, wfOpts).wait();
        CHECK(wf1 && wf1.value().hasMore && wf1.value().nextCursor == "wf1");
        wfOpts.cursor = wf1.value().nextCursor;
        auto wf2 = rows->listPage(Kind::Workflow, wfOpts).wait();
        CHECK(wf2 && !wf2.value().hasMore && wf2.value().nextCursor.empty());

        // Jobs: limit + start_key -> next_start_key
        ListOptions jobOpts;
        jobOpts.projectId = "p1";
        jobOpts.limit = 1;
        auto j1 = rows->listPage(Kind::Job, jobOpts).wait();
        CHECK(j1 && j1.value().hasMore && j1.value().nextCursor == "j1");
        jobOpts.cursor = j1.value().nextCursor;
        auto j2 = rows->listPage(Kind::Job, jobOpts).wait();
        CHECK(j2 && !j2.value().hasMore && j2.value().nextCursor.empty());

        // Timelines: camelCase projectId, array response (no pagination cursor)
        ListOptions tlOpts;
        tlOpts.projectId = "p1";
        auto tl = rows->listPage(Kind::Timeline, tlOpts).wait();
        CHECK(tl && !tl.value().hasMore && tl.value().nextCursor.empty());
        CHECK(textOf(tl.value().body).find("Main") != std::string::npos);
    } else if (name == "document") {
        auto wf = rows->loadDocument(DocumentKind::Workflow, "w1").wait();
        CHECK(wf && textOf(wf.value()).find("Flow") != std::string::npos);
        auto tl = rows->loadDocument(DocumentKind::Timeline, "t1").wait();
        CHECK(tl && textOf(tl.value()).find("24") != std::string::npos);
        auto missing = rows->loadDocument(DocumentKind::Workflow, "none").wait();
        CHECK(!missing && missing.error().code == Errc::NotFound);
        // A JS script reads jsScripts.get and a mini app reads applications.get.
        auto script = rows->loadDocument(DocumentKind::JsScript, "j1").wait();
        CHECK(script && textOf(script.value()).find("A script") != std::string::npos);
        auto app = rows->loadDocument(DocumentKind::Application, "a1").wait();
        CHECK(app && textOf(app.value()).find("An app") != std::string::npos);
        auto crossed = rows->loadDocument(DocumentKind::Application, "j1").wait();
        CHECK(!crossed && crossed.error().code == Errc::NotFound);
    } else if (name == "grants") {
        rows->setProject("proj-2");
        CHECK(rows->grants().projectId == "proj-2");
        auto deniedRow = rows->list(Kind::Job, "{}").wait();
        CHECK(!deniedRow && deniedRow.error().code == Errc::NotGranted);
        auto deniedDoc = rows->loadDocument(DocumentKind::Script, "s1").wait();
        CHECK(!deniedDoc && deniedDoc.error().code == Errc::NotGranted);
    } else if (name == "errors") {
        auto unauth = rows->get(Kind::Asset, "unauth").wait();
        CHECK(!unauth && unauth.error().code == Errc::Unauthorized);
    } else if (name == "watch") {
        // Lazy connect: zero WS connections before watch().
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
        CHECK(router.wsConnections() == 0);

        // A4-6: Scope to project p1 so empty/foreign project events are dropped, then switch via setProject.
        rows->setProject("p1");

        auto rx = std::make_shared<InlineReceiver>();
        std::mutex evMutex;
        std::condition_variable evCv;
        std::vector<RowEvent> assetEvents;
        auto sub = rows->watch(Kind::Asset, rx, [&](const RowEvent& ev) {
            std::lock_guard lock(evMutex);
            assetEvents.push_back(ev);
            evCv.notify_all();
        });

        router.broadcastWsText(
            R"({"type":"resource_change","resource_type":"asset","event":"created",)"
            R"("resource":{"id":"a-no-proj","updated_at":"2026-12-04T11:00:00Z"}})");
        router.broadcastWsText(
            R"({"type":"resource_change","resource_type":"asset","event":"created",)"
            R"("resource":{"id":"a-foreign","project_id":"p-other","updated_at":"2026-12-04T11:00:00Z"}})");
        router.broadcastWsText(
            R"({"type":"resource_change","resource_type":"asset","event":"created",)"
            R"("resource":{"id":"a-new","project_id":"p1","updated_at":"2026-12-04T11:00:00Z"},"writer_instance":"w-1"})");
        router.broadcastWsText(
            R"({"type":"resource_change","resource_type":"workflow","event":"updated",)"
            R"("resource":{"id":"w-other","project_id":"p1"}})");
        router.broadcastWsText(R"({"type":"resource_resync"})");
        router.broadcastWsText(
            R"({"type":"resource_change","resource_type":"asset","event":"deleted",)"
            R"("resource":{"id":"a-new","project_id":"p1"}})");

        {
            std::unique_lock lock(evMutex);
            CHECK(evCv.wait_for(lock, std::chrono::seconds(5), [&] { return assetEvents.size() >= 4; }));
            // [0]: Initial Resync on Mode set to text ack
            CHECK(assetEvents[0].kind == Kind::Asset && assetEvents[0].id.empty() &&
                  assetEvents[0].event == ChangeEvent::Resync);
            // [1]: Created for a-new in p1 (a-no-proj, a-foreign, w-other filtered out)
            CHECK(assetEvents[1].kind == Kind::Asset && assetEvents[1].id == "a-new" &&
                  assetEvents[1].event == ChangeEvent::Created &&
                  assetEvents[1].revision.updatedAt == "2026-12-04T11:00:00Z" &&
                  assetEvents[1].writerInstance == "w-1");
            // [2]: Explicit Resync (always allowed)
            CHECK(assetEvents[2].kind == Kind::Asset && assetEvents[2].id.empty() &&
                  assetEvents[2].event == ChangeEvent::Resync);
            // [3]: Deleted for a-new in p1
            CHECK(assetEvents[3].kind == Kind::Asset && assetEvents[3].id == "a-new" &&
                  assetEvents[3].event == ChangeEvent::Deleted && assetEvents[3].revision.updatedAt.empty());
        }

        // Switch project to p2 via setProject(): p1 events now filtered out, p2 events delivered!
        rows->setProject("p2");
        router.broadcastWsText(
            R"({"type":"resource_change","resource_type":"asset","event":"created",)"
            R"("resource":{"id":"a-p1-after-switch","project_id":"p1"}})");
        router.broadcastWsText(
            R"({"type":"resource_change","resource_type":"asset","event":"created",)"
            R"("resource":{"id":"a-p2","project_id":"p2","updated_at":"2026-12-04T12:00:00Z"}})");
        {
            std::unique_lock lock(evMutex);
            CHECK(evCv.wait_for(lock, std::chrono::seconds(5), [&] { return assetEvents.size() >= 5; }));
            CHECK(assetEvents[4].kind == Kind::Asset && assetEvents[4].id == "a-p2" &&
                  assetEvents[4].event == ChangeEvent::Created);
        }
        CHECK(router.wsConnections() == 1);
    } else if (name == "shutdown") {
        auto op = rows->get(Kind::Asset, "a1");
        std::this_thread::sleep_for(std::chrono::milliseconds(30));
        CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        auto res = std::move(op).wait();
        CHECK(!res && res.error().code == Errc::Cancelled);
        return;
    } else if (name == "typed") {
        // Asset + AssetPage + missing -> NotFound
        auto rawAsset = rows->get(Kind::Asset, "a1").wait();
        CHECK(rawAsset);
        auto asset = decodeAsset(rawAsset.value());
        CHECK(asset && asset.value().id == "a1" && asset.value().name == "one.png");

        auto rawMissing = rows->get(Kind::Asset, "missing").wait();
        CHECK(rawMissing);
        auto missing = decodeAsset(rawMissing.value());
        CHECK(!missing && missing.error().code == Errc::NotFound);

        ListOptions assetOpts;
        assetOpts.projectId = "p1";
        assetOpts.limit = 1;
        auto rawAssetPage = rows->listPage(Kind::Asset, assetOpts).wait();
        CHECK(rawAssetPage);
        auto assetPage = decodeAssetPage(rawAssetPage.value());
        CHECK(assetPage && assetPage.value().assets.size() == 1 && assetPage.value().assets[0].id == "a1" &&
              assetPage.value().next == std::optional<std::string>{"c1"});

        // Project + ProjectPage
        auto rawProject = rows->get(Kind::Project, "p1").wait();
        CHECK(rawProject);
        auto project = decodeProject(rawProject.value());
        CHECK(project && project.value().id == "p1" && project.value().name == "Server Project" &&
              project.value().threadId == std::optional<std::string>{"th1"});

        auto rawProjectPage = rows->listPage(Kind::Project, {}).wait();
        CHECK(rawProjectPage);
        auto projectPage = decodeProjectPage(rawProjectPage.value());
        CHECK(projectPage && projectPage.value().projects.size() == 1 &&
              projectPage.value().projects[0].name == "Server Project");

        // Job + JobPage
        auto rawJob = rows->get(Kind::Job, "j1").wait();
        CHECK(rawJob);
        auto job = decodeJob(rawJob.value());
        CHECK(job && job.value().id == "j1" && job.value().status == "running" &&
              job.value().name == std::optional<std::string>{"Server Job"});

        ListOptions jobOpts;
        jobOpts.projectId = "p1";
        jobOpts.limit = 1;
        auto rawJobPage = rows->listPage(Kind::Job, jobOpts).wait();
        CHECK(rawJobPage);
        auto jobPage = decodeJobPage(rawJobPage.value());
        CHECK(jobPage && jobPage.value().jobs.size() == 1 && jobPage.value().jobs[0].id == "j1" &&
              jobPage.value().next_start_key == std::optional<std::string>{"j1"});

        // Thread + ThreadPage
        auto rawThread = rows->get(Kind::Thread, "th1").wait();
        CHECK(rawThread);
        auto thread = decodeThread(rawThread.value());
        CHECK(thread && thread.value().id == "th1" &&
              thread.value().title == std::optional<std::string>{"Server Thread"} &&
              thread.value().kind == protocol::threads::ThreadKind::Create);

        auto rawThreadPage = rows->listPage(Kind::Thread, {}).wait();
        CHECK(rawThreadPage);
        auto threadPage = decodeThreadPage(rawThreadPage.value());
        CHECK(threadPage && threadPage.value().threads.size() == 1 && threadPage.value().threads[0].id == "th1" &&
              threadPage.value().next == std::optional<std::string>{"th-next"});

        // Message + MessagePage
        auto rawMsg = rows->get(Kind::Message, "m1").wait();
        CHECK(rawMsg);
        auto msg = decodeMessage(rawMsg.value());
        CHECK(bool(msg) && msg.value().id == "m1" && msg.value().role == "user");
        if (msg) {
            const auto& content = msg.value().content;
            CHECK(content.has_value());
            if (content.has_value()) {
                CHECK(std::holds_alternative<std::string>(*content) &&
                      std::get<std::string>(*content) == "Hello server");
            }
        }

        auto rawMsgPage = rows->listPage(Kind::Message, {}).wait();
        CHECK(rawMsgPage);
        auto msgPage = decodeMessagePage(rawMsgPage.value());
        CHECK(msgPage && msgPage.value().messages.size() == 1 && msgPage.value().messages[0].id == "m1" &&
              msgPage.value().next == std::optional<std::string>{"m-next"});
    } else {
        throw std::runtime_error("unknown case");
    }
    CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
}

} // namespace

int main(int argc, char** argv) {
    try {
        WinsockScope winsock;
        (void)winsock;
        CHECK(argc == 2);
        run(argv[1]);
        std::cout << "PASS rows_server_loopback_" << argv[1] << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
