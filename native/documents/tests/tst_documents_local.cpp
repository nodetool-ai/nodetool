// Documents on the local Write lane and single-writer ownership routing:
//   tst_documents_local save            load, save, lost-reply replay, edit B survives, conflict, file, lock
//   tst_documents_local probe           nodetool_net /ready probe, older server, stop_token cancel, loopback-only
//   tst_documents_local schema          a database without the change_log triggers keeps writes off
//   tst_documents_local settings        a tool rule written through the write instance survives a reopen
//   tst_documents_local create          migrateDatabase makes a new database that opens with local writes on
//   tst_documents_local lock            single-writer contention (in-process & cross-process) refuses SQLite writes
//   tst_documents_local server_route    live server matching server.instance.json routes over loopback without SQLite
//   tst_documents_local stale_instance  stale server.instance.json falls back cleanly to offline writer.lock mode
#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include "identity_write.h"
#include "server_probe.h"
#include "writer_owner.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <spawn.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <mutex>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

extern char** environ;

namespace {

namespace fs = std::filesystem;
using namespace nodetool;
using namespace nodetool::documents;
using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

constexpr std::string_view kInstanceSecret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

int failures = 0;
#define CHECK(cond)                                                                       \
    do {                                                                                  \
        if (!(cond)) {                                                                    \
            ++failures;                                                                   \
            std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #cond); \
        }                                                                                 \
    } while (0)

std::string readText(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    return {std::istreambuf_iterator<char>(in), {}};
}

void writeFile(const fs::path& path, const std::string& content) {
    std::ofstream out(path, std::ios::binary);
    out << content;
}

void writeServerInstanceFile(const fs::path& dir, const Json& payload) {
    const fs::path file = dir / "server.instance.json";
    writeFile(file, payload.dump());
    (void)::chmod(file.c_str(), 0600);
}

bool waitForFile(const fs::path& path, std::chrono::milliseconds timeout) {
    const auto deadline = Clock::now() + timeout;
    while (Clock::now() < deadline) {
        std::error_code ec;
        if (fs::exists(path, ec)) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return false;
}

std::string text(const Bytes& bytes) {
    return {reinterpret_cast<const char*>(bytes.view().data()), bytes.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

Bytes bytes(const std::string& s) {
    std::vector<std::byte> out(s.size());
    for (std::size_t i = 0; i < s.size(); ++i) out[i] = static_cast<std::byte>(s[i]);
    return Bytes(std::move(out));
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

struct Fixture {
    fs::path dir;
    fs::path database;
    fs::path folder;
    std::string timelineId;
    std::string updatedAt;
    local::LocalOptions options;
};

int waitChild(pid_t pid) {
    int status = 0;
    while (::waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) return -1;
    }
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

int runFixtureScript(const fs::path& database, const fs::path& folder, const fs::path& stdoutFile) {
    posix_spawn_file_actions_t actions{};
    if (::posix_spawn_file_actions_init(&actions) != 0) return -1;
    (void)::posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, stdoutFile.c_str(),
                                             O_WRONLY | O_CREAT | O_TRUNC, 0600);
    std::vector<std::string> args = {
        NODETOOL_NODE_EXECUTABLE, NODETOOL_WRITE_FIXTURE_SCRIPT, database.string(), folder.string(), "u1",
    };
    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (auto& arg : args) argv.push_back(arg.data());
    argv.push_back(nullptr);
    pid_t pid = -1;
    const int spawnRc = ::posix_spawn(&pid, argv[0], &actions, nullptr, argv.data(), environ);
    (void)::posix_spawn_file_actions_destroy(&actions);
    if (spawnRc != 0) return -1;
    return waitChild(pid);
}

Fixture makeFixture(const std::string& tag) {
    Fixture f;
    f.dir = fs::temp_directory_path() / ("documents-local-" + tag + "-" + std::to_string(::getpid()));
    fs::remove_all(f.dir);
    fs::create_directories(f.dir);
    f.database = f.dir / "nodetool.sqlite3";
    f.folder = f.dir / "project";
    const fs::path out = f.dir / "fixture.json";
    CHECK(runFixtureScript(f.database, f.folder, out) == 0);
    const auto made = Json::parse(readText(out));
    f.timelineId = made.at("timelineId");
    f.updatedAt = made.at("updatedAt");
    const fs::path modules = NODETOOL_DOCUMENTS_MODULE_DIR;
    const std::string b = readText(modules / "documents.bin");
    f.options.database = f.database;
    f.options.writeBytecode.assign(b.begin(), b.end());
    f.options.writeManifest = readText(modules / "documents.manifest.json");
    f.options.projectFolders = {f.folder};
    return f;
}

DocumentGrants grants() {
    DocumentGrants g;
    g.ownerId = "u1";
    g.readDocuments = {DocumentKind::Timeline};
    g.writeDocuments = {DocumentKind::Timeline};
    return g;
}

std::string body(const std::string& label) {
    return Json{{"document",
                 {{"tracks", Json::array()},
                  {"clips", Json::array()},
                  {"markers", Json::array({{{"id", "m1"}, {"timeMs", 0}, {"label", label}}})}}}}
        .dump();
}

SaveRequest request(const Fixture& f, const std::string& mutation, const std::string& base, const std::string& label) {
    return SaveRequest{DocumentKind::Timeline, f.timelineId, std::string(32, mutation[0]), {base, 0}, bytes(body(label)), {}};
}

std::string projectFile(const Fixture& f) {
    for (const auto& entry : fs::recursive_directory_iterator(f.folder)) {
        if (entry.is_regular_file() && entry.path().string().ends_with(".timeline.json")) return readText(entry.path());
    }
    return {};
}

int queryInt(const fs::path& database, const char* sql) {
    sqlite3* raw = nullptr;
    if (sqlite3_open_v2(database.string().c_str(), &raw, SQLITE_OPEN_READONLY, nullptr) != SQLITE_OK) return -1;
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db.get(), sql, -1, &stmt, nullptr) != SQLITE_OK) return -1;
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    return sqlite3_step(stmt) == SQLITE_ROW ? sqlite3_column_int(stmt, 0) : -1;
}

std::string queryText(const fs::path& database, const char* sql) {
    sqlite3* raw = nullptr;
    if (sqlite3_open_v2(database.string().c_str(), &raw, SQLITE_OPEN_READONLY, nullptr) != SQLITE_OK) return {};
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db.get(), sql, -1, &stmt, nullptr) != SQLITE_OK) return {};
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    if (sqlite3_step(stmt) != SQLITE_ROW) return {};
    const auto* rawText = sqlite3_column_text(stmt, 0);
    return rawText ? std::string(reinterpret_cast<const char*>(rawText)) : std::string{};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text
}

// Answers each connection on a loopback port with `reply` until stopped.
// Thread affinity: the server thread owns the listening socket.
class FakeServer {
public:
    explicit FakeServer(std::string reply, bool hangForever = false)
        : m_fd(::socket(AF_INET, SOCK_STREAM, 0)) {
        if (m_fd < 0) return;
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (::bind(m_fd, reinterpret_cast<const sockaddr*>(&address), sizeof address) != 0) return;  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        socklen_t size = sizeof address;
        if (::getsockname(m_fd, reinterpret_cast<sockaddr*>(&address), &size) != 0) return;  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        m_port = ntohs(address.sin_port);
        if (::listen(m_fd, 4) != 0) return;
        m_thread = std::jthread([fd = m_fd, reply = std::move(reply), hangForever](std::stop_token stop) {
            for (;;) {
                const int client = ::accept(fd, nullptr, nullptr);
                if (client < 0) return;
                if (stop.stop_requested()) {
                    ::close(client);
                    return;
                }
                std::array<char, 1024> in{};
                (void)::recv(client, in.data(), in.size(), 0);
                if (hangForever) {
                    while (!stop.stop_requested()) {
                        std::this_thread::sleep_for(std::chrono::milliseconds(5));
                    }
                } else {
                    (void)::send(client, reply.data(), reply.size(), 0);
                }
                ::close(client);
            }
        });
    }
    FakeServer(const FakeServer&) = delete;
    FakeServer& operator=(const FakeServer&) = delete;
    ~FakeServer() {
        m_thread.request_stop();
        const int wake = ::socket(AF_INET, SOCK_STREAM, 0);
        if (wake >= 0) {
            sockaddr_in address{};
            address.sin_family = AF_INET;
            address.sin_port = htons(m_port);
            address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            const int rc = ::connect(wake, reinterpret_cast<const sockaddr*>(&address), sizeof address);  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
            (void)rc;
        }
        if (m_thread.joinable()) m_thread.join();
        if (wake >= 0) ::close(wake);
        if (m_fd >= 0) ::close(m_fd);
    }
    std::uint16_t port() const { return m_port; }

private:
    int m_fd;
    std::uint16_t m_port = 0;
    std::jthread m_thread;
};

// Keep-alive HTTP/1.1 loopback server implementing /ready HMAC proof + tRPC timeline get/update.
// Thread-safe: m_mutex guards recorded request metadata; server thread owns listening socket.
class KeepAliveTrpcServer {
public:
    explicit KeepAliveTrpcServer(std::string secret, bool validProof = true)
        : m_secret(std::move(secret)), m_validProof(validProof), m_fd(::socket(AF_INET, SOCK_STREAM, 0)) {
        if (m_fd < 0) return;
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (::bind(m_fd, reinterpret_cast<const sockaddr*>(&address), sizeof address) != 0) return;  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        socklen_t size = sizeof address;
        if (::getsockname(m_fd, reinterpret_cast<sockaddr*>(&address), &size) != 0) return;  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        m_port = ntohs(address.sin_port);
        if (::listen(m_fd, 8) != 0) return;
        m_thread = std::jthread([this](std::stop_token stop) { serve(stop); });
    }

    KeepAliveTrpcServer(const KeepAliveTrpcServer&) = delete;
    KeepAliveTrpcServer& operator=(const KeepAliveTrpcServer&) = delete;

    ~KeepAliveTrpcServer() {
        m_thread.request_stop();
        const int wake = ::socket(AF_INET, SOCK_STREAM, 0);
        if (wake >= 0) {
            sockaddr_in address{};
            address.sin_family = AF_INET;
            address.sin_port = htons(m_port);
            address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            const int rc = ::connect(wake, reinterpret_cast<const sockaddr*>(&address), sizeof address);  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
            (void)rc;
        }
        if (m_thread.joinable()) m_thread.join();
        for (auto& worker : m_workers) {
            worker.request_stop();
        }
        m_workers.clear();
        if (wake >= 0) ::close(wake);
        if (m_fd >= 0) ::close(m_fd);
    }

    std::uint16_t port() const noexcept { return m_port; }
    int readyCount() const noexcept { return m_readyCount.load(std::memory_order_acquire); }
    int loadCount() const noexcept { return m_loadCount.load(std::memory_order_acquire); }
    int saveCount() const noexcept { return m_saveCount.load(std::memory_order_acquire); }
    Json lastSaveBody() const {
        std::lock_guard lock(m_mutex);
        return m_lastSaveBody;
    }

private:
    static bool sendAll(int fd, std::string_view data) {
        std::size_t sent = 0;
        while (sent < data.size()) {
            const ssize_t n = ::send(fd, data.data() + sent, data.size() - sent, 0);
            if (n <= 0) return false;
            sent += static_cast<std::size_t>(n);
        }
        return true;
    }

    void handleClient(int client, std::stop_token stop) {
        std::string buf;
        while (!stop.stop_requested()) {
            // Wait for data with short poll so shutdown wakes quickly.
            while (buf.find("\r\n\r\n") == std::string::npos) {
                pollfd pfd{client, POLLIN, 0};
                const int rc = ::poll(&pfd, 1, 50);
                if (rc == 0) {
                    if (stop.stop_requested()) return;
                    continue;
                }
                if (rc < 0) return;
                std::array<char, 4096> chunk{};
                const ssize_t n = ::recv(client, chunk.data(), chunk.size(), 0);
                if (n <= 0) return;
                buf.append(chunk.data(), static_cast<std::size_t>(n));
            }
            const std::size_t headerEnd = buf.find("\r\n\r\n");
            const std::string headerBlock = buf.substr(0, headerEnd);
            buf.erase(0, headerEnd + 4);

            const std::size_t lineEnd = headerBlock.find("\r\n");
            const std::string reqLine = headerBlock.substr(0, lineEnd);
            const std::size_t sp1 = reqLine.find(' ');
            const std::size_t sp2 = reqLine.find(' ', sp1 == std::string::npos ? 0 : sp1 + 1);
            if (sp1 == std::string::npos || sp2 == std::string::npos) return;
            const std::string method = reqLine.substr(0, sp1);
            const std::string target = reqLine.substr(sp1 + 1, sp2 - sp1 - 1);

            std::size_t contentLength = 0;
            std::string nonce;
            bool clientClose = false;
            std::size_t pos = (lineEnd == std::string::npos) ? headerBlock.size() : lineEnd + 2;
            while (pos < headerBlock.size()) {
                const std::size_t next = headerBlock.find("\r\n", pos);
                const std::string_view line =
                    std::string_view(headerBlock).substr(pos, next == std::string::npos ? std::string::npos : next - pos);
                if (const std::size_t colon = line.find(':'); colon != std::string_view::npos) {
                    const std::string name = toLowerAscii(trimAscii(line.substr(0, colon)));
                    const std::string value = trimAscii(line.substr(colon + 1));
                    if (name == "content-length") contentLength = static_cast<std::size_t>(std::stoul(value));
                    else if (name == "x-nodetool-instance-nonce") nonce = value;
                    else if (name == "connection" && toLowerAscii(value) == "close") clientClose = true;
                }
                if (next == std::string::npos) break;
                pos = next + 2;
            }

            while (buf.size() < contentLength) {
                std::array<char, 4096> chunk{};
                const ssize_t n = ::recv(client, chunk.data(), chunk.size(), 0);
                if (n <= 0) return;
                buf.append(chunk.data(), static_cast<std::size_t>(n));
            }
            const std::string reqBody = buf.substr(0, contentLength);
            buf.erase(0, contentLength);

            std::string respBody;
            std::string extraHeaders;
            int status = 200;
            const std::string path = target.substr(0, target.find('?'));
            if (method == "GET" && path == "/ready") {
                m_readyCount.fetch_add(1, std::memory_order_relaxed);
                extraHeaders += "x-nodetool-change-log: 1\r\n";
                if (!nonce.empty() && !m_secret.empty()) {
                    const std::string proof = m_validProof
                                                  ? server::internal::hmacSha256Hex(m_secret, nonce)
                                                  : std::string(64, '0');
                    extraHeaders += "x-nodetool-instance-proof: " + proof + "\r\n";
                }
                respBody = R"({"status":"ok"})";
            } else if (method == "GET" && path == "/trpc/timeline.get") {
                m_loadCount.fetch_add(1, std::memory_order_relaxed);
                respBody = R"({"result":{"data":{"id":"tl-1","projectId":"proj-srv","updatedAt":"2026-12-03T12:00:00.000Z","schemaVersion":2,"markers":[]}}})";
            } else if (method == "POST" && path == "/trpc/timeline.update") {
                m_saveCount.fetch_add(1, std::memory_order_relaxed);
                {
                    std::lock_guard lock(m_mutex);
                    m_lastSaveBody = Json::parse(reqBody, nullptr, false);
                }
                respBody = R"({"result":{"data":{"id":"tl-1","projectId":"proj-srv","updatedAt":"2026-12-03T12:00:05.000Z","schemaVersion":2,"replayed":false}}})";
            } else {
                status = 404;
                respBody = "{}";
            }

            const std::string connHeader = clientClose ? "Connection: close\r\n" : "Connection: keep-alive\r\n";
            const std::string response = "HTTP/1.1 " + std::to_string(status) + " OK\r\n" +
                                         "Content-Type: application/json\r\n" +
                                         "Content-Length: " + std::to_string(respBody.size()) + "\r\n" +
                                         extraHeaders + connHeader + "\r\n" + respBody;
            if (!sendAll(client, response) || clientClose) return;
        }
    }

    void serve(std::stop_token stop) {
        while (!stop.stop_requested()) {
            const int client = ::accept(m_fd, nullptr, nullptr);
            if (client < 0) return;
            if (stop.stop_requested()) {
                ::close(client);
                return;
            }
            m_workers.emplace_back([this, client](std::stop_token workerStop) {
                handleClient(client, workerStop);
                ::close(client);
            });
        }
    }

    std::string m_secret;
    bool m_validProof = true;
    int m_fd = -1;
    std::uint16_t m_port = 0;
    std::atomic<int> m_readyCount{0};
    std::atomic<int> m_loadCount{0};
    std::atomic<int> m_saveCount{0};
    mutable std::mutex m_mutex;
    Json m_lastSaveBody;
    std::vector<std::jthread> m_workers;
    std::jthread m_thread;
};

int spawnLockHolder(const fs::path& dir, const fs::path& ready, const fs::path& release,
                    const std::string& instanceId, pid_t& outPid) {
    std::vector<std::string> args = {
        NODETOOL_WRITER_LOCK_HELPER, "--hold", dir.string(), ready.string(), release.string(), instanceId,
    };
    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (auto& a : args) argv.push_back(a.data());
    argv.push_back(nullptr);
    return ::posix_spawn(&outPid, argv[0], nullptr, nullptr, argv.data(), environ);
}

void save(const Fixture& f) {
    auto opened = local::LocalDocuments::open(f.options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    CHECK(docs->backend() == "local");
    CHECK(docs->mode() == local::BackendMode::Local);
    CHECK(docs->holdsWriterLock());
    CHECK(docs->instanceId().size() == 32);

    auto loaded = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
    CHECK(loaded && loaded.value().revision.updatedAt == f.updatedAt);

    auto invalid = std::move(docs->save(SaveRequest{DocumentKind::Timeline, f.timelineId, "A", {f.updatedAt, 0}, bytes(body("x")), {}})).wait();
    CHECK(!invalid && invalid.error().code == Errc::Invalid);

    const auto start = Clock::now();
    auto a = std::move(docs->save(request(f, "a", f.updatedAt, "edit-a"))).wait();
    std::fprintf(stderr, "first save (with the write guest's start) %.0f ms\n",
                 std::chrono::duration<double, std::milli>(Clock::now() - start).count());
    CHECK(a && !a.value().replayed && !a.value().revision.updatedAt.empty() && !a.value().projectId.empty());
    if (!a) {
        std::fprintf(stderr, "save: %s\n", a.error().message.c_str());
        return;
    }
    const std::string r1 = a.value().revision.updatedAt;
    CHECK(std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait());
    CHECK(projectFile(f).find("edit-a") != std::string::npos);
    auto again = std::move(docs->save(request(f, "a", f.updatedAt, "edit-a"))).wait();
    CHECK(again && again.value().replayed && again.value().revision.updatedAt == r1);

    auto b = std::move(docs->save(request(f, "b", r1, "edit-b"))).wait();
    CHECK(b && !b.value().replayed);
    auto late = std::move(docs->save(request(f, "a", f.updatedAt, "edit-a"))).wait();
    CHECK(late && late.value().replayed && late.value().revision.updatedAt == r1);
    auto now = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
    CHECK(now && text(now.value().body).find("edit-b") != std::string::npos);
    CHECK(projectFile(f).find("edit-b") != std::string::npos);

    auto conflict = std::move(docs->save(request(f, "c", r1, "edit-c"))).wait();
    CHECK(!conflict && conflict.error().code == Errc::Conflict);
    if (!conflict && b) CHECK(conflict.error().subject == b.value().revision.updatedAt);

    // Shutdown releases writer.lock before another instance opens the folder.
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    CHECK(!docs->holdsWriterLock());

    DocumentGrants other = grants();
    other.writeDocuments.clear();
    auto readOnly = local::LocalDocuments::open(f.options, other);
    CHECK(readOnly.has_value());
    if (readOnly) {
        auto refused = std::move(readOnly.value()->save(request(f, "d", r1, "x"))).wait();
        CHECK(!refused && refused.error().code == Errc::NotGranted);
        CHECK(readOnly.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    }
}

void probe(const Fixture& f) {
    {
        FakeServer older("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{\"status\":\"ok\"}");
        CHECK(local::probeLocalServer(older.port(), std::chrono::milliseconds(500)) == local::ServerProbe::OlderServer);
        auto options = f.options;
        options.localServerPort = older.port();
        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            CHECK(opened.value()->mode() == local::BackendMode::Refused);
            CHECK(!opened.value()->holdsWriterLock());
            auto refused = std::move(opened.value()->save(request(f, "a", f.updatedAt, "x"))).wait();
            CHECK(!refused && refused.error().code == Errc::ServerOwnsFolder);
        }
    }
    {
        FakeServer current("HTTP/1.1 200 OK\r\nx-nodetool-change-log: 1\r\n\r\n{\"status\":\"ok\"}");
        CHECK(local::probeLocalServer(current.port(), std::chrono::milliseconds(500)) == local::ServerProbe::ChangeLogServer);
        auto options = f.options;
        options.localServerPort = current.port();
        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            auto saved = std::move(opened.value()->save(request(f, "a", f.updatedAt, "edit-a"))).wait();
            CHECK(saved.has_value());
        }
    }
    // Non-loopback URL must be refused by EgressPolicy::loopbackOnly.
    {
        const auto refused = local::internal::probeReady("http://example.com:8080", std::nullopt,
                                                         std::chrono::milliseconds(500));
        CHECK(refused.status == local::internal::ReadyStatus::NoServer);
    }
    // std::stop_token must cancel a hung /ready probe promptly.
    {
        FakeServer hung("", /*hangForever=*/true);
        std::stop_source stop;
        std::jthread canceller([&stop] {
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
            stop.request_stop();
        });
        const auto start = Clock::now();
        const auto res = local::internal::probeReady("http://127.0.0.1:" + std::to_string(hung.port()),
                                                     std::nullopt, std::chrono::milliseconds(5000),
                                                     stop.get_token());
        const auto elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - start).count();
        CHECK(res.status == local::internal::ReadyStatus::NoServer);
        CHECK(elapsedMs < 2000);
    }
    std::uint16_t closed = 0;
    {
        FakeServer gone("");
        closed = gone.port();
    }
    CHECK(local::probeLocalServer(closed, std::chrono::milliseconds(500)) == local::ServerProbe::NoServer);
}

void schema(const Fixture& f) {
    CHECK(local::hasLocalWriteSchema(f.database));
    sqlite3* db = nullptr;
    CHECK(sqlite3_open(f.database.string().c_str(), &db) == SQLITE_OK);
    CHECK(sqlite3_exec(db, "drop trigger change_log_timeline_sequences_update", nullptr, nullptr, nullptr) == SQLITE_OK);
    sqlite3_close(db);
    CHECK(!local::hasLocalWriteSchema(f.database));
    auto opened = local::LocalDocuments::open(f.options, grants());
    CHECK(opened.has_value());
    if (opened) {
        CHECK(opened.value()->mode() == local::BackendMode::Refused);
        CHECK(!opened.value()->holdsWriterLock());
        auto refused = std::move(opened.value()->save(request(f, "a", f.updatedAt, "x"))).wait();
        CHECK(!refused && refused.error().code == Errc::SchemaMismatch);
    }
}

void settings(const Fixture& f) {
    {
        auto opened = local::LocalDocuments::open(f.options, grants());
        CHECK(opened.has_value());
        if (!opened) return;
        CHECK(opened.value()->holdsWriterLock());
        auto call = opened.value()->writeCaller();
        auto empty = call("settings.toolRules", "{}", Priority::Interactive).wait();
        CHECK(empty && Json::parse(text(empty.value()))["alwaysAllow"].empty());
        auto set = call("settings.setToolRule", R"({"name":"web_fetch","rule":"always_allow"})", Priority::Interactive).wait();
        CHECK(set && Json::parse(text(set.value()))["alwaysAllow"] == Json::array({"web_fetch"}));
        auto bad = call("settings.setToolRule", R"({"name":"","rule":"always_allow"})", Priority::Interactive).wait();
        CHECK(!bad && bad.error().code == Errc::Invalid);
        auto listed = call("settings.list", "{}", Priority::Interactive).wait();
        CHECK(listed && Json::parse(text(listed.value()))["settings"].is_array());
    }
    auto reopened = local::LocalDocuments::open(f.options, grants());
    CHECK(reopened.has_value());
    if (!reopened) return;
    auto again = reopened.value()->writeCaller()("settings.toolRules", "{}", Priority::Interactive).wait();
    CHECK(again && Json::parse(text(again.value()))["alwaysAllow"] == Json::array({"web_fetch"}));
    sqlite3* raw = nullptr;
    CHECK(sqlite3_open_v2(f.database.string().c_str(), &raw, SQLITE_OPEN_READONLY, nullptr) == SQLITE_OK);
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    sqlite3_stmt* stmt = nullptr;
    CHECK(sqlite3_prepare_v2(db.get(),
                             "select value from nodetool_settings where user_id = 'u1' and key = 'tool_permissions.always_allow'",
                             -1, &stmt, nullptr) == SQLITE_OK);
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    CHECK(stmt && sqlite3_step(stmt) == SQLITE_ROW &&
          std::string(reinterpret_cast<const char*>(sqlite3_column_text(stmt, 0))) == R"(["web_fetch"])");  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text
}

void create(const Fixture& f) {
    local::LocalOptions options = f.options;
    options.database = f.dir / "data" / "first" / "nodetool.sqlite3";
    CHECK(!fs::exists(options.database));
    CHECK(local::LocalDocuments::open(options, grants()).error().code == Errc::NotFound);
    auto made = local::migrateDatabase(options);
    CHECK(made.has_value());
    if (!made) {
        std::fprintf(stderr, "migrate: %s\n", made.error().message.c_str());
        return;
    }
    CHECK(made.value() > 0);
    auto again = local::migrateDatabase(options);
    CHECK(again && again.value() == 0);
    auto opened = local::LocalDocuments::open(options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto set = opened.value()
                   ->writeCaller()("settings.setToolRule", R"({"name":"web_fetch","rule":"always_allow"})",
                                   Priority::Interactive)
                   .wait();
    CHECK(set && Json::parse(text(set.value()))["alwaysAllow"] == Json::array({"web_fetch"}));
}

void lockContention(const Fixture& f) {
    // 1. In-process contention: first writer holds writer.lock; second fails cleanly.
    {
        auto first = local::LocalDocuments::open(f.options, grants());
        CHECK(first.has_value());
        if (!first) return;
        CHECK(first.value()->holdsWriterLock());
        CHECK(first.value()->mode() == local::BackendMode::Local);

        auto second = local::LocalDocuments::open(f.options, grants());
        CHECK(!second.has_value());
        CHECK(second.error().code == Errc::Busy);
        CHECK(second.error().subject == "writer_locked");
        CHECK(second.error().retryable);

        auto migrateBusy = local::migrateDatabase(f.options);
        CHECK(!migrateBusy.has_value());
        CHECK(migrateBusy.error().code == Errc::Busy);

        CHECK(first.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        CHECK(!first.value()->holdsWriterLock());
    }

    // 2. Cross-process contention: child holds flock -> LocalDocuments::open refuses without touching SQLite.
    {
        const fs::path ready = f.dir / "holder.ready";
        const fs::path release = f.dir / "holder.release";
        pid_t child = -1;
        CHECK(spawnLockHolder(f.dir, ready, release, "other-native-app", child) == 0);
        CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));

        auto blocked = local::LocalDocuments::open(f.options, grants());
        CHECK(!blocked.has_value());
        CHECK(blocked.error().code == Errc::Busy);
        CHECK(blocked.error().subject == "writer_locked");
        CHECK(blocked.error().message.find("other-native-app") != std::string::npos);

        writeFile(release, "done");
        CHECK(waitChild(child) == 0);

        // Once child releases writer.lock, local open and save succeed cleanly.
        auto after = local::LocalDocuments::open(f.options, grants());
        CHECK(after.has_value());
        if (after) {
            CHECK(after.value()->holdsWriterLock());
            auto saved = std::move(after.value()->save(request(f, "a", f.updatedAt, "after-unlock"))).wait();
            CHECK(saved.has_value());
            CHECK(after.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        }
    }
}

void serverRoute(const Fixture& f) {
    // 1. Live server matching server.instance.json routes load/save over loopback and NEVER touches SQLite or writer.lock.
    {
        KeepAliveTrpcServer server{std::string(kInstanceSecret), /*validProof=*/true};
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)}, {"schema_version", "test"}});

        auto options = f.options;
        options.localServerPort = server.port();

        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (!opened) return;
        auto docs = std::move(opened).value();
        CHECK(docs->mode() == local::BackendMode::Server);
        CHECK(docs->backend() == "server");
        CHECK(!docs->holdsWriterLock());

        // Proves LocalDocuments did NOT acquire writer.lock.
        auto externalLock = WriterLock::acquire(f.dir, "external-check");
        CHECK(externalLock.has_value());
        if (externalLock) externalLock.value().release();

        // Local QuickJS writeCaller must refuse without opening SQLite.
        auto callerRefused = docs->writeCaller()("settings.list", "{}", Priority::Interactive).wait();
        CHECK(!callerRefused && callerRefused.error().code == Errc::ServerOwnsFolder);

        // Load routes over loopback to /trpc/timeline.get.
        auto loaded = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
        CHECK(loaded.has_value());
        CHECK(server.loadCount() == 1);

        // Save routes over loopback to /ready (HMAC proof) + /trpc/timeline.update.
        auto saved = std::move(docs->save(request(f, "a", f.updatedAt, "routed-to-server"))).wait();
        CHECK(saved.has_value());
        if (saved) {
            CHECK(saved.value().projectId == "proj-srv");
            CHECK(saved.value().revision.updatedAt == "2026-12-03T12:00:05.000Z");
        }
        CHECK(server.saveCount() == 1);
        CHECK(server.readyCount() >= 2);  // open() probe + identityWrite() proof
        const Json lastSave = server.lastSaveBody();
        CHECK(lastSave.is_object());
        if (lastSave.is_object()) {
            CHECK(lastSave.value("editingInstance", std::string{}) == std::string(docs->instanceId()));
            CHECK(lastSave.value("mutationId", std::string{}) == std::string(32, 'a'));
        }

        // SQLite DB must be completely untouched by the save!
        CHECK(queryInt(f.database, "select count(*) from document_mutations") == 0);
        CHECK(queryText(f.database, "select updated_at from timeline_sequences limit 1") == f.updatedAt);

        CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    }

    // 2. Auto-discovery via `port` field inside server.instance.json when localServerPort == 0.
    {
        KeepAliveTrpcServer server{std::string(kInstanceSecret), /*validProof=*/true};
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                            {"schema_version", "test"},
                                            {"port", server.port()}});

        auto options = f.options;
        options.localServerPort = 0;

        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            CHECK(opened.value()->mode() == local::BackendMode::Server);
            CHECK(opened.value()->backend() == "server");
            CHECK(!opened.value()->holdsWriterLock());
            CHECK(opened.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        }
    }

    // 3. Server answering /ready with WRONG HMAC proof must NOT be trusted for routing.
    {
        KeepAliveTrpcServer wrongServer{std::string(kInstanceSecret), /*validProof=*/false};
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)}, {"schema_version", "test"}});

        auto options = f.options;
        options.localServerPort = wrongServer.port();

        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            CHECK(opened.value()->mode() == local::BackendMode::Local);
            CHECK(opened.value()->holdsWriterLock());
            CHECK(wrongServer.saveCount() == 0);
            CHECK(opened.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        }
    }

    // 4. WriterOwner transition seam (Local -> Server -> Local) for T19.
    {
        KeepAliveTrpcServer server{std::string(kInstanceSecret), /*validProof=*/true};
        fs::remove(f.dir / "server.instance.json");

        auto ownerRes = local::internal::WriterOwner::open(f.options, grants(), std::string(32, 'f'));
        CHECK(ownerRes.has_value());
        if (ownerRes) {
            auto owner = std::move(ownerRes).value();
            CHECK(owner->mode() == local::BackendMode::Local);
            CHECK(owner->holdsWriterLock());

            // Switch Local -> Server: releases writer.lock before activating server backend.
            auto toSrv = owner->switchToServer("http://127.0.0.1:" + std::to_string(server.port()),
                                               std::string(kInstanceSecret),
                                               Clock::now() + std::chrono::seconds(5));
            CHECK(toSrv.has_value());
            CHECK(owner->mode() == local::BackendMode::Server);
            CHECK(!owner->holdsWriterLock());

            // External lock succeeds while in Server mode.
            auto ext = WriterLock::acquire(f.dir, "check-handoff");
            CHECK(ext.has_value());
            if (ext) ext.value().release();

            // Switch Server -> Local: re-acquires writer.lock.
            auto toLoc = owner->switchToLocal(Clock::now() + std::chrono::seconds(5));
            CHECK(toLoc.has_value());
            CHECK(owner->mode() == local::BackendMode::Local);
            CHECK(owner->holdsWriterLock());

            CHECK(owner->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
            CHECK(!owner->holdsWriterLock());
        }
    }
}

void staleInstance(const Fixture& f) {
    // Obtain a closed loopback port.
    std::uint16_t closedPort = 0;
    {
        FakeServer ephemeral("");
        closedPort = ephemeral.port();
    }
    writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                        {"schema_version", "test"},
                                        {"port", closedPort}});

    auto options = f.options;
    options.localServerPort = closedPort;

    auto opened = local::LocalDocuments::open(options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    CHECK(docs->mode() == local::BackendMode::Local);
    CHECK(docs->backend() == "local");
    CHECK(docs->holdsWriterLock());

    // Local save succeeds offline and writes to SQLite + project file.
    auto saved = std::move(docs->save(request(f, "a", f.updatedAt, "stale-fallback"))).wait();
    CHECK(saved.has_value());
    auto reloaded = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
    CHECK(reloaded && text(reloaded.value().body).find("stale-fallback") != std::string::npos);
    CHECK(queryInt(f.database, "select count(*) from document_mutations") == 1);
    CHECK(projectFile(f).find("stale-fallback") != std::string::npos);

    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    CHECK(!docs->holdsWriterLock());
}

} // namespace

int main(int argc, char** argv) try {
    const std::string which = argc > 1 ? argv[1] : "save";
    const Fixture f = makeFixture(which);
    if (which == "save") save(f);
    else if (which == "probe") probe(f);
    else if (which == "schema") schema(f);
    else if (which == "settings") settings(f);
    else if (which == "create") create(f);
    else if (which == "lock") lockContention(f);
    else if (which == "server_route") serverRoute(f);
    else if (which == "stale_instance") staleInstance(f);
    else {
        std::fprintf(stderr, "unknown test case: %s\n", which.c_str());
        ++failures;
    }
    fs::remove_all(f.dir);
    std::fprintf(stderr, "%s: %d failure(s)\n", which.c_str(), failures);
    return failures == 0 ? 0 : 1;
} catch (const std::exception& error) {
    std::fprintf(stderr, "unhandled exception: %s\n", error.what());
    return 1;
}
