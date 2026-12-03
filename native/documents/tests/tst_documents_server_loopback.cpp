// Server Documents against a loopback server that answers in the tRPC router's
// wire format, including /ready HMAC-SHA256 instance proof on the same connection.
#include <nodetool/documents/server.h>

#include "identity_write.h"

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
#include <atomic>
#include <cctype>
#include <charconv>
#include <chrono>
#include <cstdint>
#include <cstring>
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
using namespace nodetool::documents;
using Json = nlohmann::json;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)

namespace {

constexpr std::string_view kMutation = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
constexpr std::string_view kReplayed = "cccccccccccccccccccccccccccccccc";
constexpr std::string_view kSecret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

struct SampleDoc {
    std::string raw;
};

Bytes jsonBytes(const char* text) {
    const auto view = std::as_bytes(std::span(text, std::strlen(text)));
    return Bytes(std::vector<std::byte>(view.begin(), view.end()));
}

std::string textOf(const Bytes& b) {
    const auto view = b.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};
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

} // namespace

template<> struct nodetool::documents::DocumentCodec<SampleDoc> {
    static constexpr DocumentKind kind = DocumentKind::Timeline;
    static Result<SampleDoc> decode(std::span<const std::byte> data) {
        return SampleDoc{std::string(reinterpret_cast<const char*>(data.data()), data.size())};
    }
    static Result<Bytes> encode(const SampleDoc& doc) {
        const auto view = std::as_bytes(std::span(doc.raw));
        return Bytes(std::vector<std::byte>(view.begin(), view.end()));
    }
};

namespace {

struct Answer {
    int status;
    std::string body;
};

Answer route(std::string_view method, std::string_view path, const Json& input) {
    if (method == "GET" && path == "/trpc/timeline.get") {
        if (jsonString(input, "id") == "gone") {
            return {404,
                    R"({"error":{"message":"Timeline sequence not found","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404}}})"};
        }
        return {200,
                R"({"result":{"data":{"id":"t","projectId":"p","updatedAt":"2026-12-03T10:00:00.000Z","schemaVersion":2,"fps":30}}})"};
    }
    if (method == "POST" && path == "/trpc/timeline.create") {
        return {200,
                R"({"result":{"data":{"id":"new-t","projectId":"p","updatedAt":"2026-12-03T10:00:00.000Z","schemaVersion":1,"name":"Created"}}})"};
    }
    if (method == "POST" && path == "/trpc/timeline.delete") {
        return {200, R"({"result":{"data":{"deleted":true}}})"};
    }
    if (method == "POST" && path == "/trpc/timeline.update") {
        if (jsonString(input, "id") == "gone") {
            return {404,
                    R"({"error":{"message":"Timeline sequence not found","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404,"path":"timeline.update","apiCode":"NOT_FOUND","zodError":null}}})"};
        }
        if (jsonString(input, "id") == "extra") {
            return {400,
                    R"({"error":{"message":"The document has fields the schema does not declare: document.clips[0].extra. Nothing was saved.","code":-32600,"data":{"code":"BAD_REQUEST","httpStatus":400,"path":"timeline.update","apiCode":"UNKNOWN_FIELDS","zodError":null,"unknownFields":["document.clips[0].extra","document.tempo.swing"]}}})"};
        }
        if (jsonString(input, "baseUpdatedAt") == "stale") {
            return {409,
                    R"({"error":{"message":"Timeline has been modified since last load","code":-32009,"data":{"code":"CONFLICT","httpStatus":409,"path":"timeline.update","apiCode":"ALREADY_EXISTS","zodError":null,"currentUpdatedAt":"2026-12-03T10:00:02.000Z"}}})"};
        }
        if (jsonString(input, "mutationId") == kReplayed) {
            return {200,
                    R"({"result":{"data":{"id":"t","projectId":"p2","updatedAt":"2026-12-03T10:00:01.000Z","schemaVersion":3,"replayed":true}}})"};
        }
        return {200, R"({"result":{"data":{"id":"t","projectId":"p","updatedAt":"2026-12-03T10:00:03.000Z"}}})"};
    }
    return {404, "{}"};
}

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
#ifdef _WIN32
            ::closesocket(m_fd);
#else
            ::close(m_fd);
#endif
            m_fd = -1;
        }
    }

private:
    int m_fd = -1;
};

// Thread-safe portable loopback HTTP/1.1 test server.
// Owns its listening socket, accept thread, and per-connection worker threads;
// destructor stops accept loop and joins every thread before returning.
class RouterServer {
public:
    explicit RouterServer(std::string instanceSecret = {}) : m_secret(std::move(instanceSecret)) {
        m_listen = ScopedFd(::socket(AF_INET, SOCK_STREAM, 0));
        if (m_listen.get() < 0) throw std::runtime_error("LOOPBACK_UNAVAILABLE");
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

    int postCount() const {
        std::lock_guard lock(m_mutex);
        return m_posts;
    }

    int sameConnProofPosts() const {
        std::lock_guard lock(m_mutex);
        return m_sameConnProofPosts;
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
            if (n <= 0) return false;
            off += static_cast<std::size_t>(n);
        }
        return true;
    }

    static bool recvSome(int fd, std::string& buf, const std::atomic<bool>& stop) {
        while (!stop.load()) {
            pollfd p{fd, POLLIN, 0};
            const int rc = ::poll(&p, 1, 20);
            if (rc == 0) continue;
            if (rc < 0) return false;
            char tmp[8192];
            const auto n = ::recv(fd, tmp, sizeof(tmp), 0);
            if (n <= 0) return false;
            buf.append(tmp, static_cast<std::size_t>(n));
            return true;
        }
        return false;
    }

    void acceptLoop() {
        while (!m_stop.load()) {
            pollfd p{m_listen.get(), POLLIN, 0};
            const int rc = ::poll(&p, 1, 20);
            if (rc <= 0) continue;
            ScopedFd client(::accept(m_listen.get(), nullptr, nullptr));
            if (client.get() < 0) continue;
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
        bool provedOnConnection = false;
        while (!m_stop.load()) {
            auto end = buffer.find("\r\n\r\n");
            while (end == std::string::npos) {
                if (!recvSome(client.get(), buffer, m_stop)) return;
                end = buffer.find("\r\n\r\n");
            }
            const std::string head = buffer.substr(0, end);
            std::size_t lineEnd = head.find("\r\n");
            const std::string requestLine = trimAscii(head.substr(0, lineEnd));
            const auto sp1 = requestLine.find(' ');
            const auto sp2 = sp1 == std::string::npos ? std::string::npos : requestLine.find(' ', sp1 + 1);
            const std::string method = sp1 == std::string::npos ? std::string{} : requestLine.substr(0, sp1);
            const std::string target = (sp1 == std::string::npos || sp2 == std::string::npos)
                                           ? std::string{}
                                           : requestLine.substr(sp1 + 1, sp2 - sp1 - 1);

            std::size_t contentLength = 0;
            std::string nonce;
            if (lineEnd != std::string::npos) {
                std::size_t pos = lineEnd + 2;
                while (pos < head.size()) {
                    const auto next = head.find("\r\n", pos);
                    const std::string_view line =
                        std::string_view(head).substr(pos, next == std::string::npos ? std::string::npos : next - pos);
                    if (const auto colon = line.find(':'); colon != std::string_view::npos) {
                        const std::string name = toLowerAscii(trimAscii(line.substr(0, colon)));
                        const std::string val = trimAscii(line.substr(colon + 1));
                        if (name == "content-length") {
                            std::size_t parsed = 0;
                            const auto res = std::from_chars(val.data(), val.data() + val.size(), parsed);
                            if (res.ec == std::errc{}) contentLength = parsed;
                        } else if (name == "x-nodetool-instance-nonce") {
                            nonce = val;
                        }
                    }
                    if (next == std::string::npos) break;
                    pos = next + 2;
                }
            }

            while (buffer.size() < end + 4 + contentLength) {
                if (!recvSome(client.get(), buffer, m_stop)) return;
            }
            const std::string body = buffer.substr(end + 4, contentLength);
            buffer.erase(0, end + 4 + contentLength);

            const std::string path = pathOfTarget(target);
            if (method == "GET" && path == "/ready") {
                std::string extra;
                if (!m_secret.empty() && !nonce.empty()) {
                    const std::string proof = server::internal::hmacSha256Hex(m_secret, nonce);
                    extra = "x-nodetool-instance-proof: " + proof + "\r\n";
                    provedOnConnection = true;
                }
                const std::string payload = R"({"status":"ok"})";
                const std::string resp =
                    "HTTP/1.1 200 OK\r\nConnection: keep-alive\r\nContent-Type: application/json\r\n" + extra +
                    "Content-Length: " + std::to_string(payload.size()) + "\r\n\r\n" + payload;
                if (!sendAll(client.get(), resp)) return;
                continue;
            }

            Json input = Json::object();
            if (method == "POST") {
                const Json parsed = Json::parse(body, nullptr, false);
                if (!parsed.is_discarded() && parsed.is_object()) input = parsed;
                std::lock_guard lock(m_mutex);
                m_last = input;
                ++m_posts;
                if (provedOnConnection) ++m_sameConnProofPosts;
            } else {
                const std::string rawInput = queryParam(target, "input");
                const Json parsed = Json::parse(rawInput, nullptr, false);
                if (!parsed.is_discarded() && parsed.is_object()) input = parsed;
                std::lock_guard lock(m_mutex);
                m_last = input;
            }
            const Answer answer = route(method, path, input);
            const std::string resp =
                "HTTP/1.1 " + std::to_string(answer.status) +
                " Answer\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " +
                std::to_string(answer.body.size()) + "\r\n\r\n" + answer.body;
            (void)sendAll(client.get(), resp);
            return;
        }
    }

    const std::string m_secret;
    ScopedFd m_listen;
    std::uint16_t m_port = 0;
    std::atomic<bool> m_stop{false};
    mutable std::mutex m_mutex;
    Json m_last = Json::object(); // guarded by m_mutex
    int m_posts = 0;              // guarded by m_mutex
    int m_sameConnProofPosts = 0; // guarded by m_mutex
    std::vector<std::jthread> m_workers; // guarded by m_mutex
    std::jthread m_accept;
};

// Socket-free scripted Transport for protocol unit test.
class ScriptedTransport final : public server::Transport {
public:
    void send(server::Request request, server::Reply reply, std::stop_token) override {
        {
            std::lock_guard lock(m_mutex);
            m_last = request;
        }
        reply(server::Response{
            200,
            {{"content-type", "application/json"}},
            R"({"result":{"data":{"id":"t","projectId":"p","updatedAt":"2026-12-03T10:00:05.000Z","schemaVersion":4}}})",
            true});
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
            return server::Authorization{"tok-123", [] { return false; }};
        };
        options.transport = std::move(transport);
        DocumentGrants grants;
        grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};
        auto opened = server::open(std::move(options), grants);
        CHECK(opened);
        auto docs = std::move(opened).value();
        auto loaded = docs->load(DocumentKind::Timeline, "t").wait();
        CHECK(loaded && loaded.value().revision.updatedAt == "2026-12-03T10:00:05.000Z" &&
              loaded.value().revision.schemaVersion == 4);
        CHECK(raw->last().headers.at("authorization") == "Bearer tok-123");
        CHECK(docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        return;
    }

    const bool useIdentity = (name == "identity" || name == "identity-wrong");
    RouterServer router(name == "identity" ? std::string(kSecret) : std::string("wrong-secret"));
    server::ServerOptions options;
    options.baseUrl = router.base();
    if (useIdentity) options.expectedInstance = std::string(kSecret);
    DocumentGrants grants;
    grants.ownerId = "u1";
    grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};
    auto opened = server::open(std::move(options), grants);
    CHECK(opened);
    auto docs = std::move(opened).value();
    CHECK(docs->backend() == "server");
    CHECK(docs->instanceId().size() == 32);

    auto save = [&](std::string id, std::string_view mutation, std::string base) {
        return docs
            ->save({DocumentKind::Timeline, std::move(id), std::string(mutation), {std::move(base), 0},
                    jsonBytes(R"({"document":{"clips":[]},"fps":30})"), {}})
            .wait();
    };

    if (name == "conflict") {
        auto result = save("t", kMutation, "stale");
        CHECK(!result);
        CHECK(result.error().code == Errc::Conflict);
        CHECK(result.error().subject == "2026-12-03T10:00:02.000Z");
    } else if (name == "notfound") {
        auto result = save("gone", kMutation, "r0");
        CHECK(!result && result.error().code == Errc::NotFound);
    } else if (name == "unknownfields") {
        auto result = save("extra", kMutation, "r0");
        CHECK(!result && result.error().code == Errc::Invalid);
        CHECK(result.error().subject == "document.clips[0].extra,document.tempo.swing");
        CHECK((result.error().unknownFields ==
               std::vector<std::string>{"document.clips[0].extra", "document.tempo.swing"}));
    } else if (name == "replayed") {
        auto result = save("t", kReplayed, "r0");
        CHECK(result);
        CHECK(result.value().replayed);
        CHECK(result.value().revision.updatedAt == "2026-12-03T10:00:01.000Z" &&
              result.value().revision.schemaVersion == 3);
        CHECK(result.value().projectId == "p2");
    } else if (name == "wire") {
        auto result = save("t", kMutation, "r0");
        CHECK(result && !result.value().replayed);
        const auto sent = router.last();
        CHECK(jsonString(sent, "id") == "t");
        CHECK(jsonString(sent, "mutationId") == kMutation);
        CHECK(jsonString(sent, "baseUpdatedAt") == "r0");
        CHECK(jsonString(sent, "editingInstance") == docs->instanceId());
        CHECK(sent.contains("fps") && sent["fps"].get<int>() == 30 && sent.contains("document") &&
              sent["document"].is_object());
    } else if (name == "crud") {
        auto loaded = docs->load(DocumentKind::Timeline, "t").wait();
        CHECK(loaded && loaded.value().revision.updatedAt == "2026-12-03T10:00:00.000Z" &&
              loaded.value().revision.schemaVersion == 2);
        CHECK(textOf(loaded.value().body).find("\"fps\":30") != std::string::npos);
        auto missing = docs->load(DocumentKind::Timeline, "gone").wait();
        CHECK(!missing && missing.error().code == Errc::NotFound);
        auto created = docs->create(DocumentKind::Timeline, jsonBytes(R"({"name":"Created"})")).wait();
        CHECK(created && created.value().id == "new-t");
        auto removed = docs->remove(DocumentKind::Timeline, "new-t").wait();
        CHECK(removed.has_value());
    } else if (name == "codec") {
        auto loaded = docs->loadAs<SampleDoc>("t").wait();
        CHECK(loaded && loaded.value().revision.updatedAt == "2026-12-03T10:00:00.000Z");
        auto saved =
            docs->saveAs<SampleDoc>("t", std::string(kMutation), loaded.value().revision, SampleDoc{R"({"fps":60})"})
                .wait();
        CHECK(saved && saved.value().revision.updatedAt == "2026-12-03T10:00:03.000Z");
    } else if (name == "grants") {
        docs->setProject("proj-1");
        CHECK(docs->grants().projectId == "proj-1");
        auto deniedLoad = docs->load(DocumentKind::Workflow, "w1").wait();
        CHECK(!deniedLoad && deniedLoad.error().code == Errc::NotGranted);
        auto deniedSave =
            docs->save({DocumentKind::Workflow, "w1", std::string(kMutation), {"r0", 0}, jsonBytes("{}"), {}}).wait();
        CHECK(!deniedSave && deniedSave.error().code == Errc::NotGranted);
    } else if (name == "identity") {
        // RFC 4231 Test Case 2: HMAC-SHA256("Jefe", "what do ya want for nothing?")
        CHECK(server::internal::hmacSha256Hex("Jefe", "what do ya want for nothing?") ==
              "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
        auto result = save("t", kMutation, "r0");
        CHECK(result && result.value().revision.updatedAt == "2026-12-03T10:00:03.000Z");
        CHECK(router.postCount() == 1);
        CHECK(router.sameConnProofPosts() == 1);
    } else if (name == "identity-wrong") {
        auto result = save("t", kMutation, "r0");
        CHECK(!result && result.error().code == Errc::WrongServer);
        CHECK(router.postCount() == 0);
    } else {
        throw std::runtime_error("unknown case");
    }
    CHECK(docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
}

} // namespace

int main(int argc, char** argv) {
    try {
        CHECK(argc == 2);
        run(argv[1]);
        std::cout << "PASS documents_server_loopback_" << argv[1] << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
