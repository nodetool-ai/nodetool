#include <nodetool/core/detail/thread_role.h>
#include <nodetool/session/change_feed.h>
#include <nodetool/session/identity.h>
#include <nodetool/session/session.h>
#include <nodetool/session/transport.h>

#include <nlohmann/json.hpp>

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

#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <cctype>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <cstdint>
#include <cstring>
#include <future>
#include <iostream>
#include <memory>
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
using namespace nodetool::session;
using Json = nlohmann::json;
using namespace std::chrono_literals;

#define CHECK(x)                                                   \
    do {                                                           \
        if (!(x)) throw std::runtime_error(std::string("CHECK failed: ") + #x); \
    } while (false)

namespace {

#ifdef _WIN32
using SocketHandle = SOCKET;
constexpr SocketHandle kInvalidSocket = INVALID_SOCKET;

class WinsockGuard {
public:
    WinsockGuard() {
        WSADATA wsa{};
        if (::WSAStartup(MAKEWORD(2, 2), &wsa) != 0) throw std::runtime_error("WSAStartup failed");
    }
    ~WinsockGuard() { ::WSACleanup(); }
    WinsockGuard(const WinsockGuard&) = delete;
    WinsockGuard& operator=(const WinsockGuard&) = delete;
};

int pollReadable(SocketHandle fd, int timeoutMs) noexcept {
    WSAPOLLFD pfd{};
    pfd.fd = fd;
    pfd.events = POLLIN;
    return ::WSAPoll(&pfd, 1, timeoutMs);
}
#else
using SocketHandle = int;
constexpr SocketHandle kInvalidSocket = -1;

struct WinsockGuard {};

int pollReadable(SocketHandle fd, int timeoutMs) noexcept {
    pollfd pfd{};
    pfd.fd = fd;
    pfd.events = POLLIN;
    return ::poll(&pfd, 1, timeoutMs);
}
#endif

class ScopedSocket {
public:
    explicit ScopedSocket(SocketHandle fd = kInvalidSocket) noexcept : m_fd(fd) {}
    ~ScopedSocket() { reset(); }
    ScopedSocket(const ScopedSocket&) = delete;
    ScopedSocket& operator=(const ScopedSocket&) = delete;
    ScopedSocket(ScopedSocket&& other) noexcept : m_fd(std::exchange(other.m_fd, kInvalidSocket)) {}
    ScopedSocket& operator=(ScopedSocket&& other) noexcept {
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

bool sendAll(SocketHandle fd, std::string_view data) {
#ifdef MSG_NOSIGNAL
    constexpr int kFlags = MSG_NOSIGNAL;
#else
    constexpr int kFlags = 0;
#endif
    std::size_t off = 0;
    while (off < data.size()) {
#ifdef _WIN32
        const auto chunk = static_cast<int>(std::min<std::size_t>(data.size() - off, 65536));
        const auto n = ::send(fd, data.data() + off, chunk, kFlags);
#else
        const auto n = ::send(fd, data.data() + off, data.size() - off, kFlags);
#endif
        if (n <= 0) return false;
        off += static_cast<std::size_t>(n);
    }
    return true;
}

bool recvSome(SocketHandle fd, std::string& buf, const std::atomic<bool>& stop) {
    while (!stop.load(std::memory_order_acquire)) {
        const int rc = pollReadable(fd, 20);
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

std::string toLowerAscii(std::string_view s) {
    std::string out(s);
    std::ranges::transform(out, out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

std::string trimAscii(std::string_view s) {
    const auto first = s.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) return {};
    const auto last = s.find_last_not_of(" \t\r\n");
    return std::string(s.substr(first, last - first + 1));
}

std::string textOf(const Bytes& b) {
    const auto v = b.view();
    return {reinterpret_cast<const char*>(v.data()), v.size()};
}

// --- RFC 6455 SHA-1 + Base64 for loopback WS test server ---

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
    const std::string combined = std::string(clientKey) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    const auto digest = sha1Digest(combined);
    return base64Encode(digest);
}

std::string encodeServerWsFrame(std::uint8_t opcode, std::string_view payload) {
    std::string frame;
    frame.push_back(static_cast<char>(0x80U | (opcode & 0x0FU)));
    if (payload.size() < 126U) {
        frame.push_back(static_cast<char>(payload.size()));
    } else if (payload.size() <= 65535U) {
        frame.push_back(static_cast<char>(126U));
        frame.push_back(static_cast<char>((payload.size() >> 8U) & 0xFFU));
        frame.push_back(static_cast<char>(payload.size() & 0xFFU));
    } else {
        frame.push_back(static_cast<char>(127U));
        const std::uint64_t len = payload.size();
        for (int i = 7; i >= 0; --i) {
            frame.push_back(static_cast<char>((len >> static_cast<unsigned>(i * 8)) & 0xFFU));
        }
    }
    frame.append(payload);
    return frame;
}

struct DecodedClientFrame {
    std::uint8_t opcode = 0;
    std::string payload;
};

// Reads one masked client frame from buf (populating buf from fd as needed).
std::optional<DecodedClientFrame> readClientWsFrame(SocketHandle fd,
                                                    std::string& buf,
                                                    const std::atomic<bool>& stop) {
    auto ensure = [&](std::size_t need) -> bool {
        while (buf.size() < need) {
            if (!recvSome(fd, buf, stop)) return false;
        }
        return true;
    };
    if (!ensure(2)) return std::nullopt;
    const auto b0 = static_cast<std::uint8_t>(buf[0]);
    const auto b1 = static_cast<std::uint8_t>(buf[1]);
    const std::uint8_t opcode = b0 & 0x0FU;
    const bool masked = (b1 & 0x80U) != 0;
    std::uint64_t len = b1 & 0x7FU;
    std::size_t hdr = 2;
    if (len == 126U) {
        if (!ensure(4)) return std::nullopt;
        len = (static_cast<std::uint64_t>(static_cast<std::uint8_t>(buf[2])) << 8U) |
              static_cast<std::uint64_t>(static_cast<std::uint8_t>(buf[3]));
        hdr = 4;
    } else if (len == 127U) {
        if (!ensure(10)) return std::nullopt;
        len = 0;
        for (int i = 0; i < 8; ++i) {
            len = (len << 8U) | static_cast<std::uint64_t>(static_cast<std::uint8_t>(buf[2 + i]));
        }
        hdr = 10;
    }
    std::array<std::uint8_t, 4> mask{};
    if (masked) {
        if (!ensure(hdr + 4)) return std::nullopt;
        for (std::size_t i = 0; i < 4; ++i) {
            mask[i] = static_cast<std::uint8_t>(buf[hdr + i]);
        }
        hdr += 4;
    }
    if (!ensure(hdr + static_cast<std::size_t>(len))) return std::nullopt;
    std::string payload(static_cast<std::size_t>(len), '\0');
    for (std::size_t i = 0; i < len; ++i) {
        const auto byte = static_cast<std::uint8_t>(buf[hdr + i]);
        payload[i] = static_cast<char>(masked ? (byte ^ mask[i % 4U]) : byte);
    }
    buf.erase(0, hdr + static_cast<std::size_t>(len));
    return DecodedClientFrame{opcode, std::move(payload)};
}

// Thread-safe inline test Receiver collecting events synchronously on post().
class TestReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override { fn(); }
    std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
};

// Thread-safe loopback HTTP + WebSocket server for server-session tests.
class LoopbackServer {
public:
    using WsConnHandler = std::function<void(SocketHandle fd, std::string& buf,
                                             const std::map<std::string, std::string>& headers,
                                             const std::atomic<bool>& stop)>;
    struct HttpReq {
        std::string method;
        std::string target;
        std::map<std::string, std::string> headers;
        std::string body;
        bool provedOnConn = false;
    };
    struct HttpResp {
        int status = 200;
        std::string body;
        std::vector<std::pair<std::string, std::string>> headers;
        bool closeAfter = true;
        bool unframed = false;
        bool stall = false;
        int chunkDelayMs = 0;
        std::size_t chunkSize = 0;
    };
    using HttpHandler = std::function<HttpResp(const HttpReq&)>;

    struct State {
        ScopedSocket listen;
        std::uint16_t port = 0;
        std::atomic<bool> stop{false};
        std::string instanceSecret;
        std::string extraReadyHeaders;
        bool closeAfterReady = false;
        HttpHandler httpHandler;
        WsConnHandler wsHandler;

        mutable std::mutex mutex;
        int accepted = 0;
        int wsConnections = 0;
        bool sawAuthOnReady = false;
        std::vector<std::map<std::string, std::string>> readyHeaders;
        int sameConnProofRequests = 0;
        std::vector<std::jthread> workers;

        static void acceptLoop(std::weak_ptr<State> weak) {
            for (;;) {
                auto s = weak.lock();
                if (!s || s->stop.load(std::memory_order_acquire)) return;
                if (pollReadable(s->listen.get(), 20) <= 0) continue;
                ScopedSocket client(::accept(s->listen.get(), nullptr, nullptr));
                if (!client.valid()) continue;
#ifdef SO_NOSIGPIPE
                int one = 1;
                (void)::setsockopt(client.get(), SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
                std::lock_guard lock(s->mutex);
                if (s->stop.load(std::memory_order_acquire)) return;
                ++s->accepted;
                s->workers.emplace_back([weak, fd = std::move(client)](std::stop_token) mutable {
                    if (auto live = weak.lock()) {
                        live->handleClient(std::move(fd));
                    }
                });
            }
        }

        void handleClient(ScopedSocket client) {
            std::string buffer;
            bool provedOnConn = false;
            while (!stop.load(std::memory_order_acquire)) {
                auto end = buffer.find("\r\n\r\n");
                while (end == std::string::npos) {
                    if (!recvSome(client.get(), buffer, stop)) return;
                    end = buffer.find("\r\n\r\n");
                }
                const std::string head = buffer.substr(0, end);
                const auto lineEnd = head.find("\r\n");
                const std::string reqLine = trimAscii(head.substr(0, lineEnd));
                const auto sp1 = reqLine.find(' ');
                const auto sp2 = sp1 == std::string::npos ? std::string::npos : reqLine.find(' ', sp1 + 1);
                const std::string method = sp1 == std::string::npos ? std::string{} : reqLine.substr(0, sp1);
                const std::string target = (sp1 == std::string::npos || sp2 == std::string::npos)
                                               ? std::string{}
                                               : reqLine.substr(sp1 + 1, sp2 - sp1 - 1);
                std::map<std::string, std::string> headers;
                std::size_t contentLength = 0;
                if (lineEnd != std::string::npos) {
                    std::size_t pos = lineEnd + 2;
                    while (pos < head.size()) {
                        const auto next = head.find("\r\n", pos);
                        const std::string_view line = std::string_view(head).substr(
                            pos, next == std::string::npos ? std::string::npos : next - pos);
                        if (const auto colon = line.find(':'); colon != std::string_view::npos) {
                            const std::string name = toLowerAscii(trimAscii(line.substr(0, colon)));
                            const std::string val = trimAscii(line.substr(colon + 1));
                            headers[name] = val;
                            if (name == "content-length") {
                                (void)std::from_chars(val.data(), val.data() + val.size(), contentLength);
                            }
                        }
                        if (next == std::string::npos) break;
                        pos = next + 2;
                    }
                }
                while (buffer.size() < end + 4 + contentLength) {
                    if (!recvSome(client.get(), buffer, stop)) return;
                }
                const std::string body = buffer.substr(end + 4, contentLength);
                buffer.erase(0, end + 4 + contentLength);

                const std::string path = target.substr(0, target.find('?'));
                if (headers.contains("sec-websocket-key") && path == "/ws") {
                    const std::string accept = wsAcceptKey(headers.at("sec-websocket-key"));
                    const std::string upgrade =
                        "HTTP/1.1 101 Switching Protocols\r\n"
                        "Upgrade: websocket\r\n"
                        "Connection: Upgrade\r\n"
                        "Sec-WebSocket-Accept: " +
                        accept + "\r\n\r\n";
                    if (!sendAll(client.get(), upgrade)) return;
                    {
                        std::lock_guard lock(mutex);
                        ++wsConnections;
                    }
                    if (wsHandler) {
                        wsHandler(client.get(), buffer, headers, stop);
                    }
                    return;
                }

                if (method == "GET" && path == "/ready") {
                    {
                        std::lock_guard lock(mutex);
                        readyHeaders.push_back(headers);
                        if (headers.contains("authorization")) {
                            sawAuthOnReady = true;
                        }
                    }
                    std::string nonce;
                    if (const auto it = headers.find("x-nodetool-instance-nonce"); it != headers.end()) {
                        nonce = it->second;
                    }
                    std::string extra;
                    if (!instanceSecret.empty() && !nonce.empty()) {
                        extra = "x-nodetool-instance-proof: " + hmacSha256Hex(instanceSecret, nonce) + "\r\n";
                        provedOnConn = true;
                    }
                    {
                        std::lock_guard lock(mutex);
                        if (!extraReadyHeaders.empty()) {
                            extra += extraReadyHeaders;
                        }
                    }
                    const std::string payload = R"({"status":"ok"})";
                    const std::string resp =
                        "HTTP/1.1 200 OK\r\nConnection: keep-alive\r\nContent-Type: application/json\r\n" + extra +
                        "Content-Length: " + std::to_string(payload.size()) + "\r\n\r\n" + payload;
                    if (!sendAll(client.get(), resp)) return;
                    if (closeAfterReady) {
                        client.reset();
                        return;
                    }
                    continue;
                }

                if (provedOnConn) {
                    std::lock_guard lock(mutex);
                    ++sameConnProofRequests;
                }

                HttpReq req{method, target, std::move(headers), body, provedOnConn};
                HttpResp ans = httpHandler ? httpHandler(req) : HttpResp{404, "{}", {}, true};
                if (ans.stall) {
                    // Send headers then stall body until client disconnects or server stops.
                    const std::string hdr =
                        "HTTP/1.1 200 OK\r\nContent-Length: 1024\r\nConnection: close\r\n\r\n";
                    (void)sendAll(client.get(), hdr);
                    while (!stop.load(std::memory_order_acquire)) {
                        if (pollReadable(client.get(), 20) > 0) {
                            char c = 0;
                            if (::recv(client.get(), &c, 1, MSG_PEEK) <= 0) return;
                        }
                    }
                    return;
                }
                std::string raw = "HTTP/1.1 " + std::to_string(ans.status) + " OK\r\n";
                raw += ans.closeAfter ? "Connection: close\r\n" : "Connection: keep-alive\r\n";
                for (const auto& [k, v] : ans.headers) {
                    raw += k + ": " + v + "\r\n";
                }
                if (!ans.unframed) {
                    raw += "Content-Length: " + std::to_string(ans.body.size()) + "\r\n";
                }
                raw += "\r\n";
                if (!sendAll(client.get(), raw)) return;
                if (method != "HEAD") {
                    if (ans.chunkSize > 0) {
                        for (std::size_t off = 0; off < ans.body.size(); off += ans.chunkSize) {
                            if (stop.load(std::memory_order_acquire)) return;
                            const auto n = std::min(ans.chunkSize, ans.body.size() - off);
                            if (!sendAll(client.get(), std::string_view(ans.body).substr(off, n))) return;
                            if (ans.chunkDelayMs > 0) {
                                std::this_thread::sleep_for(std::chrono::milliseconds(ans.chunkDelayMs));
                            }
                        }
                    } else if (!ans.body.empty()) {
                        if (!sendAll(client.get(), ans.body)) return;
                    }
                }
                if (ans.closeAfter || ans.unframed) return;
            }
        }
    };

    explicit LoopbackServer(HttpHandler http = {},
                            WsConnHandler ws = {},
                            std::string secret = {},
                            bool closeAfterReady = false)
        : m_state(std::make_shared<State>()) {
        m_state->httpHandler = std::move(http);
        m_state->wsHandler = std::move(ws);
        m_state->instanceSecret = std::move(secret);
        m_state->closeAfterReady = closeAfterReady;
        m_state->listen = ScopedSocket(::socket(AF_INET, SOCK_STREAM, 0));
        if (!m_state->listen.valid()) throw std::runtime_error("socket failed");
        int one = 1;
        (void)::setsockopt(m_state->listen.get(), SOL_SOCKET, SO_REUSEADDR,
                           reinterpret_cast<const char*>(&one), sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (::bind(m_state->listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 ||
            ::listen(m_state->listen.get(), 32) != 0) {
            throw std::runtime_error("bind/listen failed");
        }
        socklen_t len = sizeof(addr);
        if (::getsockname(m_state->listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
            throw std::runtime_error("getsockname failed");
        }
        m_state->port = ntohs(addr.sin_port);
        std::weak_ptr<State> weak = m_state;
        m_accept = std::jthread([weak](std::stop_token) { State::acceptLoop(weak); });
    }

    ~LoopbackServer() {
        m_state->stop.store(true, std::memory_order_release);
        if (m_accept.joinable()) m_accept.join();
        m_state->listen.reset();
        std::vector<std::jthread> workers;
        {
            std::lock_guard lock(m_state->mutex);
            workers.swap(m_state->workers);
        }
        for (auto& w : workers) {
            if (w.joinable()) w.join();
        }
    }

    LoopbackServer(const LoopbackServer&) = delete;
    LoopbackServer& operator=(const LoopbackServer&) = delete;

    std::string baseUrl() const { return "http://127.0.0.1:" + std::to_string(m_state->port); }
    std::uint16_t port() const noexcept { return m_state->port; }
    int accepted() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->accepted;
    }
    int wsConnections() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->wsConnections;
    }
    bool sawAuthOnReady() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->sawAuthOnReady;
    }
    std::vector<std::map<std::string, std::string>> readyHeaders() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->readyHeaders;
    }
    void clearReadyHeaders() {
        std::lock_guard lock(m_state->mutex);
        m_state->readyHeaders.clear();
        m_state->sawAuthOnReady = false;
    }
    int sameConnProofRequests() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->sameConnProofRequests;
    }
    void setExtraReadyHeaders(std::string headers) {
        std::lock_guard lock(m_state->mutex);
        m_state->extraReadyHeaders = std::move(headers);
    }

private:
    std::shared_ptr<State> m_state;
    std::jthread m_accept;
};

void testTransportBufferedStream() {
    LoopbackServer srv([](const LoopbackServer::HttpReq& req) -> LoopbackServer::HttpResp {
        if (req.method == "HEAD") {
            return {200, "", {{"X-Tag", "head-ok"}}, true};
        }
        if (req.method == "POST") {
            return {200, "echo:" + req.body, {{"Content-Type", "application/json"}}, true};
        }
        if (req.target == "/unframed") {
            return {200, "raw-close-body", {}, true, true};
        }
        if (req.target == "/stream") {
            return {200, std::string(40000, 'A'), {{"X-Stream", "yes"}}, true};
        }
        return {200, "hello-get", {{"X-Get", "1"}}, true};
    });

    auto transport = makeTransport(4);
    // 1. Buffered GET using 3-arg convenience overload
    {
        std::promise<Result<Response>> p;
        auto f = p.get_future();
        transport->send(Request{srv.baseUrl() + "/get", {}, Priority::Interactive, false, false, {}, {}},
                        [&](Result<Response> r) { p.set_value(std::move(r)); }, {});
        auto res = f.get();
        CHECK(res && res.value().status == 200 && res.value().body == "hello-get" && res.value().framed);
        CHECK(res.value().headers.at("x-get") == "1");
    }
    // 2. Buffered POST
    {
        std::promise<Result<Response>> p;
        auto f = p.get_future();
        transport->send(Request{srv.baseUrl() + "/post", {}, Priority::Default, false, true, R"({"k":1})", {}},
                        [&](Result<Response> r) { p.set_value(std::move(r)); }, {});
        auto res = f.get();
        CHECK(res && res.value().status == 200 && res.value().body == R"(echo:{"k":1})");
    }
    // 3. Buffered HEAD
    {
        std::promise<Result<Response>> p;
        auto f = p.get_future();
        transport->send(Request{srv.baseUrl() + "/head", {}, Priority::Default, true, false, {}, {}},
                        [&](Result<Response> r) { p.set_value(std::move(r)); }, {});
        auto res = f.get();
        CHECK(res && res.value().status == 200 && res.value().headers.at("x-tag") == "head-ok" && res.value().framed);
    }
    // 4. Unframed response sets framed == false
    {
        std::promise<Result<Response>> p;
        auto f = p.get_future();
        transport->send(Request{srv.baseUrl() + "/unframed", {}, Priority::Default, false, false, {}, {}},
                        [&](Result<Response> r) { p.set_value(std::move(r)); }, {});
        auto res = f.get();
        CHECK(res && res.value().body == "raw-close-body" && !res.value().framed);
    }
    // 5. Streaming with accept returning false aborts before any sink call
    {
        std::atomic<int> sinkCalls{0};
        std::promise<Result<Response>> p;
        auto f = p.get_future();
        Request req;
        req.url = srv.baseUrl() + "/stream";
        req.accept = [](int status, const std::map<std::string, std::string>& hdrs) {
            return status == 200 && hdrs.contains("x-missing");
        };
        transport->send(
            std::move(req),
            [&](Bytes, std::function<void(Result<void>)> ack) {
                ++sinkCalls;
                ack({});
            },
            [&](Result<Response> r) { p.set_value(std::move(r)); },
            {});
        auto res = f.get();
        CHECK(!res);
        CHECK(sinkCalls.load() == 0);
    }
    CHECK(transport->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
}

void testTransportBackpressureCancel() {
    const std::string bigPayload(std::size_t{128} * 1024U, 'Z');
    LoopbackServer srv([&](const LoopbackServer::HttpReq& req) -> LoopbackServer::HttpResp {
        if (req.target == "/stall") {
            LoopbackServer::LoopbackServer::HttpResp r;
            r.stall = true;
            return r;
        }
        return {200, bigPayload, {}, true};
    });

    // 1. Streaming backpressure via async sink ack
    {
        auto transport = makeTransport(2, 5s);
        Lane ackLane(1);
        std::mutex m;
        std::string collected;
        std::atomic<int> concurrent{0};
        std::atomic<int> maxConcurrent{0};
        std::promise<Result<Response>> p;
        auto f = p.get_future();

        transport->send(
            Request{srv.baseUrl() + "/big", {}, Priority::Interactive, false, false, {}, {}},
            [&](Bytes chunk, std::function<void(Result<void>)> ack) {
                const int now = ++concurrent;
                int prev = maxConcurrent.load();
                while (now > prev && !maxConcurrent.compare_exchange_weak(prev, now)) {}
                (void)ackLane.post(Priority::Default, [&, chunk = std::move(chunk), ack = std::move(ack)](std::stop_token) {
                    std::this_thread::sleep_for(2ms);
                    {
                        std::lock_guard lock(m);
                        collected += textOf(chunk);
                    }
                    --concurrent;
                    ack({});
                });
            },
            [&](Result<Response> r) { p.set_value(std::move(r)); },
            {});

        auto res = f.get();
        CHECK(res && res.value().status == 200);
        CHECK(collected == bigPayload);
        CHECK(maxConcurrent.load() == 1);
        CHECK(ackLane.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 2. Cancellation via stop_token on stalled stream
    {
        auto transport = makeTransport(2, 5s);
        std::stop_source stop;
        std::promise<Result<Response>> p;
        auto f = p.get_future();
        transport->send(
            Request{srv.baseUrl() + "/stall", {}, Priority::Interactive, false, false, {}, {}},
            [](Bytes, std::function<void(Result<void>)> ack) { ack({}); },
            [&](Result<Response> r) { p.set_value(std::move(r)); },
            stop.get_token());
        std::this_thread::sleep_for(30ms);
        stop.request_stop();
        CHECK(f.wait_for(2s) == std::future_status::ready);
        auto res = f.get();
        CHECK(!res && res.error().code == Errc::Cancelled);
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 3. Inactivity timeout on stalled stream
    {
        auto transport = makeTransport(2, 120ms);
        std::promise<Result<Response>> p;
        auto f = p.get_future();
        transport->send(
            Request{srv.baseUrl() + "/stall", {}, Priority::Interactive, false, false, {}, {}},
            [](Bytes, std::function<void(Result<void>)> ack) { ack({}); },
            [&](Result<Response> r) { p.set_value(std::move(r)); },
            {});
        CHECK(f.wait_for(2s) == std::future_status::ready);
        auto res = f.get();
        CHECK(!res && res.error().code == Errc::Timeout);
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

void testTransportShutdownWatcher() {
    // 1. Re-entrant send() after shutdown must not deadlock
    {
        auto transport = makeTransport(1);
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete);
        bool innerCalled = false;
        transport->send(
            Request{"http://127.0.0.1:1/x", {}, Priority::Default, false, false, {}, {}},
            [&](Result<Response> r1) {
                CHECK(!r1 && r1.error().code == Errc::Cancelled);
                transport->watchSession([] { return false; }, {});
                innerCalled = true;
            },
            {});
        CHECK(innerCalled);
    }
    // 2. shutdown() called from expired() on watcher thread must not self-join deadlock
    {
        std::shared_ptr<Transport> transport = makeTransport(1);
        std::promise<ShutdownStatus> p;
        auto f = p.get_future();
        std::weak_ptr<Transport> weak = transport;
        transport->watchSession(
            [] { return true; },
            [weak, &p] {
                if (auto live = weak.lock()) {
                    p.set_value(live->shutdown(std::chrono::steady_clock::now() + 2s));
                }
            });
        CHECK(f.wait_for(2s) == std::future_status::ready);
        CHECK(f.get() == ShutdownStatus::Complete);
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

void testIdentityHappyWrongDrop() {
    // RFC 4231 Test Case 2
    CHECK(hmacSha256Hex("Jefe", "what do ya want for nothing?") ==
          "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");

    const std::string kSecret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    // 1. Happy path: valid proof executes Step 2 on exact same socket, without auth on /ready
    {
        std::mutex authMutex;
        std::string seenAuth;
        std::atomic<int> step2Count{0};
        LoopbackServer srv(
            [&](const LoopbackServer::HttpReq& req) -> LoopbackServer::HttpResp {
                ++step2Count;
                if (const auto it = req.headers.find("authorization"); it != req.headers.end()) {
                    std::lock_guard lock(authMutex);
                    seenAuth = it->second;
                }
                return {200, R"({"ok":true})", {}, true};
            },
            {}, kSecret, false);

        net::Client client;
        Request req;
        req.url = srv.baseUrl() + "/trpc/timeline.update";
        req.post = true;
        req.body = R"({"id":"t1"})";
        req.headers["authorization"] = "Bearer secret-tok";

        auto res = pinnedIdentityRequest(client, req, kSecret, 5000, {});
        CHECK(res && res.value().status == 200 && res.value().body == R"({"ok":true})");
        CHECK(step2Count.load() == 1);
        CHECK(srv.sameConnProofRequests() == 1);
        CHECK(srv.accepted() == 1);
        CHECK(!srv.sawAuthOnReady());
        {
            std::lock_guard lock(authMutex);
            CHECK(seenAuth == "Bearer secret-tok");
        }
        CHECK(client.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 2. Wrong proof: fails with WrongServer WITHOUT sending Step 2
    {
        std::atomic<int> step2Count{0};
        LoopbackServer srv(
            [&](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
                ++step2Count;
                return {200, "{}", {}, true};
            },
            {}, "wrong-secret", false);

        net::Client client;
        Request req;
        req.url = srv.baseUrl() + "/trpc/timeline.update";
        req.post = true;
        req.body = R"({"id":"t1"})";
        req.headers["authorization"] = "Bearer secret-tok";

        auto res = pinnedIdentityRequest(client, req, kSecret, 5000, {});
        CHECK(!res && res.error().code == Errc::WrongServer);
        CHECK(step2Count.load() == 0);
        CHECK(!srv.sawAuthOnReady());
        CHECK(client.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 3. Connection drop between Step 1 and Step 2: fails with Offline WITHOUT opening a 2nd socket
    {
        std::atomic<int> step2Count{0};
        LoopbackServer srv(
            [&](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
                ++step2Count;
                return {200, "{}", {}, true};
            },
            {}, kSecret, /*closeAfterReady=*/true);

        net::Client client;
        Request req;
        req.url = srv.baseUrl() + "/trpc/timeline.update";
        req.post = true;
        req.body = R"({"id":"t1"})";
        req.headers["authorization"] = "Bearer secret-tok";

        auto res = pinnedIdentityRequest(client, req, kSecret, 5000, {});
        CHECK(!res && res.error().code == Errc::Offline);
        CHECK(srv.accepted() == 1);
        CHECK(step2Count.load() == 0);
        CHECK(!srv.sawAuthOnReady());
        CHECK(client.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

void testFeedTextMsgpackPing() {
    std::mutex srvMutex;
    std::string seenAuth;
    bool sawSetMode = false;
    bool sawPong = false;

    LoopbackServer srv(
        {},
        [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>& headers,
            const std::atomic<bool>& stop) {
            {
                std::lock_guard lock(srvMutex);
                if (const auto it = headers.find("authorization"); it != headers.end()) {
                    seenAuth = it->second;
                }
            }
            // Expect set_mode text command on open
            auto f1 = readClientWsFrame(fd, buf, stop);
            if (!f1) return;
            const Json cmd = Json::parse(f1->payload, nullptr, false);
            if (cmd.is_object() && cmd.value("command", "") == "set_mode" &&
                cmd.contains("data") && cmd["data"].value("mode", "") == "text") {
                std::lock_guard lock(srvMutex);
                sawSetMode = true;
            }
            // Send mode ack (should be ignored cleanly)
            (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));

            // Send server ping and verify client replies pong
            (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"type":"ping"})"));
            auto f2 = readClientWsFrame(fd, buf, stop);
            if (f2) {
                const Json pong = Json::parse(f2->payload, nullptr, false);
                if (pong.is_object() && pong.value("type", "") == "pong") {
                    std::lock_guard lock(srvMutex);
                    sawPong = true;
                }
            }

            // Send JSON text resource_change (timelinesequence)
            const std::string textChange =
                R"({"type":"resource_change","resource_type":"TimelineSequence","event":"updated",)"
                R"("resource":{"id":"tl-1","updated_at":"2026-12-04T12:00:00Z"},)"
                R"("schema_version":3,"writer_instance":"inst-a","ops":[{"op":"replace","path":"/fps"}]})";
            (void)sendAll(fd, encodeServerWsFrame(0x1U, textChange));

            // Send MsgPack binary resource_change (asset)
            const Json binPayload = {
                {"type", "resource_change"},
                {"resource_type", "asset"},
                {"event", "created"},
                {"resource", {{"id", "asset-9"}, {"updated_at", "2026-12-04T12:01:00Z"}}},
                {"writer_instance", "inst-b"},
            };
            const auto packed = Json::to_msgpack(binPayload);
            std::string binStr(reinterpret_cast<const char*>(packed.data()), packed.size());
            (void)sendAll(fd, encodeServerWsFrame(0x2U, binStr));

            // Keep socket open until stop or client closes
            while (!stop.load(std::memory_order_acquire)) {
                if (pollReadable(fd, 20) > 0) {
                    char tmp[64];
                    if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                }
            }
        });

    ChangeFeedOptions opts;
    opts.baseUrl = srv.baseUrl();
    opts.token = "ws-bearer-123";
    opts.initialBackoff = 20ms;
    opts.pingInterval = 0ms;

    ResourceChangeFeed feed(std::move(opts));
    // Lazy connect: no socket before subscribe
    std::this_thread::sleep_for(30ms);
    CHECK(srv.wsConnections() == 0);

    auto rx = std::make_shared<TestReceiver>();
    std::mutex evMutex;
    std::condition_variable evCv;
    std::vector<ResourceChangeEvent> allEvents;
    std::vector<ResourceChangeEvent> timelineOnly;

    auto subAll = feed.subscribe(rx, [&](const ResourceChangeEvent& ev) {
        std::lock_guard lock(evMutex);
        allEvents.push_back(ev);
        evCv.notify_all();
    });
    auto subTl = feed.subscribe({"timelinesequence"}, rx, [&](const ResourceChangeEvent& ev) {
        std::lock_guard lock(evMutex);
        timelineOnly.push_back(ev);
        evCv.notify_all();
    });

    {
        std::unique_lock lock(evMutex);
        // Expect initial Resync on Mode set to text ack, followed by tl-1 and asset-9.
        CHECK(evCv.wait_for(lock, 5s, [&] { return allEvents.size() >= 3 && timelineOnly.size() >= 2; }));
    }
    CHECK(srv.wsConnections() == 1);
    {
        std::lock_guard lock(srvMutex);
        CHECK(seenAuth == "Bearer ws-bearer-123");
        CHECK(sawSetMode);
        CHECK(sawPong);
    }
    {
        std::lock_guard lock(evMutex);
        CHECK(allEvents.size() == 3);
        CHECK(allEvents[0].event == EventKind::Resync && allEvents[0].id.empty());
        CHECK(allEvents[1].resourceType == "timelinesequence");
        CHECK(allEvents[1].id == "tl-1");
        CHECK(allEvents[1].event == EventKind::Updated);
        CHECK(allEvents[1].updatedAt == "2026-12-04T12:00:00Z");
        CHECK(allEvents[1].schemaVersion == 3);
        CHECK(allEvents[1].writerInstance == "inst-a");
        CHECK(textOf(allEvents[1].ops).find("replace") != std::string::npos);

        CHECK(allEvents[2].resourceType == "asset");
        CHECK(allEvents[2].id == "asset-9");
        CHECK(allEvents[2].event == EventKind::Created);
        CHECK(allEvents[2].writerInstance == "inst-b");

        CHECK(timelineOnly.size() == 2);
        CHECK(timelineOnly[0].event == EventKind::Resync && timelineOnly[0].id.empty());
        CHECK(timelineOnly[1].id == "tl-1");
    }

    // Late subscriber joining an already-ready session gets an immediate initial Resync.
    {
        std::atomic<int> lateResyncs{0};
        auto subLate = feed.subscribe({"asset"}, rx, [&](const ResourceChangeEvent& ev) {
            if (ev.event == EventKind::Resync) ++lateResyncs;
        });
        CHECK(lateResyncs.load() == 1);
    }

    CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
}

void testFeedOpenProject() {
    std::atomic<int> connNum{0};
    std::mutex seenMutex;
    std::condition_variable seenCv;
    std::vector<std::pair<int, std::string>> seen; // (connection, project_id)
    auto readProject = [&](int n, SocketHandle fd, std::string& buf, const std::atomic<bool>& stop) {
        auto frame = readClientWsFrame(fd, buf, stop);
        if (!frame) return false;
        const Json cmd = Json::parse(frame->payload, nullptr, false);
        if (!cmd.is_object() || cmd.value("command", "") != "set_open_project") return false;
        std::lock_guard lock(seenMutex);
        seen.emplace_back(n, cmd["data"].value("project_id", ""));
        seenCv.notify_all();
        return true;
    };
    LoopbackServer srv(
        {},
        [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
            const std::atomic<bool>& stop) {
            const int n = ++connNum;
            (void)readClientWsFrame(fd, buf, stop); // set_mode
            (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
            if (!readProject(n, fd, buf, stop)) return; // sent on connect
            if (n == 1) {
                (void)readProject(n, fd, buf, stop); // sent on change
                return;                              // drop: the feed reconnects
            }
            while (!stop.load(std::memory_order_acquire)) {
                if (pollReadable(fd, 20) > 0) {
                    char tmp[64];
                    if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                }
            }
        });

    ChangeFeedOptions opts;
    opts.baseUrl = srv.baseUrl();
    opts.initialBackoff = 20ms;
    opts.pingInterval = 0ms;
    ResourceChangeFeed feed(std::move(opts));
    feed.setOpenProject("p1"); // before any socket: kept for the first connection
    auto rx = std::make_shared<TestReceiver>();
    auto sub = feed.subscribe(rx, [](const ResourceChangeEvent&) {});
    auto waitFor = [&](std::size_t count) {
        std::unique_lock lock(seenMutex);
        return seenCv.wait_for(lock, 5s, [&] { return seen.size() >= count; });
    };
    CHECK(waitFor(1));
    feed.setOpenProject("p2");
    feed.setOpenProject("p2"); // unchanged: no second frame
    CHECK(waitFor(3));
    {
        std::lock_guard lock(seenMutex);
        CHECK(seen.size() == 3);
        CHECK(seen[0] == std::make_pair(1, std::string("p1")));
        CHECK(seen[1] == std::make_pair(1, std::string("p2")));
        CHECK(seen[2] == std::make_pair(2, std::string("p2"))); // resent after reconnect
    }
    CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
}

void testFeedResyncReconnect() {
    std::atomic<int> connNum{0};
    LoopbackServer srv(
        {},
        [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
            const std::atomic<bool>& stop) {
            const int n = ++connNum;
            (void)readClientWsFrame(fd, buf, stop); // set_mode
            // Acknowledge set_mode text on every connection (triggers initial / reconnect Resync).
            (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
            if (n == 1) {
                // First connection: allow initial Resync to deliver, then drop socket abruptly.
                std::this_thread::sleep_for(40ms);
                return; // closes fd -> triggers reconnect!
            }
            // Second connection: send a post-reconnect change event and stay open.
            const std::string change =
                R"({"type":"resource_change","resource_type":"workflow","event":"deleted","resource":{"id":"wf-7"}})";
            (void)sendAll(fd, encodeServerWsFrame(0x1U, change));
            while (!stop.load(std::memory_order_acquire)) {
                if (pollReadable(fd, 20) > 0) {
                    char tmp[64];
                    if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                }
            }
        });

    ChangeFeedOptions opts;
    opts.baseUrl = srv.baseUrl();
    opts.initialBackoff = 20ms;
    opts.maxBackoff = 100ms;
    opts.pingInterval = 0ms;

    ResourceChangeFeed feed(std::move(opts));
    auto rx = std::make_shared<TestReceiver>();

    std::mutex m;
    std::condition_variable cv;
    std::vector<ResourceChangeEvent> events;
    auto sub = feed.subscribe({"workflow"}, rx, [&](const ResourceChangeEvent& ev) {
        std::lock_guard lock(m);
        events.push_back(ev);
        cv.notify_all();
    });

    {
        std::unique_lock lock(m);
        // Expect: [0] initial Mode-set Resync, [1] reconnect Mode-set Resync, [2] workflow deleted
        CHECK(cv.wait_for(lock, 5s, [&] { return events.size() >= 3; }));
        CHECK(events[0].event == EventKind::Resync && events[0].id.empty());
        CHECK(events[1].event == EventKind::Resync && events[1].id.empty());
        CHECK(events[2].event == EventKind::Deleted && events[2].resourceType == "workflow" &&
              events[2].id == "wf-7");
    }
    CHECK(srv.wsConnections() >= 2);
    CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
}

void testFeedUnsubscribeShutdown() {
    // 1. Dropping Subscription stops further callbacks cleanly
    {
        std::mutex sendMutex;
        std::condition_variable sendCv;
        bool sendSecond = false;

        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"script","event":"updated","resource":{"id":"s1"}})"));
                {
                    std::unique_lock lock(sendMutex);
                    sendCv.wait_for(lock, 2s, [&] { return sendSecond || stop.load(); });
                }
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"script","event":"updated","resource":{"id":"s2"}})"));
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.initialBackoff = 20ms;
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();

        std::mutex m;
        std::condition_variable cv;
        std::vector<std::string> ids;
        {
            auto sub = feed.subscribe({"script"}, rx, [&](const ResourceChangeEvent& ev) {
                std::lock_guard lock(m);
                ids.push_back(ev.id);
                cv.notify_all();
            });
            std::unique_lock lock(m);
            CHECK(cv.wait_for(lock, 3s, [&] { return ids.size() == 1; }));
        } // drop sub!

        {
            std::lock_guard lock(sendMutex);
            sendSecond = true;
        }
        sendCv.notify_all();
        std::this_thread::sleep_for(60ms);
        {
            std::lock_guard lock(m);
            CHECK(ids.size() == 1 && ids[0] == "s1");
        }
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 2. Shutdown during reconnect backoff (unreachable loopback port) completes promptly
    {
        // Bind and immediately close a loopback port to get a guaranteed-refused port.
        ScopedSocket tmp(::socket(AF_INET, SOCK_STREAM, 0));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        CHECK(::bind(tmp.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);
        socklen_t len = sizeof(addr);
        CHECK(::getsockname(tmp.get(), reinterpret_cast<sockaddr*>(&addr), &len) == 0);
        const std::uint16_t deadPort = ntohs(addr.sin_port);
        tmp.reset();

        ChangeFeedOptions opts;
        opts.baseUrl = "http://127.0.0.1:" + std::to_string(deadPort);
        opts.initialBackoff = 5000ms; // Long backoff: shutdown must interrupt immediately!
        opts.maxBackoff = 30000ms;
        opts.pingInterval = 0ms;

        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();
        auto sub = feed.subscribe(rx, [](const ResourceChangeEvent&) {});
        std::this_thread::sleep_for(60ms);

        const auto start = std::chrono::steady_clock::now();
        CHECK(feed.shutdown(start + 2s) == ShutdownStatus::Complete);
        const auto elapsed =
            std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count();
        CHECK(elapsed < 1000);
    }
}

void testSessionSharedTrpc() {
    Response snapshot;
    snapshot.status = 200;
    snapshot.body = R"({"result":{"data":{"document":{"z":9007199254740993,"a":true}}}})";
    auto resource = parseTrpcDataJson(std::move(snapshot));
    CHECK(resource && resource.value() == R"({"document":{"z":9007199254740993,"a":true}})");

    const std::string kSecret = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
    LoopbackServer srv(
        [](const LoopbackServer::HttpReq& req) -> LoopbackServer::HttpResp {
            if (req.method == "GET" && req.target.starts_with("/trpc/settings.list")) {
                return {200, R"({"result":{"data":{"settings":[{"env_var":"A","value":"1"}]}}})", {}, true};
            }
            if (req.method == "POST" && req.target == "/trpc/settings.update") {
                return {200, R"({"result":{"data":{"updated":true}}})", {}, true};
            }
            return {404, R"({"error":{"message":"not found","data":{"code":"NOT_FOUND","httpStatus":404}}})", {}, true};
        },
        {}, kSecret, false);

    SessionOptions opts;
    opts.baseUrl = srv.baseUrl();
    opts.token = "tok-session";
    opts.expectedInstance = kSecret;
    auto created = ServerSession::create(std::move(opts));
    CHECK(created);
    auto session = std::move(created).value();

    auto listed = session->callTrpc("settings.list", "{}", false).wait();
    CHECK(listed && listed.value().find("env_var") != std::string::npos);
    auto updated = session->callTrpc("settings.update", R"({"settings":{"A":"2"}})", true).wait();
    CHECK(updated && updated.value().find("updated") != std::string::npos);
    CHECK(srv.sameConnProofRequests() == 2);
    CHECK(!srv.sawAuthOnReady());

    // Invalid URL rejected
    {
        SessionOptions bad;
        bad.baseUrl = "ftp://remote.example.test";
        auto failed = ServerSession::create(std::move(bad));
        CHECK(!failed && failed.error().code == Errc::Invalid);
    }

    CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
}

// A4-1: Remote http:// with credentials rejected; https:// opens with or without credentials.
void testSessionOriginCredentials() {
    // 1. Remote http:// with token -> Invalid
    {
        SessionOptions opts;
        opts.baseUrl = "http://remote.example.test";
        opts.token = "secret-token";
        auto res = ServerSession::create(std::move(opts));
        CHECK(!res && res.error().code == Errc::Invalid);
    }
    // 2. Remote http:// with authorizer + accountKey -> Invalid
    {
        SessionOptions opts;
        opts.baseUrl = "http://remote.example.test";
        opts.accountKey = "acct-1";
        opts.authorizer = [](std::stop_token) -> Result<Authorization> { return Authorization{"tok", {}}; };
        auto res = ServerSession::create(std::move(opts));
        CHECK(!res && res.error().code == Errc::Invalid);
    }
    // 3. Remote https:// with accountKey alone (no token, no authorizer) -> valid
    {
        SessionOptions opts;
        opts.baseUrl = "https://remote.example.test";
        opts.accountKey = "acct-1";
        auto res = ServerSession::create(std::move(opts));
        CHECK(res.has_value());
        CHECK(res.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
    // 3b. Open policy: https:// without credentials, loopback http:// with and without a token,
    // and non-loopback http:// without credentials all open.
    for (const char* url : {"https://remote.example.test", "http://127.0.0.1:9", "http://localhost:9",
                            "http://remote.example.test", "http://192.168.1.20:7777"}) {
        SessionOptions opts;
        opts.baseUrl = url;
        auto res = ServerSession::create(std::move(opts));
        CHECK(res.has_value());
        if (res) CHECK(res.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
    for (const char* url : {"http://127.0.0.1:9", "http://localhost:9"}) {
        SessionOptions opts;
        opts.baseUrl = url;
        opts.token = "secret-token";
        auto res = ServerSession::create(std::move(opts));
        CHECK(res.has_value());
        if (res) CHECK(res.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
    // 3c. A token over non-loopback plain http:// stays refused, also on a private address.
    {
        SessionOptions opts;
        opts.baseUrl = "http://192.168.1.20:7777";
        opts.token = "secret-token";
        auto res = ServerSession::create(std::move(opts));
        CHECK(!res && res.error().code == Errc::Invalid);
    }
    // 4. Remote http:// with accountKey alone -> valid. The account key is no secret.
    {
        SessionOptions opts;
        opts.baseUrl = "http://remote.example.test";
        opts.accountKey = "acct-1";
        auto res = ServerSession::create(std::move(opts));
        CHECK(res.has_value());
        if (res) CHECK(res.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
    // 5. Remote https:// with token -> valid
    {
        SessionOptions opts;
        opts.baseUrl = "https://remote.example.test";
        opts.token = "secret-token";
        auto res = ServerSession::create(std::move(opts));
        CHECK(res.has_value());
        CHECK(res.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
    // 6. Remote https:// with authorizer + accountKey -> valid
    {
        SessionOptions opts;
        opts.baseUrl = "https://remote.example.test";
        opts.accountKey = "acct-1";
        opts.authorizer = [](std::stop_token) -> Result<Authorization> { return Authorization{"tok", {}}; };
        auto res = ServerSession::create(std::move(opts));
        CHECK(res.has_value());
        CHECK(res.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

// A4-4, A4-13, A4-18: Empty expectedInstance rejected before socket, forbidden thread returns WrongThread,
// duplicate proof header and second Connection: close header rejected before Step 2.
void testIdentityHardening() {
    const std::string kSecret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    // A4-4: Empty expectedInstance fails with Invalid BEFORE opening any socket.
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            return {200, "{}", {}, true};
        });
        net::Client client;
        Request req;
        req.url = srv.baseUrl() + "/trpc/test";
        auto r1 = pinnedIdentityExchange(client, req, "", 2000, {}).wait();
        CHECK(!r1 && r1.error().code == Errc::Invalid);
        auto r2 = pinnedIdentityRequest(client, req, "", 2000, {});
        CHECK(!r2 && r2.error().code == Errc::Invalid);
        CHECK(srv.accepted() == 0);

        SessionOptions sOpts;
        sOpts.baseUrl = srv.baseUrl();
        auto sess = ServerSession::create(std::move(sOpts));
        CHECK(sess);
        auto r3 = sess.value()->pinnedRequest(req, 2000, {});
        CHECK(!r3 && r3.error().code == Errc::Invalid);
        CHECK(srv.accepted() == 0);
        CHECK(sess.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        CHECK(client.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // A4-13: pinnedIdentityRequest returns WrongThread on HostLane and Ui threads without opening a socket.
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            return {200, "{}", {}, true};
        });
        net::Client client;
        Request req;
        req.url = srv.baseUrl() + "/trpc/test";

        for (const ThreadRole forbidden : {ThreadRole::HostLane, ThreadRole::Ui, ThreadRole::Render, ThreadRole::Realtime}) {
            std::promise<Errc> p;
            auto f = p.get_future();
            std::thread t([&] {
                setThreadRole(forbidden);
                auto r = pinnedIdentityRequest(client, req, kSecret, 2000, {});
                p.set_value(r ? Errc::Internal : r.error().code);
            });
            t.join();
            CHECK(f.get() == Errc::WrongThread);
        }
        CHECK(srv.accepted() == 0);
        CHECK(client.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // A4-18a: Duplicate conflicting x-nodetool-instance-proof headers rejected with WrongServer (0 Step 2).
    {
        std::atomic<int> step2Count{0};
        LoopbackServer srv(
            [&](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
                ++step2Count;
                return {200, "{}", {}, true};
            },
            {}, kSecret, false);
        srv.setExtraReadyHeaders("X-Nodetool-Instance-Proof: 0000000000000000000000000000000000000000000000000000000000000000\r\n");

        net::Client client;
        Request req;
        req.url = srv.baseUrl() + "/trpc/test";
        auto res = pinnedIdentityRequest(client, req, kSecret, 5000, {});
        CHECK(!res && res.error().code == Errc::WrongServer);
        CHECK(step2Count.load() == 0);
        CHECK(client.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // A4-18b: Second Connection: close header (after Connection: keep-alive) rejected with Offline (0 Step 2).
    {
        std::atomic<int> step2Count{0};
        LoopbackServer srv(
            [&](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
                ++step2Count;
                return {200, "{}", {}, true};
            },
            {}, kSecret, false);
        srv.setExtraReadyHeaders("Connection: close\r\n");

        net::Client client;
        Request req;
        req.url = srv.baseUrl() + "/trpc/test";
        auto res = pinnedIdentityRequest(client, req, kSecret, 5000, {});
        CHECK(!res && res.error().code == Errc::Offline);
        CHECK(step2Count.load() == 0);
        CHECK(client.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

// A4-5, A4-7, A4-8, A4-12: Single-flight auth dedup, throwing authorizer/signedOut failing closed,
// pinned tRPC revocation, queued callTrpc completion on shutdown, and combined StopLink cancellation.
void testSessionAuthRevocationCancel() {
    const std::string kSecret = "11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff";

    // 1. Concurrent auth dedup (8 concurrent callTrpc share ONE authorizer invocation).
    {
        LoopbackServer srv(
            [](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
                return {200, R"({"result":{"data":{"ok":true}}})", {}, true};
            },
            {}, kSecret, false);

        std::atomic<int> authCalls{0};
        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-dedup";
        opts.expectedInstance = kSecret;
        opts.authorizer = [&](std::stop_token) -> Result<Authorization> {
            ++authCalls;
            std::this_thread::sleep_for(60ms);
            return Authorization{"tok-dedup", [] { return false; }};
        };
        auto sess = ServerSession::create(std::move(opts));
        CHECK(sess);
        auto session = std::move(sess).value();

        std::vector<Op<std::string>> ops;
        for (int i = 0; i < 8; ++i) {
            ops.push_back(session->callTrpc("settings.list", "{}", false));
        }
        for (auto& op : ops) {
            auto r = std::move(op).wait();
            CHECK(r && r.value().find("true") != std::string::npos);
        }
        CHECK(authCalls.load() == 1);
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 2. Throwing authorizer translates to Unauthorized without terminating the thread.
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            return {200, R"({"result":{"data":{}}})", {}, true};
        });
        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-throw";
        opts.authorizer = [](std::stop_token) -> Result<Authorization> {
            throw std::runtime_error("keychain locked");
        };
        auto sess = ServerSession::create(std::move(opts));
        CHECK(sess);
        auto r = sess.value()->callTrpc("settings.list", "{}", false).wait();
        CHECK(!r && r.error().code == Errc::Unauthorized);
        CHECK(sess.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 3. Throwing signedOut fails closed (SignedOut + revoked=true) and aborts in-flight pinned tRPC!
    {
        std::atomic<bool> throwSignedOut{false};
        LoopbackServer srv(
            [](const LoopbackServer::HttpReq& req) -> LoopbackServer::HttpResp {
                if (req.target.find("stall") != std::string::npos) {
                    LoopbackServer::HttpResp r;
                    r.stall = true;
                    return r;
                }
                return {200, R"({"result":{"data":{"ok":1}}})", {}, true};
            },
            {}, kSecret, false);

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-so-throw";
        opts.expectedInstance = kSecret;
        opts.authorizer = [&](std::stop_token) -> Result<Authorization> {
            return Authorization{"tok-1", [&]() -> bool {
                if (throwSignedOut.load(std::memory_order_acquire)) {
                    throw std::runtime_error("session store corrupted");
                }
                return false;
            }};
        };
        auto sess = ServerSession::create(std::move(opts));
        CHECK(sess);
        auto session = std::move(sess).value();

        auto op = session->callTrpc("settings.stall", "{}", false);
        std::this_thread::sleep_for(60ms);
        throwSignedOut.store(true, std::memory_order_release);
        auto r = std::move(op).wait();
        CHECK(!r && r.error().code == Errc::SignedOut);
        CHECK(session->isRevoked());
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 4. A4-7: shutdown() while callTrpc is queued completes every pending Op with Cancelled (never hangs).
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            LoopbackServer::HttpResp r;
            r.stall = true;
            return r;
        });
        std::promise<void> authEntered;
        auto authEnteredFut = authEntered.get_future();
        std::atomic<bool> entered{false};
        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-q";
        opts.authorizer = [&](std::stop_token st) -> Result<Authorization> {
            if (!entered.exchange(true)) authEntered.set_value();
            for (int i = 0; i < 200 && !st.stop_requested(); ++i) {
                std::this_thread::sleep_for(5ms);
            }
            return nodetool::detail::cancelled();
        };
        auto sess = ServerSession::create(std::move(opts));
        CHECK(sess);
        auto session = std::move(sess).value();

        std::vector<Op<std::string>> ops;
        for (int i = 0; i < 6; ++i) {
            ops.push_back(session->callTrpc("settings.list", "{}", false));
        }
        CHECK(authEnteredFut.wait_for(2s) == std::future_status::ready);
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        for (auto& op : ops) {
            auto r = std::move(op).wait();
            CHECK(!r && r.error().code == Errc::Cancelled);
        }
    }

    // 5. A4-8: callTrpc with caller stop_token STILL cancels via Op::then/Task::cancel (inner StopLink kept).
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            LoopbackServer::HttpResp r;
            r.stall = true;
            return r;
        });
        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.token = "tok-stop";
        auto sess = ServerSession::create(std::move(opts));
        CHECK(sess);
        auto session = std::move(sess).value();

        std::stop_source unusedCallerStop;
        auto rx = std::make_shared<TestReceiver>();
        std::promise<Errc> done;
        auto doneFut = done.get_future();
        auto task = session->callTrpc("settings.stall", "{}", false, Priority::Interactive,
                                      unusedCallerStop.get_token())
                        .then(rx, [&](Result<std::string> res) {
                            done.set_value(res ? Errc::Internal : res.error().code);
                        });
        std::this_thread::sleep_for(50ms);
        task.cancel();
        CHECK(doneFut.wait_for(2s) == std::future_status::ready);
        CHECK(doneFut.get() == Errc::Cancelled);
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 6. A4-2: Pinned session refuses unauthenticated /ws connection (returns inert Subscription, 0 WS conns).
    {
        LoopbackServer srv(
            {},
            [](SocketHandle, std::string&, const std::map<std::string, std::string>&, const std::atomic<bool>&) {},
            kSecret, false);
        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.token = "secret-ws-tok";
        opts.expectedInstance = kSecret;
        auto sess = ServerSession::create(std::move(opts));
        CHECK(sess);
        auto rx = std::make_shared<TestReceiver>();
        auto sub = sess.value()->watch(rx, [](const ResourceChangeEvent&) {});
        std::this_thread::sleep_for(60ms);
        CHECK(srv.wsConnections() == 0);
        CHECK(sess.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

// A4-5 (post-sign-out/shutdown non-delivery), A4-9 (inline callback & authorizer shutdown under TSan),
// A4-10 (nonmatching ~Receiver concurrent drop), A4-15 (stalled-UI coalescing & overflow), A4-16 (depth > 32).
void testFeedHardening() {
    // Manual-drain Receiver simulating a stalled UI thread.
    class ManualReceiver final : public Receiver {
    public:
        void post(std::function<void()> fn) override {
            {
                std::lock_guard lock(mutex);
                ++postCount;
                queue.push_back(std::move(fn));
            }
            cv.notify_all();
        }
        std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
        bool waitPosts(int minCount, std::chrono::milliseconds timeout) {
            std::unique_lock lock(mutex);
            return cv.wait_for(lock, timeout, [&] { return postCount >= minCount; });
        }
        int posts() const {
            std::lock_guard lock(mutex);
            return postCount;
        }
        void drainAll() {
            for (;;) {
                std::function<void()> fn;
                {
                    std::lock_guard lock(mutex);
                    if (queue.empty()) return;
                    fn = std::move(queue.front());
                    queue.erase(queue.begin());
                }
                fn();
            }
        }
        mutable std::mutex mutex;
        std::condition_variable cv;
        int postCount = 0;
        std::vector<std::function<void()>> queue;
    };

    // 1. A4-9: Inline watch callback calling feed.shutdown() and session->shutdown() must not deadlock (TSan).
    {
        LoopbackServer srv(
            {},
            [](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
               const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.feedInitialBackoff = 20ms;
        opts.feedPingInterval = 0ms;
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        auto rx = std::make_shared<TestReceiver>();
        std::promise<ShutdownStatus> inlineStatus;
        auto fut = inlineStatus.get_future();
        std::atomic<bool> called{false};
        auto sub = session->watch(rx, [weak = std::weak_ptr<ServerSession>(session), &inlineStatus, &called](
                                          const ResourceChangeEvent&) {
            if (!called.exchange(true)) {
                if (auto live = weak.lock()) {
                    inlineStatus.set_value(live->shutdown());
                }
            }
        });
        CHECK(fut.wait_for(3s) == std::future_status::ready);
        CHECK(fut.get() == ShutdownStatus::Complete);
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 2. A4-9b: Inline authorizer calling session->shutdown() must not deadlock (TSan).
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            return {200, R"({"result":{"data":{}}})", {}, true};
        });
        std::shared_ptr<ServerSession> sessionHolder;
        std::mutex holderMutex;
        std::promise<ShutdownStatus> authShutdownStatus;
        auto fut = authShutdownStatus.get_future();

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-inline-auth";
        opts.authorizer = [&](std::stop_token) -> Result<Authorization> {
            std::shared_ptr<ServerSession> live;
            {
                std::lock_guard lock(holderMutex);
                live = sessionHolder;
            }
            if (live) {
                authShutdownStatus.set_value(live->shutdown());
            }
            return nodetool::detail::cancelled();
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        {
            std::lock_guard lock(holderMutex);
            sessionHolder = created.value();
        }
        auto op = created.value()->callTrpc("settings.list", "{}", false);
        CHECK(fut.wait_for(3s) == std::future_status::ready);
        CHECK(fut.get() == ShutdownStatus::Complete);
        auto r = std::move(op).wait();
        CHECK(!r);
        {
            std::lock_guard lock(holderMutex);
            sessionHolder.reset();
        }
        CHECK(created.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 3. A4-5: Post-sign-out and post-shutdown non-delivery of already-queued watch events.
    {
        std::promise<void> sentEvent;
        auto sentFut = sentEvent.get_future();
        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"asset","event":"created","resource":{"id":"a1"}})"));
                sentEvent.set_value();
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });
        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.feedPingInterval = 0ms;
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        auto manualRx = std::make_shared<ManualReceiver>();
        std::atomic<int> delivered{0};
        auto sub = session->watch(manualRx, [&](const ResourceChangeEvent&) { ++delivered; });
        CHECK(sentFut.wait_for(3s) == std::future_status::ready);
        CHECK(manualRx->waitPosts(1, 3s));
        // Shut down (flips revoked=true) BEFORE draining queued watch callbacks on UI thread.
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        manualRx->drainAll();
        CHECK(delivered.load() == 0);
    }

    // 4. A4-10: Nonmatching subscription whose Receiver destructor drops a Subscription concurrently
    //    must NOT deadlock deliver().
    {
        class UnsubOnDestroyReceiver final : public Receiver {
        public:
            UnsubOnDestroyReceiver() = default;
            UnsubOnDestroyReceiver(const UnsubOnDestroyReceiver&) = delete;
            UnsubOnDestroyReceiver& operator=(const UnsubOnDestroyReceiver&) = delete;
            UnsubOnDestroyReceiver(UnsubOnDestroyReceiver&&) = delete;
            UnsubOnDestroyReceiver& operator=(UnsubOnDestroyReceiver&&) = delete;
            void post(std::function<void()> fn) override { fn(); }
            std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
            ~UnsubOnDestroyReceiver() override { ownedSub = Subscription{}; }
            Subscription ownedSub;
        };

        std::atomic<bool> sendEvents{false};
        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                for (int i = 0; i < 40 && !stop.load(std::memory_order_acquire); ++i) {
                    const std::string msg =
                        R"({"type":"resource_change","resource_type":"asset","event":"updated","resource":{"id":"a)" +
                        std::to_string(i) + R"("}})";
                    (void)sendAll(fd, encodeServerWsFrame(0x1U, msg));
                    std::this_thread::sleep_for(2ms);
                }
                sendEvents.store(true, std::memory_order_release);
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto rxMatch = std::make_shared<TestReceiver>();
        std::atomic<int> matchCount{0};
        auto subMatch = feed.subscribe({"asset"}, rxMatch, [&](const ResourceChangeEvent& ev) {
            if (ev.event != EventKind::Resync) ++matchCount;
        });

        for (int round = 0; round < 10; ++round) {
            auto rxNonMatch = std::make_shared<UnsubOnDestroyReceiver>();
            auto subNonMatch = feed.subscribe({"workflow"}, rxNonMatch, [](const ResourceChangeEvent&) {});
            rxNonMatch->ownedSub = feed.subscribe({"script"}, rxMatch, [](const ResourceChangeEvent&) {});
            std::this_thread::sleep_for(3ms);
            // Drop last external ref to rxNonMatch while deliver() is actively delivering "asset" events!
            rxNonMatch.reset();
        }
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 5. A4-15: Stalled-UI coalescing (1 in-flight post, same-key merges + ops->Resync, >256 keys overflows to Resync).
    {
        std::promise<void> phase1Sent;
        auto phase1Fut = phase1Sent.get_future();
        std::promise<void> startPhase2;
        auto startPhase2Fut = startPhase2.get_future();
        std::promise<void> phase2Sent;
        auto phase2Fut = phase2Sent.get_future();

        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                // Phase 1: burst 5 updates to same key (with ops) while UI is stalled.
                for (int i = 1; i <= 5; ++i) {
                    const std::string frame =
                        R"({"type":"resource_change","resource_type":"timelinesequence","event":"updated",)"
                        R"("resource":{"id":"tl-coalesce","updated_at":"rev-)" +
                        std::to_string(i) + R"("},"ops":[{"op":"replace","i":)" + std::to_string(i) + R"(}]})";
                    (void)sendAll(fd, encodeServerWsFrame(0x1U, frame));
                }
                phase1Sent.set_value();

                (void)startPhase2Fut.wait_for(3s);
                // Phase 2: burst 300 distinct keys (> 256 cap) while UI is stalled -> must overflow to Resync.
                for (int i = 0; i < 300; ++i) {
                    const std::string frame =
                        R"({"type":"resource_change","resource_type":"asset","event":"created","resource":{"id":"k-)" +
                        std::to_string(i) + R"("}})";
                    (void)sendAll(fd, encodeServerWsFrame(0x1U, frame));
                }
                phase2Sent.set_value();

                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto manualRx = std::make_shared<ManualReceiver>();
        std::vector<ResourceChangeEvent> received;
        auto sub = feed.subscribe(manualRx, [&](const ResourceChangeEvent& ev) { received.push_back(ev); });

        CHECK(phase1Fut.wait_for(3s) == std::future_status::ready);
        std::this_thread::sleep_for(60ms);
        // At most ONE posted drain closure despite Mode ack + 5 updates!
        CHECK(manualRx->posts() == 1);
        manualRx->drainAll();
        // Should have Resync + ONE coalesced tl-coalesce event with newest rev-5 and dropped ops!
        bool sawResync = false;
        int tlCount = 0;
        for (const auto& ev : received) {
            if (ev.event == EventKind::Resync) sawResync = true;
            if (ev.id == "tl-coalesce") {
                ++tlCount;
                CHECK(ev.updatedAt == "rev-5");
                CHECK(ev.ops.empty());
            }
        }
        CHECK(sawResync && tlCount == 1);
        received.clear();

        // Phase 2: overflow > 256 distinct keys -> collapses to single Resync, at most 1 new post!
        const int postsBeforePhase2 = manualRx->posts();
        startPhase2.set_value();
        CHECK(phase2Fut.wait_for(3s) == std::future_status::ready);
        std::this_thread::sleep_for(120ms);
        CHECK(manualRx->posts() == postsBeforePhase2 + 1);
        manualRx->drainAll();
        bool sawOverflowResync = false;
        for (const auto& ev : received) {
            if (ev.event == EventKind::Resync) sawOverflowResync = true;
        }
        CHECK(sawOverflowResync);
        CHECK(received.size() < 256U);
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 6. A4-16: Deep nesting (> 32) rejected cleanly in BOTH JSON text and MsgPack binary frames.
    {
        LoopbackServer srv(
            {},
            [](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
               const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));

                // Send depth-40 JSON text frame (must be rejected cleanly without crashing).
                std::string deepJson;
                for (int i = 0; i < 40; ++i) deepJson += R"({"a":)";
                deepJson += "1";
                for (int i = 0; i < 40; ++i) deepJson += "}";
                (void)sendAll(fd, encodeServerWsFrame(0x1U, deepJson));

                // Send depth-40 MsgPack binary frame (40 nested 1-element fixarrays + positive fixint 0).
                std::string deepMsgPack(40, static_cast<char>(0x91U));
                deepMsgPack.push_back('\x00');
                (void)sendAll(fd, encodeServerWsFrame(0x2U, deepMsgPack));

                // Send a valid frame afterwards to prove the connection stayed alive and decoded cleanly.
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"asset","event":"created","resource":{"id":"after-deep","project_id":"p9"}})"));

                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();
        std::mutex m;
        std::condition_variable cv;
        std::vector<ResourceChangeEvent> events;
        auto sub = feed.subscribe(rx, [&](const ResourceChangeEvent& ev) {
            std::lock_guard lock(m);
            events.push_back(ev);
            cv.notify_all();
        });
        {
            std::unique_lock lock(m);
            CHECK(cv.wait_for(lock, 5s, [&] {
                return std::ranges::any_of(events, [](const auto& e) { return e.id == "after-deep"; });
            }));
            const auto it = std::ranges::find_if(events, [](const auto& e) { return e.id == "after-deep"; });
            CHECK(it != events.end() && it->projectId == "p9");
        }
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

// A4-11 (shared-client active transfer drain) & A4-17 (maxResponseBytes on buffered & accept-only paths).
void testTransportDrainAndSizeCap() {
    // 1. A4-11: Shared net::Client (ownsClientShutdown=false) drains active transfers on shutdown().
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            LoopbackServer::HttpResp r;
            r.stall = true;
            return r;
        });
        auto sharedClient = std::make_shared<net::Client>();
        auto transport = makeTransport(sharedClient, /*ownsClientShutdown=*/false, 5s);

        std::promise<void> replyEntered;
        auto replyEnteredFut = replyEntered.get_future();
        std::promise<void> releaseReply;
        auto releaseReplyFut = releaseReply.get_future();

        transport->send(
            Request{srv.baseUrl() + "/stall", {}, Priority::Interactive, false, false, {}, {}},
            [&](Result<Response>) {
                replyEntered.set_value();
                (void)releaseReplyFut.wait_for(3s);
            },
            {});
        std::this_thread::sleep_for(40ms);
        // Shutdown with tight deadline while reply callback is blocked -> MUST return TimedOut!
        const auto timedOut = transport->shutdown(std::chrono::steady_clock::now() + 60ms);
        CHECK(replyEnteredFut.wait_for(2s) == std::future_status::ready);
        CHECK(timedOut == ShutdownStatus::TimedOut);

        // Release reply callback -> subsequent shutdown drains to Complete while sharedClient stays usable!
        releaseReply.set_value();
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        CHECK(sharedClient->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 2. A4-17: Request::maxResponseBytes enforced on BOTH buffered and accept-only paths.
    {
        const std::string payload(4096, 'Z');
        LoopbackServer srv([&](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            return {200, payload, {{"Content-Type", "text/plain"}}, true};
        });
        auto transport = makeTransport(2);

        // Buffered path (> 1024 rejected with Corrupt)
        {
            std::promise<Result<Response>> p;
            auto f = p.get_future();
            Request req;
            req.url = srv.baseUrl() + "/big";
            req.maxResponseBytes = 1024;
            transport->send(std::move(req), [&](Result<Response> r) { p.set_value(std::move(r)); }, {});
            CHECK(f.wait_for(3s) == std::future_status::ready);
            auto res = f.get();
            CHECK(!res && res.error().code == Errc::Corrupt);
        }

        // Accept-only streaming path (> 1024 rejected with Corrupt)
        {
            std::promise<Result<Response>> p;
            auto f = p.get_future();
            Request req;
            req.url = srv.baseUrl() + "/big";
            req.maxResponseBytes = 1024;
            req.accept = [](int status, const std::map<std::string, std::string>&) { return status == 200; };
            transport->send(std::move(req), [&](Result<Response> r) { p.set_value(std::move(r)); }, {});
            CHECK(f.wait_for(3s) == std::future_status::ready);
            auto res = f.get();
            CHECK(!res && res.error().code == Errc::Corrupt);
        }

        CHECK(transport->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

// A4R2-1, A4R2-2, A4R2-3, A4R2-9, A4R2-11:
// - Plaintext http:// with credentials rejects non-loopback resolved IP on HTTP, pinned, and WS
// - Inline cancellation callback calling shutdown() never deadlocks on m_shutdownMutex
// - Pinned tRPC inline completion calling shutdown() never deadlocks against external shutdown (TSan)
// - Atomic pendingId claim guarantees exactly-once completion
// - Dropping last ServerSession ref while callTrpc/authorize runs on worker thread exits cleanly
void testSessionA4R2LoopbackAndShutdown() {
    const std::string kSecret = "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899";

    // 1. A4R2-1: Plaintext http://ip6-localhost with credentials MUST block non-loopback resolved IP.
    {
        LoopbackServer srv(
            [](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
                return {200, R"({"result":{"data":{"ok":1}}})", {}, true};
            },
            {}, kSecret, false);

        const std::string portStr = std::to_string(srv.port());
        const std::string aliasBase = "http://ip6-localhost:" + portStr;

        auto makeSharedTestClient = [](net::ClientOptions cOpts, net::detail::ClientTestHooks hooks) {
            struct Box {
                net::Client client;
                Box(net::ClientOptions o, net::detail::ClientTestHooks h)
                    : client(net::detail::makeClientWithTestHooksForTest(std::move(o), std::move(h))) {}
            };
            auto box = std::make_shared<Box>(std::move(cOpts), std::move(hooks));
            auto* clientPtr = &box->client;
            return std::shared_ptr<net::Client>(std::move(box), clientPtr);
        };

        // 1a. Non-loopback resolution (93.184.216.34) MUST be blocked at socket creation for
        //     callTrpc, transport().send(), pinnedRequest(), and pinned callTrpc!
        {
            net::detail::ClientTestHooks hooks;
            hooks.resolveEntries = {"ip6-localhost:" + portStr + ":93.184.216.34"};
            auto client = makeSharedTestClient(net::ClientOptions{}, std::move(hooks));

            SessionOptions opts;
            opts.baseUrl = aliasBase;
            opts.token = "secret-plaintext-tok";
            opts.expectedInstance = kSecret;
            auto created = nodetool::session::detail::createSessionWithClientForTest(std::move(opts), client);
            CHECK(created);
            auto session = std::move(created).value();
            CHECK(session->egressPolicy() != nullptr);

            // Verify egress policy blocks non-loopback sockaddr on ws:// too.
            const auto wsRoute = session->egressPolicy()->classify("ws://ip6-localhost:" + portStr + "/ws");
            CHECK(wsRoute.kind == net::EgressRoute::Kind::Public);
            sockaddr_in publicAddr{};
            publicAddr.sin_family = AF_INET;
            ::inet_pton(AF_INET, "93.184.216.34", &publicAddr.sin_addr);
            publicAddr.sin_port = htons(srv.port());
            CHECK(!session->egressPolicy()->isAddressAllowed(
                wsRoute, reinterpret_cast<const sockaddr*>(&publicAddr)));
            sockaddr_in loopbackAddr{};
            loopbackAddr.sin_family = AF_INET;
            loopbackAddr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            loopbackAddr.sin_port = htons(srv.port());
            CHECK(session->egressPolicy()->isAddressAllowed(
                wsRoute, reinterpret_cast<const sockaddr*>(&loopbackAddr)));

            // Pinned callTrpc blocked with NotGranted
            auto rPinnedTrpc = session->callTrpc("settings.list", "{}", false).wait();
            CHECK(!rPinnedTrpc && rPinnedTrpc.error().code == Errc::NotGranted);

            // Direct pinnedRequest blocked with NotGranted
            Request pReq;
            pReq.url = aliasBase + "/trpc/settings.list";
            auto rPinnedReq = session->pinnedRequest(pReq, 2000, {});
            CHECK(!rPinnedReq && rPinnedReq.error().code == Errc::NotGranted);

            // Direct transport().send() blocked with NotGranted
            std::promise<Result<Response>> trP;
            auto trF = trP.get_future();
            Request tReq;
            tReq.url = aliasBase + "/trpc/settings.list";
            session->transport().send(std::move(tReq), [&](Result<Response> r) { trP.set_value(std::move(r)); }, {});
            CHECK(trF.wait_for(3s) == std::future_status::ready);
            auto rTr = trF.get();
            CHECK(!rTr && rTr.error().code == Errc::NotGranted);

            CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }

        // 1b. Non-pinned plaintext http://ip6-localhost resolving to non-loopback is also blocked,
        //     while resolving to 127.0.0.1 succeeds cleanly.
        {
            net::detail::ClientTestHooks hooksBad;
            hooksBad.resolveEntries = {"ip6-localhost:" + portStr + ":93.184.216.34"};
            auto clientBad = makeSharedTestClient(net::ClientOptions{}, std::move(hooksBad));
            SessionOptions optsBad;
            optsBad.baseUrl = aliasBase;
            optsBad.token = "secret-plaintext-tok";
            auto createdBad = nodetool::session::detail::createSessionWithClientForTest(std::move(optsBad), clientBad);
            CHECK(createdBad);
            auto rBad = createdBad.value()->callTrpc("settings.list", "{}", false).wait();
            CHECK(!rBad && rBad.error().code == Errc::NotGranted);
            CHECK(createdBad.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);

            net::detail::ClientTestHooks hooksGood;
            hooksGood.resolveEntries = {"ip6-localhost:" + portStr + ":127.0.0.1"};
            auto clientGood = makeSharedTestClient(net::ClientOptions{}, std::move(hooksGood));
            SessionOptions optsGood;
            optsGood.baseUrl = aliasBase;
            optsGood.token = "secret-plaintext-tok";
            auto createdGood =
                nodetool::session::detail::createSessionWithClientForTest(std::move(optsGood), clientGood);
            CHECK(createdGood);
            auto rGood = createdGood.value()->callTrpc("settings.list", "{}", false).wait();
            CHECK(rGood && rGood.value().find("1") != std::string::npos);
            CHECK(createdGood.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }
    }

    // 2. A4R2-2 & A4R2-9: Inline cancellation callback calling shutdown() must NOT deadlock on
    //    m_shutdownMutex, and each pending callTrpc completes exactly once.
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            LoopbackServer::HttpResp r;
            r.stall = true;
            return r;
        });
        std::promise<void> authStarted;
        auto authStartedFut = authStarted.get_future();
        std::atomic<bool> started{false};

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-reentrant-cancel";
        opts.authorizer = [&](std::stop_token st) -> Result<Authorization> {
            if (!started.exchange(true)) authStarted.set_value();
            for (int i = 0; i < 200 && !st.stop_requested(); ++i) {
                std::this_thread::sleep_for(5ms);
            }
            return nodetool::detail::cancelled();
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        auto rx = std::make_shared<TestReceiver>();
        std::atomic<int> completionCount{0};
        std::atomic<bool> reentrantShutdownOk{false};
        auto task = session->callTrpc("settings.list", "{}", false)
                        .then(rx, [&](Result<std::string> res) {
                            ++completionCount;
                            CHECK(!res && res.error().code == Errc::Cancelled);
                            const auto st = session->shutdown(std::chrono::steady_clock::now() + 2s);
                            if (st == ShutdownStatus::Complete) {
                                reentrantShutdownOk.store(true, std::memory_order_release);
                            }
                        });
        CHECK(authStartedFut.wait_for(2s) == std::future_status::ready);
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        CHECK(completionCount.load() == 1);
        CHECK(reentrantShutdownOk.load(std::memory_order_acquire));
    }

    // 3. A4R2-3: Pinned tRPC inline completion calling shutdown() concurrently with external
    //    shutdown() waiting on m_client->shutdown() must NOT deadlock (verified under TSan).
    {
        LoopbackServer srv(
            [](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
                return {200, R"({"result":{"data":{"pinned":true}}})", {}, true};
            },
            {}, kSecret, false);

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.token = "tok-pinned-inline";
        opts.expectedInstance = kSecret;
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        auto rx = std::make_shared<TestReceiver>();
        std::promise<void> inCallback;
        auto inCallbackFut = inCallback.get_future();
        std::promise<void> releaseCallback;
        auto releaseCallbackFut = releaseCallback.get_future();
        std::promise<ShutdownStatus> inlineStatus;
        auto inlineStatusFut = inlineStatus.get_future();

        auto task = session->callTrpc("settings.list", "{}", false)
                        .then(rx, [&](Result<std::string> res) {
                            CHECK(res && res.value().find("true") != std::string::npos);
                            inCallback.set_value();
                            // Wait briefly so external shutdown() is concurrently waiting on m_client->shutdown().
                            (void)releaseCallbackFut.wait_for(3s);
                            inlineStatus.set_value(session->shutdown(std::chrono::steady_clock::now() + 2s));
                        });

        CHECK(inCallbackFut.wait_for(3s) == std::future_status::ready);
        std::future<ShutdownStatus> extFut = std::async(std::launch::async, [&] {
            return session->shutdown(std::chrono::steady_clock::now() + 3s);
        });
        std::this_thread::sleep_for(30ms);
        releaseCallback.set_value();

        CHECK(inlineStatusFut.wait_for(3s) == std::future_status::ready);
        CHECK(inlineStatusFut.get() == ShutdownStatus::Complete);
        CHECK(extFut.wait_for(3s) == std::future_status::ready);
        CHECK(extFut.get() == ShutdownStatus::Complete);
    }

    // 4. A4R2-11: Dropping the last ServerSession shared_ptr while callTrpc/authorize runs on a
    //    worker thread must NOT self-join Lane or deadlock/leak.
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            return {200, R"({"result":{"data":{"ok":true}}})", {}, true};
        });
        std::promise<void> authEntered;
        auto authEnteredFut = authEntered.get_future();
        std::promise<void> allowAuthExit;
        auto allowAuthExitFut = allowAuthExit.get_future();

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-last-ref";
        opts.authorizer = [&](std::stop_token) -> Result<Authorization> {
            authEntered.set_value();
            (void)allowAuthExitFut.wait_for(3s);
            return Authorization{"tok-last", {}};
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        auto op = session->callTrpc("settings.list", "{}", false);
        CHECK(authEnteredFut.wait_for(3s) == std::future_status::ready);
        // Drop the last external reference while auth/work job is active, then let it finish.
        session.reset();
        allowAuthExit.set_value();
        auto res = std::move(op).wait();
        CHECK(res.has_value());
        // Give any short-lived reaper thread a moment to finish cleanly before process exit.
        std::this_thread::sleep_for(50ms);
    }
}

// A4R2-7, A4R2-8, A4R2-10: Per-waiter cancellation + cancelling slow authorizer when last waiter
// cancels + fresh next refresh; throwing authorize callbacks; per-waiter recheck during fan-out.
void testSessionA4R2AuthCoordinator() {
    LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
        return {200, R"({"result":{"data":{}}})", {}, true};
    });

    // 1. A4R2-7a: Two waiters share a slow refresh; cancelling Waiter 1 completes Waiter 1 promptly
    //    without waiting for the slow refresh, while Waiter 2 receives the fresh Authorization.
    {
        std::promise<void> authEntered;
        auto authEnteredFut = authEntered.get_future();
        std::promise<void> releaseAuth;
        auto releaseAuthFut = releaseAuth.get_future();
        std::atomic<int> authCalls{0};

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-a4r2-7a";
        opts.authorizer = [&](std::stop_token) -> Result<Authorization> {
            if (authCalls.fetch_add(1) == 0) authEntered.set_value();
            (void)releaseAuthFut.wait_for(3s);
            return Authorization{"tok-fresh", {}};
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        std::stop_source stop1;
        std::promise<Result<Authorization>> p1;
        auto f1 = p1.get_future();
        std::promise<Result<Authorization>> p2;
        auto f2 = p2.get_future();

        session->authorize([&](Result<Authorization> r) { p1.set_value(std::move(r)); }, stop1.get_token());
        CHECK(authEnteredFut.wait_for(2s) == std::future_status::ready);
        session->authorize([&](Result<Authorization> r) { p2.set_value(std::move(r)); }, {});

        // Cancel Waiter 1 while authorizer is still blocked -> Waiter 1 completes promptly!
        stop1.request_stop();
        CHECK(f1.wait_for(500ms) == std::future_status::ready);
        auto r1 = f1.get();
        CHECK(!r1 && r1.error().code == Errc::Cancelled);

        // Waiter 2 must still be waiting until authorizer finishes, then receive "tok-fresh".
        CHECK(f2.wait_for(30ms) == std::future_status::timeout);
        releaseAuth.set_value();
        CHECK(f2.wait_for(2s) == std::future_status::ready);
        auto r2 = f2.get();
        CHECK(r2 && r2.value().token == "tok-fresh");
        CHECK(authCalls.load() == 1);
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 2. A4R2-7b: Cancelling the LAST active waiter cancels the in-flight authorizer stop_source,
    //    and a subsequent authorize() starts a fresh refresh cleanly and succeeds.
    {
        std::promise<void> firstEntered;
        auto firstEnteredFut = firstEntered.get_future();
        std::atomic<bool> firstSawStop{false};
        std::atomic<int> callNum{0};

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-a4r2-7b";
        opts.authorizer = [&](std::stop_token st) -> Result<Authorization> {
            const int n = callNum.fetch_add(1);
            if (n == 0) {
                firstEntered.set_value();
                for (int i = 0; i < 400 && !st.stop_requested(); ++i) {
                    std::this_thread::sleep_for(5ms);
                }
                firstSawStop.store(st.stop_requested(), std::memory_order_release);
                return nodetool::detail::cancelled();
            }
            CHECK(!st.stop_requested());
            return Authorization{"tok-second-gen", {}};
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        std::stop_source stop1;
        std::promise<Result<Authorization>> p1;
        auto f1 = p1.get_future();
        session->authorize([&](Result<Authorization> r) { p1.set_value(std::move(r)); }, stop1.get_token());
        CHECK(firstEnteredFut.wait_for(2s) == std::future_status::ready);

        // Cancel the sole waiter -> completes promptly AND cancels authorizer #1.
        stop1.request_stop();
        CHECK(f1.wait_for(500ms) == std::future_status::ready);
        auto r1 = f1.get();
        CHECK(!r1 && r1.error().code == Errc::Cancelled);

        // Immediately start a fresh authorize() -> starts gen 2 cleanly and succeeds!
        std::promise<Result<Authorization>> p2;
        auto f2 = p2.get_future();
        session->authorize([&](Result<Authorization> r) { p2.set_value(std::move(r)); }, {});
        CHECK(f2.wait_for(3s) == std::future_status::ready);
        auto r2 = f2.get();
        CHECK(r2 && r2.value().token == "tok-second-gen");
        CHECK(firstSawStop.load(std::memory_order_acquire));
        CHECK(callNum.load() == 2);
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 3. A4R2-8: Throwing authorize() waiter callback (both fan-out and immediate) never escapes
    //    or skips remaining waiters.
    {
        std::promise<void> authEntered;
        auto authEnteredFut = authEntered.get_future();
        std::promise<void> releaseAuth;
        auto releaseAuthFut = releaseAuth.get_future();

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-a4r2-8";
        opts.authorizer = [&](std::stop_token) -> Result<Authorization> {
            authEntered.set_value();
            (void)releaseAuthFut.wait_for(3s);
            return Authorization{"tok-throw-safe", {}};
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        std::promise<Result<Authorization>> p2;
        auto f2 = p2.get_future();
        session->authorize([](Result<Authorization>) { throw std::runtime_error("waiter1 boom"); }, {});
        CHECK(authEnteredFut.wait_for(2s) == std::future_status::ready);
        session->authorize([&](Result<Authorization> r) { p2.set_value(std::move(r)); }, {});
        releaseAuth.set_value();

        CHECK(f2.wait_for(2s) == std::future_status::ready);
        auto r2 = f2.get();
        CHECK(r2 && r2.value().token == "tok-throw-safe");

        // Immediate path (pre-cancelled stop token) throwing callback must not escape authorize().
        std::stop_source preStopped;
        preStopped.request_stop();
        session->authorize([](Result<Authorization>) { throw std::runtime_error("immediate boom"); },
                           preStopped.get_token());

        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 4. A4R2-10: Recheck isRevoked(), checkSignedOut(), and individual waiter cancellation
    //    immediately before invoking EACH waiter's callback during fan-out.
    {
        std::atomic<bool> signedOutFlag{false};
        std::promise<void> authEntered;
        auto authEnteredFut = authEntered.get_future();
        std::promise<void> releaseAuth;
        auto releaseAuthFut = releaseAuth.get_future();

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-a4r2-10";
        opts.authorizer = [&](std::stop_token) -> Result<Authorization> {
            authEntered.set_value();
            (void)releaseAuthFut.wait_for(3s);
            return Authorization{"tok-fanout", [&] { return signedOutFlag.load(std::memory_order_acquire); }};
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        std::stop_source stop2;
        std::promise<Result<Authorization>> p1;
        auto f1 = p1.get_future();
        std::promise<Result<Authorization>> p2;
        auto f2 = p2.get_future();
        std::promise<Result<Authorization>> p3;
        auto f3 = p3.get_future();

        // Waiter 1 succeeds, and during its callback cancels Waiter 2 AND flips signedOutFlag!
        session->authorize(
            [&](Result<Authorization> r) {
                stop2.request_stop();
                signedOutFlag.store(true, std::memory_order_release);
                p1.set_value(std::move(r));
            },
            {});
        CHECK(authEnteredFut.wait_for(2s) == std::future_status::ready);
        session->authorize([&](Result<Authorization> r) { p2.set_value(std::move(r)); }, stop2.get_token());
        session->authorize([&](Result<Authorization> r) { p3.set_value(std::move(r)); }, {});

        releaseAuth.set_value();
        CHECK(f1.wait_for(2s) == std::future_status::ready);
        CHECK(f2.wait_for(2s) == std::future_status::ready);
        CHECK(f3.wait_for(2s) == std::future_status::ready);

        auto r1 = f1.get();
        auto r2 = f2.get();
        auto r3 = f3.get();
        CHECK(r1 && r1.value().token == "tok-fanout");
        CHECK(!r2 && (r2.error().code == Errc::Cancelled || r2.error().code == Errc::SignedOut));
        CHECK(!r3 && r3.error().code == Errc::SignedOut);
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

// A4R2-4 (NetTransport destruction on inline callback thread with joinable background threads) &
// A4R2-6 (StreamBridge holds TransferGuard until slow async Sink acknowledges during shutdown).
void testTransportA4R2SinkAndReaper() {
    // 1. A4R2-6: Slow async Sink ack during shutdown(deadline).
    {
        const std::string payload(32768, 'S');
        LoopbackServer srv([&](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            LoopbackServer::HttpResp r;
            r.status = 200;
            r.body = payload;
            r.chunkSize = 4096;
            r.chunkDelayMs = 10;
            return r;
        });
        auto transport = makeTransport(2, 5s);

        std::mutex ackMu;
        std::function<void(Result<void>)> heldAck;
        std::promise<void> firstChunkArrived;
        auto firstChunkFut = firstChunkArrived.get_future();
        std::atomic<bool> sawFirst{false};
        std::atomic<bool> replyDelivered{false};
        std::promise<Result<Response>> replyP;
        auto replyF = replyP.get_future();

        Request req;
        req.url = srv.baseUrl() + "/stream";
        transport->send(
            std::move(req),
            [&](Bytes, std::function<void(Result<void>)> ack) {
                if (!sawFirst.exchange(true)) {
                    {
                        std::lock_guard lock(ackMu);
                        heldAck = std::move(ack);
                    }
                    firstChunkArrived.set_value();
                } else {
                    ack({});
                }
            },
            [&](Result<Response> r) {
                replyDelivered.store(true, std::memory_order_release);
                replyP.set_value(std::move(r));
            },
            {});

        CHECK(firstChunkFut.wait_for(3s) == std::future_status::ready);
        // Shutdown with tight deadline while Sink still holds unacknowledged buffer -> MUST return TimedOut!
        const auto s1 = transport->shutdown(std::chrono::steady_clock::now() + 80ms);
        CHECK(s1 == ShutdownStatus::TimedOut);
        CHECK(!replyDelivered.load(std::memory_order_acquire));

        // Now acknowledge the in-flight Sink chunk -> terminal reply delivers & shutdown completes!
        std::function<void(Result<void>)> ackToRun;
        {
            std::lock_guard lock(ackMu);
            ackToRun = std::move(heldAck);
        }
        CHECK(static_cast<bool>(ackToRun));
        ackToRun({});
        CHECK(replyF.wait_for(3s) == std::future_status::ready);
        CHECK(replyDelivered.load(std::memory_order_acquire));
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 2. A4R2-4: Destroying the last owner of NetTransport from inside an inline reply callback
    //    while both sessionWatcher and watchdog threads are joinable must NOT call std::terminate().
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            return {200, "ok-body", {}, true};
        });
        std::shared_ptr<Transport> transport = makeTransport(2, 500ms);
        transport->watchSession([] { return false; }, [] {});

        // Trigger watchdog creation via a streaming request, then drop last owner inside reply!
        std::promise<void> destroyedInCallback;
        auto destroyedFut = destroyedInCallback.get_future();
        std::mutex holderMu;
        std::shared_ptr<Transport> holder = transport;
        transport.reset();

        Request req;
        req.url = srv.baseUrl() + "/drop-on-reply";
        req.accept = [](int status, const std::map<std::string, std::string>&) { return status == 200; };
        holder->send(
            std::move(req),
            [&](Result<Response> r) {
                CHECK(r.has_value());
                std::shared_ptr<Transport> toDrop;
                {
                    std::lock_guard lock(holderMu);
                    toDrop = std::move(holder);
                }
                toDrop.reset(); // Destroys NetTransport on net::Client callback thread while watcher+watchdog exist!
                destroyedInCallback.set_value();
            },
            {});
        CHECK(destroyedFut.wait_for(3s) == std::future_status::ready);
        std::this_thread::sleep_for(50ms);
    }
}

// A4R2-4 (ResourceChangeFeed inline destruction), A4R2-5 (tracked WS join timeout),
// A4R2-12 (standalone shutdown suppresses queued callbacks), A4R2-13 (late-sub Resync ordering),
// A4R2-14 (reject contradictory non-text set_mode), A4R2-15 (projectId in coalescing key),
// A4R2-16 (throwing Receiver::post recovery), A4R2-17 (JSON SAX + MsgPack exact depth & item limits).
void testFeedA4R2Hardening() {
    class ManualReceiver final : public Receiver {
    public:
        void post(std::function<void()> fn) override {
            {
                std::lock_guard lock(mutex);
                queue.push_back(std::move(fn));
            }
            cv.notify_all();
        }
        std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
        bool waitQueued(std::size_t minCount, std::chrono::milliseconds timeout) {
            std::unique_lock lock(mutex);
            return cv.wait_for(lock, timeout, [&] { return queue.size() >= minCount; });
        }
        void drainAll() {
            for (;;) {
                std::function<void()> fn;
                {
                    std::lock_guard lock(mutex);
                    if (queue.empty()) return;
                    fn = std::move(queue.front());
                    queue.erase(queue.begin());
                }
                fn();
            }
        }
        mutable std::mutex mutex;
        std::condition_variable cv;
        std::vector<std::function<void()>> queue;
    };

    // 1. A4R2-4: Destroying the last owner of ResourceChangeFeed from inside an inline subscriber
    //    callback (on the WS worker thread while supervisor is joinable) must NOT call std::terminate().
    {
        LoopbackServer srv(
            {},
            [](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
               const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        auto feed = std::make_shared<ResourceChangeFeed>(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();
        std::mutex holderMu;
        std::shared_ptr<ResourceChangeFeed> holder = std::move(feed);
        std::promise<void> dropped;
        auto droppedFut = dropped.get_future();
        std::atomic<bool> once{false};
        auto sub = holder->subscribe(rx, [&](const ResourceChangeEvent&) {
            if (!once.exchange(true)) {
                std::shared_ptr<ResourceChangeFeed> toDrop;
                {
                    std::lock_guard lock(holderMu);
                    toDrop = std::move(holder);
                }
                toDrop.reset(); // Destroys ResourceChangeFeed on WS callback thread while supervisor is joinable!
                dropped.set_value();
            }
        });
        CHECK(droppedFut.wait_for(3s) == std::future_status::ready);
        std::this_thread::sleep_for(50ms);
    }

    // 2. A4R2-5: Slow inline WS callback (> 2s) keeps activeWsJoins > 0 so external shutdown()
    //    returns TimedOut until the callback finishes, then Complete.
    {
        LoopbackServer srv(
            {},
            [](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
               const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();

        std::promise<void> enteredCb;
        auto enteredCbFut = enteredCb.get_future();
        std::promise<void> releaseCb;
        auto releaseCbFut = releaseCb.get_future();
        std::atomic<bool> once{false};
        auto sub = feed.subscribe(rx, [&](const ResourceChangeEvent&) {
            if (!once.exchange(true)) {
                enteredCb.set_value();
                (void)releaseCbFut.wait_for(5s);
            }
        });

        CHECK(enteredCbFut.wait_for(3s) == std::future_status::ready);
        // Supervisor's internal WS close waits 2s, then hands off to tracked activeWsJoins thread.
        // External shutdown with 2.2s deadline MUST still return TimedOut while callback is blocked!
        const auto timedOut = feed.shutdown(std::chrono::steady_clock::now() + 2200ms);
        CHECK(timedOut == ShutdownStatus::TimedOut);

        releaseCb.set_value();
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 3. A4R2-12: Standalone ResourceChangeFeed::shutdown() suppresses already-queued callbacks.
    {
        std::promise<void> sent;
        auto sentFut = sent.get_future();
        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"asset","event":"created","resource":{"id":"q1"}})"));
                sent.set_value();
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts)); // Standalone (no ServerSession / no shared revoked flag!)
        auto manualRx = std::make_shared<ManualReceiver>();
        std::atomic<int> delivered{0};
        auto sub = feed.subscribe(manualRx, [&](const ResourceChangeEvent&) { ++delivered; });
        CHECK(sentFut.wait_for(3s) == std::future_status::ready);
        CHECK(manualRx->waitQueued(1, 3s));

        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        manualRx->drainAll();
        CHECK(delivered.load() == 0);
        // New subscription after stop must be inert.
        auto subAfter = feed.subscribe(manualRx, [&](const ResourceChangeEvent&) { ++delivered; });
        manualRx->drainAll();
        CHECK(delivered.load() == 0);
    }

    // 4. A4R2-13: Late subscriber on already-modeReady feed ALWAYS observes Resync before any
    //    concurrent incoming resource_change.
    {
        std::atomic<bool> readyToBurst{false};
        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                while (!readyToBurst.load(std::memory_order_acquire) && !stop.load(std::memory_order_acquire)) {
                    std::this_thread::sleep_for(2ms);
                }
                for (int i = 0; i < 40 && !stop.load(std::memory_order_acquire); ++i) {
                    const std::string frame =
                        R"({"type":"resource_change","resource_type":"asset","event":"updated","resource":{"id":"b)" +
                        std::to_string(i) + R"("}})";
                    (void)sendAll(fd, encodeServerWsFrame(0x1U, frame));
                    std::this_thread::sleep_for(1ms);
                }
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();
        std::promise<void> firstReady;
        auto firstReadyFut = firstReady.get_future();
        std::atomic<bool> firstSeen{false};
        auto sub1 = feed.subscribe(rx, [&](const ResourceChangeEvent& ev) {
            if (ev.event == EventKind::Resync && !firstSeen.exchange(true)) {
                firstReady.set_value();
            }
        });
        CHECK(firstReadyFut.wait_for(3s) == std::future_status::ready);
        readyToBurst.store(true, std::memory_order_release);

        // Subscribe multiple late inline subscribers during active burst: EVERY ONE must see Resync FIRST!
        // A4R3-16: Capture per-iteration shared_ptr by value so inline WS callbacks can never UAF
        // stack locals after lateSub destruction.
        for (int s = 0; s < 5; ++s) {
            struct IterState {
                std::mutex mu;
                std::condition_variable cv;
                std::vector<EventKind> kinds;
            };
            auto iter = std::make_shared<IterState>();
            auto lateSub = feed.subscribe(rx, [iter](const ResourceChangeEvent& ev) {
                {
                    std::lock_guard lock(iter->mu);
                    iter->kinds.push_back(ev.event);
                }
                iter->cv.notify_all();
            });
            std::unique_lock lock(iter->mu);
            CHECK(iter->cv.wait_for(lock, 3s, [&] { return !iter->kinds.empty(); }));
            CHECK(iter->kinds.front() == EventKind::Resync);
        }
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 5. A4R2-14: Contradictory non-text set_mode frames MUST NOT set modeReady or emit Resync.
    {
        std::promise<void> sendRealAck;
        auto sendRealAckFut = sendRealAck.get_future();
        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                // Send contradictory / ambiguous frames that MUST NOT trigger modeReady.
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"type":"mode","mode":"binary"})"));
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"type":"mode_set","data":{"mode":"binary"}})"));
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"type":"mode"})"));
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text","mode":"binary"})"));
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"type":"mode","mode":123})"));
                (void)sendRealAckFut.wait_for(3s);
                // Now send affirmative text mode confirmation.
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"type":"mode","mode":"text"})"));
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();
        std::atomic<int> resyncCount{0};
        std::mutex m;
        std::condition_variable cv;
        auto sub = feed.subscribe(rx, [&](const ResourceChangeEvent& ev) {
            if (ev.event == EventKind::Resync) {
                ++resyncCount;
                cv.notify_all();
            }
        });
        std::this_thread::sleep_for(120ms);
        CHECK(resyncCount.load() == 0);
        sendRealAck.set_value();
        {
            std::unique_lock lock(m);
            CHECK(cv.wait_for(lock, 3s, [&] { return resyncCount.load() >= 1; }));
        }
        CHECK(resyncCount.load() == 1);
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 6. A4R2-15 & A4R3-17: Cross-project events with the same (resourceType, id) and distinct projectId
    //    must NOT overwrite/suppress each other when coalesced. Uses a deterministic client-side
    //    sentinel processing barrier instead of sleep_for before draining.
    {
        std::promise<void> bothSubscribed;
        auto bothSubscribedFut = bothSubscribed.get_future();
        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)bothSubscribedFut.wait_for(3s);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"workflow","event":"updated","resource":{"id":"shared-id","project_id":"proj-a","updated_at":"t1"}})"));
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"workflow","event":"updated","resource":{"id":"shared-id","project_id":"proj-b","updated_at":"t2"}})"));
                // Sentinel frame processed on the same sequential WS reader thread AFTER both
                // workflow frames have been enqueued into manualRx's coalescing queue.
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"sentinel","event":"created","resource":{"id":"proj-barrier"}})"));
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto manualRx = std::make_shared<ManualReceiver>();
        auto barrierRx = std::make_shared<TestReceiver>();
        std::vector<ResourceChangeEvent> received;
        std::promise<void> processed;
        auto processedFut = processed.get_future();
        std::atomic<bool> barrierSignalled{false};

        auto sub = feed.subscribe({"workflow"}, manualRx,
                                  [&](const ResourceChangeEvent& ev) { received.push_back(ev); });
        auto barrierSub = feed.subscribe({"sentinel"}, barrierRx, [&](const ResourceChangeEvent& ev) {
            if (ev.id == "proj-barrier" && !barrierSignalled.exchange(true)) {
                processed.set_value();
            }
        });
        bothSubscribed.set_value();
        CHECK(processedFut.wait_for(3s) == std::future_status::ready);
        manualRx->drainAll();

        bool sawProjA = false;
        bool sawProjB = false;
        for (const auto& ev : received) {
            if (ev.id == "shared-id" && ev.projectId == "proj-a") sawProjA = true;
            if (ev.id == "shared-id" && ev.projectId == "proj-b") sawProjB = true;
        }
        CHECK(sawProjA && sawProjB);
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 7. A4R2-16 & A4R3-17: Throwing Receiver::post on one subscriber preserves delivery for other
    //    subscribers and recovers via pendingResync on subsequent events. Server transmission is
    //    gated until BOTH subscribers are registered.
    {
        class FlakyReceiver final : public Receiver {
        public:
            void post(std::function<void()> fn) override {
                if (throwNext.exchange(false, std::memory_order_acq_rel)) {
                    throw std::runtime_error("receiver queue overloaded");
                }
                fn();
            }
            std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
            std::atomic<bool> throwNext{true};
        };

        std::promise<void> bothSubscribed;
        auto bothSubscribedFut = bothSubscribed.get_future();
        std::promise<void> sendSecond;
        auto sendSecondFut = sendSecond.get_future();
        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)bothSubscribedFut.wait_for(3s);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"asset","event":"created","resource":{"id":"e1"}})"));
                (void)sendSecondFut.wait_for(3s);
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"asset","event":"created","resource":{"id":"e2"}})"));
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto flakyRx = std::make_shared<FlakyReceiver>();
        auto healthyRx = std::make_shared<TestReceiver>();

        std::mutex mu;
        std::condition_variable cv;
        std::vector<ResourceChangeEvent> flakyEvents;
        std::vector<ResourceChangeEvent> healthyEvents;

        auto sub1 = feed.subscribe(flakyRx, [&](const ResourceChangeEvent& ev) {
            std::lock_guard lock(mu);
            flakyEvents.push_back(ev);
            cv.notify_all();
        });
        auto sub2 = feed.subscribe(healthyRx, [&](const ResourceChangeEvent& ev) {
            std::lock_guard lock(mu);
            healthyEvents.push_back(ev);
            cv.notify_all();
        });
        bothSubscribed.set_value();

        {
            std::unique_lock lock(mu);
            CHECK(cv.wait_for(lock, 3s, [&] {
                return std::ranges::any_of(healthyEvents, [](const auto& e) { return e.id == "e1"; });
            }));
        }
        sendSecond.set_value();
        {
            std::unique_lock lock(mu);
            CHECK(cv.wait_for(lock, 3s, [&] {
                return std::ranges::any_of(flakyEvents, [](const auto& e) { return e.id == "e2"; });
            }));
            // Flaky subscriber must have recovered with a Resync before/with e2!
            CHECK(std::ranges::any_of(flakyEvents, [](const auto& e) { return e.event == EventKind::Resync; }));
        }
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 8. A4R2-17: Exact boundary tests for depth 32 vs 33 AND item count 100,000 vs 100,001
    //    (including flat object with 50,000 scalar members = 100,001 items) on BOTH JSON and MsgPack.
    {
        auto buildDepthJson = [](int depth, std::string_view id) {
            // Outer object = depth 1; (depth - 1) nested arrays inside "d" reach exact `depth`.
            std::string s = R"({"type":"resource_change","resource_type":"asset","event":"updated","resource":{"id":")";
            s += id;
            s += R"("},"d":)";
            for (int i = 1; i < depth; ++i) s.push_back('[');
            for (int i = 1; i < depth; ++i) s.push_back(']');
            s.push_back('}');
            return s;
        };

        auto buildExactItemsJson = [](std::size_t totalItems, std::string_view id) {
            // Overhead: root { (1) + type/val (2) + resource_type/val (2) + event/val (2)
            // + resource/{ (2) + id/val (2) + pad/[ (2) = 13 items.
            const std::size_t padCount = totalItems - 13U;
            std::string s;
            s.reserve(padCount * 2U + 128U);
            s += R"({"type":"resource_change","resource_type":"asset","event":"updated","resource":{"id":")";
            s += id;
            s += R"("},"pad":[)";
            for (std::size_t i = 0; i < padCount; ++i) {
                if (i > 0) s.push_back(',');
                s.push_back('0');
            }
            s += "]}";
            return s;
        };

        auto buildFlatMembersJson = [](std::size_t memberCount) {
            // Flat object with `memberCount` scalar members = 1 + 2 * memberCount items.
            // Uses type="resource_resync" as member #1 so acceptance triggers a Resync event.
            std::string s;
            s.reserve(memberCount * 14U + 64U);
            s += R"({"type":"resource_resync")";
            for (std::size_t i = 1; i < memberCount; ++i) {
                s += R"(,"k)";
                s += std::to_string(i);
                s += R"(":0)";
            }
            s.push_back('}');
            return s;
        };

        auto toMsgPackString = [](const std::string& jsonText) {
            const Json parsed = Json::parse(jsonText);
            const auto bytes = Json::to_msgpack(parsed);
            return std::string(reinterpret_cast<const char*>(bytes.data()), bytes.size());
        };

        // Pre-build test frames outside the accept thread to keep timing crisp.
        const std::string jsonDepth32 = buildDepthJson(32, "j-d32");
        const std::string jsonDepth33 = buildDepthJson(33, "j-d33");
        const std::string mpDepth32 = toMsgPackString(buildDepthJson(32, "m-d32"));
        const std::string mpDepth33 = toMsgPackString(buildDepthJson(33, "m-d33"));

        const std::string jsonItems100k = buildExactItemsJson(100000U, "j-100k");
        const std::string jsonItems100k1 = buildExactItemsJson(100001U, "j-100k1");
        const std::string mpItems100k = toMsgPackString(buildExactItemsJson(100000U, "m-100k"));
        const std::string mpItems100k1 = toMsgPackString(buildExactItemsJson(100001U, "m-100k1"));

        // Flat object with 50,000 scalar members = 100,001 items (rejected) vs 49,999 = 99,999 items (accepted).
        const std::string jsonFlat50k = buildFlatMembersJson(50000U);
        const std::string mpFlat50k = toMsgPackString(jsonFlat50k);
        const std::string jsonFlat49999 = buildFlatMembersJson(49999U);
        const std::string mpFlat49999 = toMsgPackString(jsonFlat49999);

        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));

                (void)sendAll(fd, encodeServerWsFrame(0x1U, jsonDepth32));
                (void)sendAll(fd, encodeServerWsFrame(0x1U, jsonDepth33));
                (void)sendAll(fd, encodeServerWsFrame(0x2U, mpDepth32));
                (void)sendAll(fd, encodeServerWsFrame(0x2U, mpDepth33));

                (void)sendAll(fd, encodeServerWsFrame(0x1U, jsonItems100k));
                (void)sendAll(fd, encodeServerWsFrame(0x1U, jsonItems100k1));
                (void)sendAll(fd, encodeServerWsFrame(0x2U, mpItems100k));
                (void)sendAll(fd, encodeServerWsFrame(0x2U, mpItems100k1));

                (void)sendAll(fd, encodeServerWsFrame(0x1U, jsonFlat50k));
                (void)sendAll(fd, encodeServerWsFrame(0x2U, mpFlat50k));
                (void)sendAll(fd, encodeServerWsFrame(0x1U, jsonFlat49999));
                (void)sendAll(fd, encodeServerWsFrame(0x2U, mpFlat49999));

                // Final sentinel proving all frames above were processed.
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"asset","event":"created","resource":{"id":"limits-done"}})"));

                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();

        std::mutex mu;
        std::condition_variable cv;
        std::vector<std::string> ids;
        int resyncs = 0;
        auto sub = feed.subscribe(rx, [&](const ResourceChangeEvent& ev) {
            std::lock_guard lock(mu);
            if (ev.event == EventKind::Resync) {
                ++resyncs;
            } else {
                ids.push_back(ev.id);
            }
            cv.notify_all();
        });

        {
            std::unique_lock lock(mu);
            CHECK(cv.wait_for(lock, 10s, [&] {
                return std::ranges::find(ids, "limits-done") != ids.end();
            }));
            auto hasId = [&](std::string_view id) {
                return std::ranges::find(ids, id) != ids.end();
            };
            CHECK(hasId("j-d32"));
            CHECK(!hasId("j-d33"));
            CHECK(hasId("m-d32"));
            CHECK(!hasId("m-d33"));
            CHECK(hasId("j-100k"));
            CHECK(!hasId("j-100k1"));
            CHECK(hasId("m-100k"));
            CHECK(!hasId("m-100k1"));
            // 1 initial set_mode Resync + 2 accepted 49,999-member flat Resyncs = 3 total
            // (both 50,000-member = 100,001-item JSON and MsgPack frames MUST be rejected!).
            CHECK(resyncs == 3);
        }
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

// A4R3-1 (mandatory loopback egress cannot be weakened by permissive caller EgressPolicy on
// NetTransport::send, ServerSession::pinnedRequest, standalone ResourceChangeFeed, or direct
// pinnedIdentityExchange), A4R3-2 (credential-free probe suppresses policy header injection on
// Step 1 /ready while Step 2 receives injected credentials), and A4R3-3 (pinned tRPC completion
// offloaded onto m_work without stalling unrelated transfers on net::Client).
void testSessionA4R3EgressAndProbe() {
    const std::string kSecret = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    auto makeSharedTestClient = [](net::ClientOptions cOpts, net::detail::ClientTestHooks hooks) {
        struct Box {
            net::Client client;
            Box(net::ClientOptions o, net::detail::ClientTestHooks h)
                : client(net::detail::makeClientWithTestHooksForTest(std::move(o), std::move(h))) {}
        };
        auto box = std::make_shared<Box>(std::move(cOpts), std::move(hooks));
        auto* clientPtr = &box->client;
        return std::shared_ptr<net::Client>(std::move(box), clientPtr);
    };

    auto makePermissiveAllowAll = []() {
        net::EgressConfig cfg;
        cfg.publicMode = net::PublicEgressMode::AllowAll;
        cfg.allowedSchemes = {"http", "https", "ws", "wss"};
        cfg.allowLoopback = true;
        cfg.allowPrivateIp = true;
        return std::make_shared<net::EgressPolicy>(std::move(cfg));
    };

    // 1. A4R3-1: Permissive caller EgressPolicy MUST NOT override mandatory loopback validation on
    //    NetTransport::send, ServerSession::pinnedRequest, standalone ResourceChangeFeed, or direct
    //    pinnedIdentityExchange (both with permissive policy AND with null policy).
    {
        LoopbackServer srv(
            [](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
                return {200, R"({"result":{"data":{"ok":1}}})", {}, true};
            },
            {}, kSecret, false);

        const std::string portStr = std::to_string(srv.port());
        const std::string aliasBase = "http://ip6-localhost:" + portStr;

        net::detail::ClientTestHooks hooksBad;
        hooksBad.resolveEntries = {"ip6-localhost:" + portStr + ":93.184.216.34"};
        auto clientBad = makeSharedTestClient(net::ClientOptions{}, std::move(hooksBad));

        auto permissive = makePermissiveAllowAll();
        net::OriginRule allowAliasRule;
        allowAliasRule.id = "permissive-alias";
        allowAliasRule.origins = {aliasBase, "ws://ip6-localhost:" + portStr};
        allowAliasRule.allowLoopback = true;
        allowAliasRule.allowPrivateIp = true;
        auto permissiveAllowlist = net::EgressPolicy::allowlist({allowAliasRule});

        // 1a. Standalone NetTransport::send with credentials + permissive policy -> NotGranted
        {
            auto tr = makeTransport(clientBad, /*ownsClientShutdown=*/false);
            for (const auto& pol : {permissive, permissiveAllowlist, std::shared_ptr<net::EgressPolicy>{}}) {
                std::promise<Result<Response>> p;
                auto f = p.get_future();
                Request req;
                req.url = aliasBase + "/trpc/settings.list";
                req.headers["Authorization"] = "Bearer plaintext-secret";
                req.egress = pol;
                tr->send(std::move(req), [&](Result<Response> r) { p.set_value(std::move(r)); }, {});
                CHECK(f.wait_for(3s) == std::future_status::ready);
                auto r = f.get();
                CHECK(!r && r.error().code == Errc::NotGranted);
            }
            CHECK(tr->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }

        // 1b. ServerSession::pinnedRequest AND session->transport().send() with permissive caller
        //     policy -> NotGranted
        {
            SessionOptions opts;
            opts.baseUrl = aliasBase;
            opts.token = "secret-tok";
            opts.expectedInstance = kSecret;
            auto created = nodetool::session::detail::createSessionWithClientForTest(std::move(opts), clientBad);
            CHECK(created);
            auto session = std::move(created).value();

            for (const auto& pol : {permissive, permissiveAllowlist}) {
                Request pReq;
                pReq.url = aliasBase + "/trpc/settings.list";
                pReq.headers["Authorization"] = "Bearer secret-tok";
                pReq.egress = pol;
                auto rPinned = session->pinnedRequest(pReq, 2000, {});
                CHECK(!rPinned && rPinned.error().code == Errc::NotGranted);

                std::promise<Result<Response>> trP;
                auto trF = trP.get_future();
                Request tReq;
                tReq.url = aliasBase + "/trpc/settings.list";
                tReq.egress = pol;
                session->transport().send(std::move(tReq), [&](Result<Response> r) { trP.set_value(std::move(r)); }, {});
                CHECK(trF.wait_for(3s) == std::future_status::ready);
                auto rTr = trF.get();
                CHECK(!rTr && rTr.error().code == Errc::NotGranted);
            }
            CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }

        // 1c. Direct pinnedIdentityExchange over http:// with credentials + null OR permissive policy -> NotGranted
        {
            net::detail::ClientTestHooks hooksDirect;
            hooksDirect.resolveEntries = {"ip6-localhost:" + portStr + ":93.184.216.34"};
            auto clientDirect = makeSharedTestClient(net::ClientOptions{}, std::move(hooksDirect));
            for (const auto& pol : {std::shared_ptr<net::EgressPolicy>{}, permissive, permissiveAllowlist}) {
                Request req;
                req.url = aliasBase + "/trpc/settings.list";
                req.headers["Authorization"] = "Bearer direct-secret";
                req.egress = pol;
                auto res = pinnedIdentityExchange(*clientDirect, std::move(req), kSecret, 2000, {}).wait();
                CHECK(!res && res.error().code == Errc::NotGranted);
            }
            CHECK(clientDirect->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }

        // 1d. Standalone ResourceChangeFeed over ws:// with credentials + permissive policy:
        //     non-loopback host or resolved peer MUST NOT bypass loopback check!
        {
            std::atomic<bool> wsAddressAllowedCalled{false};
            net::EgressConfig spyCfg;
            spyCfg.publicMode = net::PublicEgressMode::AllowAll;
            spyCfg.allowedSchemes = {"http", "https", "ws", "wss"};
            spyCfg.allowLoopback = true;
            spyCfg.allowPrivateIp = true;
            spyCfg.addressAllowed = [&](const sockaddr*) {
                wsAddressAllowedCalled.store(true, std::memory_order_release);
                return true;
            };
            auto spyPermissive = std::make_shared<net::EgressPolicy>(std::move(spyCfg));

            // Non-loopback IP literal with token + permissive policy must refuse immediately.
            ChangeFeedOptions nonLoopOpts;
            nonLoopOpts.baseUrl = "http://93.184.216.34:" + portStr;
            nonLoopOpts.token = "ws-secret";
            nonLoopOpts.egress = spyPermissive;
            nonLoopOpts.pingInterval = 0ms;
            ResourceChangeFeed nonLoopFeed(std::move(nonLoopOpts));
            auto rx = std::make_shared<TestReceiver>();
            auto sub = nonLoopFeed.subscribe(rx, [](const ResourceChangeEvent&) {});
            std::this_thread::sleep_for(40ms);
            CHECK(!wsAddressAllowedCalled.load(std::memory_order_acquire));
            CHECK(nonLoopFeed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);

            // Standalone ResourceChangeFeed using loopback alias http://ip6-localhost:<port> + token
            // + permissive policy MUST STILL reject a non-loopback peer address with Errc::NotGranted!
            net::EgressConfig denyNonLoopCheckCfg;
            denyNonLoopCheckCfg.publicMode = net::PublicEgressMode::AllowAll;
            denyNonLoopCheckCfg.allowedSchemes = {"http", "https", "ws", "wss"};
            denyNonLoopCheckCfg.allowLoopback = true;
            denyNonLoopCheckCfg.allowPrivateIp = true;
            auto permissiveWs = std::make_shared<net::EgressPolicy>(std::move(denyNonLoopCheckCfg));

            // Verify via standalone ResourceChangeFeed with client whose resolveEntries maps
            // ip6-localhost -> 93.184.216.34 AND permissive options.egress (both AllowAll & allowlist):
            // zero connections to srv and zero Resyncs delivered.
            ChangeFeedOptions aliasFeedOpts;
            aliasFeedOpts.baseUrl = aliasBase;
            aliasFeedOpts.token = "ws-secret";
            aliasFeedOpts.egress = permissiveWs;
            aliasFeedOpts.client = clientBad;
            aliasFeedOpts.initialBackoff = 50ms;
            aliasFeedOpts.maxBackoff = 50ms;
            aliasFeedOpts.connectTimeout = 500ms;
            aliasFeedOpts.pingInterval = 0ms;
            ResourceChangeFeed aliasFeed(std::move(aliasFeedOpts));
            std::atomic<int> aliasEvents{0};
            auto subAlias = aliasFeed.subscribe(rx, [&](const ResourceChangeEvent&) { ++aliasEvents; });
            std::this_thread::sleep_for(40ms);
            CHECK(aliasEvents.load(std::memory_order_acquire) == 0);
            CHECK(aliasFeed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }

        // 1e. Caller policy that is STRICTER than loopbackOnly MUST still further restrict admission!
        {
            net::detail::ClientTestHooks hooksGood;
            hooksGood.resolveEntries = {"ip6-localhost:" + portStr + ":127.0.0.1"};
            auto clientGood = makeSharedTestClient(net::ClientOptions{}, std::move(hooksGood));

            net::OriginRule strictRule;
            strictRule.id = "only-allowed-path";
            strictRule.origins = {aliasBase};
            strictRule.pathPrefixes = {"/allowed"};
            strictRule.allowLoopback = true;
            auto strictPolicy = net::EgressPolicy::allowlist({strictRule});

            auto tr = makeTransport(clientGood, /*ownsClientShutdown=*/false);
            std::promise<Result<Response>> p;
            auto f = p.get_future();
            Request req;
            req.url = aliasBase + "/forbidden";
            req.headers["Authorization"] = "Bearer secret";
            req.egress = strictPolicy;
            tr->send(std::move(req), [&](Result<Response> r) { p.set_value(std::move(r)); }, {});
            CHECK(f.wait_for(3s) == std::future_status::ready);
            auto r = f.get();
            CHECK(!r && r.error().code == Errc::NotGranted);
            CHECK(tr->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
            CHECK(clientGood->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }
    }

    // 2. A4R3-2: EgressPolicy injecting Authorization & X-Api-Key (both via request.egress AND via
    //    ClientOptions::egress) MUST send ZERO injected credentials on Step 1 /ready while Step 2
    //    receives them AFTER HMAC identity proof succeeds!
    {
        std::mutex recMu;
        std::vector<LoopbackServer::HttpReq> recorded;
        LoopbackServer srv(
            [&](const LoopbackServer::HttpReq& req) -> LoopbackServer::HttpResp {
                {
                    std::lock_guard lock(recMu);
                    recorded.push_back(req);
                }
                return {200, R"({"ok":true})", {}, true};
            },
            {}, kSecret, false);

        net::OriginRule rule;
        rule.id = "inject-creds";
        rule.origins = {srv.baseUrl()};
        rule.allowLoopback = true;
        rule.injectedHeaders = {
            net::InjectedHeader{.name = "Authorization", .value = "Bearer policy-injected-token"},
            net::InjectedHeader{.name = "X-Api-Key", .value = "", .secretName = "api_key", .valuePrefix = "key-"},
        };
        auto policy = net::EgressPolicy::allowlist({rule});
        policy->setSecret("api_key", "super-secret-42");

        // 2a. Policy supplied via Request::egress (composed with mandatory loopback)
        {
            srv.clearReadyHeaders();
            {
                std::lock_guard lock(recMu);
                recorded.clear();
            }
            net::Client client;
            Request req;
            req.url = srv.baseUrl() + "/trpc/settings.list";
            req.egress = policy;
            auto res = pinnedIdentityExchange(client, std::move(req), kSecret, 3000, {}).wait();
            CHECK(res && res.value().status == 200);
            const auto readyHdrs = srv.readyHeaders();
            CHECK(readyHdrs.size() == 1);
            CHECK(readyHdrs[0].find("authorization") == readyHdrs[0].end());
            CHECK(readyHdrs[0].find("x-api-key") == readyHdrs[0].end());
            CHECK(readyHdrs[0].find("x-nodetool-instance-nonce") != readyHdrs[0].end());
            std::lock_guard lock(recMu);
            CHECK(recorded.size() == 1);
            CHECK(recorded[0].target == "/trpc/settings.list");
            CHECK(recorded[0].provedOnConn);
            CHECK(recorded[0].headers.at("authorization") == "Bearer policy-injected-token");
            CHECK(recorded[0].headers.at("x-api-key") == "key-super-secret-42");
            CHECK(client.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }

        // 2b. Policy supplied via ClientOptions::egress (tests net::Request::credentialFreeProbe directly)
        {
            srv.clearReadyHeaders();
            {
                std::lock_guard lock(recMu);
                recorded.clear();
            }
            net::ClientOptions cOpts;
            cOpts.egress = policy;
            net::Client client(std::move(cOpts));
            Request req;
            req.url = srv.baseUrl() + "/trpc/settings.list";
            auto res = pinnedIdentityExchange(client, std::move(req), kSecret, 3000, {}).wait();
            CHECK(res && res.value().status == 200);
            const auto readyHdrs = srv.readyHeaders();
            CHECK(readyHdrs.size() == 1);
            CHECK(readyHdrs[0].find("authorization") == readyHdrs[0].end());
            CHECK(readyHdrs[0].find("x-api-key") == readyHdrs[0].end());
            CHECK(readyHdrs[0].find("x-nodetool-instance-nonce") != readyHdrs[0].end());
            std::lock_guard lock(recMu);
            CHECK(recorded.size() == 1);
            CHECK(recorded[0].target == "/trpc/settings.list");
            CHECK(recorded[0].provedOnConn);
            CHECK(recorded[0].headers.at("authorization") == "Bearer policy-injected-token");
            CHECK(recorded[0].headers.at("x-api-key") == "key-super-secret-42");
            CHECK(client.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }
    }

    // 3. A4R3-3: Pinned tRPC receiver callback runs on a m_work thread (different thread ID than
    //    net::Client worker) and blocking inside it NEVER stalls an unrelated transfer on net::Client!
    {
        LoopbackServer srv(
            [](const LoopbackServer::HttpReq& req) -> LoopbackServer::HttpResp {
                if (req.target == "/ping") {
                    return {200, "pong", {}, true};
                }
                return {200, R"({"result":{"data":{"pinned":true}}})", {}, true};
            },
            {}, kSecret, false);

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.token = "tok-pinned-offload";
        opts.expectedInstance = kSecret;
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        // Capture net::Client worker thread ID via an ordinary client->send().forward callback.
        std::promise<std::thread::id> netTidP;
        auto netTidF = netTidP.get_future();
        {
            net::Request probe;
            probe.url = srv.baseUrl() + "/ping";
            (void)session->client()->send(std::move(probe)).forward([&](Result<net::Response> r) {
                CHECK(r && r.value().head.status == 200);
                netTidP.set_value(std::this_thread::get_id());
            });
        }
        CHECK(netTidF.wait_for(3s) == std::future_status::ready);
        const std::thread::id netWorkerTid = netTidF.get();

        // Now run a pinned callTrpc whose inline receiver callback records its thread ID and blocks
        // until an unrelated transfer on the EXACT SAME net::Client completes!
        std::promise<std::thread::id> pinnedCbTidP;
        auto pinnedCbTidF = pinnedCbTidP.get_future();
        std::promise<void> releasePinnedCb;
        auto releasePinnedCbFut = releasePinnedCb.get_future();

        auto inlineRx = std::make_shared<TestReceiver>();
        auto task = session->callTrpc("settings.list", "{}", false).then(inlineRx, [&](Result<std::string> res) {
            CHECK(res && res.value().find("true") != std::string::npos);
            pinnedCbTidP.set_value(std::this_thread::get_id());
            (void)releasePinnedCbFut.wait_for(3s);
        });

        CHECK(pinnedCbTidF.wait_for(3s) == std::future_status::ready);
        const std::thread::id pinnedCbTid = pinnedCbTidF.get();
        CHECK(pinnedCbTid != netWorkerTid);

        // While the pinned tRPC callback is STILL blocked, an unrelated transfer on net::Client
        // MUST complete promptly (proving net::Client's worker thread is NOT stalled!).
        net::Request unrelated;
        unrelated.url = srv.baseUrl() + "/ping";
        auto unrelatedRes = session->client()->send(std::move(unrelated)).wait();
        CHECK(unrelatedRes && unrelatedRes.value().head.status == 200);

        releasePinnedCb.set_value();
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

// A4R3-4 (dropping last ServerSession ref inside signedOut and inside authorize cancellation),
// A4R3-7 (shutdown deadline bound + concurrent second caller waits for slow cancel callbacks),
// A4R3-10 (undelivered auth waiters remain cancellable during fan-out),
// A4R3-11 (synchronous Transport::send exception settles tRPC with Errc::Internal), and
// A4R3-13 (abandoned refresh cannot install signedOut or revoke next generation).
void testSessionA4R3ConcurrencyAndLifetime() {
    LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
        return {200, R"({"result":{"data":{"ok":true}}})", {}, true};
    });

    // 1. A4R3-4a: Dropping last external shared_ptr<ServerSession> inside signedOut() during
    //    callTrpc() and pinnedRequest() must NOT UAF under ASan+UBSan.
    {
        std::mutex mu;
        std::shared_ptr<ServerSession> holder;
        std::atomic<bool> dropNow{false};
        const auto callerTid = std::this_thread::get_id();

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-a4r3-4a";
        opts.expectedInstance = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        opts.authorizer = [&](std::stop_token) -> Result<Authorization> {
            return Authorization{"tok-drop-signedout", [&]() -> bool {
                                     if (std::this_thread::get_id() == callerTid &&
                                         dropNow.exchange(false, std::memory_order_acq_rel)) {
                                         std::shared_ptr<ServerSession> dropped;
                                         {
                                             std::lock_guard lock(mu);
                                             dropped = std::move(holder);
                                         }
                                         dropped.reset();
                                     }
                                     return false;
                                 }};
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        {
            std::lock_guard lock(mu);
            holder = std::move(created).value();
        }
        // Prime cached signedOut via authorize().
        std::promise<void> authDone;
        auto authDoneF = authDone.get_future();
        holder->authorize([&](Result<Authorization> r) {
            CHECK(r);
            authDone.set_value();
        });
        CHECK(authDoneF.wait_for(3s) == std::future_status::ready);

        // Call callTrpc via raw pointer? No — call through a temporary copy that we let signedOut
        // drop the external holder! Even stronger: move holder into a local shared_ptr owned by
        // the lambda only, invoke callTrpc on holder.get() AFTER moving ownership into `holder`
        // so `signedOut()` drops the ONLY external shared_ptr while callTrpc() is still executing!
        dropNow.store(true, std::memory_order_release);
        ServerSession* nonOwning = holder.get();
        auto op = nonOwning->callTrpc("settings.list", "{}", false);
        // After callTrpc returns, holder is already null (dropped inside signedOut!).
        {
            std::lock_guard lock(mu);
            CHECK(!holder);
        }
        // Also test dropping last external shared_ptr<ServerSession> inside signedOut() during pinnedRequest()!
        {
            std::mutex pMu;
            std::shared_ptr<ServerSession> pHolder;
            std::atomic<bool> pDropNow{false};
            const auto pCallerTid = std::this_thread::get_id();

            SessionOptions pOpts;
            pOpts.baseUrl = srv.baseUrl();
            pOpts.accountKey = "acct-a4r3-4a-pinned";
            pOpts.expectedInstance = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
            pOpts.authorizer = [&](std::stop_token) -> Result<Authorization> {
                return Authorization{"tok-drop-pinned", [&]() -> bool {
                                         if (std::this_thread::get_id() == pCallerTid &&
                                             pDropNow.exchange(false, std::memory_order_acq_rel)) {
                                             std::shared_ptr<ServerSession> dropped;
                                             {
                                                 std::lock_guard lock(pMu);
                                                 dropped = std::move(pHolder);
                                             }
                                             dropped.reset();
                                         }
                                         return false;
                                     }};
            };
            auto pCreated = ServerSession::create(std::move(pOpts));
            CHECK(pCreated);
            {
                std::lock_guard lock(pMu);
                pHolder = std::move(pCreated).value();
            }
            std::promise<void> pAuthDone;
            auto pAuthDoneF = pAuthDone.get_future();
            pHolder->authorize([&](Result<Authorization> r) {
                CHECK(r);
                pAuthDone.set_value();
            });
            CHECK(pAuthDoneF.wait_for(3s) == std::future_status::ready);

            pDropNow.store(true, std::memory_order_release);
            ServerSession* pNonOwning = pHolder.get();
            Request pReq;
            pReq.url = srv.baseUrl() + "/trpc/settings.list";
            auto pRes = pNonOwning->pinnedRequest(pReq, 1000, {});
            {
                std::lock_guard lock(pMu);
                CHECK(!pHolder);
            }
            CHECK(!pRes || pRes.has_value());
        }

        auto res = std::move(op).wait();
        CHECK(!res || res.has_value());
    }

    // 2. A4R3-4b: Dropping last external shared_ptr<ServerSession> inside an authorize()
    //    cancellation callback triggered by requestStop() / shutdown() must NOT UAF under ASan+UBSan.
    {
        // Thread-safe: mutex guards the flags. The authorizer and the callback run on session
        // threads that no shutdown() joins here, because the callback drops the session. They
        // hold the gate by value, so no call can touch this block's stack after it ends.
        struct Gate {
            std::mutex mutex;
            std::condition_variable cv;
            bool authEntered = false;
            bool releaseAuth = false;
            bool authExited = false;
            bool cancelCbDone = false;
            void set(bool Gate::* flag) {
                {
                    std::lock_guard lock(mutex);
                    this->*flag = true;
                }
                cv.notify_all();
            }
            bool wait(bool Gate::* flag) {
                std::unique_lock lock(mutex);
                return cv.wait_for(lock, 3s, [&] { return this->*flag; });
            }
        };
        auto gate = std::make_shared<Gate>();

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-a4r3-4b";
        opts.authorizer = [gate](std::stop_token st) -> Result<Authorization> {
            gate->set(&Gate::authEntered);
            (void)gate->wait(&Gate::releaseAuth);
            const bool stopped = st.stop_requested();
            gate->set(&Gate::authExited);
            if (stopped) return nodetool::detail::cancelled();
            return Authorization{"tok", {}};
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        std::mutex mu;
        std::shared_ptr<ServerSession> holder = std::move(created).value();

        // mu and holder outlive the callback: this block waits for cancelCbDone, the callback's last step.
        holder->authorize([gate, &mu, &holder](Result<Authorization> r) {
            CHECK(!r && r.error().code == Errc::Cancelled);
            std::shared_ptr<ServerSession> dropped;
            {
                std::lock_guard lock(mu);
                dropped = std::move(holder);
            }
            dropped.reset();
            gate->set(&Gate::cancelCbDone);
        });
        CHECK(gate->wait(&Gate::authEntered));

        // Trigger requestStop() through a non-owning reference while holder is the ONLY external ref.
        ServerSession* raw = holder.get();
        raw->requestStop();
        gate->set(&Gate::releaseAuth);
        CHECK(gate->wait(&Gate::cancelCbDone));
        CHECK(gate->wait(&Gate::authExited));
        {
            std::lock_guard lock(mu);
            CHECK(!holder);
        }
    }

    // 3. A4R3-7: External shutdown(deadline) MUST strictly honor deadline even when a cancellation
    //    callback blocks, AND a concurrent second shutdown() MUST NOT return Complete until that
    //    cancellation callback actually finishes!
    {
        std::promise<void> authEntered;
        auto authEnteredF = authEntered.get_future();
        std::promise<void> cancelCbEntered;
        auto cancelCbEnteredF = cancelCbEntered.get_future();
        std::promise<void> releaseCancelCb;
        auto releaseCancelCbF = releaseCancelCb.get_future();
        std::atomic<bool> cancelCbFinished{false};

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-a4r3-7";
        opts.authorizer = [&](std::stop_token st) -> Result<Authorization> {
            authEntered.set_value();
            for (int i = 0; i < 200 && !st.stop_requested(); ++i) {
                std::this_thread::sleep_for(5ms);
            }
            return nodetool::detail::cancelled();
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        session->authorize([&](Result<Authorization> r) {
            CHECK(!r && r.error().code == Errc::Cancelled);
            cancelCbEntered.set_value();
            (void)releaseCancelCbF.wait_for(3s);
            cancelCbFinished.store(true, std::memory_order_release);
        });
        CHECK(authEnteredF.wait_for(3s) == std::future_status::ready);

        // First caller with 80ms deadline MUST return TimedOut near deadline (well under 300ms).
        const auto t0 = std::chrono::steady_clock::now();
        const auto s1 = session->shutdown(t0 + 80ms);
        const auto elapsedMs =
            std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
        CHECK(s1 == ShutdownStatus::TimedOut);
        CHECK(elapsedMs < 350);
        CHECK(cancelCbEnteredF.wait_for(2s) == std::future_status::ready);
        CHECK(!cancelCbFinished.load(std::memory_order_acquire));

        // Second concurrent caller with generous deadline MUST block until cancelCb finishes!
        std::atomic<bool> secondReturned{false};
        std::promise<ShutdownStatus> s2P;
        auto s2F = s2P.get_future();
        std::thread secondCaller([&] {
            const auto st = session->shutdown(std::chrono::steady_clock::now() + 3s);
            secondReturned.store(true, std::memory_order_release);
            s2P.set_value(st);
        });
        std::this_thread::sleep_for(80ms);
        CHECK(!secondReturned.load(std::memory_order_acquire));
        CHECK(!cancelCbFinished.load(std::memory_order_acquire));

        // Now release cancelCb -> second caller MUST observe cancelCbFinished == true and Complete!
        releaseCancelCb.set_value();
        CHECK(s2F.wait_for(3s) == std::future_status::ready);
        CHECK(s2F.get() == ShutdownStatus::Complete);
        CHECK(cancelCbFinished.load(std::memory_order_acquire));
        secondCaller.join();
    }

    // 4. A4R3-10: During fan-out, Waiter 1 cancels Waiter 2 and synchronously waits for Waiter 2's
    //    cancellation callback -> MUST NOT deadlock!
    {
        std::promise<void> authEntered;
        auto authEnteredF = authEntered.get_future();
        std::promise<void> releaseAuth;
        auto releaseAuthF = releaseAuth.get_future();

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = "acct-a4r3-10";
        opts.authorizer = [&](std::stop_token) -> Result<Authorization> {
            authEntered.set_value();
            (void)releaseAuthF.wait_for(3s);
            return Authorization{"tok-fanout-cancel", {}};
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        std::stop_source stop2;
        std::promise<Result<Authorization>> p1;
        auto f1 = p1.get_future();
        std::promise<Result<Authorization>> p2;
        auto f2 = p2.get_future();

        // Waiter 1 cancels Waiter 2 AND blocks waiting for Waiter 2's callback!
        session->authorize(
            [&](Result<Authorization> r) {
                stop2.request_stop();
                const bool w2Ready = (f2.wait_for(2s) == std::future_status::ready);
                CHECK(w2Ready);
                p1.set_value(std::move(r));
            },
            {});
        CHECK(authEnteredF.wait_for(3s) == std::future_status::ready);
        session->authorize([&](Result<Authorization> r) { p2.set_value(std::move(r)); }, stop2.get_token());

        releaseAuth.set_value();
        CHECK(f1.wait_for(3s) == std::future_status::ready);
        auto r1 = f1.get();
        auto r2 = f2.get();
        CHECK(r1 && r1.value().token == "tok-fanout-cancel");
        CHECK(!r2 && r2.error().code == Errc::Cancelled);
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 5. A4R3-11: Synchronous Transport::send exception settles pending callTrpc with Errc::Internal.
    {
        class ThrowingTransport final : public Transport {
        public:
            void send(Request, Sink, Reply, std::stop_token) override {
                throw std::runtime_error("transport send boom");
            }
            ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override {
                return ShutdownStatus::Complete;
            }
            void watchSession(std::function<bool()>, std::function<void()>) override {}
        };
        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.token = "tok-throw";
        opts.transport = std::make_unique<ThrowingTransport>();
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        auto res = session->callTrpc("settings.list", "{}", false).wait();
        CHECK(!res && res.error().code == Errc::Internal);
        CHECK(res.error().message.find("transport send boom") != std::string::npos);
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 6. A4R3-13: Abandoned generation 1 refresh returning SignedOut (or stale signedOut()==true)
    //    MUST NOT revoke session or corrupt generation 2!
    for (const bool returnSignedOutError : {true, false}) {
        std::atomic<int> callCount{0};
        std::promise<void> gen1Entered;
        auto gen1EnteredF = gen1Entered.get_future();
        std::promise<void> releaseGen1;
        auto releaseGen1F = releaseGen1.get_future();

        SessionOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.accountKey = returnSignedOutError ? "acct-a4r3-13a" : "acct-a4r3-13b";
        opts.authorizer = [&](std::stop_token) -> Result<Authorization> {
            const int n = ++callCount;
            if (n == 1) {
                gen1Entered.set_value();
                (void)releaseGen1F.wait_for(3s);
                if (returnSignedOutError) {
                    return Error{Errc::SignedOut, "stale gen1 signed out", {}};
                }
                return Authorization{"stale-gen1-tok", [] { return true; }};
            }
            return Authorization{"fresh-gen2-tok", [] { return false; }};
        };
        auto created = ServerSession::create(std::move(opts));
        CHECK(created);
        auto session = std::move(created).value();

        std::stop_source stop1;
        std::promise<Result<Authorization>> p1;
        auto f1 = p1.get_future();
        session->authorize([&](Result<Authorization> r) { p1.set_value(std::move(r)); }, stop1.get_token());
        CHECK(gen1EnteredF.wait_for(3s) == std::future_status::ready);

        // Cancel Waiter 1 (last waiter of generation 1) -> abandons gen 1 and clears authInFlight.
        stop1.request_stop();
        CHECK(f1.wait_for(3s) == std::future_status::ready);
        auto r1 = f1.get();
        CHECK(!r1 && r1.error().code == Errc::Cancelled);

        // Start Waiter 2 (generation 2, queued on 1-thread authLane behind abandoned gen 1).
        std::promise<Result<Authorization>> p2;
        auto f2 = p2.get_future();
        session->authorize([&](Result<Authorization> r) { p2.set_value(std::move(r)); }, {});

        // Release abandoned gen 1 -> its stale SignedOut / signedOut()==true MUST be discarded!
        releaseGen1.set_value();
        CHECK(f2.wait_for(3s) == std::future_status::ready);
        auto r2 = f2.get();
        CHECK(r2 && r2.value().token == "fresh-gen2-tok");
        CHECK(!session->isRevoked());
        CHECK(!session->checkSignedOut());
        CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

// A4R3-5 (NetTransport::send drops last owner inside signedOut returning false),
// A4R3-6 (ResourceChangeFeed::subscribe survives WS callback destroying feed owner),
// A4R3-8 (standalone feed shutdown with authorizer stop_callback re-entering feed.shutdown),
// A4R3-9 (throwing Sink AND abandoned uncalled ack closure both settle terminal error),
// A4R3-14 (standalone token-only feed with only revocationStop halts reconnects immediately), and
// A4R3-15 (resource_change with data.mode=="text" is NOT consumed as mode-ack).
void testTransportAndFeedA4R3Hardening() {
    // 1. A4R3-5: Dropping last NetTransport owner inside signedOut() (returning false) during
    //    NetTransport::send() must NOT UAF under ASan+UBSan and must reply Cancelled!
    {
        LoopbackServer srv([](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            return {200, "ok", {}, true};
        });
        std::mutex mu;
        std::unique_ptr<Transport> owner = makeTransport(2);
        std::atomic<bool> dropOnCheck{false};
        const auto callerTid = std::this_thread::get_id();

        owner->watchSession(
            [&]() -> bool {
                if (std::this_thread::get_id() == callerTid &&
                    dropOnCheck.exchange(false, std::memory_order_acq_rel)) {
                    std::unique_ptr<Transport> dead;
                    {
                        std::lock_guard lock(mu);
                        dead = std::move(owner);
                    }
                    dead.reset();
                }
                return false;
            },
            {});

        dropOnCheck.store(true, std::memory_order_release);
        std::promise<Result<Response>> p;
        auto f = p.get_future();
        Request req;
        req.url = srv.baseUrl() + "/after-drop";
        Transport* nonOwning = owner.get();
        nonOwning->send(std::move(req), [&](Result<Response> r) { p.set_value(std::move(r)); }, {});
        CHECK(f.wait_for(3s) == std::future_status::ready);
        auto res = f.get();
        CHECK(!res && res.error().code == Errc::Cancelled);
        {
            std::lock_guard lock(mu);
            CHECK(!owner);
        }
    }

    // 2. A4R3-9: Throwing Sink AND dropped/abandoned uncalled ack closure (both sync & async)
    //    must deliver terminal Errc::Internal and allow shutdown() to complete!
    {
        const std::string payload(16384, 'X');
        LoopbackServer srv([&](const LoopbackServer::HttpReq&) -> LoopbackServer::HttpResp {
            LoopbackServer::HttpResp r;
            r.status = 200;
            r.body = payload;
            r.chunkSize = 4096;
            return r;
        });

        // 2a. Throwing Sink
        {
            auto tr = makeTransport(2);
            std::promise<Result<Response>> p;
            auto f = p.get_future();
            Request req;
            req.url = srv.baseUrl() + "/throw-sink";
            tr->send(
                std::move(req),
                [](Bytes, std::function<void(Result<void>)>) { throw std::runtime_error("sink exploded"); },
                [&](Result<Response> r) { p.set_value(std::move(r)); },
                {});
            CHECK(f.wait_for(3s) == std::future_status::ready);
            auto res = f.get();
            CHECK(!res && res.error().code == Errc::Internal);
            CHECK(tr->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }

        // 2b. Synchronously abandoned (uncalled, immediately dropped) ack closure
        {
            auto tr = makeTransport(2);
            std::promise<Result<Response>> p;
            auto f = p.get_future();
            Request req;
            req.url = srv.baseUrl() + "/sync-abandon-ack";
            tr->send(
                std::move(req),
                [](Bytes, std::function<void(Result<void>)>) { /* intentionally never call ack */ },
                [&](Result<Response> r) { p.set_value(std::move(r)); },
                {});
            CHECK(f.wait_for(3s) == std::future_status::ready);
            auto res = f.get();
            CHECK(!res && res.error().code == Errc::Internal);
            CHECK(tr->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }

        // 2c. Asynchronously stored and later dropped without calling ack
        {
            auto tr = makeTransport(2);
            std::mutex ackMu;
            std::function<void(Result<void>)> heldAck;
            std::promise<void> gotChunk;
            auto gotChunkF = gotChunk.get_future();
            std::atomic<bool> captured{false};
            std::promise<Result<Response>> p;
            auto f = p.get_future();
            Request req;
            req.url = srv.baseUrl() + "/async-abandon-ack";
            tr->send(
                std::move(req),
                [&](Bytes, std::function<void(Result<void>)> ack) {
                    if (!captured.exchange(true)) {
                        {
                            std::lock_guard lock(ackMu);
                            heldAck = std::move(ack);
                        }
                        gotChunk.set_value();
                    } else {
                        ack({});
                    }
                },
                [&](Result<Response> r) { p.set_value(std::move(r)); },
                {});
            CHECK(gotChunkF.wait_for(3s) == std::future_status::ready);
            // Drop the stored ack closure without ever calling it!
            {
                std::function<void(Result<void>)> toDrop;
                {
                    std::lock_guard lock(ackMu);
                    toDrop = std::exchange(heldAck, {});
                }
                toDrop = {};
            }
            CHECK(f.wait_for(3s) == std::future_status::ready);
            auto res = f.get();
            CHECK(!res && res.error().code == Errc::Internal);
            CHECK(tr->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        }
    }

    // 3. A4R3-6: WS callback destroying last ResourceChangeFeed owner while subscribe() is running
    //    must NOT UAF under ASan+UBSan!
    {
        std::atomic<bool> burst{false};
        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                while (!burst.load(std::memory_order_acquire) && !stop.load(std::memory_order_acquire)) {
                    std::this_thread::sleep_for(2ms);
                }
                for (int i = 0; i < 30 && !stop.load(std::memory_order_acquire); ++i) {
                    const std::string frame =
                        R"({"type":"resource_change","resource_type":"asset","event":"updated","resource":{"id":"d)" +
                        std::to_string(i) + R"("}})";
                    (void)sendAll(fd, encodeServerWsFrame(0x1U, frame));
                    std::this_thread::sleep_for(1ms);
                }
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        auto mu = std::make_shared<std::mutex>();
        auto feedHolder = std::make_shared<std::unique_ptr<ResourceChangeFeed>>(
            std::make_unique<ResourceChangeFeed>(std::move(opts)));
        auto rx = std::make_shared<TestReceiver>();

        std::promise<void> ready;
        auto readyF = ready.get_future();
        std::atomic<bool> sawReady{false};
        auto sub1 = (*feedHolder)->subscribe(rx, [&](const ResourceChangeEvent& ev) {
            if (ev.event == EventKind::Resync && !sawReady.exchange(true)) {
                ready.set_value();
            }
        });
        CHECK(readyF.wait_for(3s) == std::future_status::ready);
        burst.store(true, std::memory_order_release);

        // Subscribe a callback that IMMEDIATELY destroys the ResourceChangeFeed owner on first event
        // (including synchronous initialResync drain or concurrent WS event right after publish)!
        auto destroyed = std::make_shared<std::atomic<bool>>(false);
        ResourceChangeFeed* nonOwningFeed = feedHolder->get();
        auto sub2 = nonOwningFeed->subscribe(rx, [mu, feedHolder, destroyed](const ResourceChangeEvent&) {
            if (!destroyed->exchange(true, std::memory_order_acq_rel)) {
                std::unique_ptr<ResourceChangeFeed> dead;
                {
                    std::lock_guard lock(*mu);
                    dead = std::move(*feedHolder);
                }
                dead.reset();
            }
        });
        // Ensure feedHolder was destroyed cleanly without UAF.
        std::unique_ptr<ResourceChangeFeed> leftover;
        {
            std::lock_guard lock(*mu);
            leftover = std::move(*feedHolder);
        }
        leftover.reset();
        CHECK(destroyed->load(std::memory_order_acquire));
    }

    // 4. A4R3-8: Standalone ResourceChangeFeed::shutdown() MUST NOT deadlock when an authorizer's
    //    stop_callback re-enters feed.shutdown()!
    {
        LoopbackServer srv({}, [](SocketHandle, std::string&, const std::map<std::string, std::string>&,
                                  const std::atomic<bool>&) {});
        std::promise<void> authEntered;
        auto authEnteredF = authEntered.get_future();
        std::atomic<bool> nestedCompleted{false};
        std::unique_ptr<ResourceChangeFeed> feed;

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        opts.authorizer = [&](std::stop_token st) -> Result<Authorization> {
            std::mutex waitMu;
            std::condition_variable waitCv;
            bool stopped = false;
            std::stop_callback cb(st, [&] {
                if (feed) {
                    const auto nested = feed->shutdown(std::chrono::steady_clock::now() + 2s);
                    if (nested == ShutdownStatus::Complete) {
                        nestedCompleted.store(true, std::memory_order_release);
                    }
                }
                {
                    std::lock_guard lock(waitMu);
                    stopped = true;
                }
                waitCv.notify_all();
            });
            authEntered.set_value();
            std::unique_lock lock(waitMu);
            (void)waitCv.wait_for(lock, 3s, [&] { return stopped || st.stop_requested(); });
            return nodetool::detail::cancelled();
        };
        feed = std::make_unique<ResourceChangeFeed>(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();
        auto sub = feed->subscribe(rx, [](const ResourceChangeEvent&) {});
        CHECK(authEnteredF.wait_for(3s) == std::future_status::ready);

        CHECK(feed->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        CHECK(nestedCompleted.load(std::memory_order_acquire));
    }

    // 5. A4R3-14: Standalone token-only ResourceChangeFeed with ONLY revocationStop supplied
    //    (no shared revoked atomic) MUST exit supervisor immediately on revocationStop without
    //    starting further WS reconnect attempts!
    {
        std::atomic<int> wsConnections{0};
        std::promise<void> firstConnected;
        auto firstConnectedF = firstConnected.get_future();
        LoopbackServer srv(
            {},
            [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                const std::atomic<bool>& stop) {
                const int n = ++wsConnections;
                (void)readClientWsFrame(fd, buf, stop);
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                if (n == 1) {
                    firstConnected.set_value();
                }
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        std::stop_source revStop;
        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.token = "standalone-token-only";
        opts.initialBackoff = 15ms;
        opts.maxBackoff = 30ms;
        opts.pingInterval = 0ms;
        opts.revocationStop = revStop.get_token(); // ONLY revocationStop, NO revoked atomic!
        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();
        auto sub = feed.subscribe(rx, [](const ResourceChangeEvent&) {});
        CHECK(firstConnectedF.wait_for(3s) == std::future_status::ready);

        // Request revocation stop while subscriber is STILL alive -> supervisor must exit without reconnecting!
        revStop.request_stop();
        std::this_thread::sleep_for(120ms);
        CHECK(wsConnections.load(std::memory_order_acquire) == 1);
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 6. A4R3-15: A resource_change frame containing data.mode=="text" MUST NOT be consumed as a
    //    mode-ack and MUST be delivered intact as a ResourceChangeEvent!
    {
        LoopbackServer srv(
            {},
            [](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
               const std::atomic<bool>& stop) {
                (void)readClientWsFrame(fd, buf, stop);
                // Send resource_change with data.mode=="text" BEFORE any real mode ack:
                // must NOT trigger modeReady/Resync and MUST be delivered as resource_change!
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"asset","event":"updated","resource":{"id":"mode-field-before-ack"},"data":{"mode":"text"}})"));
                // Also send an unrelated object with data.mode=="text" and no mode type/message:
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"type":"custom_event","data":{"mode":"text"}})"));
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"data":{"mode":"text"}})"));
                // Now send real ack followed by another resource_change with data.mode=="text".
                (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
                (void)sendAll(
                    fd,
                    encodeServerWsFrame(
                        0x1U,
                        R"({"type":"resource_change","resource_type":"asset","event":"created","resource":{"id":"mode-field-after-ack"},"data":{"mode":"text"}})"));
                while (!stop.load(std::memory_order_acquire)) {
                    if (pollReadable(fd, 20) > 0) {
                        char tmp[64];
                        if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                    }
                }
            });

        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();

        std::mutex mu;
        std::condition_variable cv;
        std::vector<ResourceChangeEvent> events;
        auto sub = feed.subscribe(rx, [&](const ResourceChangeEvent& ev) {
            std::lock_guard lock(mu);
            events.push_back(ev);
            cv.notify_all();
        });

        {
            std::unique_lock lock(mu);
            CHECK(cv.wait_for(lock, 3s, [&] {
                return std::ranges::any_of(events, [](const auto& e) { return e.id == "mode-field-after-ack"; });
            }));
            int resyncCount = 0;
            bool sawBefore = false;
            bool sawAfter = false;
            for (const auto& e : events) {
                if (e.event == EventKind::Resync) ++resyncCount;
                if (e.id == "mode-field-before-ack") sawBefore = true;
                if (e.id == "mode-field-after-ack") sawAfter = true;
            }
            CHECK(resyncCount == 1);
            CHECK(sawBefore);
            CHECK(sawAfter);
        }
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

void testSessionExtraHeaders() {
    class RecordingTransport final : public Transport {
    public:
        explicit RecordingTransport(std::shared_ptr<std::vector<std::map<std::string, std::string>>> seen)
            : m_seen(std::move(seen)) {}
        void send(Request request, Sink, Reply reply, std::stop_token) override {
            m_seen->push_back(request.headers);
            reply(Response{200, {}, R"({"result":{"data":{}}})", true});
        }
        ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override { return ShutdownStatus::Complete; }
        void watchSession(std::function<bool()>, std::function<void()>) override {}

    private:
        std::shared_ptr<std::vector<std::map<std::string, std::string>>> m_seen;
    };
    auto seen = std::make_shared<std::vector<std::map<std::string, std::string>>>();
    SessionOptions opts;
    opts.baseUrl = "http://127.0.0.1:9";
    opts.extraHeaders = {{"x-user-id", "owner"}, {"X-Trace", "t1"}};
    opts.transport = std::make_unique<RecordingTransport>(seen);
    auto created = ServerSession::create(std::move(opts));
    CHECK(created);
    auto session = std::move(created).value();
    CHECK(session->callTrpc("settings.list", "{}", false).wait());
    std::promise<Result<Response>> direct;
    session->transport().send(Request{"http://127.0.0.1:9/api/x", {{"X-User-Id", "caller"}}}, [&](Result<Response> r) {
        direct.set_value(std::move(r));
    }, {});
    CHECK(direct.get_future().get());
    CHECK(seen->size() == 2);
    CHECK(seen->at(0).at("x-user-id") == "owner");
    // A header the request already sets wins, whatever its case.
    CHECK(seen->at(0).at("X-Trace") == "t1");
    CHECK(seen->at(1).count("x-user-id") == 0 && seen->at(1).at("X-User-Id") == "caller");
    // A request to another origin gets no extra header.
    std::promise<Result<Response>> other;
    session->transport().send(Request{"https://storage.example/a", {}}, [&](Result<Response> r) {
        other.set_value(std::move(r));
    }, {});
    CHECK(other.get_future().get());
    CHECK(seen->size() == 3);
    CHECK(seen->at(2).count("x-user-id") == 0 && seen->at(2).count("X-Trace") == 0);
    CHECK(session->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);

    for (const auto& bad : std::vector<std::pair<std::string, std::string>>{
             {"Authorization", "Bearer x"}, {"cookie", "a=b"}, {"x-user-id", "a\r\nx: y"}, {"", "v"},
             {"x-user-id", std::string("a\0b", 3)}, {"PROXY-Authorization", "x"}, {"Host", "h"},
             {"content-length", "1"}, {"Transfer-Encoding", "chunked"}, {"connection", "close"},
             {"X-NodeTool-Client", "x"}, {"x-user-id:", "v"}, {"x user", "v"}, {" x-user-id", "v"},
             {"x-user-id\t", "v"}, {"a(b)", "v"}, {"x-\xc3\xa9", "v"}, {"\xe2\x80\x8bx", "v"},
             {"X-Api-Key", "k"}, {"api-key", "k"}, {"x-goog-api-key", "k"}, {"TE", "trailers"},
             {"upgrade", "websocket"}, {"Expect", "100-continue"}, {"X-Forwarded-For", "1.2.3.4"},
             {"x-forwarded-host", "h"}, {"x-user-id", "a\x01" "b"}, {"x-user-id", "a\x1f" "b"},
             {"x-user-id", "a\x7f"}}) {
        SessionOptions refused;
        refused.baseUrl = "http://127.0.0.1:9";
        refused.extraHeaders = {bad};
        auto result = ServerSession::create(std::move(refused));
        CHECK(!result && result.error().code == Errc::Invalid);
    }
    // HTAB and obs-text stay allowed in a value.
    for (const auto& good : std::vector<std::pair<std::string, std::string>>{
             {"x-user-id", "a\tb"}, {"x-user-id", "caf\xc3\xa9"}}) {
        SessionOptions allowed;
        allowed.baseUrl = "http://127.0.0.1:9";
        allowed.extraHeaders = {good};
        auto result = ServerSession::create(std::move(allowed));
        CHECK(result);
        if (result) CHECK(result.value()->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

void testFeedExternalSource() {
    // Queues posted drains so a test can coalesce several deliveries before running them.
    class QueueReceiver final : public Receiver {
    public:
        void post(std::function<void()> fn) override {
            std::lock_guard lock(mutex);
            queue.push_back(std::move(fn));
        }
        std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
        void drainAll() {
            for (;;) {
                std::function<void()> fn;
                {
                    std::lock_guard lock(mutex);
                    if (queue.empty()) return;
                    fn = std::move(queue.front());
                    queue.pop_front();
                }
                fn();
            }
        }
    private:
        std::mutex mutex;
        std::deque<std::function<void()>> queue;
    };
    const auto change = [](std::string type, std::string id, std::string updatedAt = {}) {
        ResourceChangeEvent ev;
        ev.resourceType = std::move(type);
        ev.id = std::move(id);
        ev.event = EventKind::Updated;
        ev.updatedAt = std::move(updatedAt);
        return ev;
    };

    // 1. External mode opens no socket; deliver reaches filtered subscribers; resync reaches all.
    {
        LoopbackServer srv({}, [](SocketHandle, std::string&, const std::map<std::string, std::string>&,
                                  const std::atomic<bool>&) {});
        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.initialBackoff = 20ms;
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        CHECK(feed.useExternalSource());
        CHECK(feed.useExternalSource());
        auto rx = std::make_shared<TestReceiver>();
        std::vector<ResourceChangeEvent> jobs;
        std::vector<ResourceChangeEvent> all;
        auto jobSub = feed.subscribe({"Job"}, rx, [&](const ResourceChangeEvent& ev) { jobs.push_back(ev); });
        auto allSub = feed.subscribe(rx, [&](const ResourceChangeEvent& ev) { all.push_back(ev); });
        CHECK(jobs.empty() && all.empty()); // no initial Resync before the source is ready

        feed.deliver(change("Job", "j1"));
        feed.deliver(change("workflow", "w1"));
        CHECK(jobs.size() == 1 && jobs[0].id == "j1" && jobs[0].resourceType == "job");
        CHECK(all.size() == 2 && all[1].id == "w1");

        feed.deliverResync();
        CHECK(jobs.size() == 2 && jobs[1].event == EventKind::Resync);
        CHECK(all.size() == 3 && all[2].event == EventKind::Resync);

        // A subscriber after the source is ready gets an initial Resync.
        std::vector<ResourceChangeEvent> late;
        auto lateSub = feed.subscribe({"job"}, rx, [&](const ResourceChangeEvent& ev) { late.push_back(ev); });
        CHECK(late.size() == 1 && late[0].event == EventKind::Resync);

        // A Resync passed to deliver() acts as deliverResync().
        ResourceChangeEvent resync;
        resync.event = EventKind::Resync;
        feed.deliver(resync);
        CHECK(late.size() == 2 && late[1].event == EventKind::Resync);

        feed.setOpenProject("p1"); // records only; no socket to send on
        std::this_thread::sleep_for(150ms);
        CHECK(srv.accepted() == 0);
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 2. Coalescing: several updates of one key before a drain arrive as the newest one.
    {
        ChangeFeedOptions opts;
        opts.baseUrl = "http://127.0.0.1:9";
        ResourceChangeFeed feed(std::move(opts));
        CHECK(feed.useExternalSource());
        auto rx = std::make_shared<QueueReceiver>();
        std::vector<ResourceChangeEvent> got;
        auto sub = feed.subscribe({"job"}, rx, [&](const ResourceChangeEvent& ev) { got.push_back(ev); });
        feed.deliver(change("job", "j1", "1"));
        feed.deliver(change("job", "j1", "2"));
        feed.deliver(change("job", "j2", "1"));
        feed.deliver(change("job", "j1", "3"));
        rx->drainAll();
        CHECK(got.size() == 2);
        CHECK(got[0].id == "j1" && got[0].updatedAt == "3");
        CHECK(got[1].id == "j2");
        // A Resync drops queued changes.
        got.clear();
        feed.deliver(change("job", "j3"));
        feed.deliverResync();
        rx->drainAll();
        CHECK(got.size() == 1 && got[0].event == EventKind::Resync);
        // Coalescing live document deltas (without legacy ops) triggers Resync (CPP-161).
        got.clear();
        ResourceChangeEvent d1 = change("job", "doc1", "11");
        d1.baseRevision = 10;
        d1.revision = 11;
        d1.deltaJson = R"({"kind":"workflow"})";
        ResourceChangeEvent d2 = change("job", "doc1", "12");
        d2.baseRevision = 11;
        d2.revision = 12;
        d2.deltaJson = R"({"kind":"workflow"})";
        feed.deliver(d1);
        feed.deliver(d2);
        rx->drainAll();
        CHECK(got.size() == 2);
        CHECK(got[0].event == EventKind::Resync);
        CHECK(got[1].id == "doc1" && got[1].revision == 12 && !got[1].deltaJson.has_value() && got[1].deltaOmitted);
    }

    // 3. A pinned session refuses an external source: its events must come from the socket that
    //    proved the instance. The feed stays inert, so deliver() reaches no one.
    {
        ChangeFeedOptions opts;
        opts.baseUrl = "http://127.0.0.1:9";
        opts.expectedInstance = "instance-a";
        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();
        CHECK(!feed.useExternalSource());
        CHECK(!feed.useExternalSource());
        int count = 0;
        auto sub = feed.subscribe(rx, [&](const ResourceChangeEvent&) { ++count; });
        feed.deliver(change("job", "j1"));
        CHECK(count == 0);
    }

    // 4. Without external mode deliver() is ignored, and the switch fails once the socket started.
    {
        LoopbackServer srv({}, [](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
                                  const std::atomic<bool>& stop) {
            (void)readClientWsFrame(fd, buf, stop);
            while (!stop.load(std::memory_order_acquire)) {
                if (pollReadable(fd, 20) > 0) {
                    char tmp[64];
                    if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                }
            }
        });
        ChangeFeedOptions opts;
        opts.baseUrl = srv.baseUrl();
        opts.initialBackoff = 20ms;
        opts.pingInterval = 0ms;
        ResourceChangeFeed feed(std::move(opts));
        auto rx = std::make_shared<TestReceiver>();
        std::atomic<int> count{0};
        auto sub = feed.subscribe({"job"}, rx, [&](const ResourceChangeEvent& ev) {
            if (ev.event != EventKind::Resync) ++count;
        });
        CHECK(!feed.useExternalSource());
        feed.deliver(change("job", "j1"));
        CHECK(count.load() == 0);
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }

    // 5. Shutdown: deliveries after stop reach nobody, and subscribe returns an inert Subscription.
    {
        ChangeFeedOptions opts;
        opts.baseUrl = "http://127.0.0.1:9";
        ResourceChangeFeed feed(std::move(opts));
        CHECK(feed.useExternalSource());
        auto rx = std::make_shared<TestReceiver>();
        int count = 0;
        auto sub = feed.subscribe(rx, [&](const ResourceChangeEvent&) { ++count; });
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
        feed.deliver(change("job", "j1"));
        feed.deliverResync();
        auto after = feed.subscribe(rx, [&](const ResourceChangeEvent&) { ++count; });
        feed.deliverResync();
        CHECK(count == 0);
    }

    // 6. Concurrent deliveries from several threads while subscribers come and go.
    {
        ChangeFeedOptions opts;
        opts.baseUrl = "http://127.0.0.1:9";
        ResourceChangeFeed feed(std::move(opts));
        CHECK(feed.useExternalSource());
        auto rx = std::make_shared<TestReceiver>();
        std::atomic<int> count{0};
        auto sub = feed.subscribe(rx, [&](const ResourceChangeEvent&) { count.fetch_add(1); });
        std::vector<std::thread> threads;
        for (int t = 0; t < 4; ++t) {
            threads.emplace_back([&, t] {
                for (int i = 0; i < 200; ++i) {
                    if (i % 50 == 0) feed.deliverResync();
                    feed.deliver(change("job", "j" + std::to_string(t) + "-" + std::to_string(i)));
                    auto transient = feed.subscribe(rx, [](const ResourceChangeEvent&) {});
                }
            });
        }
        for (auto& thread : threads) thread.join();
        CHECK(count.load() > 0);
        CHECK(feed.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
    }
}

// NET-5: An exception thrown by WebSocket::connect must not terminate the supervisor thread;
// it must enter reconnect backoff and succeed on the next attempt.
void testFeedWsConnectExceptionRecovery() {
    LoopbackServer srv(
        {},
        [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
            const std::atomic<bool>& stop) {
            (void)readClientWsFrame(fd, buf, stop); // set_mode
            (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
            (void)sendAll(
                fd,
                encodeServerWsFrame(
                    0x1U,
                    R"({"type":"resource_change","resource_type":"workflow","event":"updated","resource":{"id":"wf-recovered"}})"));
            while (!stop.load(std::memory_order_acquire)) {
                if (pollReadable(fd, 20) > 0) {
                    char tmp[64];
                    if (::recv(fd, tmp, sizeof(tmp), 0) <= 0) break;
                }
            }
        });

    std::atomic<int> connectCalls{0};
    nodetool::session::detail::ChangeFeedTestHooks hooks;
    hooks.connectWebSocket = [&](net::WsRequest req, net::WsHandlers handlers, std::stop_token stop) -> net::WebSocket {
        const int n = ++connectCalls;
        if (n == 1) {
            throw std::runtime_error("simulated transient WebSocket::connect failure");
        }
        return net::WebSocket::connect(std::move(req), std::move(handlers), std::move(stop));
    };

    ChangeFeedOptions opts;
    opts.baseUrl = srv.baseUrl();
    opts.initialBackoff = 20ms;
    opts.maxBackoff = 80ms;
    opts.pingInterval = 0ms;

    auto feed = nodetool::session::detail::createChangeFeedWithTestHooksForTest(std::move(opts), std::move(hooks));
    auto rx = std::make_shared<TestReceiver>();

    std::mutex m;
    std::condition_variable cv;
    std::vector<ResourceChangeEvent> events;
    auto sub = feed->subscribe({"workflow"}, rx, [&](const ResourceChangeEvent& ev) {
        std::lock_guard lock(m);
        events.push_back(ev);
        cv.notify_all();
    });

    {
        std::unique_lock lock(m);
        CHECK(cv.wait_for(lock, 5s, [&] { return events.size() >= 2; }));
        CHECK(events[0].event == EventKind::Resync);
        CHECK(events[1].event == EventKind::Updated && events[1].id == "wf-recovered");
    }
    CHECK(connectCalls.load() >= 2);
    CHECK(feed->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
}

// NET-6: A concurrent setOpenProject("proj-B") racing with onAttemptOpen("proj-A")
// must never be overwritten by the stale "proj-A" frame.
void testFeedOpenProjectReconnectRace() {
    std::mutex seenMutex;
    std::condition_variable seenCv;
    std::vector<std::string> seenProjects;

    LoopbackServer srv(
        {},
        [&](SocketHandle fd, std::string& buf, const std::map<std::string, std::string>&,
            const std::atomic<bool>& stop) {
            (void)readClientWsFrame(fd, buf, stop); // set_mode
            (void)sendAll(fd, encodeServerWsFrame(0x1U, R"({"message":"Mode set to text"})"));
            while (!stop.load(std::memory_order_acquire)) {
                auto frame = readClientWsFrame(fd, buf, stop);
                if (!frame) break;
                const Json cmd = Json::parse(frame->payload, nullptr, false);
                if (cmd.is_object() && cmd.value("command", "") == "set_open_project") {
                    std::lock_guard lock(seenMutex);
                    seenProjects.push_back(cmd["data"].value("project_id", ""));
                    seenCv.notify_all();
                }
            }
        });

    std::unique_ptr<ResourceChangeFeed> feed;
    std::atomic<bool> injectedRace{false};
    nodetool::session::detail::ChangeFeedTestHooks hooks;
    hooks.onBeforeSendOpenProject = [&] {
        if (!injectedRace.exchange(true)) {
            // Simulate concurrent setOpenProject("proj-B") landing after onAttemptOpen snapshotted "proj-A".
            feed->setOpenProject("proj-B");
        }
    };

    ChangeFeedOptions opts;
    opts.baseUrl = srv.baseUrl();
    opts.initialBackoff = 20ms;
    opts.pingInterval = 0ms;

    feed = nodetool::session::detail::createChangeFeedWithTestHooksForTest(std::move(opts), std::move(hooks));
    feed->setOpenProject("proj-A");
    auto rx = std::make_shared<TestReceiver>();
    auto sub = feed->subscribe(rx, [](const ResourceChangeEvent&) {});

    {
        std::unique_lock lock(seenMutex);
        CHECK(seenCv.wait_for(lock, 5s, [&] { return !seenProjects.empty(); }));
    }
    // Give any buggy stale frame time to arrive if onAttemptOpen did not suppress it.
    std::this_thread::sleep_for(80ms);
    {
        std::lock_guard lock(seenMutex);
        CHECK(seenProjects.size() == 1);
        CHECK(seenProjects[0] == "proj-B");
    }
    CHECK(injectedRace.load());
    CHECK(feed->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete);
}

void runCase(std::string_view name) {
    if (name == "session_extra_headers") testSessionExtraHeaders();
    else if (name == "transport_buffered_stream") testTransportBufferedStream();
    else if (name == "transport_backpressure_cancel") testTransportBackpressureCancel();
    else if (name == "transport_shutdown_watcher") testTransportShutdownWatcher();
    else if (name == "transport_drain_and_size_cap") testTransportDrainAndSizeCap();
    else if (name == "identity_happy_wrong_drop") testIdentityHappyWrongDrop();
    else if (name == "identity_hardening") testIdentityHardening();
    else if (name == "feed_text_msgpack_ping") testFeedTextMsgpackPing();
    else if (name == "feed_resync_reconnect") testFeedResyncReconnect();
    else if (name == "feed_unsubscribe_shutdown") testFeedUnsubscribeShutdown();
    else if (name == "feed_hardening") testFeedHardening();
    else if (name == "feed_open_project") testFeedOpenProject();
    else if (name == "feed_external_source") testFeedExternalSource();
    else if (name == "session_shared_trpc") testSessionSharedTrpc();
    else if (name == "session_origin_credentials") testSessionOriginCredentials();
    else if (name == "session_auth_revocation_cancel") testSessionAuthRevocationCancel();
    else if (name == "session_a4r2_loopback_and_shutdown") testSessionA4R2LoopbackAndShutdown();
    else if (name == "session_a4r2_auth_coordinator") testSessionA4R2AuthCoordinator();
    else if (name == "transport_a4r2_sink_and_reaper") testTransportA4R2SinkAndReaper();
    else if (name == "feed_a4r2_hardening") testFeedA4R2Hardening();
    else if (name == "session_a4r3_egress_and_probe") testSessionA4R3EgressAndProbe();
    else if (name == "session_a4r3_concurrency_and_lifetime") testSessionA4R3ConcurrencyAndLifetime();
    else if (name == "transport_and_feed_a4r3_hardening") testTransportAndFeedA4R3Hardening();
    else if (name == "feed_ws_connect_exception_recovery") testFeedWsConnectExceptionRecovery();
    else if (name == "feed_open_project_reconnect_race") testFeedOpenProjectReconnectRace();
    else throw std::runtime_error("unknown test case: " + std::string(name));
}

} // namespace

int main(int argc, char** argv) {
    const WinsockGuard wsa;
    (void)wsa;
    try {
        CHECK(argc == 2);
        runCase(argv[1]);
        std::cout << "PASS server_session_" << argv[1] << '\n';
        return 0;
    } catch (const std::exception& ex) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << ex.what() << '\n';
        return 1;
    }
}
