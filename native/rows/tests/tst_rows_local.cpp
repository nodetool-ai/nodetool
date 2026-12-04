// Rows read-only on the local Read lane, against a real migrated SQLite
// database with loose rows.
//   tst_rows_local loose     loose rows answer under Personal, under query_only
//   tst_rows_local listpage  listPage serializes ListOptions and returns RowPage
//   tst_rows_local cancel    a read that waits on a locked database ends promptly
//   tst_rows_local shutdown  shutdown with an open read meets its deadline
//   tst_rows_local grants    LocalRows opens at once, reads rows, refuses ungranted kinds
#include <nodetool/rows/local.h>

#include <sqlite3.h>
#include <unistd.h>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>
#include <thread>

namespace {

namespace fs = std::filesystem;
using namespace nodetool;
using namespace nodetool::rows;
using Clock = std::chrono::steady_clock;

#if defined(__has_feature)
#if __has_feature(thread_sanitizer) || __has_feature(address_sanitizer)
constexpr int kSlow = 10;
#endif
#endif
#if !defined(__has_feature) || !(__has_feature(thread_sanitizer) || __has_feature(address_sanitizer))
constexpr int kSlow = 1;
#endif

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
    f.dir = fs::temp_directory_path() / ("rows-local-" + std::to_string(::getpid()));
    fs::remove_all(f.dir);
    fs::create_directories(f.dir);
    f.database = f.dir / "nodetool.sqlite3";
    const std::string command = std::string("\"") + NODETOOL_NODE_EXECUTABLE + "\" \"" + NODETOOL_READ_FIXTURE_SCRIPT +
                                "\" \"" + f.database.string() + "\" u1 > /dev/null";
    CHECK(std::system(command.c_str()) == 0);
    const fs::path modules = NODETOOL_ROWS_MODULE_DIR;
    const std::string bytecode = readText(modules / "reads.bin");
    f.bytecode.assign(bytecode.begin(), bytecode.end());
    f.manifest = readText(modules / "reads.manifest.json");
    return f;
}

RowGrants allGrants() {
    RowGrants g;
    g.ownerId = "u1";
    g.readRows = {Kind::Asset, Kind::Workflow, Kind::Job, Kind::Thread, Kind::Message,
                  Kind::Script, Kind::Storyboard, Kind::ImageDocument, Kind::Timeline, Kind::Project};
    g.readDocuments = {DocumentKind::Workflow, DocumentKind::Script, DocumentKind::Storyboard,
                       DocumentKind::ImageDocument, DocumentKind::Timeline};
    return g;
}

std::unique_ptr<local::LocalRows> openAll(const Fixture& f) {
    auto opened = local::LocalRows::open({f.database, f.bytecode, f.manifest}, allGrants());
    CHECK(opened.has_value());
    return opened ? std::move(opened).value() : nullptr;
}

void loose(const Fixture& f) {
    const auto before = fs::last_write_time(f.database);
    auto rows = openAll(f);
    if (!rows) return;
    auto first = rows->list(Kind::Asset, R"({"project_id":"personal:u1"})", Priority::Interactive);
    auto stats = std::move(rows->started()).wait();
    CHECK(stats.has_value());
    if (!stats) std::fprintf(stderr, "start: %s\n", stats.error().message.c_str());
    if (stats) {
        std::fprintf(stderr, "read guest start %.0f ms, heap %.1f MiB\n", stats.value().startMs,
                     double(stats.value().heapBytes) / (1 << 20));
    }
    auto listed = std::move(first).wait();
    CHECK(listed.has_value());
    if (!listed) {
        std::fprintf(stderr, "list: %s\n", listed.error().message.c_str());
        return;
    }
    const std::string body = text(listed.value());
    CHECK(body.find("loose-default.png") != std::string::npos);
    CHECK(body.find("loose-empty.png") != std::string::npos);
    CHECK(body.find("other.png") == std::string::npos);
    CHECK(body.find("\"project_id\":\"personal:u1\"") != std::string::npos);

    auto one = std::move(rows->get(Kind::Asset, "00000000000000000000000000000002")).wait();
    CHECK(one && text(one.value()).find("personal:u1") != std::string::npos);
    auto foreign = std::move(rows->get(Kind::Asset, "00000000000000000000000000000003")).wait();
    CHECK(foreign && text(foreign.value()) == "null");
    const std::vector<std::string> ids = {"00000000000000000000000000000002", "00000000000000000000000000000001"};
    auto many = std::move(rows->getMany(Kind::Asset, ids)).wait();
    CHECK(many && text(many.value()).find("loose-empty.png") < text(many.value()).find("loose-default.png"));
    auto document = std::move(rows->loadDocument(DocumentKind::Workflow, "00000000000000000000000000000004")).wait();
    CHECK(document && text(document.value()).find("Loose workflow") != std::string::npos);
    auto missing = std::move(rows->loadDocument(DocumentKind::Timeline, "ffffffffffffffffffffffffffffffff")).wait();
    CHECK(!missing && missing.error().code == Errc::NotFound);
    CHECK(rows->shutdown(Clock::now() + std::chrono::seconds(2 * kSlow)) == ShutdownStatus::Complete);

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

void listPage(const Fixture& f) {
    auto rows = openAll(f);
    if (!rows) return;
    ListOptions opts;
    opts.projectId = "personal:u1";
    opts.limit = 1;
    auto page1 = std::move(rows->listPage(Kind::Asset, opts, Priority::Interactive)).wait();
    CHECK(page1.has_value());
    if (page1) {
        CHECK(page1.value().hasMore);
        CHECK(!page1.value().nextCursor.empty());
        const std::string body1 = text(page1.value().body);
        const bool p1HasDefault = body1.find("loose-default.png") != std::string::npos;
        const bool p1HasEmpty = body1.find("loose-empty.png") != std::string::npos;
        CHECK(p1HasDefault != p1HasEmpty);

        opts.cursor = page1.value().nextCursor;
        auto page2 = std::move(rows->listPage(Kind::Asset, opts, Priority::Interactive)).wait();
        CHECK(page2.has_value());
        if (page2) {
            CHECK(!page2.value().hasMore);
            CHECK(page2.value().nextCursor.empty());
            const std::string body2 = text(page2.value().body);
            const bool p2HasDefault = body2.find("loose-default.png") != std::string::npos;
            const bool p2HasEmpty = body2.find("loose-empty.png") != std::string::npos;
            CHECK(p2HasDefault != p2HasEmpty);
            CHECK((p1HasDefault || p2HasDefault) && (p1HasEmpty || p2HasEmpty));
        }
    }
    CHECK(rows->shutdown(Clock::now() + std::chrono::seconds(2 * kSlow)) == ShutdownStatus::Complete);
}

sqlite3* lockDatabase(const Fixture& f) {
    sqlite3* db = nullptr;
    sqlite3_open(f.database.c_str(), &db);
    sqlite3_exec(db, "pragma locking_mode = exclusive; begin exclusive; delete from nodetool_assets where id = 'x';",
                 nullptr, nullptr, nullptr);
    return db;
}

void lockedRead(const Fixture& f, bool shutdown) {
    auto rows = openAll(f);
    if (!rows) return;
    CHECK(std::move(rows->started()).wait().has_value());
    sqlite3* lock = lockDatabase(f);
    auto op = rows->list(Kind::Asset, R"({"project_id":"personal:u1"})");
    std::this_thread::sleep_for(std::chrono::milliseconds(200 * kSlow));
    const auto from = Clock::now();
    if (shutdown) {
        CHECK(rows->shutdown(from + std::chrono::milliseconds(500 * kSlow)) == ShutdownStatus::Complete);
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
        sqlite3_exec(lock, "rollback", nullptr, nullptr, nullptr);
        sqlite3_close(lock);
        lock = nullptr;
        auto next = std::move(rows->get(Kind::Asset, "00000000000000000000000000000001")).wait();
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

void grants(const Fixture& f) {
    RowGrants g;
    g.ownerId = "u1";
    g.readRows = {Kind::Asset};
    g.readDocuments = {DocumentKind::Workflow};
    auto refused = local::LocalRows::open({f.database, f.bytecode, f.manifest}, RowGrants{});
    CHECK(!refused && refused.error().code == Errc::Invalid);
    auto missing = local::LocalRows::open({f.dir / "none.sqlite3", f.bytecode, f.manifest}, g);
    CHECK(!missing && missing.error().code == Errc::NotFound);

    const auto from = Clock::now();
    auto opened = local::LocalRows::open({f.database, f.bytecode, f.manifest}, g);
    const auto openMs = std::chrono::duration<double, std::milli>(Clock::now() - from).count();
    CHECK(opened.has_value());
    if (!opened) return;
    auto rows = std::move(opened).value();
    std::fprintf(stderr, "open returned in %.1f ms\n", openMs);
    CHECK(rows->backend() == "local");
    CHECK(rows->instanceId().size() == 32);
    auto listed = std::move(rows->list(Kind::Asset, R"({"project_id":"personal:u1"})")).wait();
    CHECK(listed && text(listed.value()).find("loose-default.png") != std::string::npos);
    auto document = std::move(rows->loadDocument(DocumentKind::Workflow, "00000000000000000000000000000004")).wait();
    CHECK(document && text(document.value()).find("Loose workflow") != std::string::npos);
    auto job = std::move(rows->list(Kind::Job, "{}")).wait();
    CHECK(!job && job.error().code == Errc::NotGranted && job.error().subject == "readRows");
    auto timeline = std::move(rows->loadDocument(DocumentKind::Timeline, "00000000000000000000000000000004")).wait();
    CHECK(!timeline && timeline.error().code == Errc::NotGranted && timeline.error().subject == "readDocuments");
    auto stats = std::move(rows->started()).wait();
    CHECK(stats.has_value());
    rows->setProject("p1");
    CHECK(rows->grants().projectId == "p1");
    CHECK(rows->shutdown(Clock::now() + std::chrono::seconds(2 * kSlow)) == ShutdownStatus::Complete);
}

} // namespace

int main(int argc, char** argv) {
    const std::string which = argc > 1 ? argv[1] : "loose";
    const Fixture f = makeFixture();
    if (which == "loose") loose(f);
    if (which == "listpage") listPage(f);
    if (which == "cancel") lockedRead(f, false);
    if (which == "shutdown") lockedRead(f, true);
    if (which == "grants") grants(f);
    fs::remove_all(f.dir);
    std::fprintf(stderr, "%s: %d failure(s)\n", which.c_str(), failures);
    return failures == 0 ? 0 : 1;
}
