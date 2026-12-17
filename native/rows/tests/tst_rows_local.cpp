// Rows read-only on the local Read lane, against a real migrated SQLite
// database with loose rows.
//   tst_rows_local loose     loose rows answer under Personal, under query_only
//   tst_rows_local listpage  listPage serializes ListOptions and returns RowPage
//   tst_rows_local cancel    a read that waits on a locked database ends promptly
//   tst_rows_local shutdown  shutdown with an open read meets its deadline
//   tst_rows_local grants        LocalRows opens at once, reads rows, refuses ungranted kinds
//   tst_rows_local watch         LocalRows::watch receives mapped RowEvents and stops on unsubscribe
//   tst_rows_local cross_domain  LocalDocuments::save on shared Datastore delivers live RowEvent to LocalRows::watch
//   tst_rows_local typed         typed.h decodes LocalRows payloads for Asset/Project/Job/Thread/Message
#include <nodetool/datastore/datastore.h>
#include <nodetool/documents/local.h>
#include <nodetool/rows/local.h>
#include <nodetool/rows/typed.h>

#include <nlohmann/json.hpp>
#include <fcntl.h>
#include <spawn.h>
#include <sqlite3.h>
#include <sys/wait.h>
#include <unistd.h>

#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <memory>
#include <mutex>
#include <queue>
#include <stop_token>
#include <string>
#include <thread>
#include <vector>

extern char** environ;

namespace {

namespace fs = std::filesystem;
using namespace nodetool;
using namespace nodetool::rows;
using Clock = std::chrono::steady_clock;

#if defined(__has_feature)
#if __has_feature(thread_sanitizer) || __has_feature(address_sanitizer)
constexpr int kSlow = 10;
#else
constexpr int kSlow = 1;
#endif
#else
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

int runProcess(const std::vector<std::string>& args, const fs::path& stdoutFile) {
    if (args.empty()) return -1;
    posix_spawn_file_actions_t actions{};
    if (::posix_spawn_file_actions_init(&actions) != 0) return -1;
    const std::string outPath = stdoutFile.empty() ? std::string("/dev/null") : stdoutFile.string();
    (void)::posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, outPath.c_str(), O_WRONLY | O_CREAT | O_TRUNC,
                                             0600);
    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (const auto& arg : args) argv.push_back(const_cast<char*>(arg.c_str()));
    argv.push_back(nullptr);
    pid_t pid = -1;
    const int rc = ::posix_spawn(&pid, argv[0], &actions, nullptr, argv.data(), environ);
    (void)::posix_spawn_file_actions_destroy(&actions);
    if (rc != 0) return -1;
    int status = 0;
    while (::waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) return -1;
    }
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

Fixture makeFixture() {
    Fixture f;
    f.dir = fs::temp_directory_path() / ("rows-local-" + std::to_string(::getpid()));
    fs::remove_all(f.dir);
    fs::create_directories(f.dir);
    f.database = f.dir / "nodetool.sqlite3";
    CHECK(runProcess({NODETOOL_NODE_EXECUTABLE, NODETOOL_READ_FIXTURE_SCRIPT, f.database.string(), "u1"}, {}) == 0);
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
                     static_cast<double>(stats.value().heapBytes) / static_cast<double>(1U << 20U));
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
    CHECK(ms < static_cast<long long>(500) * kSlow);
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

    // A3-9: Standalone LocalRows retains writer.lock while open so a second writer fails with Busy,
    // and releases writer.lock cleanly on shutdown.
    CHECK(rows->datastore()->holdsWriterLock());
    auto contended = datastore::WriterLock::acquire(f.dir, "second-writer", "nodetool-other");
    CHECK(!contended.has_value() && contended.error().code == Errc::Busy);

    CHECK(rows->shutdown(Clock::now() + std::chrono::seconds(2 * kSlow)) == ShutdownStatus::Complete);
    CHECK(!rows->datastore()->holdsWriterLock());
    CHECK(datastore::WriterLock::acquire(f.dir, "after-shutdown").has_value());
}

// Thread-safe queue receiver driven from the test thread.
class ManualReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override {
        {
            std::lock_guard lock(m_mutex);
            m_queue.push(std::move(fn));
        }
        m_cv.notify_all();
    }
    bool waitAndDrainOne(std::chrono::milliseconds timeout) {
        std::function<void()> fn;
        {
            std::unique_lock lock(m_mutex);
            if (!m_cv.wait_for(lock, timeout, [this] { return !m_queue.empty(); })) return false;
            fn = std::move(m_queue.front());
            m_queue.pop();
        }
        fn();
        return true;
    }
    std::size_t drainAll() {
        std::size_t count = 0;
        for (;;) {
            std::function<void()> fn;
            {
                std::lock_guard lock(m_mutex);
                if (m_queue.empty()) break;
                fn = std::move(m_queue.front());
                m_queue.pop();
            }
            fn();
            ++count;
        }
        return count;
    }

private:
    std::mutex m_mutex;
    std::condition_variable m_cv;
    std::queue<std::function<void()>> m_queue;
};

void watchLocal(const Fixture& f) {
    datastore::DatastoreOptions dsOpts;
    dsOpts.database = f.database;
    dsOpts.readBytecode = f.bytecode;
    dsOpts.readManifest = f.manifest;
    dsOpts.userId = "u1";

    auto storeRes = datastore::Datastore::open(dsOpts);
    CHECK(storeRes.has_value());
    if (!storeRes) return;
    auto store = std::move(storeRes).value();

    RowGrants g;
    g.ownerId = "u1";
    g.projectId = "p1";
    g.readRows = {Kind::Asset, Kind::Timeline, Kind::ImageDocument};
    auto rowsRes = local::open(store, g);
    CHECK(rowsRes.has_value());
    if (!rowsRes) return;
    auto rows = std::move(rowsRes).value();
    CHECK(rows->instanceId() == store->instanceId());

    // A3-4: Second owner on the same Datastore must never receive owner u1's metadata.
    RowGrants gOwnerB = g;
    gOwnerB.ownerId = "u2";
    auto rowsBRes = local::open(store, gOwnerB);
    CHECK(rowsBRes.has_value());
    if (!rowsBRes) return;
    auto rowsOwnerB = std::move(rowsBRes).value();

    auto assetRx = std::make_shared<ManualReceiver>();
    auto sketchRx = std::make_shared<ManualReceiver>();
    auto ungrantedRx = std::make_shared<ManualReceiver>();
    auto ownerBRx = std::make_shared<ManualReceiver>();
    std::vector<RowEvent> assetEvents;
    std::vector<RowEvent> sketchEvents;
    std::vector<RowEvent> ungrantedEvents;
    std::vector<RowEvent> ownerBEvents;

    {
        auto subAsset = rows->watch(Kind::Asset, assetRx,
                                    [&assetEvents](const RowEvent& ev) { assetEvents.push_back(ev); });
        auto subSketch = rows->watch(Kind::ImageDocument, sketchRx,
                                     [&sketchEvents](const RowEvent& ev) { sketchEvents.push_back(ev); });
        auto subUngranted = rows->watch(Kind::Workflow, ungrantedRx,
                                        [&ungrantedEvents](const RowEvent& ev) { ungrantedEvents.push_back(ev); });
        auto subOwnerB = rowsOwnerB->watch(Kind::Asset, ownerBRx,
                                           [&ownerBEvents](const RowEvent& ev) { ownerBEvents.push_back(ev); });

        store->changes().publish(
            datastore::ChangeEvent{"asset", "a-1", "p1", "created", "2026-12-04T00:00:01Z", "inst-x", 0, "u1"});
        store->changes().publish(
            datastore::ChangeEvent{"sketch", "sk-1", "p1", "updated", "2026-12-04T00:00:02Z", "inst-x", 2, "u1"});
        store->changes().publish(
            datastore::ChangeEvent{"asset", "a-1", "p1", "deleted", std::nullopt, "inst-x", 0, "u1"});
        // A3-5: ID-bearing event with empty projectId MUST NOT pass a non-empty grants.projectId filter.
        store->changes().publish(
            datastore::ChangeEvent{"asset", "a-noproj", {}, "deleted", std::nullopt, "inst-x", 0, "u1"});
        // A3-5: ID-free Resync with empty projectId DOES pass the projectId filter.
        store->changes().publish(
            datastore::ChangeEvent{"asset", {}, {}, "resync", std::nullopt, "inst-x", 0, "u1"});
        // A3-4: Another owner's event and unlabeled ID-bearing event must be isolated from u1.
        store->changes().publish(
            datastore::ChangeEvent{"asset", "a-u2", "p1", "created", "2026-12-04T00:00:04Z", "inst-x", 0, "u2"});
        store->changes().publish(
            datastore::ChangeEvent{"asset", "a-noowner", "p1", "created", "2026-12-04T00:00:05Z", "inst-x", 0, {}});
        // Ungranted kind must be filtered out.
        store->changes().publish(
            datastore::ChangeEvent{"workflow", "wf-1", "p1", "created", "2026-12-04T00:00:03Z", "inst-x", 0, "u1"});

        CHECK(assetRx->waitAndDrainOne(std::chrono::milliseconds(500 * kSlow)));
        CHECK(assetRx->waitAndDrainOne(std::chrono::milliseconds(500 * kSlow)));
        CHECK(assetRx->waitAndDrainOne(std::chrono::milliseconds(500 * kSlow)));
        CHECK(sketchRx->waitAndDrainOne(std::chrono::milliseconds(500 * kSlow)));
        CHECK(ownerBRx->waitAndDrainOne(std::chrono::milliseconds(500 * kSlow)));
        (void)assetRx->drainAll();
        (void)sketchRx->drainAll();
        (void)ungrantedRx->drainAll();
        (void)ownerBRx->drainAll();

        CHECK(assetEvents.size() == 3);
        if (assetEvents.size() == 3) {
            CHECK(assetEvents[0].kind == Kind::Asset && assetEvents[0].id == "a-1" &&
                  assetEvents[0].event == ChangeEvent::Created &&
                  assetEvents[0].revision.updatedAt == "2026-12-04T00:00:01Z" &&
                  assetEvents[0].writerInstance == "inst-x");
            CHECK(assetEvents[1].kind == Kind::Asset && assetEvents[1].id == "a-1" &&
                  assetEvents[1].event == ChangeEvent::Deleted && assetEvents[1].revision.updatedAt.empty());
            CHECK(assetEvents[2].kind == Kind::Asset && assetEvents[2].id.empty() &&
                  assetEvents[2].event == ChangeEvent::Resync);
        }
        CHECK(sketchEvents.size() == 1);
        if (sketchEvents.size() == 1) {
            CHECK(sketchEvents[0].kind == Kind::ImageDocument && sketchEvents[0].id == "sk-1" &&
                  sketchEvents[0].event == ChangeEvent::Updated && sketchEvents[0].revision.schemaVersion == 2);
        }
        CHECK(ungrantedEvents.empty());
        CHECK(ownerBEvents.size() == 1 && ownerBEvents[0].id == "a-u2");
    }

    // After Subscription drop, subsequent events are silenced.
    store->changes().publish(datastore::ChangeEvent{"asset", "a-2", "p1", "created", std::nullopt, "inst-x", 0, "u1"});
    (void)assetRx->drainAll();
    CHECK(assetEvents.size() == 3);

    // A3-8: An un-dropped LocalRows::watch Subscription must NOT keep Datastore or writer.lock alive.
    {
        auto leakRowsRes = local::open(store, g);
        CHECK(leakRowsRes.has_value());
        Subscription danglingSub;
        if (leakRowsRes) {
            danglingSub = leakRowsRes.value()->watch(Kind::Asset, assetRx, [](const RowEvent&) {});
        }
        leakRowsRes.value().reset();
        rowsOwnerB.reset();
        rows.reset();
        store.reset();  // Last shared_ptr<Datastore> drops while danglingSub is still alive!

        auto freshStore = datastore::Datastore::open(dsOpts);
        CHECK(freshStore.has_value());
        if (freshStore) {
            CHECK(freshStore.value()->holdsWriterLock());
            CHECK(freshStore.value()->shutdown(Clock::now() + std::chrono::seconds(2 * kSlow)) ==
                  ShutdownStatus::Complete);
        }
        danglingSub = Subscription{};
    }
}

void crossDomain(const Fixture& f) {
    // Build a real write fixture with a project, folder, and timeline, then open ONE shared
    // Datastore with both write and read modules, compose LocalDocuments + LocalRows, and
    // prove LocalDocuments::save() immediately delivers a live RowEvent to LocalRows::watch()!
    const fs::path dbPath = f.dir / "cross-domain.sqlite3";
    const fs::path folder = f.dir / "project";
    const fs::path outJson = f.dir / "write-fixture.json";
    CHECK(runProcess({NODETOOL_NODE_EXECUTABLE, NODETOOL_WRITE_FIXTURE_SCRIPT, dbPath.string(), folder.string(), "u1"},
                     outJson) == 0);
    const auto made = nlohmann::json::parse(readText(outJson));
    const std::string timelineId = made.at("timelineId");
    const std::string updatedAt = made.at("updatedAt");

    datastore::DatastoreOptions dsOpts;
    dsOpts.database = dbPath;
    dsOpts.writeModuleDir = NODETOOL_DOCUMENTS_MODULE_DIR;
    dsOpts.readModuleDir = NODETOOL_ROWS_MODULE_DIR;
    dsOpts.userId = "u1";
    dsOpts.projectFolders = {folder};
    dsOpts.appName = "nodetool-cross-domain";

    auto storeRes = datastore::Datastore::open(std::move(dsOpts));
    CHECK(storeRes.has_value());
    if (!storeRes) return;
    auto store = std::move(storeRes).value();
    CHECK(store->holdsWriterLock());

    documents::DocumentGrants docGrants;
    docGrants.ownerId = "u1";
    docGrants.readDocuments = {documents::DocumentKind::Timeline};
    docGrants.writeDocuments = {documents::DocumentKind::Timeline};
    auto docsRes = documents::local::open(store, documents::local::LocalDocumentsOptions{docGrants, nullptr});
    CHECK(docsRes.has_value());
    if (!docsRes) return;
    auto docs = std::move(docsRes).value();

    RowGrants rowGrants;
    rowGrants.ownerId = "u1";
    rowGrants.readRows = {Kind::Timeline, Kind::Setting, Kind::Project};
    rowGrants.readDocuments = {DocumentKind::Timeline};
    auto rowsRes = local::open(store, rowGrants);
    CHECK(rowsRes.has_value());
    if (!rowsRes) return;
    auto rows = std::move(rowsRes).value();

    auto rx = std::make_shared<ManualReceiver>();
    auto settingRx = std::make_shared<ManualReceiver>();
    std::vector<RowEvent> received;
    std::vector<RowEvent> settingReceived;
    auto sub = rows->watch(Kind::Timeline, rx, [&received](const RowEvent& ev) { received.push_back(ev); });
    auto settingSub =
        rows->watch(Kind::Setting, settingRx, [&settingReceived](const RowEvent& ev) { settingReceived.push_back(ev); });

    const std::string payload =
        nlohmann::json{{"document",
                        {{"tracks", nlohmann::json::array()},
                         {"clips", nlohmann::json::array()},
                         {"markers", nlohmann::json::array({{{"id", "m1"}, {"timeMs", 0}, {"label", "cross-domain-edit"}}})}}}}
            .dump();
    std::vector<std::byte> payloadBytes(payload.size());
    for (std::size_t i = 0; i < payload.size(); ++i) payloadBytes[i] = static_cast<std::byte>(payload[i]);

    documents::SaveRequest saveReq;
    saveReq.kind = documents::DocumentKind::Timeline;
    saveReq.id = timelineId;
    saveReq.mutationId = std::string(32, 'c');
    saveReq.base = {updatedAt, 0};
    saveReq.body = Bytes(std::move(payloadBytes));

    auto saved = std::move(docs->save(std::move(saveReq))).wait();
    CHECK(saved.has_value());
    if (!saved) {
        std::fprintf(stderr, "cross_domain save failed: %s\n", saved.error().message.c_str());
        return;
    }

    CHECK(rx->waitAndDrainOne(std::chrono::milliseconds(500 * kSlow)));
    CHECK(received.size() == 1);
    if (received.size() == 1) {
        CHECK(received[0].kind == Kind::Timeline);
        CHECK(received[0].id == timelineId);
        CHECK(received[0].event == ChangeEvent::Updated);
        CHECK(received[0].revision.updatedAt == saved.value().revision.updatedAt);
        CHECK(received[0].writerInstance == store->instanceId());
    }

    // A3-6: Cancelled-after-commit save + replayed retry delivers RowEvent to LocalRows::watch EXACTLY ONCE.
    {
        struct CancelGate {
            std::stop_source stop;
            std::mutex mu;
            std::condition_variable cv;
            bool callerReturned = false;
        };
        auto cancelGate = std::make_shared<CancelGate>();
        class InlineReceiver final : public Receiver {
        public:
            void post(std::function<void()> fn) override { fn(); }
            std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
        };
        auto inlineRx = std::make_shared<InlineReceiver>();
        auto triggerSub = store->changes().subscribe(
            inlineRx, [cancelGate](const datastore::ChangeEvent&) {
                cancelGate->stop.request_stop();
                std::unique_lock lock(cancelGate->mu);
                cancelGate->cv.wait_for(lock, std::chrono::seconds(2), [&] { return cancelGate->callerReturned; });
            });

        const std::string payload2 =
            nlohmann::json{{"document",
                            {{"tracks", nlohmann::json::array()},
                             {"clips", nlohmann::json::array()},
                             {"markers", nlohmann::json::array({{{"id", "m2"}, {"timeMs", 0}, {"label", "cancel-replay"}}})}}}}
                .dump();
        std::vector<std::byte> payload2Bytes(payload2.size());
        for (std::size_t i = 0; i < payload2.size(); ++i) payload2Bytes[i] = static_cast<std::byte>(payload2[i]);
        const Bytes body2(std::move(payload2Bytes));

        documents::SaveRequest req2{documents::DocumentKind::Timeline, timelineId, std::string(32, 'd'),
                                    saved.value().revision, body2, {}};
        auto cancelled = std::move(docs->save(req2)).wait(cancelGate->stop.get_token());
        {
            std::lock_guard lock(cancelGate->mu);
            cancelGate->callerReturned = true;
        }
        cancelGate->cv.notify_all();
        triggerSub = Subscription{};
        CHECK(!cancelled.has_value() && cancelled.error().code == Errc::Cancelled);

        auto replayed = std::move(docs->save(req2)).wait();
        CHECK(replayed.has_value() && replayed.value().replayed);
        CHECK(rx->waitAndDrainOne(std::chrono::milliseconds(500 * kSlow)));
        (void)rx->drainAll();
        CHECK(received.size() == 2);
        if (received.size() == 2 && replayed) {
            CHECK(received[1].revision.updatedAt == replayed.value().revision.updatedAt);
        }
    }

    // A3-12: settings::module(datastore.writeCaller())->setToolRule(...) path notifies LocalRows::watch(Kind::Setting).
    {
        (void)settingRx->drainAll();
        auto setRule = store->writeCaller()("settings.setToolRule", R"({"name":"web_fetch","rule":"always_allow"})",
                                            Priority::Interactive)
                           .wait();
        CHECK(setRule.has_value());
        CHECK(settingRx->waitAndDrainOne(std::chrono::milliseconds(500 * kSlow)));
        (void)settingRx->drainAll();
        CHECK(settingReceived.size() == 1);
        if (settingReceived.size() == 1) {
            CHECK(settingReceived[0].kind == Kind::Setting);
            CHECK(settingReceived[0].event == ChangeEvent::Updated);
            CHECK(settingReceived[0].writerInstance == store->instanceId());
        }
    }

    // And LocalRows reads the committed edit from the same shared SQLite DB.
    auto fetched = std::move(rows->loadDocument(DocumentKind::Timeline, timelineId)).wait();
    CHECK(fetched.has_value());
    if (fetched) {
        CHECK(text(fetched.value()).find("cancel-replay") != std::string::npos);
    }

    settingSub = Subscription{};
    sub = Subscription{};
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(2 * kSlow)) == ShutdownStatus::Complete);
    CHECK(rows->shutdown(Clock::now() + std::chrono::seconds(2 * kSlow)) == ShutdownStatus::Complete);
    CHECK(store->holdsWriterLock());  // borrowed facades never shut down shared Datastore
    CHECK(store->shutdown(Clock::now() + std::chrono::seconds(5 * kSlow)) == ShutdownStatus::Complete);
    CHECK(!store->holdsWriterLock());

    // A3-7: Borrowing LocalRows::shutdown cancels its own queued read without affecting another LocalRows facade.
    {
        datastore::DatastoreOptions readOnlyOpts;
        readOnlyOpts.database = f.database;
        readOnlyOpts.readModuleDir = NODETOOL_ROWS_MODULE_DIR;
        readOnlyOpts.userId = "u1";
        readOnlyOpts.appName = "nodetool-cross-domain-borrow";
        auto roStoreRes = datastore::Datastore::open(std::move(readOnlyOpts));
        CHECK(roStoreRes.has_value());
        if (roStoreRes) {
            auto roStore = std::move(roStoreRes).value();
            RowGrants assetGrants;
            assetGrants.ownerId = "u1";
            assetGrants.readRows = {Kind::Asset};
            auto rowsARes = local::open(roStore, assetGrants);
            auto rowsBRes = local::open(roStore, assetGrants);
            CHECK(rowsARes.has_value() && rowsBRes.has_value());
            if (rowsARes && rowsBRes) {
                auto rowsA = std::move(rowsARes).value();
                auto rowsB = std::move(rowsBRes).value();
                CHECK(std::move(rowsA->started()).wait().has_value());

                sqlite3* dbLock = lockDatabase(f);
                auto blockedA = rowsA->list(Kind::Asset, R"({"project_id":"personal:u1"})");
                std::this_thread::sleep_for(std::chrono::milliseconds(100 * kSlow));

                auto queuedB = rowsB->list(Kind::Asset, R"({"project_id":"personal:u1"})");
                CHECK(rowsB->shutdown(Clock::now() + std::chrono::seconds(2 * kSlow)) == ShutdownStatus::Complete);
                auto resB = std::move(queuedB).wait();
                CHECK(!resB.has_value() && resB.error().code == Errc::Cancelled);

                CHECK(sqlite3_exec(dbLock, "rollback;", nullptr, nullptr, nullptr) == SQLITE_OK);
                sqlite3_close(dbLock);

                auto resA = std::move(blockedA).wait();
                CHECK(resA.has_value());
                CHECK(rowsA->shutdown(Clock::now() + std::chrono::seconds(2 * kSlow)) == ShutdownStatus::Complete);
            }
            CHECK(roStore->shutdown(Clock::now() + std::chrono::seconds(5 * kSlow)) == ShutdownStatus::Complete);
        }
    }
}

void typedLocal(const Fixture& f) {
    auto rows = openAll(f);
    if (!rows) return;

    const std::string assetId = "00000000000000000000000000000001";
    const std::string foreignAssetId = "00000000000000000000000000000003";
    const std::string projectId = "00000000000000000000000000000005";
    const std::string jobId = "00000000000000000000000000000006";
    const std::string threadId = "00000000000000000000000000000007";
    const std::string messageId = "00000000000000000000000000000008";

    // Asset + AssetPage + missing ("null" -> NotFound)
    auto rawAsset = std::move(rows->get(Kind::Asset, assetId, Priority::Interactive)).wait();
    CHECK(rawAsset.has_value());
    if (rawAsset) {
        auto decoded = decodeAsset(rawAsset.value());
        CHECK(decoded && decoded.value().id == assetId && decoded.value().name == "loose-default.png" &&
              decoded.value().project_id == std::optional<std::string>{"personal:u1"});
    }
    auto foreignAsset = std::move(rows->get(Kind::Asset, foreignAssetId, Priority::Interactive)).wait();
    CHECK(foreignAsset.has_value());
    if (foreignAsset) {
        auto decoded = decodeAsset(foreignAsset.value());
        CHECK(!decoded && decoded.error().code == Errc::NotFound);
    }
    ListOptions assetOpts;
    assetOpts.projectId = "personal:u1";
    assetOpts.limit = 1;
    auto rawAssetPage = std::move(rows->listPage(Kind::Asset, assetOpts, Priority::Interactive)).wait();
    CHECK(rawAssetPage.has_value());
    if (rawAssetPage) {
        auto page = decodeAssetPage(rawAssetPage.value());
        CHECK(bool(page) && page.value().assets.size() == 1);
        if (page) {
            const auto& next = page.value().next;
            CHECK(next.has_value());
            if (next.has_value()) { CHECK(*next == rawAssetPage.value().nextCursor); }
        }
    }

    // Project + ProjectPage (LocalRows snake_case model row normalized to ProjectResponse)
    auto rawProject = std::move(rows->get(Kind::Project, projectId, Priority::Interactive)).wait();
    CHECK(rawProject.has_value());
    if (rawProject) {
        auto decoded = decodeProject(rawProject.value());
        CHECK(decoded && decoded.value().id == projectId && decoded.value().name == "Demo Project" &&
              decoded.value().kind == "spot" && !decoded.value().isPersonal &&
              decoded.value().createdAt == "2026-12-01T00:00:04.000Z" &&
              decoded.value().updatedAt == "2026-12-01T00:00:05.000Z");
    }
    auto rawProjectPage = std::move(rows->listPage(Kind::Project, {}, Priority::Interactive)).wait();
    CHECK(rawProjectPage.has_value());
    if (rawProjectPage) {
        auto page = decodeProjectPage(rawProjectPage.value());
        CHECK(page && page.value().projects.size() == 1 && page.value().projects[0].id == projectId);
    }

    // Job + JobPage
    auto rawJob = std::move(rows->get(Kind::Job, jobId, Priority::Interactive)).wait();
    CHECK(rawJob.has_value());
    if (rawJob) {
        auto decoded = decodeJob(rawJob.value());
        CHECK(decoded && decoded.value().id == jobId && decoded.value().status == "completed" &&
              decoded.value().name == std::optional<std::string>{"Local Render"});
    }
    ListOptions jobOpts;
    jobOpts.projectId = projectId;
    auto rawJobPage = std::move(rows->listPage(Kind::Job, jobOpts, Priority::Interactive)).wait();
    CHECK(rawJobPage.has_value());
    if (rawJobPage) {
        auto page = decodeJobPage(rawJobPage.value());
        CHECK(page && page.value().jobs.size() == 1 && page.value().jobs[0].id == jobId);
    }

    // Thread + ThreadPage
    auto rawThread = std::move(rows->get(Kind::Thread, threadId, Priority::Interactive)).wait();
    CHECK(rawThread.has_value());
    if (rawThread) {
        auto decoded = decodeThread(rawThread.value());
        CHECK(decoded && decoded.value().id == threadId &&
              decoded.value().title == std::optional<std::string>{"Local Thread"} &&
              decoded.value().kind == protocol::threads::ThreadKind::Chat);
    }
    ListOptions threadOpts;
    threadOpts.projectId = projectId;
    auto rawThreadPage = std::move(rows->listPage(Kind::Thread, threadOpts, Priority::Interactive)).wait();
    CHECK(rawThreadPage.has_value());
    if (rawThreadPage) {
        auto page = decodeThreadPage(rawThreadPage.value());
        CHECK(page && page.value().threads.size() == 1 && page.value().threads[0].id == threadId);
    }

    // Message + MessagePage
    auto rawMsg = std::move(rows->get(Kind::Message, messageId, Priority::Interactive)).wait();
    CHECK(rawMsg.has_value());
    if (rawMsg) {
        auto decoded = decodeMessage(rawMsg.value());
        CHECK(bool(decoded) && decoded.value().id == messageId && decoded.value().thread_id == threadId &&
              decoded.value().role == "assistant");
        if (decoded) {
            CHECK(decoded.value().type == "message");
            CHECK(!decoded.value().created_at.empty());
            CHECK(decoded.value().updated_at == decoded.value().created_at);
            const auto& content = decoded.value().content;
            CHECK(content.has_value());
            if (content.has_value()) {
                CHECK(std::holds_alternative<std::string>(*content) &&
                      std::get<std::string>(*content) == "Hello local");
            }
        }
    }
    ListOptions msgOpts;
    msgOpts.rawQueryJson = R"({"thread_id":")" + threadId + R"("})";
    auto rawMsgPage = std::move(rows->listPage(Kind::Message, msgOpts, Priority::Interactive)).wait();
    CHECK(rawMsgPage.has_value());
    if (rawMsgPage) {
        auto page = decodeMessagePage(rawMsgPage.value());
        CHECK(bool(page) && page.value().messages.size() == 1);
        if (page && page.value().messages.size() == 1) {
            const auto& msg = page.value().messages[0];
            CHECK(msg.id == messageId);
            CHECK(msg.type == "message");
            CHECK(!msg.created_at.empty());
            CHECK(msg.updated_at == msg.created_at);
        }
    }

    CHECK(rows->shutdown(Clock::now() + std::chrono::seconds(2 * kSlow)) == ShutdownStatus::Complete);
}

} // namespace

int main(int argc, char** argv) try {
    const std::string which = argc > 1 ? argv[1] : "loose";
    const Fixture f = makeFixture();
    if (which == "loose") loose(f);
    if (which == "listpage") listPage(f);
    if (which == "cancel") lockedRead(f, false);
    if (which == "shutdown") lockedRead(f, true);
    if (which == "grants") grants(f);
    if (which == "watch") watchLocal(f);
    if (which == "cross_domain") crossDomain(f);
    if (which == "typed") typedLocal(f);
    fs::remove_all(f.dir);
    std::fprintf(stderr, "%s: %d failure(s)\n", which.c_str(), failures);
    return failures == 0 ? 0 : 1;
} catch (const std::exception& error) {
    std::fprintf(stderr, "unhandled exception: %s\n", error.what());
    return 1;
} catch (...) {
    std::fprintf(stderr, "unhandled unknown exception\n");
    return 1;
}
