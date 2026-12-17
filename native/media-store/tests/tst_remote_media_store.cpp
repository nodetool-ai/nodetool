#include <nodetool/media/remote.h>
#include <nodetool/core/detail/thread_role.h>

#include <nlohmann/json.hpp>

#ifdef _WIN32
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
#include <sys/stat.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstring>
#include <deque>
#include <fstream>
#include <future>
#include <iomanip>
#include <iostream>
#include <map>
#include <mutex>
#include <random>
#include <sstream>
#include <stdexcept>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

using namespace nodetool;
namespace cache = nodetool::media::cache;
namespace remote = nodetool::media::remote;
namespace fs = std::filesystem;
using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;

#define CHECK(x) do { if (!(x)) throw std::runtime_error(std::string("line ") + std::to_string(__LINE__) + ": " #x); } while (false)

namespace {

constexpr std::uint64_t kBlock = cache::kBlockSize;

std::string envelope(Json value) {
    return Json{{"result", Json{{"data", std::move(value)}}}}.dump();
}

std::string pattern(std::size_t size, unsigned seed) {
    std::string value(size, '\0');
    std::uint32_t x = seed * 2654435761U + 1;
    for (auto& c : value) { x ^= x << 13U; x ^= x >> 17U; x ^= x << 5U; c = static_cast<char>(x); }
    return value;
}

double ms(Clock::duration d) { return std::chrono::duration<double, std::milli>(d).count(); }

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

bool isUnreservedUrlChar(unsigned char c) noexcept {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
           c == '-' || c == '_' || c == '.' || c == '~';
}

std::string percentEncode(std::string_view input) {
    constexpr std::string_view hex = "0123456789ABCDEF";
    std::string out;
    out.reserve(input.size());
    for (unsigned char c : input) {
        if (isUnreservedUrlChar(c)) {
            out.push_back(static_cast<char>(c));
        } else {
            out.push_back('%');
            out.push_back(hex[(c >> 4U) & 0x0FU]);
            out.push_back(hex[c & 0x0FU]);
        }
    }
    return out;
}

int hexValue(char c) noexcept {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
}

std::string percentDecode(std::string_view input) {
    std::string out;
    out.reserve(input.size());
    for (std::size_t i = 0; i < input.size(); ++i) {
        if (input[i] == '%' && i + 2 < input.size()) {
            const int hi = hexValue(input[i + 1]);
            const int lo = hexValue(input[i + 2]);
            if (hi >= 0 && lo >= 0) {
                out.push_back(static_cast<char>((hi << 4) | lo));
                i += 2;
                continue;
            }
        }
        out.push_back(input[i]);
    }
    return out;
}

std::string urlPath(std::string_view url) {
    std::size_t pos = 0;
    if (const auto scheme = url.find("://"); scheme != std::string_view::npos) {
        const auto slash = url.find('/', scheme + 3);
        if (slash == std::string_view::npos) return "/";
        pos = slash;
    }
    const auto end = url.find_first_of("?#", pos);
    return std::string(url.substr(pos, end == std::string_view::npos ? std::string_view::npos : end - pos));
}

std::string queryParam(std::string_view url, std::string_view name) {
    const auto qPos = url.find('?');
    if (qPos == std::string_view::npos) return {};
    const auto hashPos = url.find('#', qPos + 1);
    const auto query = url.substr(qPos + 1, hashPos == std::string_view::npos ? std::string_view::npos : hashPos - qPos - 1);
    std::size_t pos = 0;
    while (pos <= query.size()) {
        const auto amp = query.find('&', pos);
        const auto pair = query.substr(pos, amp == std::string_view::npos ? std::string_view::npos : amp - pos);
        const auto eq = pair.find('=');
        const auto key = eq == std::string_view::npos ? pair : pair.substr(0, eq);
        if (percentDecode(key) == name) {
            return eq == std::string_view::npos ? std::string{} : percentDecode(pair.substr(eq + 1));
        }
        if (amp == std::string_view::npos) break;
        pos = amp + 1;
    }
    return {};
}

std::string hexSize(std::size_t value) {
    std::ostringstream out;
    out << std::hex << value;
    return out.str();
}

Result<std::string> readAt(ByteReader& reader, std::uint64_t offset, std::size_t length) {
    std::string out(length, '\0');
    std::size_t got = 0;
    while (got < length) {
        auto n = reader.read(offset + got, std::as_writable_bytes(std::span(out.data() + got, length - got)));
        if (!n) return n.error();
        if (n.value() == 0) break;
        got += n.value();
    }
    out.resize(got);
    return out;
}

// Thread-safe post queue. Only the test thread drains and invokes callbacks.
class ProgressQueue final : public Receiver {
public:
    void post(std::function<void()> fn) override { std::lock_guard lock(m_mutex); m_queue.push_back(std::move(fn)); }
    void drain() {
        std::deque<std::function<void()>> queue;
        { std::lock_guard lock(m_mutex); queue.swap(m_queue); }
        for (auto& fn : queue) fn();
    }
private:
    std::mutex m_mutex;
    std::deque<std::function<void()>> m_queue;
};

// Thread-safe flags shared by fixture, server and response loops.
struct TestSignals { std::atomic<bool> hold = false, entered = false, signedOut = false; };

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

// RAII portable socket descriptor. One owning thread until moved.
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

#ifdef MSG_NOSIGNAL
constexpr int kSendFlags = MSG_NOSIGNAL;
#else
constexpr int kSendFlags = 0;
#endif

void suppressSigpipe(SocketHandle fd) {
#ifdef SO_NOSIGPIPE
    int one = 1;
    (void)::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#else
    (void)fd;
#endif
}

bool sendAll(SocketHandle fd, std::string_view data) {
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

std::optional<remote::Request> readHttpRequest(SocketHandle fd, unsigned port, const std::atomic<bool>& stop) {
    std::string buffer;
    std::array<char, 4096> chunk{};
    while (!stop.load()) {
        const int ready = pollSocket(fd, POLLIN, 10);
        if (ready < 0) return std::nullopt;
        if (ready == 0) continue;
#ifdef _WIN32
        const auto n = ::recv(fd, chunk.data(), static_cast<int>(chunk.size()), 0);
#else
        const auto n = ::recv(fd, chunk.data(), chunk.size(), 0);
#endif
        if (n <= 0) return std::nullopt;
        buffer.append(chunk.data(), static_cast<std::size_t>(n));
        const auto end = buffer.find("\r\n\r\n");
        if (end == std::string::npos) continue;

        const std::string_view head(buffer.data(), end);
        const auto lineEnd = head.find("\r\n");
        const std::string_view requestLine = lineEnd == std::string_view::npos ? head : head.substr(0, lineEnd);
        const auto sp1 = requestLine.find(' ');
        if (sp1 == std::string_view::npos) return std::nullopt;
        const auto sp2 = requestLine.find(' ', sp1 + 1);
        if (sp2 == std::string_view::npos) return std::nullopt;

        remote::Request request;
        const std::string_view method = requestLine.substr(0, sp1);
        request.head = (method == "HEAD");
        request.post = (method == "POST");
        request.url = "http://127.0.0.1:" + std::to_string(port) + std::string(requestLine.substr(sp1 + 1, sp2 - sp1 - 1));

        std::size_t pos = lineEnd == std::string_view::npos ? head.size() : lineEnd + 2;
        while (pos < head.size()) {
            const auto next = head.find("\r\n", pos);
            const auto line = head.substr(pos, next == std::string_view::npos ? std::string_view::npos : next - pos);
            if (const auto colon = line.find(':'); colon != std::string_view::npos && colon > 0) {
                request.headers[toLowerAscii(trimAscii(line.substr(0, colon)))] = trimAscii(line.substr(colon + 1));
            }
            if (next == std::string_view::npos) break;
            pos = next + 2;
        }
        return request;
    }
    return std::nullopt;
}

// Thread-safe loopback HTTP/1.1 test server.
// Owns its listener fd, accept jthread, and per-connection worker jthreads;
// destructor stops accept loop and joins every worker thread before returning.
class LoopbackServer final {
public:
    LoopbackServer(std::function<remote::Response(const remote::Request&)> handler, std::shared_ptr<TestSignals> flags)
        : m_handler(std::move(handler)), m_signals(std::move(flags)) {
        m_listen = ScopedFd(::socket(AF_INET, SOCK_STREAM, 0));
        if (!m_listen.valid()) throw std::runtime_error("LOOPBACK_UNAVAILABLE: socket failed");
        int one = 1;
        ::setsockopt(m_listen.get(), SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one), sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (::bind(m_listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 ||
            ::listen(m_listen.get(), 32) != 0) {
            throw std::runtime_error("LOOPBACK_UNAVAILABLE: listen denied by environment");
        }
        socklen_t len = sizeof(addr);
        if (::getsockname(m_listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
            throw std::runtime_error("LOOPBACK_UNAVAILABLE: getsockname failed");
        }
        m_port = ntohs(addr.sin_port);
        m_accept = std::jthread([this](std::stop_token) { acceptLoop(); });
    }
    LoopbackServer(const LoopbackServer&) = delete;
    LoopbackServer& operator=(const LoopbackServer&) = delete;
    ~LoopbackServer() {
        m_stop.store(true);
        if (m_accept.joinable()) m_accept.join();
        m_listen.reset();
        std::vector<std::jthread> workers;
        {
            std::lock_guard lock(m_workersMutex);
            workers.swap(m_workers);
        }
        for (auto& w : workers) {
            if (w.joinable()) w.join();
        }
    }
    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_port); }

private:
    void acceptLoop() {
        while (!m_stop.load()) {
            const int ready = pollSocket(m_listen.get(), POLLIN, 10);
            if (ready <= 0) continue;
            ScopedFd peer(::accept(m_listen.get(), nullptr, nullptr));
            if (!peer.valid()) continue;
            suppressSigpipe(peer.get());
            std::lock_guard lock(m_workersMutex);
            m_workers.emplace_back([this, peer = std::move(peer)](std::stop_token) mutable { handleClient(std::move(peer)); });
        }
    }

    void handleClient(ScopedFd peer) {
        auto request = readHttpRequest(peer.get(), m_port, m_stop);
        if (!request) return;
        auto response = m_handler(*request);
        const std::string path = urlPath(request->url);
        const bool media = path.starts_with("/media/") || path.starts_with("/api/assets/packages/");
        std::string headers = "HTTP/1.1 " + std::to_string(response.status) + " Response\r\nConnection: close\r\n";
        const auto framingIt = response.headers.find("x-test-framing");
        const std::string framing = framingIt != response.headers.end() ? framingIt->second : std::string{};
        response.headers.erase("x-test-framing");
        if (framing == "chunked") {
            response.headers["transfer-encoding"] = "chunked";
            response.body = hexSize(response.body.size()) + "\r\n" + response.body + "\r\n0\r\n\r\n";
        } else if (framing.empty() && !response.headers.contains("content-length")) {
            response.headers["content-length"] = std::to_string(response.body.size());
        }
        for (const auto& [key, value] : response.headers) headers += key + ": " + value + "\r\n";
        headers += "\r\n";
        if (!sendAll(peer.get(), headers)) return;
        if (request->head) return;
        if (!media || !m_signals->hold.load()) {
            (void)sendAll(peer.get(), response.body);
            return;
        }
        m_signals->entered.store(true);
        while (!m_stop.load()) {
            if (m_signals->signedOut.load()) return;
            if (!m_signals->hold.load()) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        if (!m_stop.load()) (void)sendAll(peer.get(), response.body);
    }

    const std::function<remote::Response(const remote::Request&)> m_handler;
    std::shared_ptr<TestSignals> m_signals;
    ScopedFd m_listen;
    unsigned m_port = 0;
    std::atomic<bool> m_stop{false};
    std::mutex m_workersMutex;
    std::vector<std::jthread> m_workers;  // guarded by m_workersMutex
    std::jthread m_accept;
};

// Main test thread owns fixtures. Script calls serialize through mutex.
struct Fixture : std::enable_shared_from_this<Fixture> {
    fs::path root = fs::temp_directory_path() / ("media-remote-" + std::to_string(std::random_device{}()));
    std::mutex mutex;
    std::vector<remote::Request> requests;
    std::string mode;
    std::shared_ptr<TestSignals> flags = std::make_shared<TestSignals>();
    std::atomic<bool>& signedOut = flags->signedOut;
    std::atomic<bool>& hold = flags->hold;
    std::atomic<bool>& entered = flags->entered;
    std::string path;
    double modified = 0;
    std::string secret = std::string(64, 'a');
    std::unique_ptr<LoopbackServer> network;
    std::string base = "http://127.0.0.1:7777";
    std::atomic<bool> holdQuery = false, queryEntered = false, down = false;
    int assetLookups = 0;

    Fixture() {
        fs::create_directories(root / "data");
        fs::create_directories(root / "project");
        root = fs::canonical(root);
        path = (root / "project" / "file.media").string();
        std::ofstream(path) << "media";
        auto opened = detail::openFile(path); CHECK(opened);
        modified = std::trunc(opened.value().modifiedAt);
        std::ofstream(root / "data" / "server.instance.json") << "{\"secret\":\"" << secret << "\",\"schema_version\":\"test\"}";
#ifndef _WIN32
        ::chmod((root / "data" / "server.instance.json").c_str(), 0600);
#endif
    }
    void startNetwork() {
        network = std::make_unique<LoopbackServer>([weak = weak_from_this()](const remote::Request& request) {
            if (auto fixture = weak.lock()) return fixture->serve(request);
            return remote::Response{500, {}, {}};
        }, flags);
        base = network->base();
    }
    Fixture(const Fixture&) = delete;
    Fixture& operator=(const Fixture&) = delete;
    ~Fixture() { network.reset(); std::error_code ec; fs::remove_all(root, ec); }

    remote::Response serve(const remote::Request& request) {
        std::lock_guard lock(mutex);
        requests.push_back(request);
        const std::string reqPath = urlPath(request.url);
        remote::Response response{200, {}, {}};
        if (reqPath == "/ready") {
            const auto folder = mode == "different" ? (root / "other").string() : fs::canonical(root / "data").string();
            const auto nonce = request.headers.at("x-nodetool-folder-nonce");
            const auto folderKey = cache::hmacSha256Raw(secret, "folder-v1");
            const std::string_view keyView(reinterpret_cast<const char*>(folderKey.data()), folderKey.size());
            auto proof = cache::hmacSha256Hex(keyView, nonce + "\n" + folder);
            if (mode == "forged") proof[0] = proof[0] == '0' ? '1' : '0';
            if (mode == "replay") proof = cache::hmacSha256Hex(keyView, "old-nonce\n" + folder);
            if (mode != "forwarded") {
                response.headers["x-nodetool-folder-path"] = percentEncode(folder);
                response.headers["x-nodetool-folder-proof"] = "v1 " + proof;
            }
        } else if (reqPath == "/trpc/assets.get") {
            const auto input = Json::parse(queryParam(request.url, "input"), nullptr, false);
            const std::string id = input.is_object() && input.contains("id") && input["id"].is_string()
                                       ? input["id"].get<std::string>()
                                       : std::string{};
            ++assetLookups;
            if (mode == "offline-once" && assetLookups == 1) response = {503, {}, {}};
            else if (mode == "wrong-server") response = {409, {}, "{\"error\":{\"message\":\"other server\",\"data\":{\"code\":\"WRONG_SERVER\"}}}"};
            else if (id == "missing") response = {404, {}, "{\"error\":{\"message\":\"missing\",\"data\":{\"code\":\"NOT_FOUND\"}}}"};
            else response.body = envelope(Json{{"id", id}, {"updated_at", "v1"}, {"size", 5}, {"get_url", "/media/" + id}, {"content_type", "video/mp4"},
                {"proxy_status", "ready"}, {"proxy_url", "/media/proxy?v=p1"}, {"thumb_url", "/media/thumb"}});
        } else if (reqPath == "/trpc/storage.localPaths") {
            const auto parsed = Json::parse(queryParam(request.url, "input"), nullptr, false);
            const auto input = parsed.is_object() && parsed.contains("uris") && parsed["uris"].is_array()
                                   ? parsed["uris"]
                                   : Json::array();
            CHECK(input.size() <= 200);
            Json rows = Json::array();
            for (const auto& uri : input) rows.push_back(Json{{"uri", uri}, {"path", path}, {"size", 5}, {"modified_at", modified}});
            response.body = envelope(Json{{"uris", std::move(rows)}, {"asset_ids", Json::array()}});
        } else if (request.head) response.headers = {{"etag", "package-v1"}, {"content-length", "5"}};
        else {
            response.body = mode == "truncated" ? "med" : mode == "wrong-size" ? "toolong" : "media";
            response.headers["content-length"] = mode == "wrong-size" ? std::to_string(response.body.size()) : "5";
            if (mode == "failed") response.status = 404;
            if ((mode == "unframed" || mode == "chunked") && reqPath == "/media/thumb") {
                response.headers.erase("content-length");
                response.headers["x-test-framing"] = mode;
            }
            if (mode == "retry" && std::count_if(requests.begin(), requests.end(), [](const auto& seen) {
                    return urlPath(seen.url).starts_with("/media/");
                }) == 1) response.status = 503;
        }
        return response;
    }

    std::size_t count(const std::string& prefix) {
        std::lock_guard lock(mutex);
        return static_cast<std::size_t>(std::count_if(requests.begin(), requests.end(), [&](const auto& request) {
            return !request.head && urlPath(request.url).starts_with(prefix);
        }));
    }

    std::uint64_t cached() {
        std::uint64_t total = 0;
        if (fs::exists(root / "cache")) {
            for (const auto& entry : fs::recursive_directory_iterator(root / "cache")) {
                if (entry.is_regular_file() && entry.path().extension() == ".media") total += entry.file_size();
            }
        }
        return total;
    }
};

// Thread-safe admission. Dedicated test lane acts as the socket-free Net surface.
class InProcess final : public remote::Transport {
public:
    explicit InProcess(Fixture& fixture) : m_fixture(fixture.shared_from_this()) {}
    void send(remote::Request request, remote::Sink sink, remote::Reply reply, std::stop_token stop) override {
        auto fixture = m_fixture;
        const auto priority = request.priority;
        (void)m_lane.post(priority, [fixture, request = std::move(request), sink = std::move(sink), reply = std::move(reply), stop](std::stop_token laneStop) {
            if (fixture->down) { reply(Error{Errc::Offline, "connection refused", {}, true}); return; }
            if (request.url.find("/trpc/") != std::string::npos && fixture->holdQuery) {
                fixture->queryEntered = true;
                while (fixture->holdQuery && !stop.stop_requested() && !laneStop.stop_requested()) std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            auto response = fixture->serve(request);
            if (request.accept && response.status >= 200 && response.status < 300) {
                if (!request.accept(response.status, response.headers)) {
                    reply(detail::cancelled());
                    return;
                }
            }
            if (sink && response.status == 200) {
                fixture->entered = true;
                while (fixture->hold && !stop.stop_requested() && !laneStop.stop_requested() && !fixture->signedOut) std::this_thread::sleep_for(std::chrono::milliseconds(1));
                if (stop.stop_requested() || laneStop.stop_requested()) { reply(detail::cancelled()); return; }
                if (fixture->signedOut) { reply(Error{Errc::SignedOut, "signed out", {}}); return; }
                auto body = std::move(response.body);
                response.body.clear();
                std::vector<std::byte> bytes(body.size());
                std::memcpy(bytes.data(), body.data(), body.size());
                sink(Bytes(std::move(bytes)), [reply, response = std::move(response)](Result<void> written) {
                    reply(written ? Result<remote::Response>(response) : Result<remote::Response>(written.error()));
                });
            } else reply(std::move(response));
        });
    }
    void watchSession(std::function<bool()>, std::function<void()>) override {}
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override { return m_lane.shutdown(deadline); }
private:
    std::shared_ptr<Fixture> m_fixture;
    Lane m_lane{2};
};

std::unique_ptr<MediaStore> makeStore(Fixture& fixture, MediaGrants grants = MediaGrants{"", "", true, true, {}}, bool proof = false,
                                      remote::Authorizer auth = {}, unsigned workThreads = 0) {
    remote::Options options;
    options.baseUrl = fixture.base;
    options.cacheRoot = fixture.root / "cache";
    options.sharedFolders = {proof ? fixture.root / "data" : fixture.root / "missing"};
    if (!fixture.network) options.transport = std::make_unique<InProcess>(fixture);
    options.authorizer = std::move(auth);
    options.accountKey = "stable-account";
    options.workThreads = workThreads;
    auto opened = remote::open(std::move(options), std::move(grants));
    CHECK(opened);
    return std::move(opened).value();
}

MediaRef asset(std::string id = "asset") { return {MediaRef::Kind::Asset, std::move(id)}; }
MediaRequest original() { return {MediaUse::Export, Priority::Interactive}; }

MediaLease acquire(MediaStore& store, MediaRef ref = asset(), MediaRequest request = original()) {
    auto result = std::move(store.acquire(std::move(ref), request)).wait();
    CHECK(result);
    return std::move(result).value();
}

void complete(MediaLease& lease) { CHECK(std::move(lease.whenComplete()).wait()); }

std::string readBytes(MediaLease& lease) {
    auto reader = lease.openReader();
    std::array<std::byte, 8> buffer{};
    auto result = reader->read(0, buffer);
    CHECK(result);
    return {reinterpret_cast<const char*>(buffer.data()), result.value()}; // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): ASCII test bytes
}

void waitEntered(Fixture& fixture) {
    const auto deadline = Clock::now() + std::chrono::seconds(3);
    while (!fixture.entered && Clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(1));
    CHECK(fixture.entered);
}

void verifyRfc4231HmacVector() {
    // RFC 4231 Test Case 2: Key = "Jefe", Data = "what do ya want for nothing?"
    CHECK(cache::hmacSha256Hex("Jefe", "what do ya want for nothing?") ==
          "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
}

void runProtocol(const std::string& test, bool loopback) {
    verifyRfc4231HmacVector();
    auto owner = std::make_shared<Fixture>();
    auto& fixture = *owner;
    if (loopback) fixture.startNetwork();
    if (test == "grants") {
        auto allowed = makeStore(fixture, {"", "", true, true, {fixture.root}});
        for (const auto& ref : {asset(), MediaRef{MediaRef::Kind::Package, "package://base/file"}, MediaRef{MediaRef::Kind::File, fixture.path}}) {
            auto warm = acquire(*allowed, ref); complete(warm);
        }
        CHECK(allowed->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        auto denied = makeStore(fixture, {});
        const auto before = fixture.requests.size();
        for (auto ref : {asset(), MediaRef{MediaRef::Kind::Package, "package://base/file"}, MediaRef{MediaRef::Kind::File, fixture.path}}) {
            auto acquired = std::move(denied->acquire(ref, original())).wait(); CHECK(!acquired && acquired.error().code == Errc::NotGranted);
            auto resolved = std::move(denied->resolve(std::span(&ref, 1))).wait(); CHECK(resolved);
            denied->prefetch(ref, original());
        }
        CHECK(denied->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        CHECK(fixture.requests.size() == before);
    } else if (test == "file") {
        std::atomic<unsigned> authorizations = 0;
        auto opened = makeStore(fixture, {"", "", false, false, {fixture.root / "project"}}, true,
            [&](std::stop_token) -> Result<remote::Authorization> {
                ++authorizations;
                return Error{Errc::Offline, "server is offline", {}};
            });
        const auto ref = MediaRef{MediaRef::Kind::File, fixture.path};
        CHECK(std::move(opened->resolve(std::span(&ref, 1))).wait());
        auto lease = acquire(*opened, ref); complete(lease);
        CHECK(readBytes(lease) == "media"); CHECK(fixture.cached() == 0);
        CHECK(opened->compatibilityPath(lease) == fixture.path);
        CHECK(authorizations == 0); CHECK(fixture.count("/") == 0);
    } else if (test == "workspace-file") {
        // A native game asset in a server workspace: games/<id>/assets/<sha256>.
        // The fixture serves "media", so its digest names the asset.
        const std::string workspace(32, 'a');
        const std::string game(32, 'b');
        const std::string digest = media::cache::sha256Hex("media");
        const std::string prefix = "workspace://" + workspace + "/games/" + game + "/assets/";
        const std::string uri = prefix + digest;
        auto opened = makeStore(fixture, {"", "p1", false, false, {}});
        auto lease = acquire(*opened, MediaRef{MediaRef::Kind::File, uri}); complete(lease);
        CHECK(readBytes(lease) == "media");
        CHECK(fixture.count("/api/workspaces/" + workspace + "/download/games/" + game + "/assets/" + digest) == 1);
        auto again = acquire(*opened, MediaRef{MediaRef::Kind::File, uri}); complete(again);
        CHECK(fixture.count("/api/workspaces/" + workspace + "/download/") == 1);
        // Bytes that do not match the digest in the path are never cached.
        auto forged = acquire(*opened, MediaRef{MediaRef::Kind::File, prefix + std::string(64, 'e')});
        auto forgedDone = std::move(forged.whenComplete()).wait();
        CHECK(!forgedDone && forgedDone.error().code == Errc::Corrupt);
        // A picture read also verifies the whole file, so it is not ranged.
        auto picture = acquire(*opened, MediaRef{MediaRef::Kind::File, prefix + std::string(64, 'f')},
                               MediaRequest{MediaUse::Picture, Priority::Interactive});
        auto pictureDone = std::move(picture.whenComplete()).wait();
        CHECK(!pictureDone && pictureDone.error().code == Errc::Corrupt);
        for (const auto& bad : {prefix + "not-a-digest",
                                "workspace://" + workspace + "/games/../secret/" + digest,
                                "workspace://" + workspace,
                                // The workspace id has the resource id shape.
                                "workspace://../games/" + game + "/assets/" + digest,
                                "workspace://./games/" + game + "/assets/" + digest,
                                "workspace://w1/games/" + game + "/assets/" + digest,
                                // Only games/<id>/assets/<sha256> is a game asset.
                                "workspace://" + workspace + "/secrets/" + digest,
                                "workspace://" + workspace + "/games/" + game + "/native/" + digest,
                                "workspace://" + workspace + "/games/g1/assets/" + digest,
                                "workspace://" + workspace + "/games/" + game + "/assets/x/" + digest}) {
            auto refused = std::move(opened->acquire(MediaRef{MediaRef::Kind::File, bad}, original())).wait();
            CHECK(!refused && refused.error().code == Errc::Invalid);
        }
        auto noProject = makeStore(fixture, {"", "", false, false, {fixture.root}});
        auto denied = std::move(noProject->acquire(MediaRef{MediaRef::Kind::File, uri}, original())).wait();
        CHECK(!denied && denied.error().code == Errc::NotGranted && denied.error().subject == "projectId");
    } else if (test == "file-alias") {
        fs::create_directory_symlink(fixture.root / "project", fixture.root / "alias");
        auto opened = makeStore(fixture, {"", "", false, false, {fixture.root / "project"}});
        auto lease = acquire(*opened, MediaRef{MediaRef::Kind::File, (fixture.root / "alias" / "file.media").string()}); complete(lease);
        CHECK(readBytes(lease) == "media"); CHECK(fixture.cached() == 0);
    } else if (test == "file-missing") {
        auto opened = makeStore(fixture, {"", "", false, false, {fixture.root / "project"}});
        auto missing = std::move(opened->acquire(MediaRef{MediaRef::Kind::File, (fixture.root / "project" / "gone.media").string()}, original())).wait();
        CHECK(!missing && missing.error().code == Errc::NotFound);
        auto outside = std::move(opened->acquire(MediaRef{MediaRef::Kind::File, (fixture.root / "other" / "gone.media").string()}, original())).wait();
        CHECK(!outside && outside.error().code == Errc::NotGranted);
        auto escape = std::move(opened->acquire(MediaRef{MediaRef::Kind::File, (fixture.root / "project" / "gone" / ".." / ".." / "data" / "server.instance.json").string()}, original())).wait();
        CHECK(!escape && escape.error().code == Errc::NotGranted);
    } else if (test == "grant-batch") {
        auto opened = makeStore(fixture, {"", "", true, false, {}});
        const std::vector<MediaRef> refs{asset("allowed"), MediaRef{MediaRef::Kind::File, fixture.path}, MediaRef{MediaRef::Kind::Package, "package://base/file"}};
        CHECK(std::move(opened->resolve(refs)).wait());
        auto file = std::move(opened->acquire(refs[1], original())).wait();
        CHECK(!file && file.error().code == Errc::NotGranted && file.error().subject == "mediaRoots");
        auto package = std::move(opened->acquire(refs[2], original())).wait();
        CHECK(!package && package.error().code == Errc::NotGranted && package.error().subject == "readPackageMedia");
        auto lease = acquire(*opened, refs[0]); complete(lease);
        CHECK(fixture.count("/trpc/assets.get") == 1);
    } else if (test == "transient") {
        fixture.mode = "offline-once";
        auto opened = makeStore(fixture);
        auto first = std::move(opened->acquire(asset(), original())).wait(); CHECK(!first && first.error().code == Errc::Offline);
        auto lease = acquire(*opened); complete(lease); CHECK(readBytes(lease) == "media");
        for (int i = 0; i != 2; ++i) { auto missing = std::move(opened->acquire(asset("missing"), original())).wait(); CHECK(!missing && missing.error().code == Errc::NotFound); }
        CHECK(fixture.count("/trpc/assets.get") == 3);
    } else if (test == "reprove") {
        for (const std::string trigger : {"down", "wrong-server"}) {
            fixture.mode.clear();
            auto opened = makeStore(fixture, {"", "", true, true, {}}, true);
            const auto proofs = fixture.count("/ready"); const auto bytes = fixture.cached();
            auto local = acquire(*opened, asset(trigger + "-local")); complete(local);
            CHECK(fixture.count("/ready") == proofs + 1); CHECK(fixture.cached() == bytes);
            if (trigger == "down") fixture.down = true; else fixture.mode = trigger;
            auto failed = std::move(opened->acquire(asset(trigger + "-failed"), original())).wait(); CHECK(!failed);
            fixture.down = false; fixture.mode = "different";
            auto moved = acquire(*opened, asset(trigger + "-moved")); complete(moved); CHECK(readBytes(moved) == "media");
            CHECK(fixture.count("/ready") == proofs + 2); CHECK(fixture.cached() == bytes + 5);
            CHECK(opened->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        }
    } else if (test == "shed") {
        struct Gate { std::mutex mutex; std::condition_variable changed; bool closed = false; unsigned blocked = 0; };
        auto gate = std::make_shared<Gate>();
        auto opened = makeStore(fixture, {"", "", true, true, {}}, false, [gate](std::stop_token) -> Result<remote::Authorization> {
            return remote::Authorization{"token", [gate] {
                std::unique_lock lock(gate->mutex);
                if (!gate->closed || detail::threadRole() != ThreadRole::HostLane) return false;
                ++gate->blocked; gate->changed.notify_all();
                gate->changed.wait(lock, [&] { return !gate->closed; });
                --gate->blocked;
                return false;
            }};
        });
        auto open = [&] { { std::lock_guard lock(gate->mutex); gate->closed = false; } gate->changed.notify_all(); };
        auto warm = acquire(*opened, asset("warm")); complete(warm);
        fixture.holdQuery = true;
        auto pending = opened->acquire(asset("held"), original());
        const auto deadline = Clock::now() + std::chrono::seconds(3);
        while (!fixture.queryEntered && Clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(1));
        CHECK(fixture.queryEntered);
        { std::lock_guard lock(gate->mutex); gate->closed = true; }
        std::vector<Op<MediaLease>> flood;
        const auto threads = Lane::workThreads();
        for (unsigned i = 0; i != threads; ++i) {
            flood.push_back(opened->acquire(asset("warm"), original()));
            std::unique_lock lock(gate->mutex);
            CHECK(gate->changed.wait_for(lock, std::chrono::seconds(3), [&] { return gate->blocked == i + 1; }));
        }
        for (int i = 0; i != 1024; ++i) flood.push_back(opened->acquire(asset("warm"), original()));
        auto shed = std::move(opened->acquire(asset("warm"), original())).wait();
        fixture.holdQuery = false;
        auto held = std::async(std::launch::async, [pending = std::move(pending)]() mutable { return std::move(pending).wait(); });
        const bool answered = held.wait_for(std::chrono::seconds(2)) == std::future_status::ready;
        open();
        if (!answered) (void)opened->shutdown(Clock::now() + std::chrono::seconds(1));
        CHECK(!shed && shed.error().code == Errc::Busy);
        CHECK(answered);
        auto lost = held.get(); CHECK(!lost && lost.error().code == Errc::Busy);
        for (auto& op : flood) (void)std::move(op).wait();
        auto retried = acquire(*opened, asset("held")); complete(retried); CHECK(readBytes(retried) == "media");
    } else if (test == "disk-errors") {
        auto opened = makeStore(fixture);
        auto warm = acquire(*opened, asset("warm")); complete(warm);
        fs::path account;
        for (const auto& entry : fs::recursive_directory_iterator(fixture.root / "cache")) if (entry.path().filename() == ".parts") account = entry.path().parent_path();
        CHECK(!account.empty()); std::ofstream(account / "asset") << "blocking-directory";
        auto result = std::move(opened->acquire(asset(), original())).wait();
        CHECK(!result && result.error().code == Errc::Internal);
        fs::create_directories(fixture.root / "cache" / "locked" / "inner");
        fs::permissions(fixture.root / "cache" / "locked", fs::perms::none);
        auto other = acquire(*opened, asset("other")); auto published = std::move(other.whenComplete()).wait();
        fs::permissions(fixture.root / "cache" / "locked", fs::perms::owner_all);
        CHECK(published); CHECK(readBytes(other) == "media"); CHECK(readBytes(warm) == "media");
    } else if (test == "errors" || test == "batch") {
        auto opened = makeStore(fixture, {"", "", true, true, {}}, test == "batch"); std::vector<MediaRef> refs;
        for (int i = 0; i != 205; ++i) refs.push_back(asset(std::to_string(i)));
        refs.push_back(asset("missing")); CHECK(std::move(opened->resolve(refs)).wait());
        CHECK(fixture.count("/media/") == 0);
        auto missing = std::move(opened->acquire(asset("missing"), original())).wait(); CHECK(!missing && missing.error().code == Errc::NotFound);
        auto lease = acquire(*opened); complete(lease); CHECK(readBytes(lease) == "media");
    } else if (test == "forwarded" || test == "different" || test == "forged" || test == "replay") {
        fixture.mode = test;
        auto opened = makeStore(fixture, {"", "", true, true, {}}, true);
        auto lease = acquire(*opened, asset(test)); complete(lease); CHECK(readBytes(lease) == "media");
        CHECK(fixture.count("/media/") >= 1);
        CHECK(opened->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        CHECK(fixture.cached() == 5);
    } else if (test == "project" || test == "linked" || test == "proxy" || test == "symlink" || test == "swapped") {
        if (test == "linked") { fixture.path = (fixture.root / "linked.media").string(); std::ofstream(fixture.path) << "media"; fixture.modified = std::trunc(detail::openFile(fixture.path).value().modifiedAt); }
#ifndef _WIN32
        if (test == "symlink") { fs::create_symlink(fixture.path, fixture.root / "data" / "escape"); fixture.path = (fixture.root / "data" / "escape").string(); }
#endif
        auto opened = makeStore(fixture, {"", "", true, true, {}}, true);
        auto ref = asset(); CHECK(std::move(opened->resolve(std::span(&ref, 1))).wait());
        if (test == "swapped") { fs::rename(fixture.path, fixture.path + ".old"); std::ofstream(fixture.path) << "other"; fs::last_write_time(fixture.path, fs::last_write_time(fixture.path) + std::chrono::seconds(2)); }
        auto lease = acquire(*opened, asset(), test == "proxy" ? MediaRequest{} : original()); complete(lease);
        CHECK(readBytes(lease) == "media");
        CHECK(fixture.cached() == ((test == "symlink" || test == "swapped") ? 5 : 0));
        if (test == "proxy") CHECK(lease.variant() == MediaVariant::Proxy);
    } else if (test == "truncated" || test == "wrong-size" || test == "failed") {
        fixture.mode = test;
        auto opened = makeStore(fixture); auto lease = acquire(*opened, asset(test));
        CHECK(!std::move(lease.whenComplete()).wait());
        CHECK(fixture.cached() == 0);
    } else if (test == "dedup") {
        fixture.hold = true; auto opened = makeStore(fixture);
        auto one = opened->acquire(asset(), original()); auto two = opened->acquire(asset(), original());
        auto first = std::move(one).wait(); auto second = std::move(two).wait(); CHECK(first && second);
        waitEntered(fixture); CHECK(!first.value().complete());
        fixture.hold = false; complete(first.value()); complete(second.value());
        CHECK(fixture.count("/media/") == 1); CHECK(fixture.count("/trpc/assets.get") == 1);
    } else if (test == "cancel" || test == "shutdown" || test == "request-stop-read") {
        fixture.hold = true; auto opened = makeStore(fixture); auto lease = acquire(*opened); waitEntered(fixture);
        auto reader = lease.openReader(); std::promise<void> entered; std::stop_source stop;
        auto blocked = std::async(std::launch::async, [&] { std::array<std::byte, 5> bytes{}; entered.set_value(); return reader->read(0, bytes, stop.get_token()); });
        entered.get_future().wait();
        CHECK(blocked.wait_for(std::chrono::milliseconds(10)) == std::future_status::timeout);
        const auto start = Clock::now();
        if (test == "request-stop-read") opened->requestStop();
        else if (test == "cancel") stop.request_stop();
        else CHECK(opened->shutdown(start + std::chrono::milliseconds(20)) == ShutdownStatus::Complete);
        auto result = blocked.get(); CHECK(!result); CHECK(Clock::now() - start < std::chrono::milliseconds(20));
        fixture.hold = false;
        CHECK(opened->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        auto pending = std::move(opened->acquire(asset(), original())).wait(); CHECK(!pending);
    } else if (test == "wait" || test == "shutdown-wait" || test == "request-stop-wait") {
        std::promise<void> authorizing;
        auto opened = makeStore(fixture, {"", "", true, true, {}}, false, [&](std::stop_token stop) -> Result<remote::Authorization> {
            authorizing.set_value();
            std::mutex mutex; std::condition_variable_any wake; std::unique_lock lock(mutex);
            (void)wake.wait(lock, stop, [] { return false; });
            return detail::cancelled();
        });
        auto pending = opened->acquire(asset(), original());
        authorizing.get_future().wait();
        std::stop_source stop;
        std::promise<void> entered;
        auto blocked = std::async(std::launch::async, [pending = std::move(pending), &stop, &entered]() mutable {
            entered.set_value(); return std::move(pending).wait(stop.get_token());
        });
        entered.get_future().wait();
        CHECK(blocked.wait_for(std::chrono::milliseconds(10)) == std::future_status::timeout);
        const auto start = Clock::now();
        if (test == "request-stop-wait") opened->requestStop();
        else if (test == "wait") stop.request_stop();
        else CHECK(opened->shutdown(start + std::chrono::milliseconds(20)) == ShutdownStatus::Complete);
        CHECK(!blocked.get());
        CHECK(Clock::now() - start < std::chrono::milliseconds(20));
        CHECK(opened->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
    } else if (test == "refresh-background") {
        std::atomic<bool> trigger = false; std::promise<void> refreshing;
        auto opened = makeStore(fixture, {"", "", true, true, {}}, false, [&](std::stop_token stop) -> Result<remote::Authorization> {
            if (trigger.exchange(false)) {
                refreshing.set_value(); std::mutex mutex; std::condition_variable_any wake; std::unique_lock lock(mutex);
                (void)wake.wait_for(lock, stop, std::chrono::seconds(2), [] { return false; });
            }
            return remote::Authorization{"token", {}};
        }, 2);
        fixture.hold = true; auto lease = acquire(*opened, asset(), {MediaUse::Export, Priority::Background}); waitEntered(fixture);
        trigger = true; auto other = opened->acquire(asset("other"), original()); refreshing.get_future().wait();
        const auto start = Clock::now(); fixture.hold = false; complete(lease);
        CHECK(Clock::now() - start < std::chrono::milliseconds(300));
        CHECK(std::move(other).wait());
    } else if (test == "unframed" || test == "chunked") {
        fixture.mode = test;
        auto opened = makeStore(fixture); auto lease = acquire(*opened, asset(), {MediaUse::Thumbnail, Priority::Interactive});
        auto done = std::move(lease.whenComplete()).wait();
        if (test == "chunked") { CHECK(done); CHECK(readBytes(lease) == "media"); CHECK(fixture.cached() == 5); }
        else { CHECK(!done); CHECK(fixture.cached() == 0); }
    } else if (test == "refresh") {
        std::atomic<int> calls = 0;
        std::promise<void> refreshing; std::atomic<bool> trigger = false;
        auto opened = makeStore(fixture, {"", "", true, true, {}}, false, [&](std::stop_token stop) -> Result<remote::Authorization> {
            CHECK(detail::threadRole() == ThreadRole::HostLane); ++calls;
            if (trigger.exchange(false)) {
                refreshing.set_value(); std::mutex mutex; std::condition_variable_any wake; std::unique_lock lock(mutex);
                (void)wake.wait_for(lock, stop, std::chrono::seconds(2), [] { return false; });
            }
            return remote::Authorization{"rotated-" + std::to_string(calls.load()), [&] { return fixture.signedOut.load(); }};
        });
        fixture.hold = true; auto lease = acquire(*opened); waitEntered(fixture);
        trigger = true; auto other = opened->acquire(asset("other"), original()); refreshing.get_future().wait();
        const auto start = Clock::now(); fixture.hold = false; complete(lease);
        CHECK(Clock::now() - start < std::chrono::milliseconds(300));
        const auto before = std::string(lease.cacheKey()); auto next = std::move(other).wait(); CHECK(next); complete(next.value());
        CHECK(before.substr(0, before.find("/asset/")) == std::string(next.value().cacheKey()).substr(0, std::string(next.value().cacheKey()).find("/other/")));
        CHECK(calls >= 3);
    } else if (test == "signout") {
        auto opened = makeStore(fixture, {"", "", true, true, {}}, false, [&](std::stop_token) -> Result<remote::Authorization> { return remote::Authorization{"token", [&] { return fixture.signedOut.load(); }}; });
        auto lease = acquire(*opened); complete(lease); CHECK(fixture.cached() == 5);
        fixture.signedOut = true;
        auto denied = std::move(opened->acquire(asset(), original())).wait(); CHECK(!denied && denied.error().code == Errc::SignedOut);
        CHECK(fixture.cached() == 0); CHECK(!lease.openReader()->read(0, std::span<std::byte>{}));
        CHECK(opened->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        fixture.signedOut = false; fixture.entered = false; fixture.hold = true;
        auto running = makeStore(fixture, {"", "", true, true, {}}, false, [&](std::stop_token) -> Result<remote::Authorization> { return remote::Authorization{"token", [&] { return fixture.signedOut.load(); }}; });
        auto pending = acquire(*running); waitEntered(fixture); fixture.signedOut = true;
        auto failed = std::move(pending.whenComplete()).wait(); CHECK(!failed && failed.error().code == Errc::SignedOut);
        CHECK(fixture.cached() == 0);
    } else if (test == "priority") {
        auto transport = remote::makeNetTransport(1);
        std::promise<void> initial, background, normal, interactive;
        fixture.hold = true;
        transport->send(remote::Request{.url = fixture.base + "/media/first", .priority = Priority::Default}, {}, [&](Result<remote::Response> result) { CHECK(result); initial.set_value(); }, {});
        waitEntered(fixture);
        transport->send(remote::Request{.url = fixture.base + "/media/background", .priority = Priority::Background}, {}, [&](Result<remote::Response> result) { CHECK(result); background.set_value(); }, {});
        transport->send(remote::Request{.url = fixture.base + "/media/default", .priority = Priority::Default}, {}, [&](Result<remote::Response> result) { CHECK(result); normal.set_value(); }, {});
        transport->send(remote::Request{.url = fixture.base + "/media/interactive", .priority = Priority::Interactive}, {}, [&](Result<remote::Response> result) { CHECK(result); interactive.set_value(); }, {});
        fixture.hold = false;
        initial.get_future().wait(); interactive.get_future().wait(); normal.get_future().wait(); background.get_future().wait();
        CHECK(fixture.requests.size() == 4);
        CHECK(fixture.requests[1].url.ends_with("/interactive")); CHECK(fixture.requests[2].url.ends_with("/default")); CHECK(fixture.requests[3].url.ends_with("/background"));
        CHECK(transport->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
    } else if (test == "retry") {
        fixture.mode = "retry";
        auto opened = makeStore(fixture); auto lease = acquire(*opened); complete(lease);
        CHECK(readBytes(lease) == "media"); CHECK(fixture.count("/media/") == 2);
        CHECK(fixture.cached() == 5);
    } else if (test == "progress") {
        auto opened = makeStore(fixture);
        auto receiver = std::make_shared<ProgressQueue>();
        std::vector<MediaProgress> updates;
        auto watch = opened->watchProgress(receiver, [&](const MediaProgress& progress) {
            CHECK(receiver->isCurrentThread()); updates.push_back(progress);
        });
        auto lease = acquire(*opened); complete(lease); receiver->drain();
        CHECK(!updates.empty()); CHECK(updates.back().cacheKey == lease.cacheKey());
        CHECK(updates.back().present == 5 && updates.back().size == 5);
        updates.clear(); auto hit = acquire(*opened); complete(hit);
        watch = Subscription{}; receiver->drain(); CHECK(updates.empty());
    } else if (test == "variants" || test == "transfer") {
        auto opened = makeStore(fixture);
        auto picture = acquire(*opened, asset(), {}); complete(picture); CHECK(picture.variant() == MediaVariant::Proxy);
        auto audio = acquire(*opened, asset(), {MediaUse::Audio}); complete(audio); CHECK(audio.variant() == MediaVariant::Original);
        auto thumbnail = acquire(*opened, asset(), {MediaUse::Thumbnail}); complete(thumbnail); CHECK(thumbnail.variant() == MediaVariant::Thumbnail);
        CHECK(audio.contentType() == "video/mp4"); CHECK(picture.contentType().empty()); CHECK(thumbnail.contentType().empty());
        auto package = acquire(*opened, {MediaRef::Kind::Package, "package://base/folder/file name"}); complete(package); CHECK(package.variant() == MediaVariant::Package);
        CHECK(fixture.cached() == 20);
    } else if (test == "net-closed") {
        auto transport = remote::makeNetTransport(1);
        CHECK(transport->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        std::promise<Result<remote::Response>> replied;
        transport->send(remote::Request{.url = fixture.base + "/media/closed", .priority = Priority::Default}, {}, [&](Result<remote::Response> result) { replied.set_value(std::move(result)); }, {});
        auto result = replied.get_future().get();
        CHECK(!result && result.error().code == Errc::Cancelled && !result.error().retryable);
    } else if (test == "net-watcher") {
        // N-15a: slow signedOut callback must honor shutdown deadline and return TimedOut.
        {
            struct Gate {
                std::mutex mutex;
                std::condition_variable cv;
                bool entered = false;
                bool release = false;
            };
            auto gate = std::make_shared<Gate>();
            auto transport = remote::makeNetTransport(2);
            transport->watchSession([gate]() -> bool {
                std::unique_lock lock(gate->mutex);
                gate->entered = true;
                gate->cv.notify_all();
                gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->release; });
                return false;
            }, {});
            {
                std::unique_lock lock(gate->mutex);
                CHECK(gate->cv.wait_for(lock, std::chrono::seconds(2), [&] { return gate->entered; }));
            }
            const auto start = Clock::now();
            const auto status = transport->shutdown(start + std::chrono::milliseconds(50));
            const auto elapsed = Clock::now() - start;
            {
                std::lock_guard lock(gate->mutex);
                gate->release = true;
            }
            gate->cv.notify_all();
            CHECK(status == ShutdownStatus::TimedOut);
            CHECK(elapsed < std::chrono::milliseconds(300));
            CHECK(transport->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        }
        // N-15b: calling shutdown() from inside signedOut callback must not self-join deadlock.
        {
            auto transport = std::shared_ptr<remote::Transport>(remote::makeNetTransport(2));
            auto done = std::make_shared<std::promise<ShutdownStatus>>();
            auto future = done->get_future();
            auto once = std::make_shared<std::atomic<bool>>(false);
            std::weak_ptr<remote::Transport> weakT = transport;
            transport->watchSession([weakT, done, once]() -> bool {
                if (!once->exchange(true)) {
                    if (auto live = weakT.lock()) {
                        done->set_value(live->shutdown(Clock::now() + std::chrono::milliseconds(200)));
                    }
                }
                return false;
            }, {});
            CHECK(future.wait_for(std::chrono::seconds(2)) == std::future_status::ready);
            CHECK(future.get() == ShutdownStatus::Complete);
            CHECK(transport->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        }
    } else if (test == "shared-lane") {
        // N-18: destroying one store sharing an external Lane must NOT shut down the shared lane.
        auto sharedLane = std::make_shared<Lane>(2);
        auto makeWithLane = [&](const std::string& sub) {
            remote::Options opts;
            opts.baseUrl = fixture.base;
            opts.cacheRoot = fixture.root / sub;
            opts.accountKey = "account";
            opts.work = sharedLane;
            opts.transport = std::make_unique<InProcess>(fixture);
            auto opened = remote::open(std::move(opts), MediaGrants{"", "", true, true, {}});
            CHECK(opened);
            return std::move(opened).value();
        };
        auto storeA = makeWithLane("cache-a");
        auto storeB = makeWithLane("cache-b");
        auto leaseA = acquire(*storeA, asset("shared-a"));
        complete(leaseA);
        storeA.reset();
        CHECK(sharedLane->liveThreads() > 0);
        auto leaseB = acquire(*storeB, asset("shared-b"));
        complete(leaseB);
        CHECK(readBytes(leaseB) == "media");
        storeB.reset();
        CHECK(sharedLane->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
    } else if (test == "inactivity-timeout") {
        // N-16: stalled streamed response must abort with Timeout after streamInactivityTimeout,
        // while an active transfer delivering chunks faster than the inactivity timeout completes.
        // Local raw loopback server supporting /stall and /trickle.
        struct StreamTestServer {
            StreamTestServer(const StreamTestServer&) = delete;
            StreamTestServer& operator=(const StreamTestServer&) = delete;
            StreamTestServer(StreamTestServer&&) = delete;
            StreamTestServer& operator=(StreamTestServer&&) = delete;
            ScopedFd listen;
            unsigned port = 0;
            std::atomic<bool> stop{false};
            std::mutex workersMutex;
            std::vector<std::jthread> workers;
            std::jthread accept;
            StreamTestServer() {
                listen = ScopedFd(::socket(AF_INET, SOCK_STREAM, 0));
                if (!listen.valid()) throw std::runtime_error("LOOPBACK_UNAVAILABLE");
                int one = 1;
                ::setsockopt(listen.get(), SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one), sizeof(one));
                sockaddr_in addr{};
                addr.sin_family = AF_INET;
                addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
                if (::bind(listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 || ::listen(listen.get(), 16) != 0) {
                    throw std::runtime_error("LOOPBACK_UNAVAILABLE");
                }
                socklen_t len = sizeof(addr);
                if (::getsockname(listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) != 0) throw std::runtime_error("LOOPBACK_UNAVAILABLE");
                port = ntohs(addr.sin_port);
                accept = std::jthread([this](std::stop_token) {
                    while (!stop.load()) {
                        if (pollSocket(listen.get(), POLLIN, 10) <= 0) continue;
                        ScopedFd peer(::accept(listen.get(), nullptr, nullptr));
                        if (!peer.valid()) continue;
                        suppressSigpipe(peer.get());
                        std::lock_guard lock(workersMutex);
                        workers.emplace_back([this, peer = std::move(peer)](std::stop_token) mutable {
                            auto req = readHttpRequest(peer.get(), port, stop);
                            if (!req) return;
                            const auto path = urlPath(req->url);
                            if (path == "/stall") {
                                const std::string head = "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 1024\r\n\r\n0123456789abcdef";
                                if (!sendAll(peer.get(), head)) return;
                                for (int i = 0; i < 500 && !stop.load(); ++i) std::this_thread::sleep_for(std::chrono::milliseconds(10));
                            } else if (path == "/trickle") {
                                const std::string head = "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 128\r\n\r\n";
                                if (!sendAll(peer.get(), head)) return;
                                for (int i = 0; i < 8 && !stop.load(); ++i) {
                                    if (!sendAll(peer.get(), "0123456789abcdef")) return;
                                    std::this_thread::sleep_for(std::chrono::milliseconds(40));
                                }
                            } else if (path == "/header-stall") {
                                for (int i = 0; i < 500 && !stop.load(); ++i) {
                                    std::this_thread::sleep_for(std::chrono::milliseconds(10));
                                }
                            }
                        });
                    }
                });
            }
            ~StreamTestServer() {
                stop.store(true);
                if (accept.joinable()) accept.join();
                listen.reset();
                std::vector<std::jthread> w;
                { std::lock_guard lock(workersMutex); w.swap(workers); }
                for (auto& t : w) if (t.joinable()) t.join();
            }
            std::string base() const { return "http://127.0.0.1:" + std::to_string(port); }
        };
        StreamTestServer srv;
        auto transport = remote::makeNetTransport(2, std::chrono::milliseconds(150));

        // Part A: stalled server aborts with Errc::Timeout promptly.
        {
            std::promise<Result<remote::Response>> replied;
            auto fut = replied.get_future();
            const auto start = Clock::now();
            transport->send(
                remote::Request{.url = srv.base() + "/stall", .priority = Priority::Interactive},
                [](Bytes, std::function<void(Result<void>)> ack) { ack({}); },
                [&](Result<remote::Response> r) { replied.set_value(std::move(r)); },
                {});
            const bool done = fut.wait_for(std::chrono::milliseconds(1000)) == std::future_status::ready;
            if (!done) {
                (void)transport->shutdown(Clock::now() + std::chrono::milliseconds(200));
                CHECK(false && "N-16 stalled stream did not time out");
            }
            const auto res = fut.get();
            const auto elapsed = Clock::now() - start;
            CHECK(!res && res.error().code == Errc::Timeout);
            CHECK(elapsed < std::chrono::milliseconds(1000));
        }

        // Part B: active stream lasting > 150ms (8 * 40ms = ~320ms) succeeds!
        {
            std::promise<Result<remote::Response>> replied;
            auto fut = replied.get_future();
            std::size_t totalBytes = 0;
            transport->send(
                remote::Request{.url = srv.base() + "/trickle", .priority = Priority::Interactive},
                [&totalBytes](Bytes bytes, std::function<void(Result<void>)> ack) {
                    totalBytes += bytes.size();
                    ack({});
                },
                [&](Result<remote::Response> r) { replied.set_value(std::move(r)); },
                {});
            CHECK(fut.wait_for(std::chrono::seconds(2)) == std::future_status::ready);
            const auto res = fut.get();
            CHECK(res && res.value().status == 200);
            CHECK(totalBytes == 128);
        }

        // Part C (FB-1): a stream queued behind saturated slots longer than inactivityTimeout
        // must NOT time out before its headers arrive!
        {
            auto singleSlot = remote::makeNetTransport(1, std::chrono::milliseconds(150));
            std::promise<Result<remote::Response>> p1;
            std::promise<Result<remote::Response>> p2;
            auto f1 = p1.get_future();
            auto f2 = p2.get_future();
            std::size_t bytes1 = 0;
            std::size_t bytes2 = 0;
            // First transfer occupies the single slot for ~320ms (> 150ms inactivityTimeout).
            singleSlot->send(
                remote::Request{.url = srv.base() + "/trickle", .priority = Priority::Interactive},
                [&bytes1](Bytes bytes, std::function<void(Result<void>)> ack) {
                    bytes1 += bytes.size();
                    ack({});
                },
                [&](Result<remote::Response> r) { p1.set_value(std::move(r)); },
                {});
            // Second transfer waits in the queue for ~320ms before its headers arrive.
            singleSlot->send(
                remote::Request{.url = srv.base() + "/trickle", .priority = Priority::Interactive},
                [&bytes2](Bytes bytes, std::function<void(Result<void>)> ack) {
                    bytes2 += bytes.size();
                    ack({});
                },
                [&](Result<remote::Response> r) { p2.set_value(std::move(r)); },
                {});
            CHECK(f1.wait_for(std::chrono::seconds(3)) == std::future_status::ready);
            CHECK(f2.wait_for(std::chrono::seconds(3)) == std::future_status::ready);
            const auto r1 = f1.get();
            const auto r2 = f2.get();
            CHECK(r1 && r1.value().status == 200);
            CHECK(r2 && r2.value().status == 200);
            CHECK(bytes1 == 128);
            CHECK(bytes2 == 128);
            CHECK(singleSlot->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        }

        // Part D (N1): a server that accepts and sends no headers times out cleanly with Errc::Timeout.
        {
            std::promise<Result<remote::Response>> replied;
            auto fut = replied.get_future();
            const auto start = Clock::now();
            transport->send(
                remote::Request{.url = srv.base() + "/header-stall", .priority = Priority::Interactive},
                [](Bytes, std::function<void(Result<void>)> ack) { ack({}); },
                [&](Result<remote::Response> r) { replied.set_value(std::move(r)); },
                {});
            const bool done = fut.wait_for(std::chrono::milliseconds(1000)) == std::future_status::ready;
            if (!done) {
                (void)transport->shutdown(Clock::now() + std::chrono::milliseconds(200));
                CHECK(false && "N1 header-stalled stream did not time out");
            }
            const auto res = fut.get();
            const auto elapsed = Clock::now() - start;
            CHECK(!res && res.error().code == Errc::Timeout);
            CHECK(elapsed < std::chrono::milliseconds(1000));
        }

        CHECK(transport->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
    } else throw std::runtime_error("unknown protocol case");
}

// ---------------- Ranged partial loopback tests ----------------

struct RangeOrigin {
    std::mutex mutex;
    std::string body;
    std::string etag = "\"v1\"";
    bool ranges = true;
    std::size_t cut = SIZE_MAX;
    int refuse = 0;
    unsigned requests = 0;
    std::vector<std::string> rangeHeaders;
    bool hold = false;
};

remote::Response serveRange(RangeOrigin& origin, const remote::Request& request) {
    std::lock_guard lock(origin.mutex);
    ++origin.requests;
    const auto path = urlPath(request.url);
    remote::Response response;
    bool refused = path == "/media/expired";
    if (!refused && origin.refuse > 0) {
        --origin.refuse;
        refused = true;
    }
    if (refused) { response.status = 403; return response; }
    if (!origin.etag.empty()) response.headers["etag"] = origin.etag;
    const auto match = request.headers.find("if-match");
    if (match != request.headers.end() && match->second != origin.etag) { response.status = 412; return response; }
    std::size_t first = 0, last = origin.body.size() - 1;
    const auto range = request.headers.find("range");
    origin.rangeHeaders.push_back(range == request.headers.end() ? std::string{} : range->second);
    if (origin.ranges && range != request.headers.end()) {
        const auto& text = range->second;
        const auto dash = text.find('-');
        first = std::stoull(text.substr(6, dash - 6));
        last = std::min<std::size_t>(std::stoull(text.substr(dash + 1)), origin.body.size() - 1);
        response.status = 206;
        response.headers["content-range"] = "bytes " + std::to_string(first) + "-" + std::to_string(last) + "/" + std::to_string(origin.body.size());
    } else response.status = 200;
    response.body = origin.body.substr(first, last - first + 1);
    response.headers["content-length"] = std::to_string(response.body.size());
    if (origin.cut < response.body.size()) response.body.resize(std::exchange(origin.cut, SIZE_MAX));
    return response;
}

struct RangeFixture {
    fs::path dir = fs::temp_directory_path() / ("media-range-loopback-" + std::to_string(std::random_device{}()));
    std::shared_ptr<RangeOrigin> origin = std::make_shared<RangeOrigin>();
    LoopbackServer http{[origin = origin](const remote::Request& request) { return serveRange(*origin, request); }, std::make_shared<TestSignals>()};
    std::unique_ptr<remote::Transport> transport = remote::makeNetTransport(6);
    std::shared_ptr<cache::RangeScheduler> scheduler = std::make_shared<cache::RangeScheduler>(6);
    RangeFixture() { fs::create_directories(dir); }
    RangeFixture(const RangeFixture&) = delete;
    RangeFixture& operator=(const RangeFixture&) = delete;
    ~RangeFixture() { std::error_code error; fs::remove_all(dir, error); }
    std::shared_ptr<cache::Partial> open(const std::string& path = "/media/a", std::function<Result<std::string>(std::stop_token)> refresh = {},
                                         std::function<void()> onSequential = {}) {
        cache::PartialOptions options;
        options.part = dir / "a.part";
        options.final = dir / "a.media";
        options.key = "a";
        options.fill = false;
        options.fetcher = remote::makeRangeFetcher(*transport, http.base() + path, {}, std::move(refresh));
        options.scheduler = scheduler;
        options.onSequentialOrigin = std::move(onSequential);
        auto entry = cache::Partial::open(std::move(options));
        CHECK(entry);
        return entry.value();
    }
    unsigned requests() { std::lock_guard lock(origin->mutex); return origin->requests; }
};

// Thread-safe throttled loopback HTTP/1.1 test server.
// Shares a mutex-guarded token bucket across per-connection worker jthreads;
// destructor stops the accept loop and joins every worker thread.
class ThrottledServer final {
public:
    ThrottledServer(std::shared_ptr<RangeOrigin> origin, double bandwidth)
        : m_origin(std::move(origin)), m_bandwidth(bandwidth), m_lastRefill(Clock::now()) {
        m_listen = ScopedFd(::socket(AF_INET, SOCK_STREAM, 0));
        if (!m_listen.valid()) throw std::runtime_error("LOOPBACK_UNAVAILABLE: socket failed");
        int one = 1;
        ::setsockopt(m_listen.get(), SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one), sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (::bind(m_listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 ||
            ::listen(m_listen.get(), 32) != 0) {
            throw std::runtime_error("LOOPBACK_UNAVAILABLE: listen denied by environment");
        }
        socklen_t len = sizeof(addr);
        if (::getsockname(m_listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
            throw std::runtime_error("LOOPBACK_UNAVAILABLE: getsockname failed");
        }
        m_port = ntohs(addr.sin_port);
        m_accept = std::jthread([this](std::stop_token) { acceptLoop(); });
    }
    ThrottledServer(const ThrottledServer&) = delete;
    ThrottledServer& operator=(const ThrottledServer&) = delete;
    ~ThrottledServer() {
        m_stop.store(true);
        if (m_accept.joinable()) m_accept.join();
        m_listen.reset();
        std::vector<std::jthread> workers;
        {
            std::lock_guard lock(m_workersMutex);
            workers.swap(m_workers);
        }
        for (auto& w : workers) {
            if (w.joinable()) w.join();
        }
    }
    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_port); }

private:
    void acceptLoop() {
        while (!m_stop.load()) {
            const int ready = pollSocket(m_listen.get(), POLLIN, 10);
            if (ready <= 0) continue;
            ScopedFd peer(::accept(m_listen.get(), nullptr, nullptr));
            if (!peer.valid()) continue;
            suppressSigpipe(peer.get());
            std::lock_guard lock(m_workersMutex);
            m_workers.emplace_back([this, peer = std::move(peer)](std::stop_token) mutable { handleClient(std::move(peer)); });
        }
    }

    std::size_t takeBudget(std::size_t maxWanted) {
        std::lock_guard lock(m_budgetMutex);
        const auto now = Clock::now();
        const double elapsed = std::chrono::duration<double>(now - m_lastRefill).count();
        m_lastRefill = now;
        const double cap = std::max<double>(4096.0, m_bandwidth * 0.005);
        m_tokens = std::min(cap, m_tokens + m_bandwidth * elapsed);
        if (m_tokens < 1.0) return 0;
        const auto take = std::min(maxWanted, static_cast<std::size_t>(m_tokens));
        m_tokens -= static_cast<double>(take);
        return take;
    }

    void handleClient(ScopedFd peer) {
        auto request = readHttpRequest(peer.get(), m_port, m_stop);
        if (!request) return;
        const std::string path = urlPath(request->url);
        remote::Response response;
        if (path == "/trpc/assets.get") {
            const auto input = Json::parse(queryParam(request->url, "input"), nullptr, false);
            const std::string id = input.is_object() && input.contains("id") && input["id"].is_string()
                                       ? input["id"].get<std::string>()
                                       : std::string{};
            std::size_t size = 0;
            { std::lock_guard lock(m_origin->mutex); size = m_origin->body.size(); }
            const Json assetObj{{"id", id}, {"updated_at", "v1"}, {"size", double(size)}, {"get_url", "/media/" + id}, {"content_type", "video/mp4"}};
            response.status = 200;
            response.body = envelope(assetObj);
        } else if (path.starts_with("/media/")) {
            response = serveRange(*m_origin, *request);
        } else {
            response.status = 404;
        }
        std::string head = "HTTP/1.1 " + std::to_string(response.status) + " Response\r\nConnection: close\r\n";
        if (!response.headers.contains("content-length")) response.headers["content-length"] = std::to_string(response.body.size());
        for (const auto& [key, value] : response.headers) head += key + ": " + value + "\r\n";
        head += "\r\n";
        if (!sendAll(peer.get(), head)) return;
        if (m_bandwidth <= 0 || !path.starts_with("/media/")) {
            (void)sendAll(peer.get(), response.body);
            return;
        }
        std::size_t sent = 0;
        while (sent < response.body.size() && !m_stop.load()) {
            bool held = false;
            { std::lock_guard lock(m_origin->mutex); held = m_origin->hold; }
            if (held) {
                std::this_thread::sleep_for(std::chrono::milliseconds(2));
                continue;
            }
            const std::size_t chunk = takeBudget(response.body.size() - sent);
            if (chunk == 0) {
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
                continue;
            }
            if (!sendAll(peer.get(), std::string_view(response.body).substr(sent, chunk))) return;
            sent += chunk;
        }
    }

    const std::shared_ptr<RangeOrigin> m_origin;
    const double m_bandwidth;
    ScopedFd m_listen;
    unsigned m_port = 0;
    std::atomic<bool> m_stop{false};
    std::mutex m_budgetMutex;
    double m_tokens = 0.0;                 // guarded by m_budgetMutex
    Clock::time_point m_lastRefill;        // guarded by m_budgetMutex
    std::mutex m_workersMutex;
    std::vector<std::jthread> m_workers;   // guarded by m_workersMutex
    std::jthread m_accept;
};

struct RemoteRangeStoreFixture {
    fs::path dir = fs::temp_directory_path() / ("media-remote-range-" + std::to_string(std::random_device{}()));
    std::shared_ptr<RangeOrigin> origin = std::make_shared<RangeOrigin>();
    std::unique_ptr<ThrottledServer> http;
    std::unique_ptr<MediaStore> store;
    RemoteRangeStoreFixture(std::string body, double bandwidth) {
        fs::create_directories(dir);
        origin->body = std::move(body);
        http = std::make_unique<ThrottledServer>(origin, bandwidth);
        remote::Options options;
        options.baseUrl = http->base();
        options.cacheRoot = dir / "cache";
        options.accountKey = "account";
        auto opened = remote::open(std::move(options), MediaGrants{"", "", true, true, {}});
        CHECK(opened);
        store = std::move(opened).value();
    }
    RemoteRangeStoreFixture(const RemoteRangeStoreFixture&) = delete;
    RemoteRangeStoreFixture& operator=(const RemoteRangeStoreFixture&) = delete;
    ~RemoteRangeStoreFixture() {
        if (store) (void)store->shutdown(Clock::now() + std::chrono::seconds(2));
        store.reset();
        http.reset();
        std::error_code error;
        fs::remove_all(dir, error);
    }
    MediaLease acquireClip(const std::string& id, MediaUse use = MediaUse::Picture) {
        auto lease = std::move(store->acquire({MediaRef::Kind::Asset, id}, {use, Priority::Interactive})).wait();
        CHECK(lease);
        return std::move(lease).value();
    }
    std::vector<std::string> ranges() { std::lock_guard lock(origin->mutex); return origin->rangeHeaders; }
    std::vector<fs::path> partFiles() {
        std::vector<fs::path> found;
        for (const auto& entry : fs::recursive_directory_iterator(dir / "cache")) {
            if (entry.is_regular_file() && entry.path().filename().string().find(".part") != std::string::npos &&
                entry.path().filename().string().find(".lock") == std::string::npos) found.push_back(entry.path());
        }
        return found;
    }
};

void runRangeLoopback(const std::string& test) {
    if (test == "loopback-range-replace") {
        RangeFixture f;
        f.origin->body = pattern(4 * kBlock, 1);
        const auto old = f.origin->body;
        auto entry = f.open();
        auto reader = entry->lease().openReader();
        auto first = readAt(*reader, 0, 1000);
        CHECK(first && first.value() == old.substr(0, 1000));
        { std::lock_guard lock(f.origin->mutex); f.origin->body = pattern(old.size(), 2); f.origin->etag = "\"v2\""; }
        auto later = readAt(*reader, 3 * kBlock, 1000);
        CHECK(!later && later.error().code == Errc::Conflict);
        reader.reset(); entry->stop(); entry.reset();
        fs::remove(f.dir / "a.part");
        auto fresh = f.open();
        auto again = fresh->lease().openReader();
        auto value = readAt(*again, 3 * kBlock, 1000);
        CHECK(value && value.value() == f.origin->body.substr(3 * kBlock, 1000));
    } else if (test == "loopback-range-no-validator") {
        RangeFixture f;
        f.origin->body = pattern(3 * kBlock + 17, 3);
        f.origin->etag.clear();
        auto entry = f.open();
        auto reader = entry->lease().openReader();
        auto value = readAt(*reader, kBlock + 5, 5000);
        CHECK(value && value.value() == f.origin->body.substr(kBlock + 5, 5000));
        CHECK(entry->stats().sequential);
        CHECK(f.requests() == 2);
    } else if (test == "loopback-range-ignores-range") {
        RangeFixture f;
        f.origin->body = pattern(5 * kBlock, 4);
        f.origin->ranges = false;
        std::atomic<int> marked = 0;
        auto entry = f.open("/media/a", {}, [&] { ++marked; });
        auto lease = entry->lease();
        auto reader = lease.openReader();
        auto value = readAt(*reader, 4 * kBlock, 4096);
        CHECK(value && value.value() == f.origin->body.substr(4 * kBlock, 4096));
        CHECK(lease.whenComplete().wait());
        CHECK(f.requests() == 1);
        CHECK(marked == 1);
    } else if (test == "loopback-range-short-body") {
        RangeFixture f;
        f.origin->body = pattern(2 * kBlock, 5);
        f.origin->cut = 100000;
        auto entry = f.open();
        auto reader = entry->lease().openReader();
        auto value = readAt(*reader, 0, kBlock);
        CHECK(value && value.value() == f.origin->body.substr(0, kBlock));
        CHECK(f.requests() >= 2);
    } else if (test == "loopback-range-expired") {
        RangeFixture f;
        f.origin->body = pattern(4 * kBlock, 6);
        auto base = f.http.base();
        auto entry = f.open("/media/expired", [base](std::stop_token) { return Result<std::string>(base + "/media/fresh"); });
        auto reader = entry->lease().openReader();
        auto value = readAt(*reader, 0, 1000);
        CHECK(value && value.value() == f.origin->body.substr(0, 1000));
        CHECK(entry->stats().refreshed == 1);
    } else if (test == "loopback-range-host") {
        RemoteRangeStoreFixture f(pattern(32 * kBlock, 7), 20'000'000);
        auto lease = f.acquireClip("clip");
        auto reader = lease.openReader();
        auto head = readAt(*reader, 0, 1000);
        CHECK(head && head.value() == f.origin->body.substr(0, 1000));
        CHECK(!lease.complete());
        auto ranges = f.ranges();
        CHECK(!ranges.empty() && ranges.front().starts_with("bytes=0-"));
        auto far = readAt(*reader, 30 * kBlock, 1000);
        CHECK(far && far.value() == f.origin->body.substr(30 * kBlock, 1000));
        CHECK(std::move(lease.whenComplete()).wait());
        CHECK(f.partFiles().empty());
        auto exported = f.acquireClip("export", MediaUse::Export);
        CHECK(std::move(exported.whenComplete()).wait());
        CHECK(f.ranges().back().empty());
    } else if (test == "loopback-range-stop") {
        RemoteRangeStoreFixture f(pattern(64 * kBlock, 8), 400'000);
        auto lease = f.acquireClip("clip");
        auto reader = lease.openReader();
        CHECK(readAt(*reader, 0, 100));
        { std::lock_guard lock(f.origin->mutex); f.origin->hold = true; }
        Clock::time_point stopped;
        std::jthread stopper([&] { std::this_thread::sleep_for(std::chrono::milliseconds(100)); stopped = Clock::now(); f.store->requestStop(); });
        auto value = readAt(*reader, 60 * kBlock, 100);
        const auto woke = Clock::now();
        stopper.join();
        CHECK(!value && value.error().code == Errc::Cancelled);
        std::cout << "T10 remote partial read after requestStop ms=" << ms(woke - stopped) << " budget=20\n";
        CHECK(woke - stopped < std::chrono::milliseconds(20));
    } else if (test == "loopback-range-signout") {
        RemoteRangeStoreFixture f(pattern(64 * kBlock, 9), 400'000);
        auto lease = f.acquireClip("clip");
        auto reader = lease.openReader();
        CHECK(readAt(*reader, 0, 100));
        CHECK(!f.partFiles().empty());
        { std::lock_guard lock(f.origin->mutex); f.origin->hold = true; }
        std::jthread out([&] { std::this_thread::sleep_for(std::chrono::milliseconds(100)); f.store->signOut(); });
        auto value = readAt(*reader, 60 * kBlock, 100);
        out.join();
        CHECK(!value && value.error().code == Errc::SignedOut);
        const auto deadline = Clock::now() + std::chrono::seconds(2);
        while (!f.partFiles().empty() && Clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(5));
        CHECK(f.partFiles().empty());
    } else if (test == "refresh-single-worker") {
        // N-17: refreshing an expired range URL must not deadlock on a 1-worker external Lane.
        const fs::path dir = fs::temp_directory_path() / ("media-refresh-1w-" + std::to_string(std::random_device{}()));
        fs::create_directories(dir);
        struct DirGuard {
            explicit DirGuard(fs::path p) : path(std::move(p)) {}
            fs::path path;
            DirGuard(const DirGuard&) = delete;
            DirGuard& operator=(const DirGuard&) = delete;
            DirGuard(DirGuard&&) = delete;
            DirGuard& operator=(DirGuard&&) = delete;
            ~DirGuard() { std::error_code ec; fs::remove_all(path, ec); }
        } guard{dir};
        auto oneWorker = std::make_shared<Lane>(1);
        auto origin = std::make_shared<RangeOrigin>();
        origin->body = pattern(4 * kBlock, 17);
        std::atomic<int> getCalls{0};
        // Socket-free transport: first assets.get returns /media/expired (403); refresh returns /media/fresh (206).
        class RefreshTransport final : public remote::Transport {
        public:
            RefreshTransport(std::shared_ptr<RangeOrigin> origin, std::atomic<int>& getCalls)
                : m_origin(std::move(origin)), m_getCalls(getCalls), m_net(2) {}
            void send(remote::Request request, remote::Sink sink, remote::Reply reply, std::stop_token) override {
                const auto priority = request.priority;
                (void)m_net.post(priority, [this, request = std::move(request), sink = std::move(sink), reply = std::move(reply)](std::stop_token) mutable {
                    const std::string path = urlPath(request.url);
                    if (path == "/trpc/assets.get") {
                        const int call = m_getCalls.fetch_add(1) + 1;
                        std::size_t size = 0;
                        { std::lock_guard lock(m_origin->mutex); size = m_origin->body.size(); }
                        const std::string mediaUrl = call == 1 ? "/media/expired" : "/media/fresh";
                        const Json obj{{"id", "exp"}, {"updated_at", "v1"}, {"size", double(size)}, {"get_url", mediaUrl}, {"content_type", "video/mp4"}};
                        reply(remote::Response{200, {{"content-type", "application/json"}}, envelope(obj), true});
                        return;
                    }
                    auto resp = serveRange(*m_origin, request);
                    if (request.accept && !request.accept(resp.status, resp.headers)) {
                        reply(detail::cancelled());
                        return;
                    }
                    if (sink && !resp.body.empty()) {
                        const auto span = std::as_bytes(std::span(resp.body));
                        Bytes chunk(std::vector<std::byte>(span.begin(), span.end()));
                        sink(std::move(chunk), [reply = std::move(reply), resp = std::move(resp)](Result<void> ack) mutable {
                            if (!ack) reply(ack.error());
                            else reply(std::move(resp));
                        });
                        return;
                    }
                    reply(std::move(resp));
                });
            }
            ShutdownStatus shutdown(Clock::time_point deadline) override { return m_net.shutdown(deadline); }
            void watchSession(std::function<bool()>, std::function<void()>) override {}
        private:
            std::shared_ptr<RangeOrigin> m_origin;
            std::atomic<int>& m_getCalls;
            Lane m_net;
        };
        remote::Options opts;
        opts.baseUrl = "http://127.0.0.1:1";
        opts.cacheRoot = dir / "cache-1w";
        opts.accountKey = "account";
        opts.work = oneWorker;
        opts.transport = std::make_unique<RefreshTransport>(origin, getCalls);
        auto opened = remote::open(std::move(opts), MediaGrants{"", "", true, true, {}});
        CHECK(opened);
        auto store = std::move(opened).value();
        auto lease = std::move(store->acquire({MediaRef::Kind::Asset, "exp"}, {MediaUse::Picture, Priority::Interactive})).wait();
        CHECK(lease);
        auto reader = lease.value().openReader();
        auto fut = std::async(std::launch::async, [&] { return readAt(*reader, 0, 1000); });
        const bool ready = fut.wait_for(std::chrono::seconds(2)) == std::future_status::ready;
        if (!ready) {
            store->requestStop();
            (void)store->shutdown(Clock::now() + std::chrono::milliseconds(200));
            CHECK(false && "N-17 range URL refresh deadlocked on 1-worker external Lane");
        }
        auto data = fut.get();
        CHECK(data && data.value() == origin->body.substr(0, 1000));
        CHECK(getCalls.load() >= 2);
        reader.reset();
        store.reset();
        CHECK(oneWorker->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
    } else if (test == "range-refresh-revision-changed") {
        // STOR-6: ranged URL refresh after initial 403 must reject a newer revision (even same size)
        // with Errc::Conflict and never cache new revision bytes under the old revision's cache key.
        const fs::path dir = fs::temp_directory_path() / ("media-refresh-rev-" + std::to_string(std::random_device{}()));
        fs::create_directories(dir);
        struct DirGuard {
            explicit DirGuard(fs::path p) : path(std::move(p)) {}
            fs::path path;
            DirGuard(const DirGuard&) = delete;
            DirGuard& operator=(const DirGuard&) = delete;
            ~DirGuard() { std::error_code ec; fs::remove_all(path, ec); }
        } guard{dir};
        const std::string newBody = pattern(kBlock, 41);
        std::atomic<int> getCalls{0};
        std::atomic<int> v2Fetches{0};
        class RevisionChangeTransport final : public remote::Transport {
        public:
            RevisionChangeTransport(std::string newBody, std::atomic<int>& getCalls, std::atomic<int>& v2Fetches)
                : m_newBody(std::move(newBody)), m_getCalls(getCalls), m_v2Fetches(v2Fetches), m_net(2) {}
            void send(remote::Request request, remote::Sink sink, remote::Reply reply, std::stop_token) override {
                const auto priority = request.priority;
                (void)m_net.post(priority, [this, request = std::move(request), sink = std::move(sink), reply = std::move(reply)](std::stop_token) mutable {
                    const std::string path = urlPath(request.url);
                    if (path == "/trpc/assets.get") {
                        const int call = m_getCalls.fetch_add(1) + 1;
                        const std::string updatedAt = call == 1 ? "2026-01-01T00:00:00Z" : "2026-01-02T00:00:00Z";
                        const std::string mediaUrl = call == 1 ? "/media/v1" : "/media/v2";
                        const Json obj{{"id", "rev-asset"}, {"updated_at", updatedAt}, {"size", double(m_newBody.size())},
                                       {"get_url", mediaUrl}, {"content_type", "video/mp4"}};
                        reply(remote::Response{200, {{"content-type", "application/json"}}, envelope(obj), true});
                        return;
                    }
                    if (path == "/media/v1") {
                        if (request.accept) (void)request.accept(403, {});
                        reply(remote::Response{403, {}, {}, true});
                        return;
                    }
                    if (path != "/media/v2") {
                        reply(remote::Response{404, {}, {}, true});
                        return;
                    }
                    m_v2Fetches.fetch_add(1);
                    const std::map<std::string, std::string> headers{
                        {"etag", "\"v2\""},
                        {"content-length", std::to_string(m_newBody.size())},
                        {"content-range", "bytes 0-" + std::to_string(m_newBody.size() - 1) + "/" + std::to_string(m_newBody.size())}};
                    if (request.accept && !request.accept(206, headers)) { reply(detail::cancelled()); return; }
                    if (sink) {
                        const auto span = std::as_bytes(std::span(m_newBody));
                        sink(Bytes(std::vector<std::byte>(span.begin(), span.end())),
                             [reply = std::move(reply), headers](Result<void> ack) mutable {
                                 if (!ack) reply(ack.error());
                                 else reply(remote::Response{206, headers, {}, true});
                             });
                        return;
                    }
                    reply(remote::Response{206, headers, m_newBody, true});
                });
            }
            ShutdownStatus shutdown(Clock::time_point deadline) override { return m_net.shutdown(deadline); }
            void watchSession(std::function<bool()>, std::function<void()>) override {}
        private:
            std::string m_newBody;
            std::atomic<int>& m_getCalls;
            std::atomic<int>& m_v2Fetches;
            Lane m_net;
        };
        remote::Options opts;
        opts.baseUrl = "http://127.0.0.1:1";
        opts.cacheRoot = dir / "cache-rev";
        opts.sharedFolders = {dir / "no-shared"};
        opts.accountKey = "account";
        opts.transport = std::make_unique<RevisionChangeTransport>(newBody, getCalls, v2Fetches);
        auto opened = remote::open(std::move(opts), MediaGrants{"", "", true, true, {}});
        CHECK(opened);
        auto store = std::move(opened).value();
        auto lease = std::move(store->acquire({MediaRef::Kind::Asset, "rev-asset"}, {MediaUse::Picture, Priority::Interactive})).wait();
        CHECK(lease);
        auto reader = lease.value().openReader();
        auto data = readAt(*reader, 0, 100);
        CHECK(!data && data.error().code == Errc::Conflict);
        auto done = std::move(lease.value().whenComplete()).wait();
        CHECK(!done && done.error().code == Errc::Conflict);
        CHECK(getCalls.load() >= 2);
        CHECK(v2Fetches.load() == 0);
        for (const auto& entry : fs::recursive_directory_iterator(dir / "cache-rev")) {
            CHECK(entry.path().extension() != ".media");
        }
        reader.reset();
        lease = Error{};
        CHECK(store->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
    } else if (test == "range-unframed-unknown") {
        // STOR-1: unframed close-delimited HTTP 200 without Content-Length through TransportRangeFetcher
        // must fail with Errc::Corrupt rather than looping or treating a cut stream as complete.
        const fs::path dir = fs::temp_directory_path() / ("media-range-unframed-" + std::to_string(std::random_device{}()));
        fs::create_directories(dir);
        struct DirGuard {
            explicit DirGuard(fs::path p) : path(std::move(p)) {}
            fs::path path;
            DirGuard(const DirGuard&) = delete;
            DirGuard& operator=(const DirGuard&) = delete;
            ~DirGuard() { std::error_code ec; fs::remove_all(path, ec); }
        } guard{dir};
        std::atomic<int> calls{0};
        remote::Send send = [&calls](remote::Request request, remote::Sink sink, remote::Reply reply, std::stop_token) {
            calls.fetch_add(1);
            const std::map<std::string, std::string> headers{};
            if (request.accept && !request.accept(200, headers)) { reply(detail::cancelled()); return; }
            const std::string body = "truncated-close-delimited";
            const auto span = std::as_bytes(std::span(body));
            sink(Bytes(std::vector<std::byte>(span.begin(), span.end())),
                 [reply = std::move(reply), headers](Result<void> ack) mutable {
                     if (!ack) reply(ack.error());
                     else reply(remote::Response{200, headers, {}, false});
                 });
        };
        auto scheduler = std::make_shared<cache::RangeScheduler>(2);
        cache::PartialOptions pOpts;
        pOpts.part = dir / "u.part";
        pOpts.final = dir / "u.media";
        pOpts.key = "u";
        pOpts.fetcher = remote::makeRangeFetcher(std::move(send), "http://example.invalid/u");
        pOpts.scheduler = scheduler;
        pOpts.fill = true;
        auto opened = cache::Partial::open(std::move(pOpts));
        CHECK(opened);
        auto lease = opened.value()->lease();
        auto done = std::move(lease.whenComplete()).wait();
        CHECK(!done && done.error().code == Errc::Corrupt);
        CHECK(calls.load() == 1);
        CHECK(!fs::exists(dir / "u.media"));
    } else if (test == "metadata-size-cap") {
        // A4-17: media-store metadata requests cap buffered responses at 8 MiB and reject > 8 MiB with Corrupt.
        const fs::path dir = fs::temp_directory_path() / ("media-meta-cap-" + std::to_string(std::random_device{}()));
        fs::create_directories(dir);
        struct DirGuard {
            explicit DirGuard(fs::path p) : path(std::move(p)) {}
            fs::path path;
            DirGuard(const DirGuard&) = delete;
            DirGuard& operator=(const DirGuard&) = delete;
            DirGuard(DirGuard&&) = delete;
            DirGuard& operator=(DirGuard&&) = delete;
            ~DirGuard() { std::error_code ec; fs::remove_all(path, ec); }
        } guard{dir};
        const std::size_t kOverEightMiB = (std::size_t{8} << 20U) + 4096U;
        std::string hugeBody;
        hugeBody.reserve(kOverEightMiB + 64U);
        hugeBody.append(R"({"result":{"data":{"id":"big","pad":")");
        hugeBody.append(kOverEightMiB, 'x');
        hugeBody.append(R"("}}})");

        const SocketHandle listener = ::socket(AF_INET, SOCK_STREAM, 0);
        CHECK(listener != kInvalidSocket);
        int reuse = 1;
        ::setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&reuse), sizeof(reuse));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        CHECK(::bind(listener, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) == 0);
        CHECK(::listen(listener, 4) == 0);
        socklen_t len = sizeof(addr);
        CHECK(::getsockname(listener, reinterpret_cast<sockaddr*>(&addr), &len) == 0);
        const std::uint16_t port = ntohs(addr.sin_port);

        std::atomic<bool> stopServer{false};
        std::thread serverThread([listener, &stopServer, body = std::move(hugeBody)] {
            while (!stopServer.load(std::memory_order_acquire)) {
                pollfd pfd{};
                pfd.fd = listener;
                pfd.events = POLLIN;
#ifdef _WIN32
                const int ready = ::WSAPoll(&pfd, 1, 20);
#else
                const int ready = ::poll(&pfd, 1, 20);
#endif
                if (ready <= 0) continue;
                const SocketHandle client = ::accept(listener, nullptr, nullptr);
                if (client == kInvalidSocket) continue;
                char reqBuf[4096];
                (void)::recv(client, reqBuf, sizeof(reqBuf), 0);
                const std::string header = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                                           "Content-Length: " +
                                           std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n";
                std::size_t off = 0;
                while (off < header.size()) {
                    const auto n = ::send(client, header.data() + off, static_cast<int>(header.size() - off), 0);
                    if (n <= 0) break;
                    off += static_cast<std::size_t>(n);
                }
                off = 0;
                while (off < body.size()) {
                    const auto chunk = std::min<std::size_t>(body.size() - off, 65536U);
                    const auto n = ::send(client, body.data() + off, static_cast<int>(chunk), 0);
                    if (n <= 0) break;
                    off += static_cast<std::size_t>(n);
                }
#ifdef _WIN32
                ::closesocket(client);
#else
                ::close(client);
#endif
            }
#ifdef _WIN32
            ::closesocket(listener);
#else
            ::close(listener);
#endif
        });

        remote::Options opts;
        opts.baseUrl = "http://127.0.0.1:" + std::to_string(port);
        opts.cacheRoot = dir / "cache-cap";
        opts.accountKey = "account";
        auto opened = remote::open(std::move(opts), MediaGrants{"", "", true, true, {}});
        CHECK(opened);
        auto store = std::move(opened).value();
        auto lease = std::move(store->acquire({MediaRef::Kind::Asset, "big"}, {MediaUse::Thumbnail, Priority::Interactive})).wait();
        CHECK(!lease && lease.error().code == Errc::Corrupt);
        CHECK(store->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        stopServer.store(true, std::memory_order_release);
        serverThread.join();
    } else throw std::runtime_error("unknown range loopback case");
}

} // namespace

int main(int argc, char** argv) {
#ifndef _WIN32
    std::signal(SIGPIPE, SIG_IGN);
#endif
    setThreadRole(ThreadRole::Worker);
    try {
        WinsockScope winsock;
        (void)winsock;
        CHECK(argc == 2);
        const std::string test = argv[1];
        if (test.starts_with("loopback-range-") || test == "refresh-single-worker" ||
            test == "range-refresh-revision-changed" || test == "range-unframed-unknown" || test == "metadata-size-cap") {
            runRangeLoopback(test);
        } else if (test.starts_with("loopback-")) {
            runProtocol(test.substr(9), true);
        } else {
            runProtocol(test, false);
        }
        std::cout << "PASS media_remote_" << test << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL media_remote_" << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
