// The C++ reads and the C++ create and remove of the daemon (Q25,
// daemon-native-store.md): the golden cases that document-services answers,
// the read and lifecycle threads, the folder confinement, and the interop
// check with document-services on a folder where the daemon created and
// removed documents.
#include "daemon_test.h"

#include "lifecycle_store.h"
#include "read_store.h"
#include "save_files.h"
#include "save_sql.h"
#include "store_common.h"

#include <atomic>
#include <fstream>
#include <map>

namespace {

using namespace dt;
namespace server = nodetool::daemon::server;

// The fixture file with `$ROOT` replaced, its database and its project folders. Test thread only.
struct Golden {
    fs::path dir;
    fs::path root;
    fs::path database;
    Json data;

    void close() const {
        std::error_code ec;
        fs::remove_all(dir, ec);
        fs::remove_all(root, ec);
    }
};

Golden load(const std::string& tag) {
    Golden g;
    g.dir = freshDir(tag);
    g.root = freshDir(tag + "-work");
    const fs::path out = g.dir / "load.json";
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_NATIVE_STORE_SCRIPT, "--load-reads", g.dir.string(), g.root.string()}, out);
    require(rc == 0, "the load script failed with " + std::to_string(rc));
    g.database = Json::parse(readFile(out)).at("database").get<std::string>();
    std::string text = readFile(NODETOOL_NATIVE_STORE_READS);
    const std::string mark = "$ROOT";
    // The root as JSON text holds it: a Windows path holds backslashes.
    const std::string quoted = Json(g.root.string()).dump();
    const std::string root = quoted.substr(1, quoted.size() - 2);
    for (std::size_t at = text.find(mark); at != std::string::npos; at = text.find(mark, at + root.size())) text.replace(at, mark.size(), root);
    g.data = Json::parse(text);
    return g;
}

// Whether `actual` equals `expected`, where "$NOW" in `expected` matches any text and "$ANY" any value.
bool matches(const Json& expected, const Json& actual) {
    if (expected.is_string() && expected.get<std::string>() == "$ANY") return true;
    if (expected.is_string() && expected.get<std::string>() == "$NOW") return actual.is_string() && !actual.get<std::string>().empty();
    if (expected.is_array()) {
        if (!actual.is_array() || expected.size() != actual.size()) return false;
        for (std::size_t i = 0; i < expected.size(); ++i) {
            if (!matches(expected[i], actual[i])) return false;
        }
        return true;
    }
    if (expected.is_object()) {
        if (!actual.is_object() || expected.size() != actual.size()) return false;
        for (const auto& [key, value] : expected.items()) {
            if (!actual.contains(key) || !matches(value, actual[key])) return false;
        }
        return true;
    }
    return expected == actual;
}

std::string brief(const Json& value) {
    std::string text = value.dump();
    if (text.size() > 600) text = text.substr(0, 600) + "...";
    return text;
}

// The expectation of the C++ store: `native` where the design differs, or `expect`.
const Json& wanted(const Json& item) {
    if (item.contains("native")) {
        require(item.contains("nativeDiffers") && item["nativeDiffers"].is_string(), "a native expectation names its design amendment");
        return item["native"];
    }
    return item.at("expect");
}

void reportAll(const std::vector<std::string>& failures, std::size_t ran, std::size_t least) {
    for (const auto& failure : failures) std::cerr << "  " << failure << "\n";
    require(failures.empty(), std::to_string(failures.size()) + " of " + std::to_string(ran) + " golden cases differ");
    require(ran >= least, "the file holds " + std::to_string(ran) + " cases, fewer than " + std::to_string(least));
}

// The native daemon enriches project rows with `folder` metadata from
// `nodetool_workspaces`, whereas document-services returns raw model rows.
Json expectedProjectFolder(const Json& workspaces, const Json& project) {
    if (!project.is_object()) return nullptr;
    const auto wsIt = project.find("workspace_id");
    const auto userIt = project.find("user_id");
    if (wsIt == project.end() || !wsIt->is_string() || wsIt->get_ref<const std::string&>().empty() ||
        userIt == project.end() || !userIt->is_string()) {
        return nullptr;
    }
    const std::string& wsId = wsIt->get_ref<const std::string&>();
    const std::string& userId = userIt->get_ref<const std::string&>();
    for (const auto& ws : workspaces) {
        if (ws.value("id", std::string()) == wsId && ws.value("user_id", std::string()) == userId) {
            const std::string path = ws.value("path", std::string());
            const std::string rawOrigin = ws.value("origin", std::string());
            const std::string origin = rawOrigin == "adopted" ? "adopted" : "created";
            std::error_code ec;
            const bool accessible = !path.empty() && fs::is_directory(fs::path(path), ec);
            return Json{{"workspace_id", wsId},
                        {"path", path},
                        {"origin", origin},
                        {"is_accessible", accessible},
                        {"on_delete", origin == "adopted" ? "keep" : "trash"}};
        }
    }
    return nullptr;
}

Json enrichExpectedProjects(const std::string& procedure, const Json& workspaces, Json wantBody) {
    if (procedure == "projects.get") {
        if (const Json folder = expectedProjectFolder(workspaces, wantBody); !folder.is_null()) {
            wantBody["folder"] = folder;
        }
    } else if ((procedure == "projects.getMany" || procedure == "projects.list") && wantBody.is_array()) {
        for (auto& project : wantBody) {
            if (const Json folder = expectedProjectFolder(workspaces, project); !folder.is_null()) {
                project["folder"] = folder;
            }
        }
    }
    return wantBody;
}

// Every read case of the file, on a read-only connection.
void goldenReads() {
    const Golden g = load("native-reads-golden");
    const Json& workspaces = g.data.at("tables").at("nodetool_workspaces");
    std::string error;
    server::store::Db db = server::store::openDb(g.database, true, &error);
    require(db != nullptr, "open: " + error);
    std::vector<std::string> failures;
    std::size_t ran = 0;
    std::size_t differing = 0;
    for (const auto& item : g.data.at("cases")) {
        if (item.at("type") != "read") continue;
        ++ran;
        if (item.contains("native")) ++differing;
        const Json& want = wanted(item);
        const std::string procedure = item.at("procedure").get<std::string>();
        const server::ReadOutcome outcome = server::reads::run(
            db.get(), {item.at("userId").get<std::string>(), procedure, item.at("input").dump()});
        const std::string name = item.at("name").get<std::string>();
        if (want.contains("error")) {
            const std::string code = outcome.error ? std::string(wire::toString(outcome.error->code)) : "no error";
            if (code != want["error"].get<std::string>()) failures.push_back(name + ": wanted " + want["error"].get<std::string>() + ", got " + code + (outcome.error ? " (" + outcome.error->message + ")" : " " + outcome.body.substr(0, 200)));
            continue;
        }
        if (outcome.error) {
            failures.push_back(name + ": refused with " + std::string(wire::toString(outcome.error->code)) + ": " + outcome.error->message);
            continue;
        }
        const Json body = Json::parse(outcome.body, nullptr, false);
        const Json wantBody = enrichExpectedProjects(procedure, workspaces, want.at("body"));
        if (body != wantBody) failures.push_back(name + ":\n    wanted " + brief(wantBody) + "\n    got    " + brief(body));
    }
    db.reset();
    g.close();
    std::cerr << "  " << ran << " read cases, " << differing << " with a native expectation\n";
    reportAll(failures, ran, 200);
}

// The tables that hold rows of one document (documentTables of native-store-oracle.mjs).
std::map<std::string, std::string> documentTables(const std::string& kind) {
    const std::string typed = "document_type = ?1 AND document_id = ?2";
    std::map<std::string, std::string> out{{"nodetool_document_refs", typed}, {"nodetool_document_ref_sets", typed},
        {"nodetool_document_admitted_files", typed}, {"document_mutations", "kind = ?1 AND document_id = ?2"}};
    if (kind == "workflow") {
        out["nodetool_workflows"] = "id = ?2 AND ?1 = ?1";
        out["nodetool_workflow_versions"] = "workflow_id = ?2 AND ?1 = ?1";
        out["trigger_registrations"] = "workflow_id = ?2 AND ?1 = ?1";
    } else if (kind == "timeline") {
        out["timeline_sequences"] = "id = ?2 AND ?1 = ?1";
        out["timeline_sequence_versions"] = "timeline_id = ?2 AND ?1 = ?1";
    } else if (kind == "image_document") {
        out["image_documents"] = "id = ?2 AND ?1 = ?1";
        out["image_document_versions"] = "image_document_id = ?2 AND ?1 = ?1";
    } else if (kind == "script") {
        out["scripts"] = "id = ?2 AND ?1 = ?1";
    } else if (kind == "jsscript") {
        out["js_scripts"] = "id = ?2 AND ?1 = ?1";
        out["js_script_versions"] = "js_script_id = ?2 AND ?1 = ?1";
    } else if (kind == "application") {
        out["applications"] = "id = ?2 AND ?1 = ?1";
        out["application_versions"] = "application_id = ?2 AND ?1 = ?1";
    } else {
        out["storyboards"] = "id = ?2 AND ?1 = ?1";
    }
    return out;
}

std::int64_t countOf(sqlite3* db, const std::string& table, const std::string& where, const std::string& type, const std::string& id) {
    server::savesql::Statement query(db, "SELECT COUNT(*) AS n FROM " + table + " WHERE " + where);
    query.text(type);
    query.text(id);
    require(query.row(), "the count of " + table);
    return server::savesql::integerOf(query.all(), "n");
}

std::string filePathOf(sqlite3* db, const std::string& kind, const std::string& id) {
    const std::string table = kind == "workflow" ? "nodetool_workflows" : kind == "timeline" ? "timeline_sequences"
        : kind == "image_document" ? "image_documents" : kind == "script" ? "scripts" : kind == "jsscript" ? "js_scripts"
        : kind == "application" ? "applications" : "storyboards";
    server::savesql::Statement query(db, "SELECT file_path FROM " + table + " WHERE id = ?");
    query.text(id);
    if (!query.row()) return {};
    return server::savesql::optionalText(query.all(), "file_path").value_or("");
}

void copyDatabase(const fs::path& from, const fs::path& to) {
    std::error_code ec;
    for (const char* suffix : {"", "-wal", "-shm"}) fs::remove(fs::path(to.string() + suffix), ec);
    fs::copy_file(from, to);
}

// Every lifecycle case of the file, each on a new copy of the stored rows.
void goldenLifecycle() {
    const Golden g = load("native-lifecycle-golden");
    std::vector<std::string> failures;
    std::size_t ran = 0;
    std::size_t differing = 0;
    std::size_t files = 0;
    for (const auto& item : g.data.at("cases")) {
        if (item.at("type") != "lifecycle") continue;
        ++ran;
        if (item.contains("nativeDiffers")) ++differing;
        const std::string name = item.at("name").get<std::string>();
        const fs::path database = g.dir / "case.sqlite3";
        copyDatabase(g.database, database);
        std::string error;
        server::store::Db db = server::store::openDb(database, false, &error);
        require(db != nullptr, "open: " + error);
        std::string written;  // the file of the document a step created
        std::size_t index = 0;
        for (const auto& step : item.at("steps")) {
            const Json& want = wanted(step);
            server::LifecycleRequest request;
            request.create = step.at("create").get<bool>();
            request.userId = step.at("userId").get<std::string>();
            request.kind = step.at("kind").get<std::string>();
            request.input = step.at("input").dump();
            const server::LifecycleOutcome outcome = server::lifecycle::run(db.get(), database, request);
            const std::string where = name + " [step " + std::to_string(index) + "]";
            if (want.contains("error")) {
                const std::string code = outcome.error ? std::string(wire::toString(outcome.error->code)) : "no error";
                if (code != want["error"].get<std::string>()) failures.push_back(where + ": wanted " + want["error"].get<std::string>() + ", got " + code + (outcome.error ? " (" + outcome.error->message + ")" : ""));
            } else if (outcome.error) {
                failures.push_back(where + ": refused with " + std::string(wire::toString(outcome.error->code)) + ": " + outcome.error->message);
            } else {
                const Json payload = outcome.payload.empty() ? Json(nullptr) : Json::parse(outcome.payload, nullptr, false);
                if (!matches(want.at("payload"), payload)) failures.push_back(where + ":\n    wanted " + brief(want.at("payload")) + "\n    got    " + brief(payload));
                if (!outcome.fileFailure.empty()) failures.push_back(where + ": the project file: " + outcome.fileFailure);
                const wire::Change change = request.create ? wire::Change::Created : wire::Change::Deleted;
                // A create with the id of an own document answers the stored document and writes nothing.
                const bool stored = request.create && name.find("the id of an own document") != std::string::npos && outcome.events.empty();
                if (!stored && (outcome.events.size() != 1 || outcome.events.front().change != change)) failures.push_back(where + ": the event of the write");
            }
            if (item.contains("nativeFile") && item["nativeFile"].at("step") == index) {
                ++files;
                const std::string state = item["nativeFile"].at("state").get<std::string>();
                const fs::path folder = item["nativeFile"].at("folder").get<std::string>();
                const std::string id = step.at("input").value("id", "");
                if (index == 0) written = filePathOf(db.get(), request.kind, id);
                if (state == "written") {
                    if (written.empty() || !fs::is_regular_file(folder / written)) failures.push_back(where + ": no project file at " + (folder / written).string());
                    else if (const auto* fileKind = server::savekinds::findKind(request.kind);
                             fileKind == nullptr || server::savefiles::documentText(*fileKind, readFile(folder / written)).find(id) == std::string::npos) {
                        // A sketch file is a zip: its document text names the document.
                        failures.push_back(where + ": the project file does not name the document");
                    }
                } else if (index == 0 && !written.empty()) {
                    failures.push_back(where + ": a project file " + written);
                }
            } else if (item.contains("nativeFile") && index == 0) {
                // The file of the document that the next step removes.
                written = filePathOf(db.get(), request.kind, step.at("input").value("id", ""));
                if (written.empty() || !fs::is_regular_file(fs::path(item["nativeFile"].at("folder").get<std::string>()) / written)) {
                    failures.push_back(where + ": no project file before the remove");
                }
            }
            if (item.contains("nativeFile") && item["nativeFile"].at("step") == index && index > 0 && !written.empty() &&
                fs::exists(fs::path(item["nativeFile"].at("folder").get<std::string>()) / written)) {
                failures.push_back(where + ": the project file stays after the remove");
            }
            ++index;
        }
        for (const auto& watched : item.at("rows")) {
            const std::string kind = watched.at("kind").get<std::string>();
            const std::string id = watched.at("id").get<std::string>();
            const Json& tables = watched.contains("nativeTables") ? watched["nativeTables"] : watched.at("tables");
            for (const auto& [table, where] : documentTables(kind)) {
                const std::int64_t got = countOf(db.get(), table, where, kind == "image_document" ? "sketch" : kind, id);
                if (got != tables.at(table).get<std::int64_t>()) {
                    failures.push_back(name + ": " + table + " holds " + std::to_string(got) + " rows of the document, wanted " + tables.at(table).dump());
                }
            }
        }
        // looseRows of native-store-oracle.mjs.
        std::int64_t loose = 0;
        for (const char* table : {"storyboards", "scripts", "timeline_sequences", "image_documents", "applications", "js_scripts",
                                  "nodetool_assets", "nodetool_workflows", "nodetool_threads", "nodetool_jobs"}) {
            loose += countOf(db.get(), table, "user_id = ?2 AND ?1 = ?1 AND (project_id IS NULL OR project_id = '' OR project_id = 'default')", "", g.data.at("owner").get<std::string>());
        }
        if (loose != item.at("loose").get<std::int64_t>()) {
            failures.push_back(name + ": " + std::to_string(loose) + " rows of the owner are in no project, wanted " + item.at("loose").dump());
        }
        db.reset();
    }
    g.close();
    std::cerr << "  " << ran << " lifecycle cases, " << differing << " with a native expectation, " << files << " file checks\n";
    require(files >= 8, "the file checks ran");
    reportAll(failures, ran, 60);
}

// The stores on their own threads: many reads at once, a create and a remove, and a complete shutdown.
void threads() {
    const Golden g = load("native-reads-threads");
    const Json& ids = g.data.at("ids");
    auto reads = okValue(server::ReadStore::open(g.database, 3), "the read store");
    auto lifecycle = okValue(server::LifecycleStore::open(g.database), "the lifecycle store");
    // Shared with the worker threads, which count under the atomics.
    const auto done = std::make_shared<std::atomic<int>>(0);
    const auto good = std::make_shared<std::atomic<int>>(0);
    const int count = 300;
    for (int i = 0; i < count; ++i) {
        const std::string procedure = i % 3 == 0 ? "assets.list" : i % 3 == 1 ? "documents.load" : "workspaces.folders";
        const Json input = i % 3 == 0 ? Json{{"query", Json::object()}} : i % 3 == 1 ? Json{{"kind", "timeline"}, {"id", ids.at("a").at("timeline")}} : Json::object();
        reads->submit({"1", procedure, input.dump()}, [done, good](server::ReadOutcome outcome) {
            if (!outcome.error && !outcome.body.empty()) good->fetch_add(1);
            done->fetch_add(1);
        });
        if (i == 100) {
            const Json body = {{"id", std::string(32, 'd')}, {"name", "Threads"}, {"projectId", ids.at("a").at("projectId")}};
            lifecycle->submit({true, "1", "timeline", body.dump()}, [done, good](server::LifecycleOutcome outcome) {
                if (!outcome.error) good->fetch_add(1);
                done->fetch_add(1);
            });
        }
        if (i == 200) {
            lifecycle->submit({false, "1", "timeline", Json{{"id", std::string(32, 'd')}}.dump()}, [done, good](server::LifecycleOutcome outcome) {
                if (!outcome.error) good->fetch_add(1);
                done->fetch_add(1);
            });
        }
    }
    require(waitFor([&] { return done->load() == count + 2; }), "every job ended");
    require(good->load() == count + 2, "every job succeeded: " + std::to_string(good->load()));
    require(reads->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(10)) == ShutdownStatus::Complete, "the read threads joined");
    require(lifecycle->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(10)) == ShutdownStatus::Complete, "the lifecycle thread joined");
    // A read cannot write: the connection is query_only.
    std::string error;
    server::store::Db db = server::store::openDb(g.database, true, &error);
    require(db != nullptr, "open: " + error);
    require(sqlite3_exec(db.get(), "DELETE FROM nodetool_assets", nullptr, nullptr, nullptr) != SQLITE_OK, "a read connection refuses a write");
    db.reset();
    g.close();
}

// Folder resolution: only a folder of the owner's workspace rows, absolute and present, and nothing outside it.
void folders() {
    const Golden g = load("native-reads-folders");
    const Json& ids = g.data.at("ids");
    const std::string projectA = ids.at("a").at("projectId").get<std::string>();
    const std::string projectOther = ids.at("other").at("projectId").get<std::string>();
    const fs::path folderA = ids.at("a").at("folder").get<std::string>();
    std::string error;
    server::store::Db db = server::store::openDb(g.database, false, &error);
    require(db != nullptr, "open: " + error);
    const auto found = server::store::folderOf(db.get(), "1", projectA);
    require(found && found->folder == fs::canonical(folderA) && found->projectId == projectA, "the folder of an own project");
    require(!server::store::folderOf(db.get(), "1", projectOther), "no folder of a project of another user");
    require(!server::store::folderOf(db.get(), "2", projectA), "another user gets no folder of the project");
    require(!server::store::folderOf(db.get(), "1", std::string(32, '0')), "no folder of a missing project");
    const auto listed = server::store::workspaceFolders(db.get(), "1");
    require(listed.size() == 2, "the owner's two folders: " + std::to_string(listed.size()));
    for (const auto& folder : listed) require(folder != ids.at("other").at("folder").get<std::string>(), "no folder of another user");

    // Confinement.
    require(server::store::insideFolder(folderA, folderA / "x.timeline.json"), "a path in the folder");
    require(!server::store::insideFolder(folderA, folderA / ".." / "x.json"), "a path above the folder");
    require(!server::store::insideFolder(folderA, g.root / "project-1-b" / "x.json"), "a path in another folder");
    const fs::path outside = g.root / "outside";
    fs::create_directories(outside);
    std::error_code ec;
    fs::create_directory_symlink(outside, folderA / "link", ec);
    require(!ec, "the link");
    require(!server::store::insideFolder(folderA, folderA / "link" / "x.json"), "a path through a link that leaves the folder");

    // A workspace row with a relative path, a file, or a missing folder gives no folder, and a create still commits.
    const auto repoint = [&](const std::string& path) {
        server::savesql::Statement update(db.get(), "UPDATE nodetool_workspaces SET path = ? WHERE path = ?");
        update.text(path);
        update.text(folderA.string());
        (void)update.done();
        const bool none = !server::store::folderOf(db.get(), "1", projectA).has_value();
        server::savesql::Statement back(db.get(), "UPDATE nodetool_workspaces SET path = ? WHERE path = ?");
        back.text(folderA.string());
        back.text(path);
        (void)back.done();
        return none;
    };
    require(repoint("relative/folder"), "a relative path is no folder");
    require(repoint((g.root / "missing").string()), "a missing folder is no folder");
    { std::ofstream file(g.root / "a-file"); file << "x"; }
    require(repoint((g.root / "a-file").string()), "a file is no folder");

    // A file_path that leaves the folder is not removed with its row.
    const std::string id(32, 'e');
    const Json body = {{"id", id}, {"name", "Confined"}, {"projectId", projectA}};
    const auto made = server::lifecycle::run(db.get(), g.database, {true, "1", "timeline", body.dump()});
    require(!made.error && made.fileFailure.empty(), "the create");
    { std::ofstream file(outside / "keep.json"); file << R"({"format":"nodetool.timeline","id":")" << id << "\"}"; }
    {
        server::savesql::Statement escape(db.get(), "UPDATE timeline_sequences SET file_path = '../outside/keep.json' WHERE id = ?");
        escape.text(id);
        (void)escape.done();
    }
    const auto removed = server::lifecycle::run(db.get(), g.database, {false, "1", "timeline", Json{{"id", id}}.dump()});
    require(!removed.error, "the remove");
    require(fs::exists(outside / "keep.json"), "a file outside the project folder stays");
    db.reset();
    g.close();
}

// The workspace rows: the folder of a project, which a trusted host such as
// the sidecar answers as the `folder` of projects.list. workspaces.get answers
// the owner's row, workspaces.getMany several, workspaces.list every row of the
// owner. No read answers a row of another user.
void workspaceRows() {
    const Golden g = load("native-reads-workspaces");
    const Json& ids = g.data.at("ids");
    const std::string projectA = ids.at("a").at("projectId").get<std::string>();
    const std::string projectB = ids.at("b").at("projectId").get<std::string>();
    const std::string projectOther = ids.at("other").at("projectId").get<std::string>();
    std::string error;
    server::store::Db db = server::store::openDb(g.database, true, &error);
    require(db != nullptr, "open: " + error);
    const auto read = [&](const std::string& user, const std::string& procedure, const Json& input) {
        const auto outcome = server::reads::run(db.get(), {user, procedure, input.dump()});
        require(!outcome.error, procedure + ": " + (outcome.error ? outcome.error->message : std::string()));
        return Json::parse(outcome.body);
    };
    require(server::ReadStore::serves("workspaces.get") && server::ReadStore::serves("workspaces.list"), "the read store serves the workspace reads");
    const auto workspaceOf = [&](const std::string& user, const std::string& project) {
        return read(user, "projects.get", {{"id", project}}).at("workspace_id").get<std::string>();
    };
    const std::string workspaceA = workspaceOf("1", projectA);
    const std::string workspaceB = workspaceOf("1", projectB);
    const std::string workspaceOther = workspaceOf("2", projectOther);

    const Json row = read("1", "workspaces.get", {{"id", workspaceA}});
    require(row.is_object(), "the row of the folder of a: " + brief(row));
    require(row.at("id") == workspaceA && row.at("user_id") == "1", "the row names itself and its owner: " + brief(row));
    require(row.at("path") == ids.at("a").at("folder"), "the path of the folder: " + brief(row));
    require(row.at("origin") == "created" && row.at("is_default") == false, "origin and is_default as the model answers them: " + brief(row));
    require(row.contains("name") && row.contains("project_id") && row.contains("created_at") && row.contains("updated_at"), "every column: " + brief(row));
    require(read("1", "workspaces.get", {{"id", workspaceOther}}).is_null(), "no row of another user");
    require(read("1", "workspaces.get", {{"id", std::string(32, '0')}}).is_null(), "no row of a missing id");

    const Json many = read("1", "workspaces.getMany", {{"ids", {workspaceA, workspaceB, workspaceOther}}});
    require(many.is_array() && many.size() == 2, "getMany answers the owner's two rows: " + brief(many));
    const Json listed = read("1", "workspaces.list", {{"query", Json::object()}});
    require(listed.is_array() && listed.size() == 2, "list answers the owner's two rows: " + brief(listed));
    for (const auto& item : listed) require(item.at("user_id") == "1", "no listed row of another user");
    const Json scoped = read("1", "workspaces.list", {{"query", Json::object()}, {"scope", {{"projects", {projectA}}}}});
    require(scoped.is_array() && scoped.size() == 1 && scoped[0].at("id") == workspaceA, "a scope lists only its project's folder: " + brief(scoped));
    db.reset();
    g.close();
}

void sqlExec(sqlite3* db, const std::string& statement) {
    char* message = nullptr;
    const int rc = sqlite3_exec(db, statement.c_str(), nullptr, nullptr, &message);
    const std::string why = message != nullptr ? message : "";
    sqlite3_free(message);
    require(rc == SQLITE_OK, statement + ": " + why);
}

std::int64_t scalar(sqlite3* db, const std::string& query) {
    server::savesql::Statement statement(db, query);
    require(statement.row(), query);
    const auto cell = statement.column(0);
    const auto* number = std::get_if<std::int64_t>(&cell);
    return number != nullptr ? *number : -1;
}

// The rules the review of Q25 found missing, one check each.
void reviewFixes() {
    const Golden g = load("native-reads-review");
    const Json& ids = g.data.at("ids");
    const std::string timeline = ids.at("a").at("timeline").get<std::string>();
    const std::string workflow = ids.at("a").at("workflow").get<std::string>();
    std::string error;
    server::store::Db db = server::store::openDb(g.database, false, &error);
    require(db != nullptr, "open: " + error);

    // F8: every query of a read runs in one read transaction, so the scope check and the history see one snapshot.
    {
        std::vector<std::string> statements;
        const auto record = [](unsigned, void* context, void* statement, void*) -> int {
            // SAFETY: the context is the vector below, and the statement is the one SQLite traces.
            static_cast<std::vector<std::string>*>(context)->emplace_back(sqlite3_sql(static_cast<sqlite3_stmt*>(statement)));
            return 0;
        };
        sqlite3_trace_v2(db.get(), SQLITE_TRACE_STMT, record, &statements);
        const auto versions = server::reads::run(db.get(), {"1", "versions.list", Json{{"kind", "timeline"}, {"id", timeline}}.dump()});
        sqlite3_trace_v2(db.get(), 0, nullptr, nullptr);
        require(!versions.error && Json::parse(versions.body).at("versions").size() == 3, "the versions");
        require(statements.size() >= 4 && statements.front() == "BEGIN" && statements.back() == "COMMIT", "the read is one transaction: " + Json(statements).dump());
        require(sqlite3_get_autocommit(db.get()) != 0, "the read transaction ended");
    }

    // F16: an SQL error fails the list. It is never a short page.
    {
        const std::string before = server::reads::run(db.get(), {"1", "storyboards.list", R"({"query":{}})"}).body;
        require(Json::parse(before).size() == 2, "two storyboards");
        sqlExec(db.get(), "UPDATE storyboards SET document = '{broken' WHERE id = '" + ids.at("b").at("storyboard").get<std::string>() + "'");
        const auto listed = server::reads::run(db.get(), {"1", "storyboards.list", R"({"query":{}})"});
        require(listed.error.has_value(), "a list over a row SQLite cannot read fails: " + listed.body);
        require(sqlite3_get_autocommit(db.get()) != 0, "a failed read leaves no transaction open");
        server::savesql::Statement missing(db.get(), "SELECT * FROM no_such_table");
        require(!missing.row() && missing.failed(), "a statement that does not compile reports the failure");
        server::savesql::Statement empty(db.get(), "SELECT id FROM storyboards WHERE id = 'none'");
        require(!empty.row() && !empty.failed(), "the end of the rows is no failure");
    }

    // F7: an error in one cascade step rolls the whole remove back.
    {
        sqlExec(db.get(), "CREATE TRIGGER block_ref_sets BEFORE DELETE ON nodetool_document_ref_sets BEGIN SELECT RAISE(ABORT, 'blocked'); END");
        const auto refused = server::lifecycle::run(db.get(), g.database, {false, "1", "timeline", Json{{"id", timeline}}.dump()});
        require(refused.error && refused.error->code == wire::ErrorCode::Internal, "the remove fails");
        require(refused.events.empty(), "a failed remove has no event");
        require(scalar(db.get(), "SELECT COUNT(*) FROM timeline_sequences WHERE id = '" + timeline + "'") == 1, "the row stays");
        require(scalar(db.get(), "SELECT COUNT(*) FROM timeline_sequence_versions WHERE timeline_id = '" + timeline + "'") == 3, "the versions stay");
        require(scalar(db.get(), "SELECT COUNT(*) FROM document_mutations WHERE document_id = '" + timeline + "'") == 1, "the save results stay");
        sqlExec(db.get(), "DROP TRIGGER block_ref_sets");
        const auto removed = server::lifecycle::run(db.get(), g.database, {false, "1", "timeline", Json{{"id", timeline}}.dump()});
        require(!removed.error, "the remove passes with no failing step");
    }

    // F9: a workflow remove expires the content of every run trace that names the workflow.
    {
        const std::string parents = Json::array({{{"kind", "workflow"}, {"id", workflow}}}).dump();
        sqlExec(db.get(), "INSERT INTO nodetool_run_traces (id, user_id, kind, source_id, canonical_root_id, trace_id, origin, started_at, parents, next_cursor) "
                          "VALUES ('run1', '1', 'workflow', 'job1', 'run1', 'trace1', 'local', '2026-01-01T00:00:00.000Z', '" + parents + "', 2)");
        sqlExec(db.get(), "INSERT INTO nodetool_run_traces (id, user_id, kind, source_id, canonical_root_id, trace_id, origin, started_at, parents) "
                          "VALUES ('run2', '1', 'workflow', 'job2', 'run2', 'trace2', 'local', '2026-01-01T00:00:00.000Z', '[{\"kind\":\"workflow\",\"id\":\"another\"}]')");
        for (const std::string span : {"s1", "s2"}) {
            sqlExec(db.get(), "INSERT INTO nodetool_run_spans (id, user_id, run_id, trace_id, span_id, cursor, update_kind, metadata, content) VALUES ('" +
                                  span + "', '1', 'run1', 'trace1', '" + span + "', " + (span == "s1" ? "1" : "2") + ", 'end', '{}', 'secret')");
        }
        sqlExec(db.get(), "INSERT INTO nodetool_run_spans (id, user_id, run_id, trace_id, span_id, cursor, update_kind, metadata, content) "
                          "VALUES ('s3', '1', 'run2', 'trace2', 's3', 1, 'end', '{}', 'kept')");
        const auto removed = server::lifecycle::run(db.get(), g.database, {false, "1", "workflow", Json{{"id", workflow}}.dump()});
        require(!removed.error, "the workflow remove: " + (removed.error ? removed.error->message : ""));
        require(scalar(db.get(), "SELECT COUNT(*) FROM nodetool_run_spans WHERE trace_id = 'trace1' AND content IS NULL AND content_expired = 1") == 2, "the span content is gone");
        require(scalar(db.get(), "SELECT content_expired FROM nodetool_run_traces WHERE id = 'run1'") == 1, "the trace is expired");
        require(scalar(db.get(), "SELECT next_cursor FROM nodetool_run_traces WHERE id = 'run1'") == 4, "the cursor moved by the two spans");
        require(scalar(db.get(), "SELECT MIN(cursor) FROM nodetool_run_spans WHERE trace_id = 'trace1'") == 3, "each span has a new cursor");
        require(scalar(db.get(), "SELECT COUNT(*) FROM nodetool_run_spans WHERE id = 's3' AND content = 'kept'") == 1, "the trace of another workflow keeps its content");
    }

    // F19: the versions of the two kinds with no rows.* procedures, without their bodies.
    {
        const std::string script = ids.at("a").at("jsscript").get<std::string>();
        const std::string app = ids.at("a").at("application").get<std::string>();
        sqlExec(db.get(), "INSERT INTO js_script_versions (id, js_script_id, user_id, name, version, save_type, document, created_at) VALUES "
                          "('jv1', '" + script + "', '1', 'first', 1, 'manual', '{}', '2026-01-01T00:00:00.000Z')");
        sqlExec(db.get(), "INSERT INTO application_versions (id, application_id, user_id, version, document, capabilities, released, created_at) VALUES "
                          "('av1', '" + app + "', NULL, 1, '{}', '{}', 1, '2026-01-01T00:00:00.000Z')");
        for (const auto& [kind, id] : std::vector<std::pair<std::string, std::string>>{{"jsscript", script}, {"application", app}}) {
            const auto listed = server::reads::run(db.get(), {"1", "versions.list", Json{{"kind", kind}, {"id", id}}.dump()});
            require(!listed.error, "versions.list " + kind);
            const Json versions = Json::parse(listed.body).at("versions");
            require(versions.size() == 1 && versions[0].at("version") == 1 && !versions[0].contains("document"), "the version of the " + kind + ": " + versions.dump());
            const auto other = server::reads::run(db.get(), {"2", "versions.list", Json{{"kind", kind}, {"id", id}}.dump()});
            require(other.error && other.error->code == wire::ErrorCode::NotFound, "no versions for another user: " + kind);
            const auto removed = server::lifecycle::run(db.get(), g.database, {false, "1", kind, Json{{"id", id}}.dump()});
            require(!removed.error, "the remove of the " + kind);
        }
        require(scalar(db.get(), "SELECT COUNT(*) FROM js_script_versions") == 0 && scalar(db.get(), "SELECT COUNT(*) FROM application_versions") == 0,
                "the versions go with their document");
    }
    db.reset();
    g.close();
}

// The daemon creates and removes documents, then document-services lists and loads them with no server.
void interop() {
    const Golden g = load("native-reads-interop");
    const Json& ids = g.data.at("ids");
    const std::string project = ids.at("a").at("projectId").get<std::string>();
    Json present = Json::array();
    Json removed = Json::array();
    {
        auto client = connect(g.database);
        int n = 0;
        for (const std::string kind : {"timeline", "workflow", "script", "storyboard", "image_document", "jsscript", "application"}) {
            Json body = {{"name", "Daemon " + kind}};
            if (kind == "workflow") body["graph"] = {{"nodes", Json::array()}, {"edges", Json::array()}};
            if (kind == "application") {
                body["document"] = {{"schemaVersion", 1}, {"ui", {{"root", {{"props", Json::object()}}}, {"content", Json::array()}, {"zones", Json::object()}}},
                                    {"operations", Json::array()}, {"resources", Json::array()}, {"variables", Json::array()}};
            }
            for (const bool keep : {true, false}) {
                body["id"] = std::string(31, keep ? 'a' : 'b') + std::to_string(n);
                const Reply made = okValue(client->call("documents.create", {{"kind", kind}, {"projectId", project}}, bytes(body.dump())).wait(), "documents.create " + kind);
                require(made.result.at("id") == body["id"], "the id of " + kind);
                require(made.result.at("revision").at("updatedAt").is_string(), "the revision of " + kind);
                const Reply loaded = okValue(client->call("documents.load", {{"kind", kind}, {"id", body["id"]}}).wait(), "documents.load " + kind);
                // A workflow loads with the caller's role beside it.
                const Json stored = Json::parse(text(loaded.payload));
                require((kind == "workflow" ? stored.at("workflow") : stored) == Json::parse(text(made.payload)), "create answers the document as load does: " + kind);
                (keep ? present : removed).push_back({{"kind", kind}, {"id", body["id"]}, {"projectId", project}});
                if (!keep) (void)okValue(client->call("documents.remove", {{"kind", kind}, {"id", body["id"]}}).wait(), "documents.remove " + kind);
            }
            ++n;
        }
        // A stored document of the fixture goes too, with its versions.
        (void)okValue(client->call("documents.remove", {{"kind", "timeline"}, {"id", ids.at("b").at("timeline")}}).wait(), "documents.remove");
        const auto gone = client->call("documents.versions", {{"kind", "timeline"}, {"id", ids.at("b").at("timeline")}}).wait();
        require(!gone && gone.error().code == Errc::NotFound, "no versions of a removed document");
        const Reply versions = okValue(client->call("documents.versions", {{"kind", "timeline"}, {"id", ids.at("a").at("timeline")}}).wait(), "documents.versions");
        require(Json::parse(text(versions.payload)).at("versions").size() == 3, "the versions of a stored document");
        close(client);
    }
    stopDaemon(g.database);
    const fs::path out = g.dir / "interop.json";
    const Json request = {{"userId", "1"}, {"present", present}, {"removed", removed}};
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_NATIVE_STORE_INTEROP_SCRIPT, "--lifecycle", g.database.string(), request.dump()}, out);
    require(rc == 0, "the interop script failed with " + std::to_string(rc));
    const Json seen = Json::parse(readFile(out));
    for (const auto& item : present) {
        const Json& kind = seen.at(item.at("kind").get<std::string>());
        require(kind.at("listed") == true && kind.at("loaded") == true, "document-services lists and loads the " + item.at("kind").get<std::string>() + ": " + kind.dump());
        require(kind.at("name") == "Daemon " + item.at("kind").get<std::string>(), "the name: " + kind.dump());
    }
    for (const auto& item : removed) {
        const Json& kind = seen.at("removed").at(item.at("kind").get<std::string>());
        require(kind.at("listed") == false && kind.at("loaded") == false, "document-services finds no removed " + item.at("kind").get<std::string>() + ": " + kind.dump());
    }
    g.close();
}

void documentByFile() {
    const Golden g = load("native-reads-doc-by-file");
    const Json& ids = g.data.at("ids");
    const std::string project = ids.at("a").at("projectId").get<std::string>();
    const std::string timelineId = std::string(31, 'd') + "1";
    {
        auto client = connect(g.database);
        Json body = {{"id", timelineId}, {"name", "Cut One"}};
        (void)okValue(client->call("documents.create", {{"kind", "timeline"}, {"projectId", project}}, bytes(body.dump())).wait(),
                      "documents.create timeline");
        const std::string filePath = sqlText(g.database, "SELECT file_path FROM timeline_sequences WHERE id = '" + timelineId + "'");
        require(!filePath.empty(), "created timeline has a project file_path");

        const Reply found = okValue(client->call("projects.documentByFile", {{"id", project}, {"path", filePath}}).wait(),
                                    "projects.documentByFile found");
        const Json doc = Json::parse(text(found.payload));
        require(doc.is_object(), "documentByFile answers an object");
        require(doc.at("type") == "timeline" && doc.at("ref") == timelineId && doc.at("name") == "Cut One",
                "documentByFile fields: " + doc.dump());
        require(doc.at("file").at("path") == filePath && doc.at("file").at("state") == "ok" && doc.at("file").at("error").is_null(),
                "documentByFile file state: " + doc.dump());

        // Windows-style separators normalize to POSIX file_path.
        std::string backslashPath = filePath;
        std::replace(backslashPath.begin(), backslashPath.end(), '/', '\\');
        const Reply norm = okValue(client->call("projects.documentByFile", {{"id", project}, {"path", backslashPath}}).wait(),
                                   "projects.documentByFile normalized");
        require(Json::parse(text(norm.payload)).at("ref") == timelineId, "normalized path resolves the same timeline");

        const Reply missing = okValue(client->call("projects.documentByFile", {{"id", project}, {"path", "Timelines/NoSuch.timeline.json"}}).wait(),
                                      "projects.documentByFile unlinked");
        require(Json::parse(text(missing.payload)).is_null(), "unlinked path answers null");

        const auto badProject = client->call("projects.documentByFile", {{"id", "no-such-project"}, {"path", filePath}}).wait();
        require(!badProject && badProject.error().code == Errc::NotFound, "unknown project answers NotFound");
        close(client);
    }
    stopDaemon(g.database);
    g.close();
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"golden-reads", goldenReads}, {"golden-lifecycle", goldenLifecycle}, {"threads", threads},
                                 {"folders", folders}, {"workspace-rows", workspaceRows}, {"review-fixes", reviewFixes},
                                 {"interop", interop}, {"document-by-file", documentByFile}});
} catch (...) {
    return EXIT_FAILURE;
}
