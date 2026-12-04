// Live Local <-> Server single-writer ownership transition, idempotent replay,
// concurrent flapping, mid-transition shutdown, and crash-recovery tests for T19:
//   tst_writer_transitions local_to_server_handoff
//   tst_writer_transitions local_to_server_auto_poll
//   tst_writer_transitions server_to_local_clean_stop
//   tst_writer_transitions server_to_local_commit_drop
//   tst_writer_transitions server_to_local_uncommitted_drop
//   tst_writer_transitions bidirectional_flap_concurrent
//   tst_writer_transitions shutdown_mid_transition
//   tst_writer_transitions crash_recovery_exit
#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include "identity_write.h"
#include "test_platform.h"
#include "write_lane.h"
#include "writer_owner.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iterator>
#include <memory>
#include <mutex>
#include <optional>
#include <sstream>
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
constexpr std::string_view kInstanceSecret2 = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

std::atomic<int> gFailures{0};
#define CHECK(cond)                                                                       \
    do {                                                                                  \
        if (!(cond)) {                                                                    \
            gFailures.fetch_add(1, std::memory_order_relaxed);                            \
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
    const fs::path tmp = dir / "server.instance.json.tmp";
    const fs::path file = dir / "server.instance.json";
    writeFile(tmp, payload.dump());
    tp::chmodOwnerOnly(tmp);
    std::error_code ec;
    fs::rename(tmp, file, ec);
    if (ec) {
        writeFile(file, payload.dump());
        tp::chmodOwnerOnly(file);
    }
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

template<class Pred> bool waitUntil(Pred&& pred, std::chrono::milliseconds timeout) {
    const auto deadline = Clock::now() + timeout;
    while (Clock::now() < deadline) {
        if (pred()) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return pred();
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
        out.push_back(encoded[i] == '+' ? ' ' : encoded[i]);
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

std::string makeMutationId(std::uint64_t high, std::uint64_t low) {
    std::ostringstream oss;
    oss << std::hex << std::setfill('0') << std::setw(16) << high << std::setw(16) << low;
    return oss.str();
}

struct TimelineRow {
    std::string id;
    std::string updatedAt;
};

struct Fixture {
    fs::path dir;
    fs::path database;
    fs::path folder;
    std::string timelineId;
    std::string updatedAt;
    std::vector<TimelineRow> timelines;
    local::LocalOptions options;
};

int runFixtureScript(const fs::path& database, const fs::path& folder, int timelineCount, const fs::path& stdoutFile) {
    auto child = tp::spawnProcess({NODETOOL_NODE_EXECUTABLE, NODETOOL_WRITE_FIXTURE_SCRIPT, tp::pathToUtf8(database),
                                   tp::pathToUtf8(folder), "u1", std::to_string(timelineCount)},
                                  stdoutFile);
    if (!child) return -1;
    return child->wait();
}

Fixture makeFixture(const std::string& tag, int timelineCount = 1) {
    Fixture f;
    f.dir = fs::temp_directory_path() / ("documents-transitions-" + tag + "-" + std::to_string(tp::currentPid()));
    fs::remove_all(f.dir);
    fs::create_directories(f.dir);
    f.database = f.dir / "nodetool.sqlite3";
    f.folder = f.dir / "project";
    const fs::path out = f.dir / "fixture.json";
    CHECK(runFixtureScript(f.database, f.folder, timelineCount, out) == 0);
    const auto made = Json::parse(readText(out));
    f.timelineId = made.at("timelineId");
    f.updatedAt = made.at("updatedAt");
    for (const auto& item : made.at("timelines")) {
        f.timelines.push_back(TimelineRow{item.at("id"), item.at("updatedAt")});
    }
    const fs::path modules = NODETOOL_DOCUMENTS_MODULE_DIR;
    const std::string b = readText(modules / "documents.bin");
    f.options.database = f.database;
    f.options.writeBytecode.assign(b.begin(), b.end());
    f.options.writeManifest = readText(modules / "documents.manifest.json");
    f.options.projectFolders = {f.folder};
    f.options.pollInterval = std::chrono::milliseconds(0);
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

SaveRequest makeSave(const std::string& timelineId, const std::string& mutationId, const std::string& baseUpdatedAt,
                     const std::string& label) {
    return SaveRequest{DocumentKind::Timeline, timelineId, mutationId, {baseUpdatedAt, 0}, bytes(body(label)), {}};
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

enum class PostFault : std::uint8_t {
    None,
    CommitThenDrop,    // Commit via WriteLane, then close socket + stop server without replying
    DropBeforeCommit,  // Close socket + stop server BEFORE touching SQLite
    HangAndFailReady,  // Return 503 on /ready and hold the POST socket open until server stops
};

// Real SQLite-backed loopback tRPC server used to test genuine Local <-> Server handoffs,
// writer.lock exclusivity, and document_mutations idempotency across the process boundary.
// Lazily acquires writer.lock + opens its own WriteLane on the first tRPC call, proving
// LocalDocuments already closed SQLite and released writer.lock before routing to the server.
// Thread-safe: State is shared weakly with accept and client worker threads (no raw `this` capture).
class SqliteTrpcServer {
public:
    // Shared between SqliteTrpcServer and its accept/client worker threads via weak_ptr<State>.
    struct State {
        State(const Fixture& fixture, std::string secretKey, bool acquireLock)
            : dir(fixture.dir), database(fixture.database), writeBytecode(fixture.options.writeBytecode),
              writeManifest(fixture.options.writeManifest), writeHeapBytes(fixture.options.writeHeapBytes),
              projectFolders(fixture.options.projectFolders), acquireWriterLockOnFirstTrpc(acquireLock),
              secret(std::move(secretKey)) {}

        const fs::path dir;
        const fs::path database;
        const std::vector<std::uint8_t> writeBytecode;
        const std::string writeManifest;
        const std::size_t writeHeapBytes = std::size_t(512) << 20U;
        const std::vector<fs::path> projectFolders;
        const bool acquireWriterLockOnFirstTrpc = true;
        std::uint16_t port = 0;

        std::atomic<bool> stopped{false};
        std::atomic<bool> stopAccept{false};
        std::atomic<bool> acceptClosed{false};
        std::atomic<bool> stopWorkers{false};
        std::atomic<bool> readyFailing{false};
        std::atomic<bool> hungPostReached{false};
        std::atomic<int> postDelayMs{0};
        std::atomic<int> readyCount{0};
        std::atomic<int> loadCount{0};
        std::atomic<int> saveCount{0};
        std::atomic<int> lockAcquireFailures{0};

        std::mutex hangMutex;
        std::condition_variable hangCv;

        mutable std::mutex mutex;
        std::string secret;                         // guarded by mutex
        PostFault nextFault = PostFault::None;      // guarded by mutex
        std::string lastCommittedUpdatedAt;         // guarded by mutex
        std::shared_ptr<local::WriteLane> lane;     // guarded by mutex
        std::vector<std::jthread> workers;          // guarded by mutex

        bool recvSome(tp::SocketHandle fd, std::string& buf) const {
            while (!stopWorkers.load(std::memory_order_acquire)) {
                const int rc = tp::pollReadable(fd, 20);
                if (rc == 0) continue;
                if (rc < 0) return false;
                std::array<char, 8192> chunk{};
                const auto n = tp::recvChunk(fd, chunk.data(), chunk.size());
                if (n <= 0) return false;
                buf.append(chunk.data(), static_cast<std::size_t>(n));
                return true;
            }
            return false;
        }

        void releaseLane() {
            std::shared_ptr<local::WriteLane> ownedLane;
            {
                std::lock_guard lock(mutex);
                ownedLane = std::exchange(lane, nullptr);
            }
            if (ownedLane) {
                (void)ownedLane->drainAndShutdown(Clock::now() + std::chrono::seconds(60));
            }
        }

        std::shared_ptr<local::WriteLane> ensureLane() {
            std::lock_guard lock(mutex);
            if (lane) return lane;
            if (stopWorkers.load(std::memory_order_acquire)) return nullptr;
            auto acquired = WriterLock::acquire(dir, "test-sqlite-server");
            if (!acquired) {
                if (acquireWriterLockOnFirstTrpc) {
                    lockAcquireFailures.fetch_add(1, std::memory_order_relaxed);
                }
                return nullptr;
            }
            local::WriteLaneOptions laneOpts{writeBytecode, writeManifest, database,
                                             "u1",          writeHeapBytes, projectFolders, {}};
            auto opened = local::WriteLane::open(std::move(laneOpts), std::move(acquired).value());
            if (!opened) return nullptr;
            lane = std::shared_ptr<local::WriteLane>(std::move(opened).value());
            return lane;
        }

        void closeListenerBeforeDrop() {
            readyFailing.store(true, std::memory_order_release);
            stopAccept.store(true, std::memory_order_release);
            // Wait briefly for acceptLoop to close the listening socket so the client's
            // immediate failover /ready probe observes ECONNREFUSED rather than stale 200 OK.
            std::unique_lock lock(hangMutex);
            (void)hangCv.wait_for(lock, std::chrono::milliseconds(500),
                                  [this] { return acceptClosed.load(std::memory_order_acquire); });
        }

        static void acceptLoop(std::weak_ptr<State> weakState, tp::ScopedSocket listenFd) {
            for (;;) {
                auto state = weakState.lock();
                if (!state || state->stopAccept.load(std::memory_order_acquire)) break;
                const int rc = tp::pollReadable(listenFd.get(), 5);
                if (rc <= 0) continue;
                tp::ScopedSocket client(::accept(listenFd.get(), nullptr, nullptr));
                if (!client.valid()) continue;
                tp::configureSocketNoSigpipe(client.get());
                std::lock_guard lock(state->mutex);
                if (state->stopWorkers.load(std::memory_order_acquire)) break;
                state->workers.emplace_back([weakState, fd = std::move(client)](std::stop_token) mutable {
                    if (auto live = weakState.lock()) {
                        live->handleClient(std::move(fd));
                    }
                });
            }
            listenFd.reset();
            if (auto state = weakState.lock()) {
                {
                    std::lock_guard lock(state->hangMutex);
                    state->acceptClosed.store(true, std::memory_order_release);
                }
                state->hangCv.notify_all();
            }
        }

        void handleClient(tp::ScopedSocket client) {
            std::string buf;
            while (!stopWorkers.load(std::memory_order_acquire)) {
                auto headerEnd = buf.find("\r\n\r\n");
                while (headerEnd == std::string::npos) {
                    if (!recvSome(client.get(), buf)) return;
                    headerEnd = buf.find("\r\n\r\n");
                }
                const std::string headerBlock = buf.substr(0, headerEnd);
                buf.erase(0, headerEnd + 4);

                const std::size_t lineEnd = headerBlock.find("\r\n");
                const std::string reqLine = trimAscii(headerBlock.substr(0, lineEnd));
                const std::size_t sp1 = reqLine.find(' ');
                const std::size_t sp2 = sp1 == std::string::npos ? std::string::npos : reqLine.find(' ', sp1 + 1);
                if (sp1 == std::string::npos || sp2 == std::string::npos) return;
                const std::string method = reqLine.substr(0, sp1);
                const std::string target = reqLine.substr(sp1 + 1, sp2 - sp1 - 1);

                std::size_t contentLength = 0;
                std::string nonce;
                bool clientClose = false;
                if (lineEnd != std::string::npos) {
                    std::size_t pos = lineEnd + 2;
                    while (pos < headerBlock.size()) {
                        const std::size_t next = headerBlock.find("\r\n", pos);
                        const std::string_view line = std::string_view(headerBlock).substr(
                            pos, next == std::string::npos ? std::string::npos : next - pos);
                        if (const std::size_t colon = line.find(':'); colon != std::string_view::npos) {
                            const std::string name = toLowerAscii(trimAscii(line.substr(0, colon)));
                            const std::string value = trimAscii(line.substr(colon + 1));
                            if (name == "content-length") {
                                std::size_t parsed = 0;
                                const auto res = std::from_chars(value.data(), value.data() + value.size(), parsed);
                                if (res.ec == std::errc{}) contentLength = parsed;
                            } else if (name == "x-nodetool-instance-nonce") {
                                nonce = value;
                            } else if (name == "connection" && toLowerAscii(value) == "close") {
                                clientClose = true;
                            }
                        }
                        if (next == std::string::npos) break;
                        pos = next + 2;
                    }
                }

                while (buf.size() < contentLength) {
                    if (!recvSome(client.get(), buf)) return;
                }
                const std::string reqBody = buf.substr(0, contentLength);
                buf.erase(0, contentLength);

                const std::string path = target.substr(0, target.find('?'));
                int status = 200;
                std::string respBody;
                std::string extraHeaders;

                if (method == "GET" && path == "/ready") {
                    readyCount.fetch_add(1, std::memory_order_relaxed);
                    if (readyFailing.load(std::memory_order_acquire)) {
                        status = 503;
                        respBody = R"({"status":"shutting_down"})";
                        clientClose = true;
                    } else {
                        std::string secretCopy;
                        {
                            std::lock_guard lock(mutex);
                            secretCopy = secret;
                        }
                        if (!nonce.empty() && !secretCopy.empty()) {
                            const std::string proof = server::internal::hmacSha256Hex(secretCopy, nonce);
                            extraHeaders += "x-nodetool-instance-proof: " + proof + "\r\n";
                        }
                        respBody = Json{{"status", "ok"}, {"db_path", tp::pathToUtf8(database)}}.dump();
                    }
                } else if (method == "GET" && path == "/trpc/timeline.get") {
                    loadCount.fetch_add(1, std::memory_order_relaxed);
                    const Json input = Json::parse(queryParam(target, "input"), nullptr, false);
                    auto activeLane = ensureLane();
                    if (!activeLane) {
                        status = 503;
                        respBody = R"({"error":{"message":"writer lock unavailable","data":{"code":"INTERNAL_SERVER_ERROR","httpStatus":503}}})";
                    } else {
                        const std::string callInput =
                            Json{{"kind", "timeline"}, {"id", input.is_object() ? input.value("id", std::string{}) : std::string{}}}
                                .dump();
                        auto ans = activeLane->call("load", callInput, Priority::Interactive).wait();
                        if (ans) {
                            const Json row = Json::parse(text(ans.value()), nullptr, false);
                            respBody = Json{{"result", {{"data", row}}}}.dump();
                        } else if (ans.error().code == Errc::NotFound) {
                            status = 404;
                            respBody = Json{{"error", {{"message", ans.error().message}, {"data", {{"code", "NOT_FOUND"}, {"httpStatus", 404}}}}}}
                                           .dump();
                        } else {
                            status = 500;
                            respBody = Json{{"error", {{"message", ans.error().message}, {"data", {{"code", "INTERNAL_SERVER_ERROR"}, {"httpStatus", 500}}}}}}
                                           .dump();
                        }
                    }
                } else if (method == "POST" && path == "/trpc/timeline.update") {
                    saveCount.fetch_add(1, std::memory_order_relaxed);
                    PostFault fault = PostFault::None;
                    {
                        std::lock_guard lock(mutex);
                        fault = std::exchange(nextFault, PostFault::None);
                    }
                    if (fault == PostFault::DropBeforeCommit) {
                        closeListenerBeforeDrop();
                        releaseLane();
                        client.reset();
                        return;
                    }
                    if (fault == PostFault::HangAndFailReady) {
                        readyFailing.store(true, std::memory_order_release);
                        hungPostReached.store(true, std::memory_order_release);
                        std::unique_lock lock(hangMutex);
                        hangCv.wait(lock, [this] { return stopWorkers.load(std::memory_order_acquire); });
                        return;
                    }
                    const int delayMs = postDelayMs.load(std::memory_order_acquire);
                    if (delayMs > 0) {
                        std::this_thread::sleep_for(std::chrono::milliseconds(delayMs));
                    }
                    Json input = Json::parse(reqBody, nullptr, false);
                    auto activeLane = ensureLane();
                    if (!activeLane || !input.is_object()) {
                        status = 503;
                        respBody = R"({"error":{"message":"server unavailable","data":{"code":"INTERNAL_SERVER_ERROR","httpStatus":503}}})";
                    } else {
                        input["kind"] = "timeline";
                        auto ans = activeLane->call("save", input.dump(), Priority::Interactive).wait();
                        if (fault == PostFault::CommitThenDrop) {
                            if (ans) {
                                const Json row = Json::parse(text(ans.value()), nullptr, false);
                                std::lock_guard lock(mutex);
                                lastCommittedUpdatedAt = row.value("updatedAt", std::string{});
                            }
                            closeListenerBeforeDrop();
                            client.reset();
                            releaseLane();
                            return;
                        }
                        if (ans) {
                            const Json row = Json::parse(text(ans.value()), nullptr, false);
                            respBody = Json{{"result", {{"data", row}}}}.dump();
                        } else if (ans.error().code == Errc::Conflict) {
                            status = 409;
                            respBody = Json{{"error",
                                             {{"message", ans.error().message},
                                              {"data",
                                               {{"code", "CONFLICT"},
                                                {"httpStatus", 409},
                                                {"currentUpdatedAt", ans.error().subject}}}}}}
                                           .dump();
                        } else if (ans.error().code == Errc::NotFound) {
                            status = 404;
                            respBody = Json{{"error", {{"message", ans.error().message}, {"data", {{"code", "NOT_FOUND"}, {"httpStatus", 404}}}}}}
                                           .dump();
                        } else {
                            status = 500;
                            respBody = Json{{"error", {{"message", ans.error().message}, {"data", {{"code", "INTERNAL_SERVER_ERROR"}, {"httpStatus", 500}}}}}}
                                           .dump();
                        }
                    }
                } else {
                    status = 404;
                    respBody = "{}";
                }

                const std::string connHeader = clientClose ? "Connection: close\r\n" : "Connection: keep-alive\r\n";
                const std::string response = "HTTP/1.1 " + std::to_string(status) + " Answer\r\n" +
                                             "Content-Type: application/json\r\n" +
                                             "Content-Length: " + std::to_string(respBody.size()) + "\r\n" +
                                             extraHeaders + connHeader + "\r\n" + respBody;
                if (!tp::sendAll(client.get(), response) || clientClose) return;
            }
        }
    };

    SqliteTrpcServer(const Fixture& fixture, std::string secret, bool acquireWriterLockOnFirstTrpc = true)
        : m_state(std::make_shared<State>(fixture, std::move(secret), acquireWriterLockOnFirstTrpc)) {
        tp::ScopedSocket listenFd(::socket(AF_INET, SOCK_STREAM, 0));
        if (!listenFd.valid()) return;
        int one = 1;
        (void)::setsockopt(listenFd.get(), SOL_SOCKET, SO_REUSEADDR,
                           reinterpret_cast<const char*>(&one), sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (::bind(listenFd.get(), reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) != 0) return;  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        socklen_t len = sizeof(addr);
        if (::getsockname(listenFd.get(), reinterpret_cast<sockaddr*>(&addr), &len) != 0) return;  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        m_state->port = ntohs(addr.sin_port);
        if (::listen(listenFd.get(), 32) != 0) return;
        std::weak_ptr<State> weakState = m_state;
        m_accept = std::jthread([weakState, fd = std::move(listenFd)](std::stop_token) mutable {
            State::acceptLoop(weakState, std::move(fd));
        });
    }

    SqliteTrpcServer(const SqliteTrpcServer&) = delete;
    SqliteTrpcServer& operator=(const SqliteTrpcServer&) = delete;

    ~SqliteTrpcServer() {
        try {
            stop();
        } catch (...) {
            m_state->stopAccept.store(true, std::memory_order_release);
            m_state->stopWorkers.store(true, std::memory_order_release);
        }
    }

    void stop() {
        if (m_state->stopped.exchange(true, std::memory_order_acq_rel)) return;
        m_state->stopAccept.store(true, std::memory_order_release);
        m_state->stopWorkers.store(true, std::memory_order_release);
        m_state->hangCv.notify_all();
        if (m_accept.joinable()) m_accept.join();
        std::vector<std::jthread> workers;
        {
            std::lock_guard lock(m_state->mutex);
            workers.swap(m_state->workers);
        }
        for (auto& w : workers) {
            if (w.joinable()) w.join();
        }
        m_state->releaseLane();
    }

    void stopAcceptingOnly() {
        m_state->readyFailing.store(true, std::memory_order_release);
        m_state->stopAccept.store(true, std::memory_order_release);
        if (m_accept.joinable()) m_accept.join();
    }

    void releaseLane() { m_state->releaseLane(); }

    void setNextPostFault(PostFault fault) {
        std::lock_guard lock(m_state->mutex);
        m_state->nextFault = fault;
    }

    void setPostDelay(std::chrono::milliseconds delay) {
        m_state->postDelayMs.store(static_cast<int>(delay.count()), std::memory_order_release);
    }

    void setReadyFailing(bool failing) { m_state->readyFailing.store(failing, std::memory_order_release); }

    void setSecret(std::string secret) {
        std::lock_guard lock(m_state->mutex);
        m_state->secret = std::move(secret);
    }

    std::uint16_t port() const noexcept { return m_state->port; }
    int readyCount() const noexcept { return m_state->readyCount.load(std::memory_order_acquire); }
    int loadCount() const noexcept { return m_state->loadCount.load(std::memory_order_acquire); }
    int saveCount() const noexcept { return m_state->saveCount.load(std::memory_order_acquire); }
    int lockAcquireFailures() const noexcept { return m_state->lockAcquireFailures.load(std::memory_order_acquire); }
    bool hungPostReached() const noexcept { return m_state->hungPostReached.load(std::memory_order_acquire); }

    std::string lastCommittedUpdatedAt() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->lastCommittedUpdatedAt;
    }

private:
    // Shared weakly with accept and per-connection worker threads.
    std::shared_ptr<State> m_state;
    std::jthread m_accept;  // joined first in stop()
};

// 1. Local -> Server live handoff while concurrent autosaves are in flight and arriving during barrier (E-22 deterministic).
void testLocalToServerHandoff() {
    const Fixture f = makeFixture("l2s", 4);
    std::mutex modeMutex;
    std::vector<local::BackendMode> modes;

    auto options = f.options;
    options.onModeChanged = [&](local::BackendMode m) {
        std::lock_guard lock(modeMutex);
        modes.push_back(m);
    };

    auto opened = local::internal::WriterOwner::open(options, grants(), std::string(32, 'a'));
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    CHECK(docs->mode() == local::BackendMode::Local);
    CHECK(docs->holdsWriterLock());
    CHECK(docs->transitionEpoch() == 0);

    // Warm up QuickJS once so our latch deterministically holds save #0 in flight.
    auto warm = std::move(docs->load(DocumentKind::Timeline, f.timelines[0].id, Priority::Interactive)).wait();
    CHECK(warm.has_value());

    struct BarrierLatch {
        std::mutex m;
        std::condition_variable cv;
        bool armed = true;
        bool inFlight = false;
        bool release = false;
    };
    auto latch = std::make_shared<BarrierLatch>();
    docs->setLocalJobHookForTesting([latch](std::string_view proc, std::stop_token) {
        if (proc != "save") return;
        std::unique_lock lock(latch->m);
        if (!latch->armed) return;
        latch->armed = false;
        latch->inFlight = true;
        latch->cv.notify_all();
        (void)latch->cv.wait_for(lock, std::chrono::seconds(5), [&] { return latch->release; });
    });

    // Fire 3 local autosaves simultaneously; op0 is deterministically held in flight on WriteLane.
    const std::string m0 = makeMutationId(1, 1);
    const std::string m1 = makeMutationId(1, 2);
    const std::string m2 = makeMutationId(1, 3);
    auto op0 = docs->save(makeSave(f.timelines[0].id, m0, f.timelines[0].updatedAt, "local-pre-0"));
    {
        std::unique_lock lock(latch->m);
        CHECK(latch->cv.wait_for(lock, std::chrono::seconds(5), [&] { return latch->inFlight; }));
    }
    auto op1 = docs->save(makeSave(f.timelines[1].id, m1, f.timelines[1].updatedAt, "local-pre-1"));
    auto op2 = docs->save(makeSave(f.timelines[2].id, m2, f.timelines[2].updatedAt, "local-pre-2"));

    // Start local server while local autosaves are deterministically held in flight!
    // Server lazily acquires writer.lock on first tRPC request, proving LocalDocuments released writer.lock first.
    SqliteTrpcServer server(f, std::string(kInstanceSecret), /*acquireWriterLockOnFirstTrpc=*/true);
    writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                        {"schema_version", "test"},
                                        {"port", server.port()}});

    // Trigger reprobe() and wait deterministically until the transition barrier is ACTUALLY raised!
    Result<local::BackendMode> reprobeRes = Error{Errc::Internal, "uninitialized", {}};
    std::jthread reprober([&] { reprobeRes = docs->reprobe(Clock::now() + std::chrono::seconds(10)); });

    CHECK(waitUntil([&] { return docs->isTransitioning(); }, std::chrono::seconds(5)));
    CHECK(docs->isTransitioning());

    // Submit opBarrier while barrier is provably up, and verify it entered barrierQueue!
    const std::string mBarrier = makeMutationId(1, 6);
    auto opBarrier = docs->save(makeSave(f.timelines[3].id, mBarrier, f.timelines[3].updatedAt, "during-barrier-3"));
    CHECK(docs->barrierQueueSize() == 1);

    // Release the held local save so WriteLane finishes draining, releases writer.lock, and completes handoff!
    {
        std::lock_guard lock(latch->m);
        latch->release = true;
    }
    latch->cv.notify_all();

    // All three pre-barrier local saves MUST settle cleanly on WriteLane before handoff.
    auto res0 = std::move(op0).wait();
    auto res1 = std::move(op1).wait();
    auto res2 = std::move(op2).wait();
    CHECK(res0.has_value() && !res0.value().replayed);
    CHECK(res1.has_value() && !res1.value().replayed);
    CHECK(res2.has_value() && !res2.value().replayed);

    // Submit follow-up saves right as transition is completing / in Server mode.
    const std::string m3 = makeMutationId(1, 4);
    const std::string m4 = makeMutationId(1, 5);
    std::optional<Op<SaveResult>> op3;
    std::optional<Op<SaveResult>> op4;
    if (res0 && res1) {
        op3.emplace(docs->save(makeSave(f.timelines[0].id, m3, res0.value().revision.updatedAt, "post-barrier-0")));
        op4.emplace(docs->save(makeSave(f.timelines[1].id, m4, res1.value().revision.updatedAt, "post-barrier-1")));
    }

    reprober.join();
    CHECK(reprobeRes.has_value() && reprobeRes.value() == local::BackendMode::Server);
    CHECK(docs->mode() == local::BackendMode::Server);
    CHECK(docs->backendName() == "server");
    CHECK(!docs->holdsWriterLock());
    CHECK(docs->transitionEpoch() == 1);

    auto resBarrier = std::move(opBarrier).wait();
    CHECK(resBarrier.has_value() && !resBarrier.value().replayed);
    if (op3) {
        auto r3 = std::move(*op3).wait();
        CHECK(r3.has_value() && !r3.value().replayed);
    }
    if (op4) {
        auto r4 = std::move(*op4).wait();
        CHECK(r4.has_value() && !r4.value().replayed);
    }

    // Submit an explicit server save and verify document_mutations idempotency across Local -> Server:
    // replaying m2 (committed on Local WriteLane) against Server must return replayed == true!
    if (res2) {
        auto replayAcrossBoundary =
            std::move(docs->save(makeSave(f.timelines[2].id, m2, f.timelines[2].updatedAt, "local-pre-2"))).wait();
        CHECK(replayAcrossBoundary.has_value());
        if (replayAcrossBoundary) {
            CHECK(replayAcrossBoundary.value().replayed);
            CHECK(replayAcrossBoundary.value().revision.updatedAt == res2.value().revision.updatedAt);
        }
    }

    // Server must have succeeded in acquiring writer.lock with zero lock failures.
    CHECK(server.saveCount() >= 2);
    CHECK(server.lockAcquireFailures() == 0);

    // Release server's lane and verify cross-process writer.lock is completely free while LocalDocuments is in Server mode.
    server.releaseLane();
    auto tryChild = tp::spawnProcess({NODETOOL_WRITER_LOCK_HELPER, "--try", tp::pathToUtf8(f.dir)});
    CHECK(tryChild.has_value());
    if (tryChild) CHECK(tryChild->wait() == 0);

    {
        std::lock_guard lock(modeMutex);
        CHECK(modes.size() == 1 && modes[0] == local::BackendMode::Server);
    }

    CHECK(queryInt(f.database, "select count(*) from document_mutations") == 6);
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
    server.stop();
    fs::remove_all(f.dir);
}

// 2. Automatic pollInterval Local -> Server trigger + port-change auto-discovery.
void testLocalToServerAutoPoll() {
    const Fixture f = makeFixture("l2s-poll", 1);
    std::atomic<int> modeChangedToServer{0};

    auto options = f.options;
    options.pollInterval = std::chrono::milliseconds(40);
    options.lockRetryTimeout = std::chrono::milliseconds(15000);
    options.transitionTimeout = std::chrono::milliseconds(20000);
    options.onModeChanged = [&](local::BackendMode m) {
        if (m == local::BackendMode::Server) {
            modeChangedToServer.fetch_add(1, std::memory_order_release);
        }
    };

    auto opened = local::LocalDocuments::open(options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    CHECK(docs->mode() == local::BackendMode::Local);
    CHECK(docs->holdsWriterLock());

    // Local save before server starts.
    auto r1 = std::move(docs->save(makeSave(f.timelineId, makeMutationId(2, 1), f.updatedAt, "offline-edit"))).wait();
    CHECK(r1.has_value());

    // Start local server and write server.instance.json; DO NOT call reprobe().
    SqliteTrpcServer server1(f, std::string(kInstanceSecret));
    writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                        {"schema_version", "test"},
                                        {"port", server1.port()}});

    CHECK(waitUntil([&] { return docs->mode() == local::BackendMode::Server; }, std::chrono::milliseconds(15000)));
    CHECK(!docs->holdsWriterLock());
    CHECK(modeChangedToServer.load(std::memory_order_acquire) >= 1);
    CHECK(docs->transitionEpoch() >= 1);

    if (r1) {
        auto r2 =
            std::move(docs->save(makeSave(f.timelineId, makeMutationId(2, 2), r1.value().revision.updatedAt, "online-edit")))
                .wait();
        CHECK(r2.has_value() && !r2.value().replayed);
        CHECK(server1.saveCount() == 1);
        CHECK(server1.lockAcquireFailures() == 0);

        // Now server1 stops and server2 starts on a DIFFERENT port with a new instance secret!
        server1.stop();
        SqliteTrpcServer server2(f, std::string(kInstanceSecret2));
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret2)},
                                            {"schema_version", "test"},
                                            {"port", server2.port()}});

        if (r2) {
            auto r3 = std::move(
                          docs->save(makeSave(f.timelineId, makeMutationId(2, 3), r2.value().revision.updatedAt, "server2-edit")))
                          .wait();
            CHECK(r3.has_value() && !r3.value().replayed);
        }
        CHECK(waitUntil([&] { return server2.readyCount() >= 1 && docs->mode() == local::BackendMode::Server; },
                        std::chrono::milliseconds(15000)));
        server2.stop();
    }

    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
    CHECK(!docs->holdsWriterLock());
    server1.stop();
    fs::remove_all(f.dir);
}

// 3. Server -> Local live handoff on clean server stop (with slow in-flight save settling cleanly).
void testServerToLocalCleanStop() {
    const Fixture f = makeFixture("s2l-clean", 2);
    SqliteTrpcServer server(f, std::string(kInstanceSecret));
    writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                        {"schema_version", "test"},
                                        {"port", server.port()}});

    auto options = f.options;
    options.localServerPort = server.port();

    auto opened = local::LocalDocuments::open(options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    CHECK(docs->mode() == local::BackendMode::Server);
    CHECK(!docs->holdsWriterLock());

    // Initial save on server so server opens its WriteLane cleanly.
    auto s0 =
        std::move(docs->save(makeSave(f.timelines[0].id, makeMutationId(3, 1), f.timelines[0].updatedAt, "srv-0"))).wait();
    CHECK(s0.has_value() && !s0.value().replayed);
    CHECK(server.saveCount() == 1);

    // Start a slightly slow in-flight save (40ms), then stop accepting new connections (/ready fails)
    // while letting the active save finish inside kServerSettleGrace (150ms).
    server.setPostDelay(std::chrono::milliseconds(40));
    auto inFlight = docs->save(makeSave(f.timelines[1].id, makeMutationId(3, 2), f.timelines[1].updatedAt, "srv-inflight"));
    std::this_thread::sleep_for(std::chrono::milliseconds(15));
    server.stopAcceptingOnly();

    // Wait for in-flight save to settle on server, release server lane, then reprobe -> Local.
    auto settled = std::move(inFlight).wait();
    CHECK(settled.has_value());
    server.stop();

    auto reprobed = docs->reprobe(Clock::now() + std::chrono::seconds(5));
    CHECK(reprobed.has_value() && reprobed.value() == local::BackendMode::Local);
    CHECK(docs->mode() == local::BackendMode::Local);
    CHECK(docs->backend() == "local");
    CHECK(docs->holdsWriterLock());

    // Verify writer.lock is genuinely held by LocalDocuments (external acquire returns Busy).
    auto busy = WriterLock::acquire(f.dir, "external-probe");
    CHECK(!busy.has_value() && busy.error().code == Errc::Busy);

    // Save after Server -> Local transition commits locally to SQLite.
    if (s0) {
        auto localSave =
            std::move(docs->save(makeSave(f.timelines[0].id, makeMutationId(3, 3), s0.value().revision.updatedAt, "local-after-stop")))
                .wait();
        CHECK(localSave.has_value() && !localSave.value().replayed);
        auto loaded = std::move(docs->load(DocumentKind::Timeline, f.timelines[0].id)).wait();
        CHECK(loaded.has_value() && text(loaded.value().body).find("local-after-stop") != std::string::npos);
    }

    CHECK(queryInt(f.database, "select count(*) from document_mutations") == 3);
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
    CHECK(!docs->holdsWriterLock());
    auto freeAfterShutdown = WriterLock::acquire(f.dir, "after-shutdown");
    CHECK(freeAfterShutdown.has_value());
    fs::remove_all(f.dir);
}

// 4. Server -> Local mid-save crash: server commits to SQLite then drops TCP before replying.
// Ambiguous save MUST replay with exact same mutationId and return {replayed: true, revision: r1}.
void testServerToLocalCommitDrop() {
    const Fixture f = makeFixture("s2l-commit-drop", 1);
    SqliteTrpcServer server(f, std::string(kInstanceSecret));
    writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                        {"schema_version", "test"},
                                        {"port", server.port()}});

    auto options = f.options;
    options.localServerPort = server.port();
    options.pollInterval = std::chrono::milliseconds(0);  // Reactive failover only!
    options.lockRetryTimeout = std::chrono::milliseconds(10000);
    options.transitionTimeout = std::chrono::milliseconds(15000);

    auto opened = local::LocalDocuments::open(options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    CHECK(docs->mode() == local::BackendMode::Server);

    server.setNextPostFault(PostFault::CommitThenDrop);

    const std::string m1 = makeMutationId(4, 1);
    auto saved = std::move(docs->save(makeSave(f.timelineId, m1, f.updatedAt, "committed-before-crash"))).wait();
    CHECK(saved.has_value());
    if (saved) {
        CHECK(saved.value().replayed);  // Replayed cleanly from document_mutations on Local SQLite!
        CHECK(saved.value().revision.updatedAt == server.lastCommittedUpdatedAt());
    }
    CHECK(docs->mode() == local::BackendMode::Local);
    CHECK(docs->holdsWriterLock());
    CHECK(queryInt(f.database, "select count(*) from document_mutations") == 1);

    // Follow-up edit on the returned revision succeeds locally with zero conflict.
    if (saved) {
        auto next =
            std::move(docs->save(makeSave(f.timelineId, makeMutationId(4, 2), saved.value().revision.updatedAt, "follow-up")))
                .wait();
        CHECK(next.has_value() && !next.value().replayed);
        auto loaded = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
        CHECK(loaded.has_value() && text(loaded.value().body).find("follow-up") != std::string::npos);
    }
    CHECK(queryInt(f.database, "select count(*) from document_mutations") == 2);

    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
    server.stop();
    fs::remove_all(f.dir);
}

// 5. Server -> Local mid-save drop BEFORE commit (commits once on local SQLite)
// AND hung POST cancelled by reprobe() when /ready fails (replays cleanly on local SQLite).
void testServerToLocalUncommittedDrop() {
    // Subcase A: Drop before commit.
    {
        const Fixture f = makeFixture("s2l-uncommitted", 1);
        SqliteTrpcServer server(f, std::string(kInstanceSecret));
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                            {"schema_version", "test"},
                                            {"port", server.port()}});

        auto options = f.options;
        options.localServerPort = server.port();
        options.pollInterval = std::chrono::milliseconds(0);

        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            auto docs = std::move(opened).value();
            CHECK(docs->mode() == local::BackendMode::Server);

            server.setNextPostFault(PostFault::DropBeforeCommit);
            const std::string m1 = makeMutationId(5, 1);
            auto saved = std::move(docs->save(makeSave(f.timelineId, m1, f.updatedAt, "uncommitted-replayed"))).wait();
            CHECK(saved.has_value());
            if (saved) {
                CHECK(!saved.value().replayed);  // Committed ONCE on local SQLite!
            }
            CHECK(docs->mode() == local::BackendMode::Local);
            CHECK(docs->holdsWriterLock());
            CHECK(queryInt(f.database, "select count(*) from document_mutations") == 1);
            auto loaded = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
            CHECK(loaded.has_value() && text(loaded.value().body).find("uncommitted-replayed") != std::string::npos);
            CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
        }
        server.stop();
        fs::remove_all(f.dir);
    }

    // Subcase B: Hung POST while /ready returns 503 -> reprobe() cancels hung server op and replays locally.
    {
        const Fixture f = makeFixture("s2l-hung", 1);
        SqliteTrpcServer server(f, std::string(kInstanceSecret));
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                            {"schema_version", "test"},
                                            {"port", server.port()}});

        auto options = f.options;
        options.localServerPort = server.port();
        options.pollInterval = std::chrono::milliseconds(0);

        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            auto docs = std::move(opened).value();
            CHECK(docs->mode() == local::BackendMode::Server);

            server.setNextPostFault(PostFault::HangAndFailReady);
            const std::string m2 = makeMutationId(5, 2);
            auto hungSave = docs->save(makeSave(f.timelineId, m2, f.updatedAt, "hung-replayed"));
            CHECK(waitUntil([&] { return server.hungPostReached(); }, std::chrono::milliseconds(5000)));

            // Server has not acquired writer.lock (never ran ensureLane for HangAndFailReady), /ready returns 503.
            auto reprobed = docs->reprobe(Clock::now() + std::chrono::seconds(5));
            CHECK(reprobed.has_value() && reprobed.value() == local::BackendMode::Local);

            auto res = std::move(hungSave).wait();
            CHECK(res.has_value() && !res.value().replayed);
            CHECK(docs->mode() == local::BackendMode::Local);
            CHECK(docs->holdsWriterLock());
            CHECK(queryInt(f.database, "select count(*) from document_mutations") == 1);
            CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
        }
        server.stop();
        fs::remove_all(f.dir);
    }
}

// 6. Rapid bidirectional flap (Local -> Server -> Local -> Server -> Local -> Server -> Local)
// under concurrent save traffic from 4 worker threads + concurrent reprobe() callers.
void testBidirectionalFlapConcurrent() {
    constexpr int kWorkers = 4;
    constexpr int kEditsPerWorker = 10;

    const Fixture f = makeFixture("flap", kWorkers);
    auto options = f.options;
    options.pollInterval = std::chrono::milliseconds(0);
    // Allow generous retry/drain budget so TSan-instrumented QuickJS cold starts settle cleanly.
    options.lockRetryTimeout = std::chrono::milliseconds(60000);
    options.transitionTimeout = std::chrono::milliseconds(65000);

    auto opened = local::LocalDocuments::open(options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    CHECK(docs->mode() == local::BackendMode::Local);

    // Warm up local runtime once so all workers hit steady-state throughput during flaps.
    auto warm = std::move(docs->load(DocumentKind::Timeline, f.timelines[0].id)).wait();
    CHECK(warm.has_value());

    std::atomic<int> completedWorkers{0};
    std::atomic<int> totalUniqueCommitted{0};
    std::vector<std::string> finalLabels(kWorkers);
    std::vector<std::jthread> writers;
    writers.reserve(kWorkers);

    for (int w = 0; w < kWorkers; ++w) {
        writers.emplace_back([&, w](std::stop_token) {
            std::string rev = f.timelines[w].updatedAt;
            std::string prevMutation;
            std::string prevBase;
            std::string prevLabel;
            for (int step = 0; step < kEditsPerWorker; ++step) {
                const std::string mut = makeMutationId(static_cast<std::uint64_t>(100) + static_cast<std::uint64_t>(w),
                                                       static_cast<std::uint64_t>(step) + 1U);
                const std::string label = "w" + std::to_string(w) + "-step-" + std::to_string(step);
                auto res = std::move(docs->save(makeSave(f.timelines[w].id, mut, rev, label))).wait();
                if (!res) {
                    std::fprintf(stderr, "worker %d step %d failed: code=%d msg=%s\n", w, step,
                                 static_cast<int>(res.error().code), res.error().message.c_str());
                }
                CHECK(res.has_value());
                if (!res) break;
                prevMutation = mut;
                prevBase = rev;
                prevLabel = label;
                rev = res.value().revision.updatedAt;
                totalUniqueCommitted.fetch_add(1, std::memory_order_relaxed);

                // Every third step, exercise idempotent replay across whatever backend is active.
                if (step % 3 == 2) {
                    auto replay =
                        std::move(docs->save(makeSave(f.timelines[w].id, prevMutation, prevBase, prevLabel))).wait();
                    CHECK(replay.has_value());
                    if (replay) {
                        CHECK(replay.value().replayed);
                        CHECK(replay.value().revision.updatedAt == rev);
                    }
                }
            }
            finalLabels[w] = prevLabel;
            completedWorkers.fetch_add(1, std::memory_order_release);
        });
    }

    // Flipper thread: cycle Local -> Server -> Local -> Server -> Local -> Server -> Local while writers run.
    std::atomic<bool> stopExtraReprobers{false};
    std::jthread concurrentReprober([&](std::stop_token) {
        while (!stopExtraReprobers.load(std::memory_order_acquire)) {
            // Exercise both normal reprobe and expired short-deadline reprobe (must NEVER abort active writer).
            (void)docs->reprobe(Clock::now() + std::chrono::milliseconds(1));
            (void)docs->reprobe(Clock::now() + std::chrono::seconds(5));
            std::this_thread::sleep_for(std::chrono::milliseconds(15));
        }
    });

    int transitionsCompleted = 0;
    for (int cycle = 0; cycle < 3; ++cycle) {
        const std::string secret = (cycle % 2 == 0) ? std::string(kInstanceSecret) : std::string(kInstanceSecret2);
        SqliteTrpcServer server(f, secret);
        writeServerInstanceFile(f.dir, Json{{"secret", secret}, {"schema_version", "test"}, {"port", server.port()}});

        auto toSrv = docs->reprobe(Clock::now() + std::chrono::seconds(65));
        CHECK(toSrv.has_value() && toSrv.value() == local::BackendMode::Server);
        if (toSrv && toSrv.value() == local::BackendMode::Server) ++transitionsCompleted;
        CHECK(!docs->holdsWriterLock());
        std::this_thread::sleep_for(std::chrono::milliseconds(40));

        // Stop server cleanly/abruptly and transition back to Local.
        std::error_code ec;
        fs::remove(f.dir / "server.instance.json", ec);
        server.stop();
        CHECK(server.lockAcquireFailures() == 0);

        auto toLoc = docs->reprobe(Clock::now() + std::chrono::seconds(65));
        CHECK(toLoc.has_value() && toLoc.value() == local::BackendMode::Local);
        if (toLoc && toLoc.value() == local::BackendMode::Local) ++transitionsCompleted;
        CHECK(docs->holdsWriterLock());
        std::this_thread::sleep_for(std::chrono::milliseconds(40));
    }

    for (auto& writer : writers) writer.join();
    stopExtraReprobers.store(true, std::memory_order_release);
    concurrentReprober.join();

    CHECK(completedWorkers.load(std::memory_order_acquire) == kWorkers);
    CHECK(transitionsCompleted == 6);
    CHECK(docs->transitionEpoch() >= 6);
    CHECK(totalUniqueCommitted.load(std::memory_order_acquire) == kWorkers * kEditsPerWorker);

    // Verify every timeline contains its worker's final edit and zero duplicate document_mutations rows exist.
    for (int w = 0; w < kWorkers; ++w) {
        auto loaded = std::move(docs->load(DocumentKind::Timeline, f.timelines[w].id)).wait();
        CHECK(loaded.has_value());
        if (loaded) {
            CHECK(text(loaded.value().body).find(finalLabels[w]) != std::string::npos);
        }
    }
    CHECK(queryInt(f.database, "select count(*) from document_mutations") == kWorkers * kEditsPerWorker);

    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
    CHECK(!docs->holdsWriterLock());
    auto lockFree = WriterLock::acquire(f.dir, "verify-no-leak");
    CHECK(lockFree.has_value());
    fs::remove_all(f.dir);
}

// 7. Shutdown called mid-transition (both Local -> Server drain AND Server -> Local blocked lock retry).
void testShutdownMidTransition() {
    // Subcase A: Shutdown while Server -> Local is blocked in acquireWriterLockWithRetry + hung POST.
    {
        const Fixture f = makeFixture("shutdown-s2l", 1);
        SqliteTrpcServer server(f, std::string(kInstanceSecret), /*acquireWriterLockOnFirstTrpc=*/false);
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                            {"schema_version", "test"},
                                            {"port", server.port()}});

        auto options = f.options;
        options.localServerPort = server.port();
        options.lockRetryTimeout = std::chrono::milliseconds(5000);
        options.transitionTimeout = std::chrono::milliseconds(6000);

        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            auto docs = std::move(opened).value();
            CHECK(docs->mode() == local::BackendMode::Server);

            // Hold writer.lock externally so Server -> Local blocks inside acquireWriterLockWithRetry.
            auto blocker = WriterLock::acquire(f.dir, "external-blocker");
            CHECK(blocker.has_value());

            server.setNextPostFault(PostFault::HangAndFailReady);
            auto saveOp = docs->save(makeSave(f.timelineId, makeMutationId(7, 1), f.updatedAt, "mid-shutdown"));
            CHECK(waitUntil([&] { return server.hungPostReached(); }, std::chrono::milliseconds(5000)));

            Result<local::BackendMode> reprobeRes = Error{Errc::Internal, "unset", {}};
            std::jthread reprober([&] { reprobeRes = docs->reprobe(Clock::now() + std::chrono::seconds(6)); });

            // Give reprobe time to cancel hung POST and enter acquireWriterLockWithRetry.
            std::this_thread::sleep_for(std::chrono::milliseconds(250));

            const auto start = Clock::now();
            const auto status = docs->shutdown(start + std::chrono::seconds(3));
            const auto elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - start).count();
            CHECK(status == ShutdownStatus::Complete);
            CHECK(elapsedMs < 2500);
            CHECK(!docs->holdsWriterLock());

            reprober.join();
            CHECK(!reprobeRes.has_value() && reprobeRes.error().code == Errc::Cancelled);

            auto saveRes = std::move(saveOp).wait();
            CHECK(!saveRes.has_value() && saveRes.error().code == Errc::Cancelled);

            if (blocker) blocker.value().release();
            auto afterFree = WriterLock::acquire(f.dir, "verify-clean");
            CHECK(afterFree.has_value());
        }
        server.stop();
        fs::remove_all(f.dir);
    }

    // Subcase B: Shutdown mid Local -> Server drain with queued saves.
    {
        const Fixture f = makeFixture("shutdown-l2s", 2);
        auto options = f.options;
        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            auto docs = std::move(opened).value();
            CHECK(docs->mode() == local::BackendMode::Local);

            // Warm up QuickJS so shutdown cancels active drain work rather than waiting on
            // synchronous bytecode load under TSan.
            auto warm = std::move(docs->load(DocumentKind::Timeline, f.timelines[0].id)).wait();
            CHECK(warm.has_value());

            SqliteTrpcServer server(f, std::string(kInstanceSecret), /*acquireWriterLockOnFirstTrpc=*/false);
            writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                                {"schema_version", "test"},
                                                {"port", server.port()}});

            auto op0 = docs->save(makeSave(f.timelines[0].id, makeMutationId(7, 2), f.timelines[0].updatedAt, "drain-0"));
            auto op1 = docs->save(makeSave(f.timelines[1].id, makeMutationId(7, 3), f.timelines[1].updatedAt, "drain-1"));

            std::jthread reprober([&] { (void)docs->reprobe(Clock::now() + std::chrono::seconds(5)); });
            std::this_thread::sleep_for(std::chrono::milliseconds(20));

            const auto start = Clock::now();
            const auto status = docs->shutdown(start + std::chrono::seconds(4));
            const auto elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - start).count();
            CHECK(status == ShutdownStatus::Complete);
            CHECK(elapsedMs < 3500);
            CHECK(!docs->holdsWriterLock());

            reprober.join();
            // Both ops must finish cleanly (either committed before abort or Cancelled) — never hang.
            auto r0 = std::move(op0).wait();
            auto r1 = std::move(op1).wait();
            CHECK(r0.has_value() || r0.error().code == Errc::Cancelled);
            CHECK(r1.has_value() || r1.error().code == Errc::Cancelled);

            auto lockFree = WriterLock::acquire(f.dir, "verify-l2s-shutdown");
            CHECK(lockFree.has_value());
            server.stop();
        }
        fs::remove_all(f.dir);
    }
}

// 8. Cross-process crash recovery: child holding writer.lock exits via _Exit ->
// OS releases flock -> app transitions Server -> Local (both transient retry and Busy -> Refused -> Local).
void testCrashRecoveryExit() {
    // Subcase A: Transient contention resolved when child dies via _Exit within lockRetryTimeout.
    {
        const Fixture f = makeFixture("crash-transient", 1);
        SqliteTrpcServer server(f, std::string(kInstanceSecret), /*acquireWriterLockOnFirstTrpc=*/false);
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                            {"schema_version", "test"},
                                            {"port", server.port()}});

        auto options = f.options;
        options.localServerPort = server.port();
        options.lockRetryTimeout = std::chrono::milliseconds(2500);
        options.transitionTimeout = std::chrono::milliseconds(5000);

        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            auto docs = std::move(opened).value();
            CHECK(docs->mode() == local::BackendMode::Server);

            const fs::path ready = f.dir / "child-a.ready";
            const fs::path trigger = f.dir / "child-a.trigger";
            auto child = tp::spawnProcess({NODETOOL_WRITER_LOCK_HELPER, "--hold-exit", tp::pathToUtf8(f.dir),
                                           tp::pathToUtf8(ready), tp::pathToUtf8(trigger), "crashed-transient"});
            CHECK(child.has_value());
            if (!child) return;
            CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));

            // Stop server while child still holds writer.lock.
            server.stop();

            // Trigger child _Exit(0) 150ms after Server -> Local transition starts.
            std::jthread killer([&] {
                std::this_thread::sleep_for(std::chrono::milliseconds(150));
                writeFile(trigger, "exit");
            });

            // Reactive failover on save must retry writer.lock until child dies via _Exit, then commit cleanly!
            auto saved = std::move(docs->save(makeSave(f.timelineId, makeMutationId(8, 1), f.updatedAt, "post-crash-commit")))
                             .wait();
            killer.join();
            CHECK(child->wait() == 0);

            CHECK(saved.has_value() && !saved.value().replayed);
            CHECK(docs->mode() == local::BackendMode::Local);
            CHECK(docs->holdsWriterLock());
            CHECK(queryInt(f.database, "select count(*) from document_mutations") == 1);
            CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
        }
        server.stop();
        fs::remove_all(f.dir);
    }

    // Subcase B: Persistent contention -> structured Errc::Busy -> child dies via _Exit -> recovery to Local.
    {
        const Fixture f = makeFixture("crash-busy-recover", 1);
        SqliteTrpcServer server(f, std::string(kInstanceSecret), /*acquireWriterLockOnFirstTrpc=*/false);
        writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                            {"schema_version", "test"},
                                            {"port", server.port()}});

        auto options = f.options;
        options.localServerPort = server.port();
        options.lockRetryTimeout = std::chrono::milliseconds(150);
        options.transitionTimeout = std::chrono::milliseconds(3000);

        auto opened = local::LocalDocuments::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            auto docs = std::move(opened).value();
            CHECK(docs->mode() == local::BackendMode::Server);

            const fs::path ready = f.dir / "child-b.ready";
            const fs::path trigger = f.dir / "child-b.trigger";
            auto child = tp::spawnProcess({NODETOOL_WRITER_LOCK_HELPER, "--hold-exit", tp::pathToUtf8(f.dir),
                                           tp::pathToUtf8(ready), tp::pathToUtf8(trigger), "crashed-persistent"});
            CHECK(child.has_value());
            if (!child) return;
            CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));

            server.stop();

            // First reprobe hits persistent lock contention -> structured Errc::Busy & Refused.
            auto busyRes = docs->reprobe(Clock::now() + std::chrono::seconds(3));
            CHECK(!busyRes.has_value());
            if (!busyRes) {
                CHECK(busyRes.error().code == Errc::Busy);
                CHECK(busyRes.error().subject == "writer_locked");
                CHECK(busyRes.error().retryable);
            }
            CHECK(docs->mode() == local::BackendMode::Refused);
            CHECK(!docs->holdsWriterLock());

            // Child dies via _Exit without unlocking -> OS releases advisory lock.
            writeFile(trigger, "exit");
            CHECK(child->wait() == 0);

            // Recovery reprobe transitions Refused -> Local and acquires writer.lock cleanly!
            auto recovered = docs->reprobe(Clock::now() + std::chrono::seconds(3));
            CHECK(recovered.has_value() && recovered.value() == local::BackendMode::Local);
            CHECK(docs->mode() == local::BackendMode::Local);
            CHECK(docs->holdsWriterLock());

            auto saved = std::move(docs->save(makeSave(f.timelineId, makeMutationId(8, 2), f.updatedAt, "recovered-after-busy")))
                             .wait();
            CHECK(saved.has_value() && !saved.value().replayed);
            CHECK(queryInt(f.database, "select count(*) from document_mutations") == 1);
            CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
        }
        server.stop();
        fs::remove_all(f.dir);
    }
}

// 9. E-7 & E-8: Slow healthy local write exceeding transitionTimeout must NOT abort/drop accepted saves,
// and retiring WriteLane must keep holdsWriterLock() == true and block Server activation until lock is released.
void testSlowDrainAndRetiringLock() {
    const Fixture f = makeFixture("slow-drain-retire", 3);
    auto options = f.options;
    options.pollInterval = std::chrono::milliseconds(0);
    options.transitionTimeout = std::chrono::milliseconds(80);

    auto ownerRes = local::internal::WriterOwner::open(options, grants(), std::string(32, 'e'));
    CHECK(ownerRes.has_value());
    if (!ownerRes) return;
    auto owner = std::move(ownerRes).value();
    CHECK(owner->mode() == local::BackendMode::Local);
    CHECK(owner->holdsWriterLock());

    // Warm up QuickJS runtime before latching a save so we deterministically hold inside save #1.
    auto warm = std::move(owner->load(DocumentKind::Timeline, f.timelines[0].id, Priority::Interactive)).wait();
    CHECK(warm.has_value());

    struct Gate {
        std::mutex m;
        std::condition_variable cv;
        bool holdNextSave = true;
        bool entered = false;
        bool release = false;
    };
    auto gate = std::make_shared<Gate>();
    owner->setLocalJobHookForTesting([gate](std::string_view proc, std::stop_token) {
        if (proc != "save") return;
        std::unique_lock lock(gate->m);
        if (!gate->holdNextSave) return;
        gate->holdNextSave = false;
        gate->entered = true;
        gate->cv.notify_all();
        // Safety bound prevents test hangs during red runs; exceeds transitionTimeout (80ms) & abort grace (500ms).
        (void)gate->cv.wait_for(lock, std::chrono::seconds(4), [&] { return gate->release; });
    });

    const std::string m0 = makeMutationId(9, 1);
    const std::string m1 = makeMutationId(9, 2);
    const std::string m2 = makeMutationId(9, 3);
    auto op0 = owner->save(makeSave(f.timelines[0].id, m0, f.timelines[0].updatedAt, "slow-in-flight-0"));
    {
        std::unique_lock lock(gate->m);
        CHECK(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered; }));
    }
    // Queue a second save into WriteLane BEFORE raising the barrier (accepted, unstarted).
    auto op1 = owner->save(makeSave(f.timelines[1].id, m1, f.timelines[1].updatedAt, "accepted-queued-1"));

    // Start local server and trigger reprobe with short transitionTimeout (80ms).
    SqliteTrpcServer server(f, std::string(kInstanceSecret), /*acquireWriterLockOnFirstTrpc=*/true);
    writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                        {"schema_version", "test"},
                                        {"port", server.port()}});

    auto firstReprobe = owner->reprobe(Clock::now() + std::chrono::milliseconds(80));
    CHECK(!firstReprobe.has_value() && firstReprobe.error().code == Errc::Timeout);
    // Wait past the transitionTimeout + 500ms abort grace so any premature clear/detach of writes is exposed
    // while op0 is STILL held in flight on WriteLane holding SQLite and writer.lock.
    std::this_thread::sleep_for(std::chrono::milliseconds(620));

    // E-8: Retiring WriteLane still holds SQLite & writer.lock -> holdsWriterLock() MUST remain true,
    // and a second reprobe MUST NOT activate Server while retiring lane holds the lock!
    CHECK(owner->holdsWriterLock());
    CHECK(owner->mode() != local::BackendMode::Server);
    auto secondReprobe = owner->reprobe(Clock::now() + std::chrono::milliseconds(80));
    CHECK(!secondReprobe.has_value() && secondReprobe.error().code == Errc::Timeout);
    CHECK(owner->holdsWriterLock());
    CHECK(owner->mode() != local::BackendMode::Server);

    // Submit a third save while barrier is raised.
    auto op2 = owner->save(makeSave(f.timelines[2].id, m2, f.timelines[2].updatedAt, "barrier-save-2"));

    // Release op0! Handoff MUST complete automatically, never dropping op0, op1, or op2.
    {
        std::lock_guard lock(gate->m);
        gate->release = true;
    }
    gate->cv.notify_all();

    auto r0 = std::move(op0).wait();
    auto r1 = std::move(op1).wait();
    auto r2 = std::move(op2).wait();
    CHECK(r0.has_value() && !r0.value().replayed);
    CHECK(r1.has_value() && !r1.value().replayed);
    CHECK(r2.has_value() && !r2.value().replayed);

    CHECK(waitUntil([&] { return owner->mode() == local::BackendMode::Server && !owner->holdsWriterLock(); },
                    std::chrono::seconds(5)));
    CHECK(owner->mode() == local::BackendMode::Server);
    CHECK(!owner->holdsWriterLock());
    CHECK(server.lockAcquireFailures() == 0);
    CHECK(queryInt(f.database, "select count(*) from document_mutations") == 3);

    // Verify all 3 edits actually landed in SQLite!
    auto check0 = std::move(owner->load(DocumentKind::Timeline, f.timelines[0].id, Priority::Interactive)).wait();
    auto check1 = std::move(owner->load(DocumentKind::Timeline, f.timelines[1].id, Priority::Interactive)).wait();
    auto check2 = std::move(owner->load(DocumentKind::Timeline, f.timelines[2].id, Priority::Interactive)).wait();
    CHECK(check0 && text(check0.value().body).find("slow-in-flight-0") != std::string::npos);
    CHECK(check1 && text(check1.value().body).find("accepted-queued-1") != std::string::npos);
    CHECK(check2 && text(check2.value().body).find("barrier-save-2") != std::string::npos);

    CHECK(owner->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
    server.stop();
    fs::remove_all(f.dir);
}

// 10. E-9: Expired command queued ahead of a failed server save must NOT clear failoverRequested
// and strand the save forever when pollInterval == 0.
void testExpiredCmdBeforeFailover() {
    const Fixture f = makeFixture("e9-expired-cmd", 1);

    struct Pause {
        std::mutex m;
        std::condition_variable cv;
        bool inCallback = false;
        bool release = false;
    };
    auto pause = std::make_shared<Pause>();

    auto options = f.options;
    options.pollInterval = std::chrono::milliseconds(0);
    options.onModeChanged = [pause](local::BackendMode m) {
        if (m != local::BackendMode::Server) return;
        std::unique_lock lock(pause->m);
        pause->inCallback = true;
        pause->cv.notify_all();
        (void)pause->cv.wait_for(lock, std::chrono::seconds(5), [&] { return pause->release; });
    };

    auto ownerRes = local::internal::WriterOwner::open(options, grants(), std::string(32, 'd'));
    CHECK(ownerRes.has_value());
    if (!ownerRes) return;
    auto owner = std::move(ownerRes).value();
    CHECK(owner->mode() == local::BackendMode::Local);

    SqliteTrpcServer server(f, std::string(kInstanceSecret));
    writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                        {"schema_version", "test"},
                                        {"port", server.port()}});

    Result<local::BackendMode> l2sRes = Error{Errc::Internal, "unset", {}};
    std::jthread l2sThread([&] { l2sRes = owner->reprobe(Clock::now() + std::chrono::seconds(10)); });
    {
        std::unique_lock lock(pause->m);
        CHECK(pause->cv.wait_for(lock, std::chrono::seconds(5), [&] { return pause->inCallback; }));
    }

    // Coordinator is now paused inside onModeChanged(Server) after Server is installed.
    // 1. Queue an already-expired reprobe command at the front of core->commands.
    auto expired = owner->reprobe(Clock::now() - std::chrono::seconds(1));
    CHECK(!expired.has_value() && expired.error().code == Errc::Timeout);

    // 2. Trigger a server save failure that raises the barrier, queues save in replayQueue,
    //    and sets failoverRequested = true while the expired command sits ahead in core->commands!
    server.setNextPostFault(PostFault::DropBeforeCommit);
    auto saveOp = owner->save(makeSave(f.timelineId, makeMutationId(10, 1), f.updatedAt, "e9-not-stranded"));
    CHECK(waitUntil([&] { return owner->isTransitioning(); }, std::chrono::seconds(5)));

    // 3. Release coordinator from onModeChanged(Server).
    {
        std::lock_guard lock(pause->m);
        pause->release = true;
    }
    pause->cv.notify_all();
    l2sThread.join();
    CHECK(l2sRes.has_value() && l2sRes.value() == local::BackendMode::Server);

    // Wait with bounded timeout so a stranded save fails cleanly instead of hanging forever,
    // while giving TSan QuickJS cold start enough time to complete the replayed local save.
    std::stop_source watchdog;
    std::jthread timer([&watchdog](std::stop_token st) {
        for (int i = 0; i < 600 && !st.stop_requested(); ++i) {
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
        if (!st.stop_requested()) watchdog.request_stop();
    });
    auto saved = std::move(saveOp).wait(watchdog.get_token());
    timer.request_stop();
    timer.join();

    CHECK(saved.has_value());
    CHECK(owner->mode() == local::BackendMode::Local);
    CHECK(owner->holdsWriterLock());
    CHECK(queryInt(f.database, "select count(*) from document_mutations") == 1);

    CHECK(owner->shutdown(Clock::now() + std::chrono::seconds(10)) == ShutdownStatus::Complete);
    server.stop();
    fs::remove_all(f.dir);
}

// 11. E-12: Uncaught exception from onModeChanged must NOT terminate the process;
// transitions and subsequent operations must finish cleanly.
void testThrowingModeObserver() {
    const Fixture f = makeFixture("e12-throwing-observer", 1);
    std::atomic<int> calls{0};

    auto options = f.options;
    options.pollInterval = std::chrono::milliseconds(0);
    options.onModeChanged = [&calls](local::BackendMode) {
        calls.fetch_add(1, std::memory_order_relaxed);
        throw std::runtime_error("intentional observer exception E-12");
    };

    auto opened = local::LocalDocuments::open(options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    CHECK(docs->mode() == local::BackendMode::Local);

    SqliteTrpcServer server(f, std::string(kInstanceSecret));
    writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                        {"schema_version", "test"},
                                        {"port", server.port()}});

    auto toServer = docs->reprobe(Clock::now() + std::chrono::seconds(20));
    CHECK(toServer.has_value() && toServer.value() == local::BackendMode::Server);
    CHECK(calls.load(std::memory_order_relaxed) == 1);

    auto r1 = std::move(docs->save(makeSave(f.timelineId, makeMutationId(11, 1), f.updatedAt, "after-throw-srv"))).wait();
    CHECK(r1.has_value());

    server.stop();
    auto toLocal = docs->reprobe(Clock::now() + std::chrono::seconds(20));
    CHECK(toLocal.has_value() && toLocal.value() == local::BackendMode::Local);
    CHECK(calls.load(std::memory_order_relaxed) == 2);

    if (r1) {
        auto r2 =
            std::move(docs->save(makeSave(f.timelineId, makeMutationId(11, 2), r1.value().revision.updatedAt, "after-throw-loc")))
                .wait();
        CHECK(r2.has_value());
    }

    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
    fs::remove_all(f.dir);
}

// 12. E-13 & E-14 end-to-end: write-only grants load after Local -> Server handoff,
// and replacement server on same port triggers identity mismatch rediscovery on load().
void testHandoffGrantsAndLoadIdentity() {
    const Fixture f = makeFixture("e13-e14-handoff", 1);

    DocumentGrants writeOnly;
    writeOnly.ownerId = "u1";
    writeOnly.readDocuments = {};
    writeOnly.writeDocuments = {DocumentKind::Timeline};

    auto opened = local::LocalDocuments::open(f.options, writeOnly);
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    CHECK(docs->mode() == local::BackendMode::Local);

    // Write-only client can load in Local mode.
    auto localLoad = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
    CHECK(localLoad.has_value());

    // Handoff Local -> Server: write-only client MUST still be able to load (E-13)!
    SqliteTrpcServer server(f, std::string(kInstanceSecret));
    writeServerInstanceFile(f.dir, Json{{"secret", std::string(kInstanceSecret)},
                                        {"schema_version", "test"},
                                        {"port", server.port()}});
    auto toSrv = docs->reprobe(Clock::now() + std::chrono::seconds(20));
    CHECK(toSrv.has_value() && toSrv.value() == local::BackendMode::Server);

    auto serverLoad = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
    CHECK(serverLoad.has_value());
    CHECK(server.loadCount() == 1);

    // E-14: Simulate a different server taking over the same port (different secret) while
    // server releases its SQLite lane. A subsequent load() MUST detect WrongServer via /ready
    // proof mismatch, refuse the replacement server's response, and fail over cleanly to Local!
    server.releaseLane();
    server.setSecret(std::string(kInstanceSecret2));
    const int loadsBefore = server.loadCount();
    auto failoverLoad = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
    CHECK(failoverLoad.has_value());
    CHECK(server.loadCount() == loadsBefore);  // Replacement server's /trpc/timeline.get was NEVER called!
    CHECK(docs->mode() == local::BackendMode::Local);
    CHECK(docs->holdsWriterLock());

    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(20)) == ShutdownStatus::Complete);
    server.stop();
    fs::remove_all(f.dir);
}

} // namespace

int main(int argc, char** argv) try {
    const tp::WsaGuard wsa;
    const std::string which = argc > 1 ? argv[1] : "local_to_server_handoff";
    if (which == "local_to_server_handoff") testLocalToServerHandoff();
    else if (which == "local_to_server_auto_poll") testLocalToServerAutoPoll();
    else if (which == "server_to_local_clean_stop") testServerToLocalCleanStop();
    else if (which == "server_to_local_commit_drop") testServerToLocalCommitDrop();
    else if (which == "server_to_local_uncommitted_drop") testServerToLocalUncommittedDrop();
    else if (which == "bidirectional_flap_concurrent") testBidirectionalFlapConcurrent();
    else if (which == "shutdown_mid_transition") testShutdownMidTransition();
    else if (which == "crash_recovery_exit") testCrashRecoveryExit();
    else if (which == "slow_drain_retiring_lock") testSlowDrainAndRetiringLock();
    else if (which == "expired_cmd_before_failover") testExpiredCmdBeforeFailover();
    else if (which == "throwing_mode_observer") testThrowingModeObserver();
    else if (which == "handoff_grants_and_load_identity") testHandoffGrantsAndLoadIdentity();
    else {
        std::fprintf(stderr, "unknown test case: %s\n", which.c_str());
        return 1;
    }

    const int fails = gFailures.load(std::memory_order_acquire);
    std::fprintf(stderr, "%s: %d failure(s)\n", which.c_str(), fails);
    return fails == 0 ? 0 : 1;
} catch (const std::exception& error) {
    std::fprintf(stderr, "unhandled exception: %s\n", error.what());
    return 1;
}
