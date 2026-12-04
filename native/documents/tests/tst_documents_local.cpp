// Documents on the local Write lane with exclusive writer.lock:
//   tst_documents_local save      load, save, lost-reply replay, edit B survives, conflict, file, lock
//   tst_documents_local schema    a database without document_mutations keeps writes off
//   tst_documents_local settings  a tool rule written through the write instance survives a reopen
//   tst_documents_local create    migrateDatabase makes a new database that opens with local writes on
//   tst_documents_local lock      in-process & cross-process contention and crash recovery
//   tst_documents_local watch     in-process ChangeBus watch delivery for Created/Updated/Deleted
#include <nodetool/datastore/datastore.h>
#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include "test_platform.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <memory>
#include <mutex>
#include <optional>
#include <queue>
#include <string>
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

struct Fixture {
    fs::path dir;
    fs::path database;
    fs::path folder;
    std::string projectId;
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
    f.projectId = made.at("projectId");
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

std::optional<tp::ChildProcess> spawnLockHolder(const fs::path& dir, const fs::path& ready, const fs::path& release,
                                                const std::string& instanceId, const std::string& appName) {
    return tp::spawnProcess({NODETOOL_WRITER_LOCK_HELPER, "--hold", tp::pathToUtf8(dir), tp::pathToUtf8(ready),
                             tp::pathToUtf8(release), instanceId, appName});
}

void save(const Fixture& f) {
    auto opened = local::LocalDocuments::open(f.options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    CHECK(docs->backend() == "local");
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

template<class T>
concept HasRequireSingleWriterField = requires(T opts) { opts.requireSingleWriter; };

void schema(const Fixture& f) {
    CHECK(local::hasLocalWriteSchema(f.database));
    // Non-ASCII UTF-8 path must open cleanly in hasLocalWriteSchema.
    {
        const fs::path utf8Dir = f.dir / fs::path(u8"caf\u00e9-utf8");
        fs::create_directories(utf8Dir);
        const fs::path utf8Db = utf8Dir / "nodetool.sqlite3";
        fs::copy_file(f.database, utf8Db, fs::copy_options::overwrite_existing);
        CHECK(local::hasLocalWriteSchema(utf8Db));
    }
    // Pre-left_file_json schema must be rejected before enabling local writes.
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
        if (!listed) std::fprintf(stderr, "settings.list error: %s\n", listed.error().message.c_str());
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
    // Production single-writer opt-out must not exist on LocalOptions, and WriteLane rejects unlocked WriterLock.
    CHECK(!HasRequireSingleWriterField<local::LocalOptions>);
    {
        datastore::WriteLaneOptions laneOpts{f.options.writeBytecode, f.options.writeManifest, f.database,
                                             "u1",                    f.options.writeHeapBytes, f.options.projectFolders};
        auto unlocked = datastore::WriteLane::open(std::move(laneOpts), WriterLock{});
        CHECK(!unlocked.has_value());
        CHECK(unlocked.error().code == Errc::Invalid);
    }

    // 1. In-process contention: first writer holds writer.lock; second fails immediately with clear user-facing error.
    {
        auto firstOpts = f.options;
        firstOpts.appName = "nodetool-chat";
        auto first = local::LocalDocuments::open(firstOpts, grants());
        CHECK(first.has_value());
        if (!first) return;
        CHECK(first.value()->holdsWriterLock());

        auto secondOpts = f.options;
        secondOpts.appName = "nodetool-timeline";
        auto second = local::LocalDocuments::open(secondOpts, grants());
        CHECK(!second.has_value());
        CHECK(second.error().code == Errc::Busy);
        CHECK(second.error().subject == "writer_locked");
        CHECK(!second.error().retryable);
        CHECK(second.error().message.find("Database is already open in another app") != std::string::npos);
        CHECK(second.error().message.find("Close the other app and try again.") != std::string::npos);
#ifndef _WIN32
        const std::string expected = "Database is already open in another app (nodetool-chat, PID " +
                                     std::to_string(tp::currentPid()) + "). Close the other app and try again.";
        CHECK(second.error().message == expected);
#endif

        auto migrateBusy = local::migrateDatabase(f.options);
        CHECK(!migrateBusy.has_value());
        CHECK(migrateBusy.error().code == Errc::Busy);
        CHECK(!migrateBusy.error().retryable);

        CHECK(first.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        CHECK(!first.value()->holdsWriterLock());
    }

    // 2. Destructor (~LocalDocuments) releases writer.lock cleanly without explicit shutdown().
    {
        {
            auto scoped = local::LocalDocuments::open(f.options, grants());
            CHECK(scoped.has_value());
            if (!scoped) return;
            CHECK(scoped.value()->holdsWriterLock());
        }
        auto reopened = local::LocalDocuments::open(f.options, grants());
        CHECK(reopened.has_value());
        if (reopened) {
            CHECK(reopened.value()->holdsWriterLock());
        }
    }

    // 3. Cross-process contention: child holds OS lock -> LocalDocuments::open refuses immediately without touching SQLite.
    {
        const fs::path ready = f.dir / "holder.ready";
        const fs::path release = f.dir / "holder.release";
        auto child = spawnLockHolder(f.dir, ready, release, "other-native-app", "nodetool-timeline");
        CHECK(child.has_value());
        if (!child) return;
        CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));

        auto blocked = local::LocalDocuments::open(f.options, grants());
        CHECK(!blocked.has_value());
        CHECK(blocked.error().code == Errc::Busy);
        CHECK(blocked.error().subject == "writer_locked");
        CHECK(!blocked.error().retryable);
        CHECK(blocked.error().message.find("Database is already open in another app") != std::string::npos);
        CHECK(blocked.error().message.find("Close the other app and try again.") != std::string::npos);
#ifndef _WIN32
        CHECK(blocked.error().message.find("nodetool-timeline, PID ") != std::string::npos);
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

    // 4. Crash recovery: child exiting abruptly via _Exit releases OS advisory lock immediately.
    {
        const fs::path ready = f.dir / "crash.ready";
        const fs::path trigger = f.dir / "crash.trigger";
        auto child = tp::spawnProcess({NODETOOL_WRITER_LOCK_HELPER, "--hold-exit", tp::pathToUtf8(f.dir),
                                       tp::pathToUtf8(ready), tp::pathToUtf8(trigger), "crashed-inst", "nodetool-chat"});
        CHECK(child.has_value());
        if (!child) return;
        CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));

        auto whileAlive = local::LocalDocuments::open(f.options, grants());
        CHECK(!whileAlive.has_value());
        CHECK(whileAlive.error().code == Errc::Busy);

        writeFile(trigger, "exit");
        CHECK(child->wait() == 0);

        auto recovered = local::LocalDocuments::open(f.options, grants());
        CHECK(recovered.has_value());
        if (recovered) {
            CHECK(recovered.value()->holdsWriterLock());
            auto loaded = std::move(recovered.value()->load(DocumentKind::Timeline, f.timelineId)).wait();
            CHECK(loaded.has_value());
            CHECK(recovered.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        }
    }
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
    dsOpts.writeBytecode = f.options.writeBytecode;
    dsOpts.writeManifest = f.options.writeManifest;
    dsOpts.userId = "u1";
    dsOpts.projectFolders = f.options.projectFolders;
    dsOpts.appName = "nodetool-watch-test";

    auto storeRes = datastore::Datastore::open(std::move(dsOpts));
    CHECK(storeRes.has_value());
    if (!storeRes) return;
    auto store = std::move(storeRes).value();

    auto docsRes = local::open(store, local::LocalDocumentsOptions{grants(), nullptr});
    CHECK(docsRes.has_value());
    if (!docsRes) return;
    auto docs = std::move(docsRes).value();
    CHECK(docs->instanceId() == store->instanceId());

    auto rx = std::make_shared<ManualReceiver>();
    auto filteredRx = std::make_shared<ManualReceiver>();
    auto ungrantedRx = std::make_shared<ManualReceiver>();
    std::vector<DocumentEvent> events;
    std::vector<DocumentEvent> filteredEvents;
    std::vector<DocumentEvent> ungrantedEvents;

    std::string r1;
    {
        auto sub = docs->watch(DocumentKind::Timeline, f.timelineId, rx,
                               [&events](const DocumentEvent& ev) { events.push_back(ev); });
        auto filteredSub = docs->watch(local::WatchFilter{DocumentKind::Timeline, f.projectId, {}}, filteredRx,
                                       [&filteredEvents](const DocumentEvent& ev) { filteredEvents.push_back(ev); });
        auto ungrantedSub = docs->watch(DocumentKind::Workflow, {}, ungrantedRx,
                                        [&ungrantedEvents](const DocumentEvent& ev) { ungrantedEvents.push_back(ev); });

        // 1. Real save() commits and publishes Updated onto Datastore::changes().
        auto saved = std::move(docs->save(request(f, "a", f.updatedAt, "watch-edit-1"))).wait();
        CHECK(saved.has_value());
        if (!saved) return;
        r1 = saved.value().revision.updatedAt;

        CHECK(rx->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(filteredRx->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(events.size() == 1);
        if (events.size() == 1) {
            CHECK(events[0].kind == DocumentKind::Timeline);
            CHECK(events[0].id == f.timelineId);
            CHECK(events[0].event == ChangeEvent::Updated);
            CHECK(events[0].revision.updatedAt == r1);
            CHECK(events[0].writerInstance == store->instanceId());
        }
        CHECK(filteredEvents.size() == 1 && filteredEvents[0].id == f.timelineId);

        // 2. Replayed save does not emit a duplicate change event.
        auto replayed = std::move(docs->save(request(f, "a", f.updatedAt, "watch-edit-1"))).wait();
        CHECK(replayed && replayed.value().replayed);
        CHECK(rx->drainAll() == 0);

        // 3. Created & Deleted events on Datastore::changes() deliver Created/Deleted and respect filters + grants.
        store->changes().publish(
            datastore::ChangeEvent{"timeline", f.timelineId, f.projectId, "created", "2026-12-04T00:00:01Z", "other", 1});
        store->changes().publish(
            datastore::ChangeEvent{"timeline", f.timelineId, f.projectId, "deleted", std::nullopt, "other", 0});
        // Different project must be ignored by filteredSub.
        store->changes().publish(
            datastore::ChangeEvent{"timeline", "other-tl", "other-proj", "created", "2026-12-04T00:00:02Z", "other", 1});
        // Ungranted kind must be ignored by ungrantedSub.
        store->changes().publish(
            datastore::ChangeEvent{"workflow", "wf-1", f.projectId, "created", "2026-12-04T00:00:03Z", "other", 1});

        CHECK(rx->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(rx->waitAndDrainOne(std::chrono::milliseconds(500)));
        (void)rx->drainAll();
        (void)filteredRx->drainAll();
        (void)ungrantedRx->drainAll();

        CHECK(events.size() == 3);
        if (events.size() == 3) {
            CHECK(events[1].event == ChangeEvent::Created && events[1].revision.updatedAt == "2026-12-04T00:00:01Z");
            CHECK(events[2].event == ChangeEvent::Deleted && events[2].revision.updatedAt.empty());
        }
        CHECK(filteredEvents.size() == 3);
        CHECK(ungrantedEvents.empty());
    }

    // 4. After Subscription is destroyed, subsequent saves produce no callbacks.
    auto saved2 = std::move(docs->save(request(f, "b", r1, "watch-edit-2"))).wait();
    CHECK(saved2.has_value());
    (void)rx->drainAll();
    CHECK(events.size() == 3);

    // 5. Shutting down borrowed LocalDocuments does NOT shut down the shared Datastore.
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    CHECK(store->holdsWriterLock());
    CHECK(store->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    CHECK(!store->holdsWriterLock());
}

} // namespace

int main(int argc, char** argv) try {
    const tp::WsaGuard wsa;
    const std::string which = argc > 1 ? argv[1] : "save";
    const Fixture f = makeFixture(which);
    if (which == "save") save(f);
    else if (which == "schema") schema(f);
    else if (which == "settings") settings(f);
    else if (which == "create") create(f);
    else if (which == "lock") lockContention(f);
    else if (which == "watch") watchLocal(f);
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
