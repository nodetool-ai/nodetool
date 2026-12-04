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
#include <condition_variable>
#include <cstdint>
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
    if (path == "/trpc/timeline.get") {
        return {200, R"({"result":{"data":{"id":"t1","fps":24}}})"};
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
    explicit RouterServer(bool stall = false) : m_stall(stall) {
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
                const int rc = pollSocket(client.get(), POLLIN, 20);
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
                    server::Request{"http://127.0.0.1:1/trpc/assets.get", {}, Priority::Default, false, false, {}},
                    [rawT, &outerCancelled, &innerCancelled](Result<server::Response> first) {
                        outerCancelled = !first && first.error().code == Errc::Cancelled;
                        rawT->send(
                            server::Request{"http://127.0.0.1:1/trpc/assets.get", {}, Priority::Default, false, false, {}},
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

    RouterServer router(name == "shutdown");
    server::ServerOptions options;
    options.baseUrl = router.base();
    RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {Kind::Asset, Kind::Workflow, Kind::Timeline};
    if (name == "listpage") {
        grants.readRows.push_back(Kind::Job);
    }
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
