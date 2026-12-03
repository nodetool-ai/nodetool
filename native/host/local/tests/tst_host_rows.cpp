// Rows read-only on the local Read lane, against a real migrated SQLite
// database with loose rows (H:M4).
//   tst_host_rows loose     loose rows answer under Personal, under query_only
//   tst_host_rows cancel    a read that waits on a locked database ends within T10
//   tst_host_rows shutdown  shutdown with an open read meets its deadline
#include "nodetool/graph_runner.h"
#include "nodetool/host/local/reads.h"

#include <sqlite3.h>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>
#include <thread>
#include <unistd.h>

namespace {

namespace fs = std::filesystem;
using namespace nodetool::host;
using Clock = std::chrono::steady_clock;

// Sanitizer builds run the guest many times slower: T10 holds in release.
#if defined(__has_feature)
#if __has_feature(thread_sanitizer) || __has_feature(address_sanitizer)
constexpr int kSlow = 10;
#endif
#endif
#if !defined(__has_feature) || !(__has_feature(thread_sanitizer) || __has_feature(address_sanitizer))
constexpr int kSlow = 1;
#endif

int failures = 0;
#define CHECK(cond)                                                                 \
    do {                                                                            \
        if (!(cond)) {                                                              \
            ++failures;                                                             \
            std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #cond); \
        }                                                                           \
    } while (0)

std::string readText(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    return {std::istreambuf_iterator<char>(in), {}};
}

std::string text(const Bytes& bytes) {
    return {reinterpret_cast<const char*>(bytes.view().data()), bytes.size()};
}

struct Fixture {
    fs::path dir;
    fs::path database;
    std::vector<std::uint8_t> bytecode;
    std::string manifest;
};

Fixture makeFixture() {
    Fixture f;
    f.dir = fs::temp_directory_path() / ("host-rows-" + std::to_string(::getpid()));
    fs::remove_all(f.dir);
    fs::create_directories(f.dir);
    f.database = f.dir / "nodetool.sqlite3";
    const std::string command = std::string("\"") + NODETOOL_NODE_EXECUTABLE + "\" \"" + NODETOOL_READ_FIXTURE_SCRIPT +
                                "\" \"" + f.database.string() + "\" u1 > /dev/null";
    CHECK(std::system(command.c_str()) == 0);
    const fs::path modules = NODETOOL_READ_MODULE_DIR;
    const auto compileStart = Clock::now();
    f.bytecode = gr::compileBundle(readText(modules / "reads.js"), "reads.js");
    std::fprintf(stderr, "compile %.0f ms, %zu bytes of bytecode\n",
                 std::chrono::duration<double, std::milli>(Clock::now() - compileStart).count(), f.bytecode.size());
    f.manifest = readText(modules / "reads.manifest.json");
    return f;
}

std::unique_ptr<local::ReadLane> openLane(const Fixture& f) {
    return local::ReadLane::open({f.bytecode, f.manifest, f.database, "u1"});
}

void loose(const Fixture& f) {
    const auto before = fs::last_write_time(f.database);
    auto lane = openLane(f);
    local::Rows rows(*lane);
    // The first read is queued at once, while the module still loads.
    auto first = rows.list(Kind::Asset, R"({"project_id":"personal:u1"})", Priority::Interactive);
    auto stats = std::move(lane->started()).wait();
    CHECK(stats.has_value());
    if (!stats) std::fprintf(stderr, "start: %s\n", stats.error().message.c_str());
    if (stats) std::fprintf(stderr, "read guest start %.0f ms, heap %.1f MiB\n", stats.value().startMs,
                            double(stats.value().heapBytes) / (1 << 20));
    auto listed = std::move(first).wait();
    CHECK(listed.has_value());
    if (!listed) { std::fprintf(stderr, "list: %s\n", listed.error().message.c_str()); return; }
    const std::string body = text(listed.value());
    std::fprintf(stderr, "list: %.300s\n", body.c_str());
    CHECK(body.find("loose-default.png") != std::string::npos);
    CHECK(body.find("loose-empty.png") != std::string::npos);
    CHECK(body.find("other.png") == std::string::npos);
    CHECK(body.find("\"project_id\":\"personal:u1\"") != std::string::npos);

    auto one = std::move(rows.get(Kind::Asset, "00000000000000000000000000000002")).wait();
    CHECK(one && text(one.value()).find("personal:u1") != std::string::npos);
    auto foreign = std::move(rows.get(Kind::Asset, "00000000000000000000000000000003")).wait();
    CHECK(foreign && text(foreign.value()) == "null");
    const std::vector<std::string> ids = {"00000000000000000000000000000002", "00000000000000000000000000000001"};
    auto many = std::move(rows.getMany(Kind::Asset, ids)).wait();
    CHECK(many && text(many.value()).find("loose-empty.png") < text(many.value()).find("loose-default.png"));
    auto document = std::move(rows.loadDocument(DocumentKind::Workflow, "00000000000000000000000000000004")).wait();
    CHECK(document && text(document.value()).find("Loose workflow") != std::string::npos);
    auto missing = std::move(rows.loadDocument(DocumentKind::Timeline, "ffffffffffffffffffffffffffffffff")).wait();
    CHECK(!missing && missing.error().code == Errc::NotFound);
    CHECK(lane->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);

    // No read claimed a row or created the Personal project.
    sqlite3* db = nullptr;
    sqlite3_open(f.database.c_str(), &db);
    sqlite3_stmt* s = nullptr;
    sqlite3_prepare_v2(db, "select count(*) from nodetool_assets where project_id like 'personal:%'", -1, &s, nullptr);
    sqlite3_step(s);
    CHECK(sqlite3_column_int(s, 0) == 0);
    sqlite3_finalize(s);
    sqlite3_close(db);
    CHECK(fs::last_write_time(f.database) == before);
}

// Holds an exclusive lock so every read waits in the busy handler.
sqlite3* lockDatabase(const Fixture& f) {
    sqlite3* db = nullptr;
    sqlite3_open(f.database.c_str(), &db);
    sqlite3_exec(db, "pragma locking_mode = exclusive; begin exclusive; delete from nodetool_assets where id = 'x';",
                 nullptr, nullptr, nullptr);
    return db;
}

void lockedRead(const Fixture& f, bool shutdown) {
    auto lane = openLane(f);
    CHECK(std::move(lane->started()).wait().has_value());
    sqlite3* lock = lockDatabase(f);
    local::Rows rows(*lane);
    auto op = rows.list(Kind::Asset, R"({"project_id":"personal:u1"})");
    std::this_thread::sleep_for(std::chrono::milliseconds(200 * kSlow));
    const auto from = Clock::now();
    if (shutdown) {
        CHECK(lane->shutdown(from + std::chrono::milliseconds(500 * kSlow)) == ShutdownStatus::Complete);
        auto result = std::move(op).wait();
        CHECK(!result && result.error().code == Errc::Cancelled);
    } else {
        std::stop_source stop;
        std::thread canceller([&stop] {
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
            stop.request_stop();
        });
        auto result = std::move(op).wait(stop.get_token());
        canceller.join();
        CHECK(!result && result.error().code == Errc::Cancelled);
        // The lane is free again: the next read waits on the lock no longer
        // than the busy handler and is not blocked by the cancelled one.
        sqlite3_exec(lock, "rollback", nullptr, nullptr, nullptr);
        sqlite3_close(lock);
        lock = nullptr;
        auto next = std::move(rows.get(Kind::Asset, "00000000000000000000000000000001")).wait();
        CHECK(next.has_value());
    }
    const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - from).count();
    std::fprintf(stderr, "%s returned in %lld ms\n", shutdown ? "shutdown" : "cancel", static_cast<long long>(ms));
    CHECK(ms < 500 * kSlow);
    if (lock) {
        sqlite3_exec(lock, "rollback", nullptr, nullptr, nullptr);
        sqlite3_close(lock);
    }
}

} // namespace

int main(int argc, char** argv) {
    const std::string which = argc > 1 ? argv[1] : "loose";
    const Fixture f = makeFixture();
    if (which == "loose") loose(f);
    if (which == "cancel") lockedRead(f, false);
    if (which == "shutdown") lockedRead(f, true);
    fs::remove_all(f.dir);
    std::fprintf(stderr, "%s: %d failure(s)\n", which.c_str(), failures);
    return failures == 0 ? 0 : 1;
}
