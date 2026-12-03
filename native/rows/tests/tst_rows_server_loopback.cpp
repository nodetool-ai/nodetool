// Server Rows against a loopback server answering in the NodeTool tRPC wire format.
#include <nodetool/rows/server.h>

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

#include <atomic>
#include <chrono>
#include <cstdint>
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

struct Answer {
    int status;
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
        if (jsonString(input, "cursor") == "c1") {
            return {200, R"({"result":{"data":{"assets":[{"id":"a2","name":"two.png"}]}}})"};
        }
        if (jsonString(input, "project_id") == "p1") {
            return {200, R"({"result":{"data":{"assets":[{"id":"a1","name":"one.png"}],"next_cursor":"c1"}}})"};
        }
        return {200, R"({"result":{"data":{"assets":[{"id":"a1"},{"id":"a2"}]}}})"};
    }
    if (path == "/trpc/workflows.get") {
        if (jsonString(input, "id") == "w1") {
            return {200, R"({"result":{"data":{"id":"w1","name":"Flow"}}})"};
        }
        return {404, R"({"error":{"message":"Workflow not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
    }
    if (path == "/trpc/timeline.get") {
        return {200, R"({"result":{"data":{"id":"t1","fps":24}}})"};
    }
    return {404, R"({"error":{"message":"Not found","data":{"code":"NOT_FOUND","httpStatus":404}}})"};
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
    explicit RouterServer(bool stall = false) : m_stall(stall) {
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
        auto end = buffer.find("\r\n\r\n");
        while (end == std::string::npos) {
            if (!recvSome(client.get(), buffer, m_stop)) return;
            end = buffer.find("\r\n\r\n");
        }
        const std::string head = buffer.substr(0, end);
        const std::size_t lineEnd = head.find("\r\n");
        const std::string requestLine = trimAscii(head.substr(0, lineEnd));
        const auto sp1 = requestLine.find(' ');
        const auto sp2 = sp1 == std::string::npos ? std::string::npos : requestLine.find(' ', sp1 + 1);
        const std::string target =
            (sp1 == std::string::npos || sp2 == std::string::npos) ? std::string{} : requestLine.substr(sp1 + 1, sp2 - sp1 - 1);

        const std::string path = pathOfTarget(target);
        const std::string rawInput = queryParam(target, "input");
        const Json parsed = Json::parse(rawInput, nullptr, false);
        const Json input = (!parsed.is_discarded() && parsed.is_object()) ? parsed : Json::object();
        {
            std::lock_guard lock(m_mutex);
            m_last = input;
        }
        if (m_stall) {
            // Leave socket open until client closes or server shuts down.
            while (!m_stop.load()) {
                pollfd p{client.get(), POLLIN, 0};
                const int rc = ::poll(&p, 1, 20);
                if (rc > 0) {
                    char c = 0;
                    if (::recv(client.get(), &c, 1, MSG_PEEK) <= 0) return;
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
    }

    const bool m_stall;
    ScopedFd m_listen;
    std::uint16_t m_port = 0;
    std::atomic<bool> m_stop{false};
    mutable std::mutex m_mutex;
    Json m_last = Json::object();        // guarded by m_mutex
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
        return;
    }

    RouterServer router(name == "shutdown");
    server::ServerOptions options;
    options.baseUrl = router.base();
    RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {Kind::Asset, Kind::Workflow, Kind::Timeline};
    grants.readDocuments = {DocumentKind::Workflow, DocumentKind::Timeline};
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
    } else if (name == "document") {
        auto wf = rows->loadDocument(DocumentKind::Workflow, "w1").wait();
        CHECK(wf && textOf(wf.value()).find("Flow") != std::string::npos);
        auto tl = rows->loadDocument(DocumentKind::Timeline, "t1").wait();
        CHECK(tl && textOf(tl.value()).find("24") != std::string::npos);
        auto missing = rows->loadDocument(DocumentKind::Workflow, "none").wait();
        CHECK(!missing && missing.error().code == Errc::NotFound);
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
    } else if (name == "shutdown") {
        auto op = rows->get(Kind::Asset, "a1");
        std::this_thread::sleep_for(std::chrono::milliseconds(30));
        CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        auto res = std::move(op).wait();
        CHECK(!res && res.error().code == Errc::Cancelled);
        return;
    } else {
        throw std::runtime_error("unknown case");
    }
    CHECK(rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
}

} // namespace

int main(int argc, char** argv) {
    try {
        CHECK(argc == 2);
        run(argv[1]);
        std::cout << "PASS rows_server_loopback_" << argv[1] << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
