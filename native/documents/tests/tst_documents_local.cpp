// Documents on the local Write lane and single-writer ownership routing:
//   tst_documents_local save            load, save, lost-reply replay, edit B survives, conflict, file, lock
//   tst_documents_local probe           nodetool_net /ready probe, stop_token cancel, loopback-only
//   tst_documents_local schema          a database without document_mutations keeps writes off
//   tst_documents_local settings        a tool rule written through the write instance survives a reopen
//   tst_documents_local create          migrateDatabase makes a new database that opens with local writes on
//   tst_documents_local lock            single-writer contention (in-process & cross-process) refuses SQLite writes
//   tst_documents_local server_route    live server matching server.instance.json routes over loopback without SQLite
//   tst_documents_local stale_instance  stale server.instance.json falls back cleanly to offline writer.lock mode
#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include "identity_write.h"
#include "server_probe.h"
#include "test_platform.h"
#include "writer_owner.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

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
#include <memory>
#include <mutex>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

namespace {

namespace fs = std::filesystem;
namespace tp = nodetool::documents::test_platform;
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
    tp::chmodOwnerOnly(file);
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

int runFixtureScript(const fs::path& database, const fs::path& folder, const fs::path& stdoutFile) {
    auto child = tp::spawnProcess(
        {NODETOOL_NODE_EXECUTABLE, NODETOOL_WRITE_FIXTURE_SCRIPT, tp::pathToUtf8(database), tp::pathToUtf8(folder), "u1"},
        stdoutFile);
    if (!child) return -1;
    return child->wait();
}

Fixture makeFixture(const std::string& tag) {
    Fixture f;
    f.dir = fs::temp_directory_path() / ("documents-local-" + tag + "-" + std::to_string(tp::currentPid()));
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
    const std::string utf8 = tp::pathToUtf8(database);
    if (sqlite3_open_v2(utf8.c_str(), &raw, SQLITE_OPEN_READONLY, nullptr) != SQLITE_OK) return -1;
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db.get(), sql, -1, &stmt, nullptr) != SQLITE_OK) return -1;
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    return sqlite3_step(stmt) == SQLITE_ROW ? sqlite3_column_int(stmt, 0) : -1;
}

std::string queryText(const fs::path& database, const char* sql) {
    sqlite3* raw = nullptr;
    const std::string utf8 = tp::pathToUtf8(database);
    if (sqlite3_open_v2(utf8.c_str(), &raw, SQLITE_OPEN_READONLY, nullptr) != SQLITE_OK) return {};
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db.get(), sql, -1, &stmt, nullptr) != SQLITE_OK) return {};
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    if (sqlite3_step(stmt) != SQLITE_ROW) return {};
    const auto* rawText = sqlite3_column_text(stmt, 0);
    return rawText ? std::string(reinterpret_cast<const char*>(rawText)) : std::string{};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text
}

// Answers each connection on a loopback port with `reply` until stopped.
// Thread-safe: State is shared weakly with the accept thread (no raw `this` capture).
class FakeServer {
public:
    // Shared between FakeServer and its accept thread via weak_ptr<State>.
    struct State {
        State(std::string replyText, bool hang) : reply(std::move(replyText)), hangForever(hang) {}
        const std::string reply;
        const bool hangForever = false;
        tp::ScopedSocket listen;
        std::uint16_t port = 0;
        std::atomic<bool> stop{false};

        static void run(std::weak_ptr<State> weakState) {
            for (;;) {
                auto state = weakState.lock();
                if (!state || state->stop.load(std::memory_order_acquire)) return;
                const int rc = tp::pollReadable(state->listen.get(), 20);
                if (rc <= 0) continue;
                tp::ScopedSocket client(::accept(state->listen.get(), nullptr, nullptr));
                if (!client.valid()) continue;
                if (state->stop.load(std::memory_order_acquire)) return;
                tp::configureSocketNoSigpipe(client.get());
                std::array<char, 1024> in{};
                (void)tp::recvChunk(client.get(), in.data(), in.size());
                if (state->hangForever) {
                    while (!state->stop.load(std::memory_order_acquire)) {
                        std::this_thread::sleep_for(std::chrono::milliseconds(5));
                    }
                } else {
                    (void)tp::sendAll(client.get(), state->reply);
                }
            }
        }
    };

    explicit FakeServer(std::string reply, bool hangForever = false)
        : m_state(std::make_shared<State>(std::move(reply), hangForever)) {
        m_state->listen = tp::ScopedSocket(::socket(AF_INET, SOCK_STREAM, 0));
        if (!m_state->listen.valid()) return;
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (::bind(m_state->listen.get(), reinterpret_cast<const sockaddr*>(&address), sizeof address) != 0) return;  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        socklen_t size = sizeof address;
        if (::getsockname(m_state->listen.get(), reinterpret_cast<sockaddr*>(&address), &size) != 0) return;  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        m_state->port = ntohs(address.sin_port);
        if (::listen(m_state->listen.get(), 4) != 0) return;
        std::weak_ptr<State> weakState = m_state;
        m_thread = std::jthread([weakState](std::stop_token) { State::run(weakState); });
    }
    FakeServer(const FakeServer&) = delete;
    FakeServer& operator=(const FakeServer&) = delete;
    ~FakeServer() {
        m_state->stop.store(true, std::memory_order_release);
        if (m_thread.joinable()) m_thread.join();
        m_state->listen.reset();
    }
    std::uint16_t port() const { return m_state->port; }

private:
    // Shared weakly with the accept thread.
    std::shared_ptr<State> m_state;
    std::jthread m_thread;
};

// Keep-alive HTTP/1.1 loopback server implementing /ready HMAC proof + tRPC timeline get/update.
// Thread-safe: State is shared weakly with accept and per-client worker threads (no raw `this` capture).
class KeepAliveTrpcServer {
public:
    // Shared between KeepAliveTrpcServer and its worker threads via weak_ptr<State>.
    struct State {
        State(std::string secretKey, bool validProofFlag, std::string dbPath)
            : secret(std::move(secretKey)), validProof(validProofFlag), readyDbPath(std::move(dbPath)) {}

        const std::string secret;
        const bool validProof = true;
        const std::string readyDbPath;
        tp::ScopedSocket listen;
        std::uint16_t port = 0;
        std::atomic<bool> stop{false};
        std::atomic<int> readyCount{0};
        std::atomic<int> loadCount{0};
        std::atomic<int> saveCount{0};
        mutable std::mutex mutex;
        Json lastSaveBody;                 // guarded by mutex
        std::vector<std::jthread> workers; // guarded by mutex

        void handleClient(tp::ScopedSocket client) {
            std::string buf;
            while (!stop.load(std::memory_order_acquire)) {
                while (buf.find("\r\n\r\n") == std::string::npos) {
                    const int rc = tp::pollReadable(client.get(), 20);
                    if (rc == 0) {
                        if (stop.load(std::memory_order_acquire)) return;
                        continue;
                    }
                    if (rc < 0) return;
                    std::array<char, 4096> chunk{};
                    const auto n = tp::recvChunk(client.get(), chunk.data(), chunk.size());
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
                    const std::string_view line = std::string_view(headerBlock).substr(
                        pos, next == std::string::npos ? std::string::npos : next - pos);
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
                    const int rc = tp::pollReadable(client.get(), 20);
                    if (rc == 0) {
                        if (stop.load(std::memory_order_acquire)) return;
                        continue;
                    }
                    if (rc < 0) return;
                    std::array<char, 4096> chunk{};
                    const auto n = tp::recvChunk(client.get(), chunk.data(), chunk.size());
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
                    readyCount.fetch_add(1, std::memory_order_relaxed);
                    if (!nonce.empty() && !secret.empty()) {
                        const std::string proof = validProof
                                                      ? server::internal::hmacSha256Hex(secret, nonce)
                                                      : std::string(64, '0');
                        extraHeaders += "x-nodetool-instance-proof: " + proof + "\r\n";
                    }
                    Json readyPayload{{"status", "ok"}};
                    if (!readyDbPath.empty()) {
                        readyPayload["db_path"] = readyDbPath;
                    }
                    respBody = readyPayload.dump();
                } else if (method == "GET" && path == "/trpc/timeline.get") {
                    loadCount.fetch_add(1, std::memory_order_relaxed);
                    respBody = R"({"result":{"data":{"id":"tl-1","projectId":"proj-srv","updatedAt":"2026-12-03T12:00:00.000Z","schemaVersion":2,"markers":[]}}})";
                } else if (method == "POST" && path == "/trpc/timeline.update") {
                    saveCount.fetch_add(1, std::memory_order_relaxed);
                    {
                        std::lock_guard lock(mutex);
                        lastSaveBody = Json::parse(reqBody, nullptr, false);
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
                if (!tp::sendAll(client.get(), response) || clientClose) return;
            }
        }

        static void serve(std::weak_ptr<State> weakState) {
            for (;;) {
                auto state = weakState.lock();
                if (!state || state->stop.load(std::memory_order_acquire)) return;
                const int rc = tp::pollReadable(state->listen.get(), 20);
                if (rc <= 0) continue;
                tp::ScopedSocket client(::accept(state->listen.get(), nullptr, nullptr));
                if (!client.valid()) continue;
                tp::configureSocketNoSigpipe(client.get());
                std::lock_guard lock(state->mutex);
                if (state->stop.load(std::memory_order_acquire)) return;
                state->workers.emplace_back([weakState, fd = std::move(client)](std::stop_token) mutable {
                    if (auto live = weakState.lock()) {
                        live->handleClient(std::move(fd));
                    }
                });
            }
        }
    };

    explicit KeepAliveTrpcServer(std::string secret, bool validProof = true, std::string readyDbPath = {})
        : m_state(std::make_shared<State>(std::move(secret), validProof, std::move(readyDbPath))) {
        m_state->listen = tp::ScopedSocket(::socket(AF_INET, SOCK_STREAM, 0));
        if (!m_state->listen.valid()) return;
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (::bind(m_state->listen.get(), reinterpret_cast<const sockaddr*>(&address), sizeof address) != 0) return;  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        socklen_t size = sizeof address;
        if (::getsockname(m_state->listen.get(), reinterpret_cast<sockaddr*>(&address), &size) != 0) return;  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        m_state->port = ntohs(address.sin_port);
        if (::listen(m_state->listen.get(), 8) != 0) return;
        std::weak_ptr<State> weakState = m_state;
        m_thread = std::jthread([weakState](std::stop_token) { State::serve(weakState); });
    }

    KeepAliveTrpcServer(const KeepAliveTrpcServer&) = delete;
    KeepAliveTrpcServer& operator=(const KeepAliveTrpcServer&) = delete;

    ~KeepAliveTrpcServer() {
        m_state->stop.store(true, std::memory_order_release);
        if (m_thread.joinable()) m_thread.join();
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

    std::uint16_t port() const noexcept { return m_state->port; }
    int readyCount() const noexcept { return m_state->readyCount.load(std::memory_order_acquire); }
    int loadCount() const noexcept { return m_state->loadCount.load(std::memory_order_acquire); }
    int saveCount() const noexcept { return m_state->saveCount.load(std::memory_order_acquire); }
    Json lastSaveBody() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->lastSaveBody;
    }

private:
    // Shared weakly with accept and client worker threads.
    std::shared_ptr<State> m_state;
    std::jthread m_thread;
};

std::optional<tp::ChildProcess> spawnLockHolder(const fs::path& dir, const fs::path& ready, const fs::path& release,
                                                const std::string& instanceId) {
    return tp::spawnProcess({NODETOOL_WRITER_LOCK_HELPER, "--hold", tp::pathToUtf8(dir), tp::pathToUtf8(ready),
                             tp::pathToUtf8(release), instanceId});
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
        FakeServer other("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{\"status\":\"ok\"}");
        CHECK(local::probeLocalServer(other.port(), std::chrono::milliseconds(500)) == local::ServerProbe::Ready);
        auto options = f.options;
        options.localServerPort = other.port();
        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            // Without a matching server.instance.json proof, an unrelated server does not own this folder.
            CHECK(opened.value()->mode() == local::BackendMode::Local);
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

template<class T>
concept HasRequireSingleWriterField = requires(T opts) { opts.requireSingleWriter; };

void schema(const Fixture& f) {
    CHECK(local::hasLocalWriteSchema(f.database));
    // E-20: non-ASCII UTF-8 path must open cleanly in hasLocalWriteSchema.
    {
        const fs::path utf8Dir = f.dir / fs::path(u8"caf\u00e9-utf8");
        fs::create_directories(utf8Dir);
        const fs::path utf8Db = utf8Dir / "nodetool.sqlite3";
        fs::copy_file(f.database, utf8Db, fs::copy_options::overwrite_existing);
        CHECK(local::hasLocalWriteSchema(utf8Db));
    }
    // E-16: pre-left_file_json schema (20261207_000001) must be rejected before enabling local writes.
    {
        const fs::path legacyDb = f.dir / "legacy-no-left-file.sqlite3";
        fs::copy_file(f.database, legacyDb, fs::copy_options::overwrite_existing);
        sqlite3* db = nullptr;
        CHECK(sqlite3_open(tp::pathToUtf8(legacyDb).c_str(), &db) == SQLITE_OK);
        CHECK(sqlite3_exec(db, "drop table document_mutations", nullptr, nullptr, nullptr) == SQLITE_OK);
        CHECK(sqlite3_exec(db,
                           "create table document_mutations ("
                           "id text primary key not null, "
                           "kind text not null, "
                           "document_id text not null, "
                           "mutation_id text not null, "
                           "result_updated_at text not null, "
                           "schema_version integer not null, "
                           "stripped_json text not null, "
                           "created_at text not null)",
                           nullptr, nullptr, nullptr) == SQLITE_OK);
        sqlite3_close(db);
        CHECK(!local::hasLocalWriteSchema(legacyDb));
        auto opts = f.options;
        opts.database = legacyDb;
        auto opened = local::LocalDocuments::open(opts, grants());
        CHECK(opened.has_value());
        if (opened) {
            CHECK(opened.value()->mode() == local::BackendMode::Refused);
            CHECK(!opened.value()->holdsWriterLock());
            auto refused = std::move(opened.value()->save(request(f, "a", f.updatedAt, "x"))).wait();
            CHECK(!refused && refused.error().code == Errc::SchemaMismatch);
        }
    }
    sqlite3* db = nullptr;
    CHECK(sqlite3_open(tp::pathToUtf8(f.database).c_str(), &db) == SQLITE_OK);
    CHECK(sqlite3_exec(db, "drop table document_mutations", nullptr, nullptr, nullptr) == SQLITE_OK);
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
    CHECK(sqlite3_open_v2(tp::pathToUtf8(f.database).c_str(), &raw, SQLITE_OPEN_READONLY, nullptr) == SQLITE_OK);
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
    // E-6: production single-writer opt-out must not exist on LocalOptions, and WriteLane rejects unlocked WriterLock.
    CHECK(!HasRequireSingleWriterField<local::LocalOptions>);
    {
        local::WriteLaneOptions laneOpts{f.options.writeBytecode, f.options.writeManifest, f.database,
                                         "u1",                    f.options.writeHeapBytes, f.options.projectFolders};
        auto unlocked = local::WriteLane::open(std::move(laneOpts), WriterLock{});
        CHECK(!unlocked.has_value());
        CHECK(unlocked.error().code == Errc::Invalid);
    }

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

    // 2. Cross-process contention: child holds OS lock -> LocalDocuments::open refuses without touching SQLite.
    {
        const fs::path ready = f.dir / "holder.ready";
        const fs::path release = f.dir / "holder.release";
        auto child = spawnLockHolder(f.dir, ready, release, "other-native-app");
        CHECK(child.has_value());
        if (!child) return;
        CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));

        auto blocked = local::LocalDocuments::open(f.options, grants());
        CHECK(!blocked.has_value());
        CHECK(blocked.error().code == Errc::Busy);
        CHECK(blocked.error().subject == "writer_locked");
        CHECK(blocked.error().retryable);
        CHECK(blocked.error().message.find("data folder is locked by another writer") != std::string::npos);
#ifndef _WIN32
        CHECK(blocked.error().message.find("other-native-app") != std::string::npos);
#endif

        writeFile(release, "done");
        CHECK(child->wait() == 0);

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
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                            {"schema_version", "test"},
                                            {"dbPath", tp::pathToUtf8(f.database)}});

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
                                            {"port", server.port()},
                                            {"dbPath", tp::pathToUtf8(f.database)}});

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
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                            {"schema_version", "test"},
                                            {"dbPath", tp::pathToUtf8(f.database)}});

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

        // FE-4: requireInitialServer refuses mismatched servers immediately without acquiring writer.lock.
        auto strictOptions = options;
        strictOptions.requireInitialServer = true;
        auto strictOpened = local::LocalDocuments::open(strictOptions, grants());
        CHECK(!strictOpened);
        CHECK(strictOpened.error().code == Errc::WrongServer);
        auto lockAfterStrict = WriterLock::acquire(f.dir, "check-no-lock-after-strict");
        CHECK(lockAfterStrict.has_value());
        if (lockAfterStrict) lockAfterStrict.value().release();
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
    // 5. E-2: fallback to baseUrl/port in server.instance.json when configured port answers with another instance.
    {
        KeepAliveTrpcServer wrongServer{std::string(kInstanceSecret), /*validProof=*/false};
        KeepAliveTrpcServer realServer{std::string(kInstanceSecret), /*validProof=*/true};
        const std::string realBaseUrl = "http://127.0.0.1:" + std::to_string(realServer.port());
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                            {"schema_version", "test"},
                                            {"baseUrl", realBaseUrl},
                                            {"port", realServer.port()},
                                            {"dbPath", tp::pathToUtf8(f.database)}});

        auto options = f.options;
        options.localServerPort = wrongServer.port();
        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            CHECK(opened.value()->mode() == local::BackendMode::Server);
            CHECK(!opened.value()->holdsWriterLock());
            auto saved = std::move(opened.value()->save(request(f, "a", f.updatedAt, "fallback-edit"))).wait();
            CHECK(saved.has_value());
            CHECK(realServer.saveCount() == 1);
            CHECK(wrongServer.saveCount() == 0);
            CHECK(opened.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        }
    }

    // 6. E-2: baseUrl discovery when localServerBaseUrl is empty and localServerPort == 0.
    {
        KeepAliveTrpcServer realServer{std::string(kInstanceSecret), /*validProof=*/true};
        const std::string realBaseUrl = "http://127.0.0.1:" + std::to_string(realServer.port());
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                            {"schema_version", "test"},
                                            {"baseUrl", realBaseUrl},
                                            {"dbPath", tp::pathToUtf8(f.database)}});
        auto options = f.options;
        options.localServerPort = 0;
        options.localServerBaseUrl.clear();
        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            CHECK(opened.value()->mode() == local::BackendMode::Server);
            CHECK(!opened.value()->holdsWriterLock());
            CHECK(opened.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        }
    }

    // 7. E-3: dbPath verification (server.instance.json dbPath mismatch, /ready db_path mismatch, and symlinked DB).
    {
        std::error_code ec;
        const fs::path canonicalDb = fs::weakly_canonical(f.database, ec);
        const fs::path otherDb = f.dir / "other-folder.sqlite3";

        // 7a. server.instance.json dbPath points to a different SQLite file -> must NOT route to server.
        {
            KeepAliveTrpcServer otherServer{std::string(kInstanceSecret), /*validProof=*/true};
            writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                                {"schema_version", "test"},
                                                {"port", otherServer.port()},
                                                {"dbPath", otherDb.string()}});
            auto options = f.options;
            options.localServerPort = otherServer.port();
            auto opened = local::LocalDocuments::open(options, grants());
            CHECK(opened.has_value());
            if (opened) {
                CHECK(opened.value()->mode() == local::BackendMode::Local);
                CHECK(opened.value()->holdsWriterLock());
                CHECK(opened.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
            }
        }

        // 7b. /ready JSON body "db_path" points to a different SQLite file -> must NOT route to server.
        {
            KeepAliveTrpcServer otherReadyServer{std::string(kInstanceSecret), /*validProof=*/true, otherDb.string()};
            writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                                {"schema_version", "test"},
                                                {"port", otherReadyServer.port()}});
            auto options = f.options;
            options.localServerPort = otherReadyServer.port();
            auto opened = local::LocalDocuments::open(options, grants());
            CHECK(opened.has_value());
            if (opened) {
                CHECK(opened.value()->mode() == local::BackendMode::Local);
                CHECK(opened.value()->holdsWriterLock());
                CHECK(opened.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
            }
        }

        // 7c. Matching canonical dbPath via symlinked DB path resolves server.instance.json from canonical parent dir!
        {
            KeepAliveTrpcServer realServer{std::string(kInstanceSecret), /*validProof=*/true, canonicalDb.string()};
            writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                                {"schema_version", "test"},
                                                {"port", realServer.port()},
                                                {"dbPath", canonicalDb.string()}});
            const fs::path aliasDir = f.dir / "symlink-view";
            fs::create_directories(aliasDir);
            const fs::path linkedDb = aliasDir / "linked.sqlite3";
            fs::create_symlink(f.database, linkedDb, ec);
            CHECK(!ec);
            auto options = f.options;
            options.database = linkedDb;
            options.localServerPort = 0;
            auto opened = local::LocalDocuments::open(options, grants());
            CHECK(opened.has_value());
            if (opened) {
                CHECK(opened.value()->mode() == local::BackendMode::Server);
                CHECK(!opened.value()->holdsWriterLock());
                CHECK(opened.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
            }
        }

        // 7d. FC-2: valid HMAC proof but NO dbPath in server.instance.json AND NO db_path in /ready ->
        // must return OtherServer and fall back to offline SQLite.
        {
            KeepAliveTrpcServer noDbPathServer{std::string(kInstanceSecret), /*validProof=*/true};
            writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                                {"schema_version", "test"},
                                                {"port", noDbPathServer.port()}});
            local::internal::ServerInstanceInfo info;
            info.secret = std::string(kInstanceSecret);
            const auto probe = local::internal::probeReady(
                "http://127.0.0.1:" + std::to_string(noDbPathServer.port()), info, std::chrono::seconds(2), {},
                nullptr, f.database);
            CHECK(probe.status == local::internal::ReadyStatus::OtherServer);

            auto options = f.options;
            options.localServerPort = noDbPathServer.port();
            auto opened = local::LocalDocuments::open(options, grants());
            CHECK(opened.has_value());
            if (opened) {
                CHECK(opened.value()->mode() == local::BackendMode::Local);
                CHECK(opened.value()->holdsWriterLock());
                CHECK(noDbPathServer.saveCount() == 0);
                CHECK(opened.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
            }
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
    const tp::WsaGuard wsa;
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
