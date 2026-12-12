// Documents on the local Write lane with exclusive writer.lock:
//   tst_documents_local save      load, save, lost-reply replay, edit B survives, conflict, file, lock
//   tst_documents_local schema    a database without document_mutations keeps writes off
//   tst_documents_local settings  a tool rule written through the write instance survives a reopen
//   tst_documents_local create    migrateDatabase makes a new database that opens with local writes on
//   tst_documents_local lock      in-process & cross-process contention and crash recovery
//   tst_documents_local watch     in-process ChangeBus watch delivery for Created/Updated/Deleted
//   tst_documents_local validate  C++ strict timeline validation + refsOf parity on LocalDocuments
#include <nodetool/datastore/datastore.h>
#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include "test_platform.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>
#include <algorithm>

#include <atomic>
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
#include <stop_token>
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
    std::string gameId;
    std::string workflowId;
    std::string workflowUpdatedAt;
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
    f.gameId = made.at("gameId");
    f.workflowId = made.at("workflowId");
    f.workflowUpdatedAt = made.at("workflowUpdatedAt");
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

// The local backend saves a native game through documents.save and replays a lost reply.
// Its revision is the integer document revision as a decimal string (R3).
void nativeGame(const Fixture& f) {
    DocumentGrants g;
    g.ownerId = "u1";
    g.readDocuments = g.writeDocuments = {DocumentKind::NativeGame};
    auto opened = local::LocalDocuments::open(f.options, g);
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    auto loaded = std::move(docs->load(DocumentKind::NativeGame, f.gameId)).wait();
    CHECK(loaded && loaded.value().revision.updatedAt == "0");
    if (!loaded) {
        std::fprintf(stderr, "load: %s\n", loaded.error().message.c_str());
        return;
    }
    Json document = Json::parse(text(loaded.value().body));
    CHECK(document.value("title", std::string()) == "Write fixture game");
    const auto save = [&](char mutation, const std::string& base, int revision, const std::string& title) {
        Json candidate = document;
        candidate["revision"] = revision;
        candidate["title"] = title;
        return std::move(docs->save(SaveRequest{DocumentKind::NativeGame, f.gameId, std::string(32, mutation), {base, 0},
                                                bytes(Json{{"document", candidate}}.dump()), {}})).wait();
    };
    auto first = save('a', "0", 1, "First");
    CHECK(first && !first.value().replayed && first.value().revision.updatedAt == "1" && !first.value().projectId.empty());
    if (!first) std::fprintf(stderr, "save: %s\n", first.error().message.c_str());
    // The reply to the first save was lost. Its retry replays.
    auto again = save('a', "0", 1, "First");
    CHECK(again && again.value().replayed && again.value().revision.updatedAt == "1");
    auto stale = save('b', "0", 1, "Stale");
    CHECK(!stale && stale.error().code == Errc::Conflict && stale.error().subject == "1");
    auto second = save('c', "1", 2, "Second");
    CHECK(second && !second.value().replayed && second.value().revision.updatedAt == "2");
    auto now = std::move(docs->load(DocumentKind::NativeGame, f.gameId)).wait();
    CHECK(now && now.value().revision.updatedAt == "2" && text(now.value().body).find("Second") != std::string::npos);
    bool sourceWritten = false;
    for (const auto& entry : fs::directory_iterator(f.folder / "games" / f.gameId / "native")) {
        if (readText(entry.path()).find("\"Second\"") != std::string::npos) sourceWritten = true;
    }
    CHECK(sourceWritten);
    // A second game whose id starts with the same 12 characters makes the
    // prefix ambiguous. The load refuses it as invalid input, never guesses.
    const std::string prefix = f.gameId.substr(0, 12);
    sqlite3* db = nullptr;
    CHECK(sqlite3_open(tp::pathToUtf8(f.database).c_str(), &db) == SQLITE_OK);
    const std::string twin = "create temp table twin as select * from games where id = '" + f.gameId + "';"
                             "update twin set id = '" + prefix + std::string(20, 'f') + "';"
                             "insert into games select * from twin;";
    CHECK(sqlite3_exec(db, twin.c_str(), nullptr, nullptr, nullptr) == SQLITE_OK);
    sqlite3_close(db);
    auto ambiguous = std::move(docs->load(DocumentKind::NativeGame, prefix)).wait();
    CHECK(!ambiguous && ambiguous.error().code == Errc::Invalid);
    if (!ambiguous) {
        CHECK(ambiguous.error().message.find("ambiguous") != std::string::npos);
        std::fprintf(stderr, "ambiguous load: %s\n", ambiguous.error().message.c_str());
    }
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
}

// A workflow save with SaveOptions makes a version row of its saveType (A3a, G3).
void autosave(const Fixture& f) {
    DocumentGrants g = grants();
    g.readDocuments.push_back(DocumentKind::Workflow);
    g.writeDocuments.push_back(DocumentKind::Workflow);
    auto opened = local::LocalDocuments::open(f.options, g);
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    const auto workflow = [&](const std::string& mutation, const std::string& base, const std::string& node,
                              SaveOptions options) {
        const Json graph{{"nodes", Json::array({{{"id", node}, {"type", "nodetool.constant.String"}}})},
                         {"edges", Json::array()}};
        return std::move(docs->save(SaveRequest{DocumentKind::Workflow, f.workflowId, std::string(32, mutation[0]),
                                                {base, 0}, bytes(Json{{"name", "W"}, {"graph", graph}}.dump()),
                                                {}, std::move(options)}))
            .wait();
    };
    auto invalid = workflow("a", f.workflowUpdatedAt, "n0", {"draft", false, {}, 10});
    CHECK(!invalid && invalid.error().code == Errc::Invalid);
    auto autosaved = workflow("b", f.workflowUpdatedAt, "n1", {"autosave", false, {}, 10});
    CHECK(autosaved.has_value());
    if (!autosaved) {
        std::fprintf(stderr, "autosave: %s\n", autosaved.error().message.c_str());
        return;
    }
    auto checkpoint = workflow("c", autosaved.value().revision.updatedAt, "n2", {"checkpoint", true, "Before execution", 10});
    CHECK(checkpoint.has_value());
    if (!checkpoint) return;
    auto manual = workflow("d", checkpoint.value().revision.updatedAt, "n3", {});
    CHECK(manual.has_value());
    auto loaded = std::move(docs->load(DocumentKind::Workflow, f.workflowId)).wait();
    CHECK(loaded && text(loaded.value().body).find("n3") != std::string::npos);
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);

    sqlite3* db = nullptr;
    CHECK(sqlite3_open(tp::pathToUtf8(f.database).c_str(), &db) == SQLITE_OK);
    sqlite3_stmt* rows = nullptr;
    CHECK(sqlite3_prepare_v2(db,
                             "select save_type, coalesce(description, '') from nodetool_workflow_versions "
                             "where workflow_id = ? order by version",
                             -1, &rows, nullptr) == SQLITE_OK);
    sqlite3_bind_text(rows, 1, f.workflowId.c_str(), -1, SQLITE_TRANSIENT);
    std::vector<std::string> versions;
    while (sqlite3_step(rows) == SQLITE_ROW) {
        versions.push_back(std::string(reinterpret_cast<const char*>(sqlite3_column_text(rows, 0))) + ":" +  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sqlite text
                           reinterpret_cast<const char*>(sqlite3_column_text(rows, 1)));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sqlite text
    }
    sqlite3_finalize(rows);
    sqlite3_close(db);
    for (const auto& v : versions) std::fprintf(stderr, "version %s\n", v.c_str());
    CHECK(std::find(versions.begin(), versions.end(), "autosave:") != versions.end());
    CHECK(std::find(versions.begin(), versions.end(), "checkpoint:Before execution") != versions.end());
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

// A workflow load answers {role, workflow}; the revision comes from the nested
// row. create makes a workflow, a retried create answers the same row, and a
// save of the new row adds a version row.
void workflowLocal(const Fixture& f) {
    DocumentGrants g = grants();
    g.projectId = f.projectId;
    g.readDocuments.push_back(DocumentKind::Workflow);
    g.writeDocuments.push_back(DocumentKind::Workflow);
    auto opened = local::LocalDocuments::open(f.options, g);
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    auto loaded = std::move(docs->load(DocumentKind::Workflow, f.workflowId)).wait();
    CHECK(loaded && loaded.value().revision.updatedAt == f.workflowUpdatedAt);

    const Json graph{{"nodes", Json::array({{{"id", "c1"}, {"type", "nodetool.constant.String"}}})},
                     {"edges", Json::array()}};
    const std::string newId(32, 'e');
    const std::string input = Json{{"id", newId}, {"name", "Created"}, {"graph", graph}}.dump();
    auto created = std::move(docs->create(DocumentKind::Workflow, bytes(input))).wait();
    CHECK(created.has_value());
    if (!created) {
        std::fprintf(stderr, "create: %s\n", created.error().message.c_str());
        return;
    }
    CHECK(created.value().id == newId && !created.value().revision.updatedAt.empty());
    CHECK(Json::parse(text(created.value().body)).value("project_id", std::string()) == f.projectId);
    auto retried = std::move(docs->create(DocumentKind::Workflow, bytes(input))).wait();
    CHECK(retried && retried.value().revision.updatedAt == created.value().revision.updatedAt);
    auto noGraph = std::move(docs->create(DocumentKind::Workflow, bytes(R"({"name":"X"})"))).wait();
    CHECK(!noGraph && noGraph.error().code == Errc::Invalid);
    // The module creates every document kind, as the daemon's documents.create does.
    auto timeline = std::move(docs->create(DocumentKind::Timeline, bytes(R"({"name":"T"})"))).wait();
    CHECK(timeline);

    auto reloaded = std::move(docs->load(DocumentKind::Workflow, newId)).wait();
    CHECK(reloaded && reloaded.value().revision.updatedAt == created.value().revision.updatedAt);
    const Json edited{{"nodes", Json::array({{{"id", "c2"}, {"type", "nodetool.constant.String"}}})},
                      {"edges", Json::array()}};
    auto saved = std::move(docs->save(SaveRequest{DocumentKind::Workflow, newId, std::string(32, 'f'),
                                                  created.value().revision,
                                                  bytes(Json{{"name", "Created"}, {"graph", edited}}.dump()),
                                                  {}, SaveOptions{"checkpoint", false, "first", 10}}))
                     .wait();
    CHECK(saved && saved.value().revision.updatedAt != created.value().revision.updatedAt);
    auto after = std::move(docs->load(DocumentKind::Workflow, newId)).wait();
    CHECK(after && saved && after.value().revision.updatedAt == saved.value().revision.updatedAt);
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);

    sqlite3* raw = nullptr;
    CHECK(sqlite3_open_v2(tp::pathToUtf8(f.database).c_str(), &raw, SQLITE_OPEN_READONLY, nullptr) == SQLITE_OK);
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    sqlite3_stmt* stmt = nullptr;
    CHECK(sqlite3_prepare_v2(db.get(), "select count(*) from nodetool_workflow_versions where workflow_id = ?", -1,
                             &stmt, nullptr) == SQLITE_OK);
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    sqlite3_bind_text(stmt, 1, newId.c_str(), -1, SQLITE_TRANSIENT);
    CHECK(sqlite3_step(stmt) == SQLITE_ROW && sqlite3_column_int(stmt, 0) >= 1);
}

// The version history of a workflow: create a named version, list and get it,
// restore it over an edit, delete it, and remove the workflow.
void versionsLocal(const Fixture& f) {
    DocumentGrants g = grants();
    g.projectId = f.projectId;
    g.readDocuments.push_back(DocumentKind::Workflow);
    g.writeDocuments.push_back(DocumentKind::Workflow);
    auto opened = local::LocalDocuments::open(f.options, g);
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();
    const auto versions = [&](VersionCall call, const Json& input) {
        auto reply = std::move(docs->workflowVersions(call, bytes(input.dump()))).wait();
        if (!reply) {
            std::fprintf(stderr, "%s: %s\n", std::string(versionCallName(call)).c_str(), reply.error().message.c_str());
            return Result<Json>(reply.error());
        }
        return Result<Json>(Json::parse(text(reply.value())));
    };
    const Json graph{{"nodes", Json::array({{{"id", "v1"}, {"type", "nodetool.constant.String"}}})},
                     {"edges", Json::array()}};
    const std::string id(32, 'a');
    auto created = std::move(docs->create(DocumentKind::Workflow,
                                          bytes(Json{{"id", id}, {"name", "Versioned"}, {"graph", graph}}.dump())))
                       .wait();
    CHECK(created.has_value());
    if (!created) return;

    auto named = versions(VersionCall::Create, {{"id", id}, {"name", "first"}});
    CHECK(named && named.value()["name"] == "first" && named.value()["graph"] == graph);
    if (!named) return;
    const auto versionId = named.value()["id"].get<std::string>();
    const int number = named.value()["version"].get<int>();

    auto listed = versions(VersionCall::List, {{"id", id}});
    CHECK(listed && listed.value()["versions"].size() == 1 && listed.value()["versions"][0]["id"] == versionId);
    auto got = versions(VersionCall::Get, {{"id", id}, {"version_id", versionId}});
    CHECK(got && got.value()["version"] == number);
    auto missing = versions(VersionCall::Get, {{"id", id}, {"version", 99}});
    CHECK(!missing && missing.error().code == Errc::NotFound);
    auto otherWorkflow = versions(VersionCall::List, {{"id", std::string(32, 'b')}});
    CHECK(!otherWorkflow && otherWorkflow.error().code == Errc::NotFound);

    const Json edited{{"nodes", Json::array({{{"id", "v2"}, {"type", "nodetool.constant.String"}}})},
                      {"edges", Json::array()}};
    auto saved = std::move(docs->save(SaveRequest{DocumentKind::Workflow, id, std::string(32, 'c'),
                                                  created.value().revision,
                                                  bytes(Json{{"name", "Versioned"}, {"graph", edited}}.dump()), {}, {}}))
                     .wait();
    CHECK(saved.has_value());
    auto restored = versions(VersionCall::Restore, {{"id", id}, {"version", number}, {"editing_instance", "test"}});
    CHECK(restored && restored.value()["id"] == id && restored.value()["graph"] == graph);
    CHECK(restored && saved && restored.value()["updated_at"] != saved.value().revision.updatedAt);
    auto loaded = std::move(docs->load(DocumentKind::Workflow, id)).wait();
    CHECK(loaded && Json::parse(text(loaded.value().body))["workflow"]["graph"] == graph);
    // The restore kept the edited graph as a checkpoint. The save before it
    // kept the created graph, as a save from another editing instance does.
    auto afterRestore = versions(VersionCall::List, {{"id", id}});
    CHECK(afterRestore && afterRestore.value()["versions"].size() == 3 &&
          afterRestore.value()["versions"][0]["graph"] == edited &&
          afterRestore.value()["versions"][0]["save_type"] == "checkpoint");
    auto noVersion = versions(VersionCall::Restore, {{"id", id}, {"version", 99}});
    CHECK(!noVersion && noVersion.error().code == Errc::NotFound);

    auto deleted = versions(VersionCall::Delete, {{"id", id}, {"version_id", versionId}});
    CHECK(deleted && deleted.value()["ok"] == true);
    auto afterDelete = versions(VersionCall::List, {{"id", id}});
    CHECK(afterDelete && afterDelete.value()["versions"].size() == 2);
    auto deletedAgain = versions(VersionCall::Delete, {{"id", id}, {"version_id", versionId}});
    CHECK(!deletedAgain && deletedAgain.error().code == Errc::NotFound);

    // A 12-character prefix of the workflow ID names the same history, and a
    // version made through it belongs to the full ID.
    const std::string prefix = id.substr(0, 12);
    auto byPrefix = versions(VersionCall::List, {{"id", prefix}});
    CHECK(byPrefix && byPrefix.value()["versions"].size() == 2);
    auto madeByPrefix = versions(VersionCall::Create, {{"id", prefix}, {"name", "short"}});
    CHECK(madeByPrefix && madeByPrefix.value()["workflow_id"] == id);
    if (madeByPrefix) {
        auto gotByPrefix = versions(VersionCall::Get, {{"id", prefix}, {"version", madeByPrefix.value()["version"]}});
        CHECK(gotByPrefix && gotByPrefix.value()["id"] == madeByPrefix.value()["id"]);
    }
    auto afterPrefix = versions(VersionCall::List, {{"id", id}});
    CHECK(afterPrefix && afterPrefix.value()["versions"].size() == 3);

    auto removed = std::move(docs->remove(DocumentKind::Workflow, id)).wait();
    CHECK(removed.has_value());
    if (!removed) std::fprintf(stderr, "remove: %s\n", removed.error().message.c_str());
    auto gone = std::move(docs->load(DocumentKind::Workflow, id)).wait();
    CHECK(!gone && gone.error().code == Errc::NotFound);
    auto removedAgain = std::move(docs->remove(DocumentKind::Workflow, id)).wait();
    CHECK(!removedAgain && removedAgain.error().code == Errc::NotFound);
    // The module removes every document kind, as the daemon's documents.remove does.
    auto timeline = std::move(docs->remove(DocumentKind::Timeline, f.timelineId)).wait();
    CHECK(timeline);
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
}

void lockContention(const Fixture& f) {
    // Production single-writer opt-out must not exist on LocalOptions, and WriteLane rejects unlocked WriterLock.
    CHECK(!HasRequireSingleWriterField<local::LocalOptions>);
    {
        datastore::WriteLaneOptions laneOpts;
        laneOpts.bytecode = f.options.writeBytecode;
        laneOpts.manifest = f.options.writeManifest;
        laneOpts.database = f.database;
        laneOpts.userId = "u1";
        laneOpts.heapBytes = f.options.writeHeapBytes;
        laneOpts.folders = f.options.projectFolders;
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

    auto storeRes = datastore::Datastore::open(dsOpts);
    CHECK(storeRes.has_value());
    if (!storeRes) return;
    auto store = std::move(storeRes).value();

    // A3-16 (A1-7): Passing a caller-owned Lane must NOT shut it down when LocalDocuments is destroyed.
    {
        auto callerLane = std::make_shared<Lane>(1);
        auto scopedDocs = local::open(store, local::LocalDocumentsOptions{grants(), callerLane});
        CHECK(scopedDocs.has_value());
        scopedDocs.value().reset();

        std::mutex jobMutex;
        std::condition_variable jobCv;
        bool jobRan = false;
        auto posted = callerLane->post(Priority::Interactive, [&](std::stop_token) {
            {
                std::lock_guard lock(jobMutex);
                jobRan = true;
            }
            jobCv.notify_all();
        });
        CHECK(posted.has_value());
        {
            std::unique_lock lock(jobMutex);
            CHECK(jobCv.wait_for(lock, std::chrono::seconds(2), [&] { return jobRan; }));
        }
        CHECK(callerLane->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
    }

    auto docsRes = local::open(store, local::LocalDocumentsOptions{grants(), nullptr});
    CHECK(docsRes.has_value());
    if (!docsRes) return;
    auto docs = std::move(docsRes).value();
    CHECK(docs->instanceId() == store->instanceId());

    // Second facade for another owner on the same Datastore (A3-4 cross-owner isolation).
    DocumentGrants ownerBGrants = grants();
    ownerBGrants.ownerId = "u2";
    auto docsBRes = local::open(store, local::LocalDocumentsOptions{ownerBGrants, nullptr});
    CHECK(docsBRes.has_value());
    if (!docsBRes) return;
    auto docsOwnerB = std::move(docsBRes).value();

    auto rx = std::make_shared<ManualReceiver>();
    auto filteredRx = std::make_shared<ManualReceiver>();
    auto ungrantedRx = std::make_shared<ManualReceiver>();
    auto ownerBRx = std::make_shared<ManualReceiver>();
    std::vector<DocumentEvent> events;
    std::vector<DocumentEvent> filteredEvents;
    std::vector<DocumentEvent> ungrantedEvents;
    std::vector<DocumentEvent> ownerBEvents;

    std::string r1;
    {
        auto sub = docs->watch(DocumentKind::Timeline, f.timelineId, rx,
                               [&events](const DocumentEvent& ev) { events.push_back(ev); });
        auto filteredSub = docs->watch(local::WatchFilter{DocumentKind::Timeline, f.projectId, {}}, filteredRx,
                                       [&filteredEvents](const DocumentEvent& ev) { filteredEvents.push_back(ev); });
        auto ungrantedSub = docs->watch(DocumentKind::Workflow, {}, ungrantedRx,
                                        [&ungrantedEvents](const DocumentEvent& ev) { ungrantedEvents.push_back(ev); });
        auto ownerBSub = docsOwnerB->watch(DocumentKind::Timeline, {}, ownerBRx,
                                           [&ownerBEvents](const DocumentEvent& ev) { ownerBEvents.push_back(ev); });

        // 1. Real save() commits on WriteLane and publishes Updated ONCE onto Datastore::changes().
        // Even if the facade's selected project is changed, WriteLane publishes the row's actual projectId.
        docs->setProject("unrelated-selected-project");
        auto saved = std::move(docs->save(request(f, "a", f.updatedAt, "watch-edit-1"))).wait();
        docs->setProject({});
        CHECK(saved.has_value());
        if (!saved) return;
        r1 = saved.value().revision.updatedAt;

        CHECK(rx->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(filteredRx->waitAndDrainOne(std::chrono::milliseconds(500)));
        (void)ownerBRx->drainAll();
        CHECK(events.size() == 1);
        if (events.size() == 1) {
            CHECK(events[0].kind == DocumentKind::Timeline);
            CHECK(events[0].id == f.timelineId);
            CHECK(events[0].event == ChangeEvent::Updated);
            CHECK(events[0].revision.updatedAt == r1);
            CHECK(events[0].writerInstance == store->instanceId());
        }
        CHECK(filteredEvents.size() == 1 && filteredEvents[0].id == f.timelineId);
        // A3-4: Owner B must NEVER receive owner A's document event.
        CHECK(ownerBEvents.empty());

        // 2. Replayed save does not emit a duplicate change event.
        auto replayed = std::move(docs->save(request(f, "a", f.updatedAt, "watch-edit-1"))).wait();
        CHECK(replayed && replayed.value().replayed);
        CHECK(rx->drainAll() == 0);
        CHECK(filteredRx->drainAll() == 0);

        // 3. Created & Deleted events on Datastore::changes() deliver Created/Deleted and respect owner, project, grants.
        store->changes().publish(
            datastore::ChangeEvent{"timeline", f.timelineId, f.projectId, "created", "2026-12-04T00:00:01Z", "other", 1,
                                   "u1"});
        store->changes().publish(
            datastore::ChangeEvent{"timeline", f.timelineId, f.projectId, "deleted", std::nullopt, "other", 0, "u1"});
        // Different project must be ignored by filteredSub.
        store->changes().publish(
            datastore::ChangeEvent{"timeline", "other-tl", "other-proj", "created", "2026-12-04T00:00:02Z", "other", 1,
                                   "u1"});
        // A3-5: ID-bearing event with empty projectId must NEVER pass a non-empty projectId filter.
        store->changes().publish(
            datastore::ChangeEvent{"timeline", "unscoped-tl", {}, "deleted", std::nullopt, "other", 0, "u1"});
        // A3-5: ID-free Resync with empty projectId DOES pass the projectId filter (without leaking IDs).
        store->changes().publish(
            datastore::ChangeEvent{"timeline", {}, {}, "resync", std::nullopt, "other", 0, "u1"});
        // A3-4: Another owner's event and an unlabeled ID-bearing event must NEVER reach owner A.
        store->changes().publish(
            datastore::ChangeEvent{"timeline", f.timelineId, f.projectId, "updated", "2026-12-04T00:00:04Z", "other", 1,
                                   "u2"});
        store->changes().publish(
            datastore::ChangeEvent{"timeline", f.timelineId, f.projectId, "updated", "2026-12-04T00:00:05Z", "other", 1,
                                   {}});
        // Ungranted kind must be ignored by ungrantedSub.
        store->changes().publish(
            datastore::ChangeEvent{"workflow", "wf-1", f.projectId, "created", "2026-12-04T00:00:03Z", "other", 1,
                                   "u1"});

        CHECK(rx->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(rx->waitAndDrainOne(std::chrono::milliseconds(500)));
        (void)rx->drainAll();
        (void)filteredRx->drainAll();
        (void)ungrantedRx->drainAll();
        (void)ownerBRx->drainAll();

        // rx watches (Timeline, f.timelineId): sees initial save, created, deleted, and ID-free resync (4 total).
        CHECK(events.size() == 4);
        if (events.size() == 4) {
            CHECK(events[1].event == ChangeEvent::Created && events[1].revision.updatedAt == "2026-12-04T00:00:01Z");
            CHECK(events[2].event == ChangeEvent::Deleted && events[2].revision.updatedAt.empty());
            CHECK(events[3].event == ChangeEvent::Resync && events[3].id.empty());
        }
        // filteredSub watches (Timeline, projectId = f.projectId): sees save, created, deleted, resync (4 total),
        // rejecting "other-proj", empty-projectId ID-bearing "unscoped-tl", owner "u2", and unlabeled events!
        CHECK(filteredEvents.size() == 4);
        if (filteredEvents.size() == 4) {
            CHECK(filteredEvents[3].event == ChangeEvent::Resync && filteredEvents[3].id.empty());
        }
        CHECK(ungrantedEvents.empty());
        // Owner B only saw the one "u2" event (never any "u1" or unlabeled ID-bearing events).
        CHECK(ownerBEvents.size() == 1 && ownerBEvents[0].revision.updatedAt == "2026-12-04T00:00:04Z");

        // 4. A3-6: Cancelled-after-commit save + replayed retry still delivers DocumentEvent EXACTLY ONCE.
        const std::size_t eventsBeforeCancelSave = events.size();
        // Inline Receiver triggers cancellation during WriteLane's ChangeBus::publish (after DB commit,
        // before job.completion delivers the reply to the caller) and holds WriteLane until wait() returns
        // Errc::Cancelled so the test never races job.completion.complete().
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
        auto cancelTriggerSub = store->changes().subscribe(
            inlineRx, [cancelGate](const datastore::ChangeEvent&) {
                cancelGate->stop.request_stop();
                std::unique_lock lock(cancelGate->mu);
                cancelGate->cv.wait_for(lock, std::chrono::seconds(2), [&] { return cancelGate->callerReturned; });
            });

        auto cancelledSave = std::move(docs->save(request(f, "e", r1, "cancel-after-commit")))
                                 .wait(cancelGate->stop.get_token());
        {
            std::lock_guard lock(cancelGate->mu);
            cancelGate->callerReturned = true;
        }
        cancelGate->cv.notify_all();
        cancelTriggerSub = Subscription{};
        CHECK(!cancelledSave.has_value() && cancelledSave.error().code == Errc::Cancelled);

        // Retry the exact same mutationId: must replay from document_mutations without emitting a second event.
        auto retrySave = std::move(docs->save(request(f, "e", r1, "cancel-after-commit"))).wait();
        CHECK(retrySave.has_value() && retrySave.value().replayed);
        if (retrySave) {
            r1 = retrySave.value().revision.updatedAt;
        }
        CHECK(rx->waitAndDrainOne(std::chrono::milliseconds(500)));
        (void)rx->drainAll();
        CHECK(events.size() == eventsBeforeCancelSave + 1);
        if (events.size() == eventsBeforeCancelSave + 1 && retrySave) {
            CHECK(events.back().event == ChangeEvent::Updated);
            CHECK(events.back().revision.updatedAt == r1);
        }
    }

    // 5. After Subscription is destroyed, subsequent saves produce no callbacks.
    const std::size_t eventsAfterUnsub = events.size();
    auto saved2 = std::move(docs->save(request(f, "b", r1, "watch-edit-2"))).wait();
    CHECK(saved2.has_value());
    if (saved2) r1 = saved2.value().revision.updatedAt;
    (void)rx->drainAll();
    CHECK(events.size() == eventsAfterUnsub);

    // 6. A3-7: Shutting down a borrowing LocalDocuments cancels its own queued save behind a slow write
    // without committing it, while another facade on the same Datastore continues working.
    {
        auto docsSlowRes = local::open(store, local::LocalDocumentsOptions{grants(), nullptr});
        CHECK(docsSlowRes.has_value());
        if (docsSlowRes) {
            auto docsSlow = std::move(docsSlowRes).value();
            sqlite3* extLock = nullptr;
            CHECK(sqlite3_open(tp::pathToUtf8(f.database).c_str(), &extLock) == SQLITE_OK);
            CHECK(sqlite3_exec(extLock, "begin immediate;", nullptr, nullptr, nullptr) == SQLITE_OK);

            // Start a slow write on `docs` that blocks on the SQLite write lock.
            auto slowWrite = docs->save(request(f, "f", r1, "slow-write-keeps-working"));
            std::this_thread::sleep_for(std::chrono::milliseconds(100));

            // Queue a save on `docsSlow` behind the slow write, then shut down `docsSlow`.
            auto queuedSave = docsSlow->save(request(f, "9", r1, "must-not-commit"));
            CHECK(docsSlow->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
            auto queuedRes = std::move(queuedSave).wait();
            CHECK(!queuedRes.has_value() && queuedRes.error().code == Errc::Cancelled);

            // Release the SQLite lock: `docs`'s slow write must succeed and `docsSlow`'s save must NOT commit.
            CHECK(sqlite3_exec(extLock, "rollback;", nullptr, nullptr, nullptr) == SQLITE_OK);
            sqlite3_close(extLock);

            auto slowRes = std::move(slowWrite).wait();
            CHECK(slowRes.has_value());
            if (slowRes) r1 = slowRes.value().revision.updatedAt;

            auto afterLoad = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
            CHECK(afterLoad.has_value());
            if (afterLoad) {
                const std::string docText = text(afterLoad.value().body);
                CHECK(docText.find("slow-write-keeps-working") != std::string::npos);
                CHECK(docText.find("must-not-commit") == std::string::npos);
            }
        }
    }

    // 6b. `jsscript` and `application` events of the bus reach the watcher of their kind, and no other.
    {
        DocumentGrants appGrants = grants();
        appGrants.readDocuments = {DocumentKind::JsScript, DocumentKind::Application};
        appGrants.writeDocuments = {};
        auto appDocsRes = local::open(store, local::LocalDocumentsOptions{appGrants, nullptr});
        CHECK(appDocsRes.has_value());
        if (appDocsRes) {
            auto appDocs = std::move(appDocsRes).value();
            auto scriptRx = std::make_shared<ManualReceiver>();
            auto appRx = std::make_shared<ManualReceiver>();
            std::vector<DocumentEvent> scriptEvents;
            std::vector<DocumentEvent> appEvents;
            auto scriptSub = appDocs->watch(DocumentKind::JsScript, {}, scriptRx,
                                            [&scriptEvents](const DocumentEvent& ev) { scriptEvents.push_back(ev); });
            auto appSub = appDocs->watch(DocumentKind::Application, "app-1", appRx,
                                         [&appEvents](const DocumentEvent& ev) { appEvents.push_back(ev); });
            store->changes().publish(datastore::ChangeEvent{"jsscript", "js-1", f.projectId, "created",
                                                            "2026-12-05T00:00:01Z", "other", 1, "u1"});
            store->changes().publish(datastore::ChangeEvent{"application", "app-1", f.projectId, "updated",
                                                            "2026-12-05T00:00:02Z", "other", 5, "u1"});
            store->changes().publish(
                datastore::ChangeEvent{"application", "app-1", f.projectId, "deleted", std::nullopt, "other", 0, "u1"});
            store->changes().publish(datastore::ChangeEvent{"timeline", f.timelineId, f.projectId, "updated",
                                                            "2026-12-05T00:00:03Z", "other", 1, "u1"});
            CHECK(scriptRx->waitAndDrainOne(std::chrono::milliseconds(500)));
            CHECK(appRx->waitAndDrainOne(std::chrono::milliseconds(500)));
            CHECK(appRx->waitAndDrainOne(std::chrono::milliseconds(500)));
            (void)scriptRx->drainAll();
            (void)appRx->drainAll();
            CHECK(scriptEvents.size() == 1);
            if (scriptEvents.size() == 1) {
                CHECK(scriptEvents[0].kind == DocumentKind::JsScript && scriptEvents[0].id == "js-1");
                CHECK(scriptEvents[0].event == ChangeEvent::Created);
                CHECK(scriptEvents[0].revision.updatedAt == "2026-12-05T00:00:01Z");
            }
            CHECK(appEvents.size() == 2);
            if (appEvents.size() == 2) {
                CHECK(appEvents[0].kind == DocumentKind::Application && appEvents[0].event == ChangeEvent::Updated);
                CHECK(appEvents[0].revision.updatedAt == "2026-12-05T00:00:02Z" && appEvents[0].revision.schemaVersion == 5);
                CHECK(appEvents[1].event == ChangeEvent::Deleted && appEvents[1].revision.updatedAt.empty());
            }
            scriptSub = {};
            appSub = {};
            CHECK(appDocs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        }
    }

    // 7. Shutting down borrowed LocalDocuments does NOT shut down the shared Datastore.
    CHECK(docsOwnerB->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    CHECK(store->holdsWriterLock());

    // 8. A3-8: An un-dropped watch Subscription must NOT keep Datastore or writer.lock alive
    // after both the borrowing LocalDocuments and the last shared_ptr<Datastore> are destroyed.
    {
        auto leakDocsRes = local::open(store, local::LocalDocumentsOptions{grants(), nullptr});
        CHECK(leakDocsRes.has_value());
        Subscription danglingSub;
        if (leakDocsRes) {
            danglingSub = leakDocsRes.value()->watch(DocumentKind::Timeline, f.timelineId, rx,
                                                     [](const DocumentEvent&) {});
        }
        leakDocsRes.value().reset();
        docsOwnerB.reset();
        docs.reset();
        store.reset();  // Last shared_ptr<Datastore> drops while danglingSub is still alive!

        // A fresh Datastore::open must succeed immediately (not Errc::Busy).
        auto freshStore = datastore::Datastore::open(dsOpts);
        CHECK(freshStore.has_value());
        if (freshStore) {
            CHECK(freshStore.value()->holdsWriterLock());
            CHECK(freshStore.value()->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        }
        // Dropping danglingSub after Datastore destruction must be safe.
        danglingSub = Subscription{};
    }
}

void validateLocal(const Fixture& f) {
    auto opened = local::LocalDocuments::open(f.options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto docs = std::move(opened).value();

    // 1. Unknown field inside strict timeline document fails fast in C++ with exact unknownFields,
    //    without writing to SQLite or the project folder.
    const std::string beforeFile = projectFile(f);
    const std::string unknownBody =
        Json{{"document",
              {{"tracks", Json::array()},
               {"clips", Json::array()},
               {"markers", Json::array()},
               {"unexpectedExtraKey", 123}}}}
            .dump();
    auto rejected =
        std::move(docs->save(SaveRequest{DocumentKind::Timeline, f.timelineId, std::string(32, '1'),
                                         {f.updatedAt, 0}, bytes(unknownBody), {}}))
            .wait();
    CHECK(!rejected.has_value());
    if (!rejected) {
        CHECK(rejected.error().code == Errc::Invalid);
        CHECK(rejected.error().subject == "document.unexpectedExtraKey");
        CHECK((rejected.error().unknownFields == std::vector<std::string>{"document.unexpectedExtraKey"}));
        CHECK(rejected.error().message ==
              "The document has fields the schema does not declare: document.unexpectedExtraKey. Nothing was saved.");
    }
    CHECK(projectFile(f) == beforeFile);

    // 2. Non-unknown-field schema failure (missing required `tracks`) fails fast with empty unknownFields.
    const std::string badSchemaBody = Json{{"document", {{"clips", Json::array()}, {"markers", Json::array()}}}}.dump();
    auto badSchema =
        std::move(docs->save(SaveRequest{DocumentKind::Timeline, f.timelineId, std::string(32, '2'),
                                         {f.updatedAt, 0}, bytes(badSchemaBody), {}}))
            .wait();
    CHECK(!badSchema.has_value());
    if (!badSchema) {
        CHECK(badSchema.error().code == Errc::Invalid);
        CHECK(badSchema.error().unknownFields.empty());
    }

    // 3. Valid timeline save with asset reference passes C++ validation, commits, and refsOf extracts the asset ID.
    const std::string assetId = "0123456789abcdef0123456789abcdef";
    const std::string validBody =
        Json{{"document",
              {{"tracks", Json::array({{{"id", "t1"},
                                        {"name", "V1"},
                                        {"type", "video"},
                                        {"index", 0},
                                        {"visible", true},
                                        {"locked", false}}})},
               {"clips", Json::array({{{"id", "c1"},
                                       {"trackId", "t1"},
                                       {"name", "Shot 1"},
                                       {"startMs", 0},
                                       {"durationMs", 1000},
                                       {"mediaType", "video"},
                                       {"sourceType", "imported"},
                                       {"status", "generated"},
                                       {"locked", false},
                                       {"versions", Json::array({{{"id", "v1"},
                                                                  {"jobId", "j1"},
                                                                  {"workflowUpdatedAt", "2026-12-01T00:00:00Z"},
                                                                  {"dependencyHash", "h1"},
                                                                  {"paramOverridesSnapshot", Json::object()},
                                                                  {"status", "success"},
                                                                  {"assetId", assetId},
                                                                  {"createdAt", "2026-12-01T00:00:00Z"}}})}}})},
               {"markers", Json::array()}}}}
            .dump();
    auto saved =
        std::move(docs->save(SaveRequest{DocumentKind::Timeline, f.timelineId, std::string(32, '3'),
                                         {f.updatedAt, 0}, bytes(validBody), {}}))
            .wait();
    CHECK(saved.has_value());
    if (!saved) {
        std::fprintf(stderr, "valid timeline save failed: %s\n", saved.error().message.c_str());
        return;
    }

    auto loaded = std::move(docs->load(DocumentKind::Timeline, f.timelineId)).wait();
    CHECK(loaded.has_value());
    if (loaded) {
        CHECK((refsOf(loaded.value()) == std::vector<std::string>{assetId}));
    }
    CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);

    // 3b. The save of a JS script and of a mini app has the same strict check in C++, before the write lane.
    {
        DocumentGrants appGrants = grants();
        appGrants.readDocuments = appGrants.writeDocuments = {DocumentKind::JsScript, DocumentKind::Application};
        auto appOpened = local::LocalDocuments::open(f.options, appGrants);
        CHECK(appOpened.has_value());
        if (appOpened) {
            auto appDocs = std::move(appOpened).value();
            const Json scriptDoc = {{"schemaVersion", 1},      {"description", ""},        {"code", ""},
                                    {"inputs", Json::array()}, {"outputs", Json::array()}, {"secrets", Json::array()},
                                    {"timeoutSeconds", 30},    {"tests", Json::array()},   {"unexpectedExtraKey", 1}};
            const Json appDoc = {{"schemaVersion", 5},
                                 {"ui", {{"root", Json::object()}, {"content", Json::array()}}},
                                 {"operations", Json::array()},
                                 {"resources", Json::array()},
                                 {"variables", Json::array()},
                                 {"unexpectedExtraKey", 1}};
            const auto refuse = [&](DocumentKind kind, const Json& document, char mutation) {
                auto refused = std::move(appDocs->save(SaveRequest{kind, "no-such-row", std::string(32, mutation),
                                                                   {f.updatedAt, 0},
                                                                   bytes(Json{{"document", document}}.dump()), {}}))
                                   .wait();
                CHECK(!refused.has_value() && refused.error().code == Errc::Invalid);
                if (!refused) {
                    CHECK((refused.error().unknownFields == std::vector<std::string>{"document.unexpectedExtraKey"}));
                }
            };
            refuse(DocumentKind::JsScript, scriptDoc, '6');
            refuse(DocumentKind::Application, appDoc, '7');
            // A valid input passes the C++ check and reaches the write lane, which has no such row.
            Json validScript = scriptDoc;
            validScript.erase("unexpectedExtraKey");
            auto missing = std::move(appDocs->save(SaveRequest{DocumentKind::JsScript, "no-such-row",
                                                               std::string(32, '8'), {f.updatedAt, 0},
                                                               bytes(Json{{"document", validScript}}.dump()), {}}))
                               .wait();
            CHECK(!missing.has_value() && missing.error().code == Errc::NotFound);
            CHECK(appDocs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        }
    }

    // 4. LocalDocuments::save runs JSON parse + strict validation on the work lane (off the caller/UI thread),
    //    returning immediately and honoring cancellation while queued.
    {
        auto workLane = std::make_shared<Lane>(1);
        local::LocalOptions asyncOpts = f.options;
        asyncOpts.work = workLane;
        auto asyncOpened = local::LocalDocuments::open(std::move(asyncOpts), grants());
        CHECK(asyncOpened.has_value());
        if (asyncOpened) {
            auto asyncDocs = std::move(asyncOpened).value();
            struct Gate {
                std::mutex mu;
                std::condition_variable cv;
                bool entered = false;
                bool release = false;
            };
            auto gate = std::make_shared<Gate>();
            auto blocker = workLane->post(Priority::Interactive, [gate](std::stop_token) {
                std::unique_lock lock(gate->mu);
                gate->entered = true;
                gate->cv.notify_all();
                gate->cv.wait(lock, [&] { return gate->release; });
            });
            CHECK(blocker.has_value());
            {
                std::unique_lock lock(gate->mu);
                CHECK(gate->cv.wait_for(lock, std::chrono::seconds(2), [&] { return gate->entered; }));
            }

            // Queue an invalid save while the single-threaded work lane is blocked.
            // If validation ran synchronously on the caller thread, wait(alreadyCancelled) would return Invalid
            // instead of Cancelled (and save() would have already completed).
            std::stop_source cancelSource;
            auto queuedInvalid = asyncDocs->save(SaveRequest{DocumentKind::Timeline, f.timelineId,
                                                             std::string(32, '4'), {f.updatedAt, 0},
                                                             bytes(unknownBody), {}});
            cancelSource.request_stop();
            auto cancelledRes = std::move(queuedInvalid).wait(cancelSource.get_token());
            CHECK(!cancelledRes.has_value() && cancelledRes.error().code == Errc::Cancelled);

            // Queue a second invalid save, then release the work lane and confirm strict validation runs there.
            auto deferredInvalid = asyncDocs->save(SaveRequest{DocumentKind::Timeline, f.timelineId,
                                                               std::string(32, '5'), {f.updatedAt, 0},
                                                               bytes(unknownBody), {}});
            {
                std::lock_guard lock(gate->mu);
                gate->release = true;
            }
            gate->cv.notify_all();
            auto deferredRes = std::move(deferredInvalid).wait();
            CHECK(!deferredRes.has_value() && deferredRes.error().code == Errc::Invalid);
            if (!deferredRes) {
                CHECK((deferredRes.error().unknownFields == std::vector<std::string>{"document.unexpectedExtraKey"}));
            }
            CHECK(asyncDocs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
        }
        CHECK(workLane->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    }
}

// History reads follow the server: an editor, the owner, or a viewer with the
// history option. A restore refuses a workflow a newer app wrote.
void historyLocal(const Fixture& f) {
    const auto openAs = [&](const std::string& user) {
        DocumentGrants g = grants();
        g.ownerId = user;
        g.projectId = f.projectId;
        g.readDocuments.push_back(DocumentKind::Workflow);
        g.writeDocuments.push_back(DocumentKind::Workflow);
        auto opened = local::LocalDocuments::open(f.options, g);
        if (!opened) throw std::runtime_error("open failed: " + opened.error().message);
        return std::move(opened).value();
    };
    const auto versions = [](auto& docs, VersionCall call, const Json& input) {
        auto reply = std::move(docs->workflowVersions(call, bytes(input.dump()))).wait();
        if (!reply) return Result<Json>(reply.error());
        return Result<Json>(Json::parse(text(reply.value())));
    };
    const auto exec = [&](const std::string& sql) {
        sqlite3* raw = nullptr;
        CHECK(sqlite3_open(tp::pathToUtf8(f.database).c_str(), &raw) == SQLITE_OK);
        const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
        char* error = nullptr;
        const bool ok = sqlite3_exec(db.get(), sql.c_str(), nullptr, nullptr, &error) == SQLITE_OK;
        if (!ok) std::fprintf(stderr, "sql: %s\n", error ? error : "?");
        sqlite3_free(error);
        CHECK(ok);
    };
    const Json graph{{"nodes", Json::array({{{"id", "h1"}, {"type", "nodetool.constant.String"}}})},
                     {"edges", Json::array()}};
    const std::string shared(32, 'd'), closed(32, 'e');
    int number = 0;
    {
        auto docs = openAs("u1");
        for (const auto& id : {shared, closed}) {
            auto created = std::move(docs->create(DocumentKind::Workflow,
                                                  bytes(Json{{"id", id}, {"name", "History"}, {"graph", graph}}.dump())))
                               .wait();
            CHECK(created.has_value());
            auto named = versions(docs, VersionCall::Create, {{"id", id}, {"name", "first"}});
            CHECK(named.has_value());
            if (named) number = named.value()["version"].get<int>();
        }
        CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    }
    exec("insert into nodetool_workflow_collaborators (id, workflow_id, user_id, role, invited_by, created_at, "
         "allow_history) values ('c1', '" + shared + "', 'u2', 'viewer', 'u1', '2026-12-05T00:00:00.000Z', 1), "
         "('c2', '" + closed + "', 'u2', 'viewer', 'u1', '2026-12-05T00:00:00.000Z', 0)");
    {
        auto docs = openAs("u2");
        auto listed = versions(docs, VersionCall::List, {{"id", shared}});
        CHECK(listed && listed.value()["versions"].size() == 1);
        auto got = versions(docs, VersionCall::Get, {{"id", shared}, {"version", number}});
        CHECK(got && got.value()["name"] == "first");
        auto refused = versions(docs, VersionCall::List, {{"id", closed}});
        CHECK(!refused && refused.error().code == Errc::NotFound);
        auto restore = versions(docs, VersionCall::Restore, {{"id", shared}, {"version", number}});
        CHECK(!restore && restore.error().code == Errc::NotFound);
        CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    }
    exec("update nodetool_workflows set schema_version = 999 where id = '" + shared + "'");
    {
        auto docs = openAs("u1");
        auto restore = versions(docs, VersionCall::Restore, {{"id", shared}, {"version", number}});
        CHECK(!restore);
        if (!restore) std::fprintf(stderr, "newer schema restore: %s\n", restore.error().message.c_str());
        CHECK(docs->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
    }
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
    else if (which == "validate") validateLocal(f);
    else if (which == "native_game") nativeGame(f);
    else if (which == "autosave") autosave(f);
    else if (which == "workflow") workflowLocal(f);
    else if (which == "versions") versionsLocal(f);
    else if (which == "history") historyLocal(f);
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
