// The C++ save of the daemon (Q25, daemon-native-store.md): the golden cases
// that document-services answers, the rules of each phase, and the interop
// check with document-services on a folder the daemon wrote.
#include "daemon_test.h"

#include "save_files.h"
#include "save_json.h"
#include "save_store.h"
#include "store_common.h"

#include <chrono>
#include <fstream>
#include <future>
#include <memory>
#include <set>
#include <stdexcept>

namespace {

using namespace dt;
namespace server = nodetool::daemon::server;
using server::SaveOutcome;
using server::SaveRequest;

// The editing instance of the golden file, and another one.
std::string instanceA() { return std::string(32, 'e'); }
std::string instanceB() { return std::string(32, 'c'); }

// One seeded database with a row for each golden case. Test thread only.
struct Store {
    Fixture f;
    Json seeded;
    server::store::Db db;

    std::string id(const std::string& name) const { return seeded.at("cases").at(name).at("id").get<std::string>(); }
    std::string updatedAt(const std::string& name) const { return seeded.at("cases").at(name).at("updatedAt").get<std::string>(); }
    fs::path folder(const std::string& key) const { return seeded.at("projects").at(key).at("folder").get<std::string>(); }
    std::string project(const std::string& key) const { return seeded.at("projects").at(key).at("id").get<std::string>(); }
    server::saves::Context context() const {
        server::saves::Context context;
        context.database = f.database;
        context.roots = {f.work};
        return context;
    }
    SaveOutcome save(const SaveRequest& request) const { return server::saves::run(db.get(), context(), request); }
    void close() {
        db.reset();
        std::error_code ec;
        fs::remove_all(f.dir, ec);
        fs::remove_all(f.work, ec);
    }
};

Store seed(const std::string& tag, bool open = true) {
    Store s;
    s.f.dir = freshDir(tag);
    s.f.database = s.f.dir / "nodetool.sqlite3";
    s.f.work = freshDir(tag + "-work");
    const fs::path out = s.f.dir / "seed.json";
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_NATIVE_STORE_SCRIPT, "--seed", s.f.database.string(), s.f.work.string()}, out);
    require(rc == 0, "the seed script failed with " + std::to_string(rc));
    s.seeded = Json::parse(readFile(out));
    if (open) {
        std::string error;
        s.db = server::store::openDb(s.f.database, false, &error);
        require(s.db != nullptr, "open: " + error);
    }
    return s;
}

SaveRequest requestOf(const std::string& kind, const std::string& id, const std::string& base, const Json& body,
                      const std::string& instance = instanceA()) {
    SaveRequest request;
    request.userId = "1";
    request.kind = kind;
    request.id = id;
    request.baseUpdatedAt = base;
    request.mutationId = hex32();
    request.editingInstance = instance;
    request.payload = body.dump();
    return request;
}

SaveOutcome saved(const SaveOutcome& outcome, const std::string& what) {
    require(!outcome.error, what + " was refused: " + (outcome.error ? outcome.error->message : ""));
    return outcome;
}

Json parsedCell(const server::savesql::Cell& cell) {
    if (const auto* text = std::get_if<std::string>(&cell)) {
        if (!text->empty() && (text->front() == '{' || text->front() == '[')) {
            Json value = Json::parse(*text, nullptr, false);
            if (!value.is_discarded()) return value;
        }
        return *text;
    }
    if (const auto* number = std::get_if<std::int64_t>(&cell)) return *number;
    if (const auto* real = std::get_if<double>(&cell)) return *real;
    return nullptr;
}

std::vector<server::savesql::Row> rows(sqlite3* db, const std::string& sql, const std::vector<std::string>& values = {}) {
    server::savesql::Statement query(db, sql);
    for (const auto& value : values) query.text(value);
    std::vector<server::savesql::Row> out;
    while (query.row()) out.push_back(query.all());
    return out;
}

std::string tableOf(const std::string& kind) {
    static const std::map<std::string, std::string> tables{{"workflow", "nodetool_workflows"}, {"timeline", "timeline_sequences"},
        {"sketch", "image_documents"}, {"storyboard", "storyboards"}, {"script", "scripts"}, {"jsscript", "js_scripts"},
        {"application", "applications"}};
    return tables.at(kind);
}

server::savesql::Row rowOf(const Store& s, const std::string& kind, const std::string& id) {
    const auto found = rows(s.db.get(), "SELECT * FROM " + tableOf(kind) + " WHERE id = ?", {id});
    require(found.size() == 1, "the row of " + kind + " " + id);
    return found.front();
}
std::string column(const Store& s, const std::string& kind, const std::string& id, const std::string& name) {
    return server::savesql::textOf(rowOf(s, kind, id), name);
}

Json versionsOf(const Store& s, const std::string& kind, const std::string& id) {
    static const std::map<std::string, std::pair<std::string, std::string>> tables{
        {"workflow", {"nodetool_workflow_versions", "workflow_id"}}, {"timeline", {"timeline_sequence_versions", "timeline_id"}},
        {"sketch", {"image_document_versions", "image_document_id"}}};
    Json out = Json::array();
    const auto it = tables.find(kind);
    if (it == tables.end()) return out;
    for (const auto& row : rows(s.db.get(), "SELECT name, save_type FROM " + it->second.first + " WHERE " + it->second.second + " = ? ORDER BY version", {id})) {
        out.push_back({{"name", parsedCell(server::savesql::cellOf(row, "name"))}, {"save_type", server::savesql::textOf(row, "save_type")}});
    }
    return out;
}

std::int64_t count(const Store& s, const std::string& sql, const std::vector<std::string>& values = {}) {
    const auto found = rows(s.db.get(), sql, values);
    return found.empty() ? 0 : server::savesql::integerOf(found.front(), "n");
}

std::string errcName(wire::ErrorCode code) {
    switch (code) {
    case wire::ErrorCode::Conflict:
    case wire::ErrorCode::SchemaDowngrade: return "Conflict";
    case wire::ErrorCode::Validation: return "Invalid";
    case wire::ErrorCode::NotFound: return "NotFound";
    case wire::ErrorCode::GrantDenied: return "NotGranted";
    case wire::ErrorCode::Unauthorized:
    case wire::ErrorCode::AttachDenied: return "Unauthorized";
    default: return "Internal";
    }
}

// The marks of the golden file ("@a", "@id", ...) as the ids of this run.
Json unmasked(const Json& value, const std::map<std::string, std::string>& marks) {
    std::string text = value.dump();
    for (const auto& [mark, real] : marks) {
        for (std::size_t at = text.find(mark); at != std::string::npos; at = text.find(mark, at + real.size())) text.replace(at, mark.size(), real);
    }
    return Json::parse(text);
}

// Every case of fixtures/native-store/saves.json, which document-services answers.
void golden() {
    Store s = seed("native-save-golden");
    const Json file = Json::parse(readFile(NODETOOL_NATIVE_STORE_SAVES));
    require(file.at("editingInstance") == instanceA(), "the editing instance of the golden file");
    std::size_t ran = 0;
    std::vector<std::string> failures;
    for (const Json& masked : file.at("saves")) {
        const std::string name = masked.at("name").get<std::string>();
        const std::string id = s.id(name);
        std::map<std::string, std::string> marks{{"@id", id}, {"@stored", s.updatedAt(name)}};
        for (const auto& [mark, real] : s.seeded.at("marks").items()) marks[mark] = real.get<std::string>();
        const Json item = unmasked(masked, marks);
        const std::string kind = item.at("kind").get<std::string>();
        SaveRequest request = requestOf(kind, id, item.value("base", "stored") == "stale" ? "2020-01-01T00:00:00.000Z" : s.updatedAt(name), item.at("body"));
        if (item.contains("scope")) {
            request.scopeAll = false;
            request.scopeProjects = item.at("scope").get<std::vector<std::string>>();
        }
        const SaveOutcome outcome = s.save(request);
        const auto fail = [&](const std::string& why) { failures.push_back(name + ": " + why); };
        Json expect = item.at("expect");
        // A difference the design decides names its amendment and the native expectation.
        const bool nativeSaved = item.contains("nativeDiffers") && item.value("native", Json()) == "saved";
        if (nativeSaved) {
            if (outcome.error) fail("the native save was refused: " + outcome.error->message);
            ++ran;
            continue;
        }
        if (expect.contains("error")) {
            const Json& error = expect.at("error");
            if (!outcome.error) {
                fail("saved, but document-services refuses with " + error.dump());
            } else {
                if (error.at("code") != Json(errcName(outcome.error->code))) fail("code " + std::string(wire::toString(outcome.error->code)) + ", expected " + error.dump());
                if ((error.value("apiCode", "") == "SCHEMA_DOWNGRADE") != (outcome.error->code == wire::ErrorCode::SchemaDowngrade)) fail("schema_downgrade");
                if (error.contains("data") && outcome.error->data != error.at("data")) fail("data " + outcome.error->data.dump() + ", expected " + error.at("data").dump());
            }
        } else if (outcome.error) {
            fail("refused with " + std::string(wire::toString(outcome.error->code)) + " " + outcome.error->message + " " + outcome.error->data.dump());
        } else {
            const Json& reply = expect.at("reply");
            if (reply.at("schemaVersion") != Json(outcome.schemaVersion) || reply.at("projectId") != Json(outcome.projectId) || outcome.replayed) {
                fail("reply " + std::to_string(outcome.schemaVersion) + " " + outcome.projectId + ", expected " + reply.dump());
            }
            if (!outcome.afterCommit.empty()) fail("after the commit: " + outcome.afterCommit.front().step + " " + outcome.afterCommit.front().message);
        }
        if (expect.contains("written")) {
            const auto row = rowOf(s, kind, id);
            for (const auto& [name2, value] : expect.at("written").items()) {
                const Json actual = parsedCell(server::savesql::cellOf(row, name2));
                if (actual != value) fail("column " + name2 + " is " + actual.dump() + ", expected " + value.dump());
            }
            if (versionsOf(s, kind, id) != expect.at("versions")) fail("versions " + versionsOf(s, kind, id).dump() + ", expected " + expect.at("versions").dump());
            // D1: the daemon keeps no reference set.
            if (count(s, "SELECT COUNT(*) AS n FROM nodetool_document_ref_sets WHERE document_type = ? AND document_id = ?", {kind, id}) != 0) fail("a reference set stays");
        }
        ++ran;
    }
    for (const auto& failure : failures) std::cout << "  golden: " << failure << std::endl;
    require(ran >= 25, "the golden file holds the cases");
    require(failures.empty(), std::to_string(failures.size()) + " golden differences");
    s.close();
}

Json scriptBody() { return {{"name", "Replayed"}}; }

// Phase 2 step 3 and phase 3: a known mutationId replays its answer and repairs the work after the commit.
void replayAndRepair() {
    Store s = seed("native-save-replay");
    const std::string id = s.id("script-save");
    SaveRequest request = requestOf("script", id, s.updatedAt("script-save"), scriptBody());
    const SaveOutcome first = saved(s.save(request), "the save");
    const fs::path file = s.folder("a") / "Scripts" / "Replayed.script.json";
    require(fs::exists(file), "the project file is written");
    require(first.events.size() == 1 && first.events.front().kind == "script" && first.events.front().projectId == s.project("a"), "one event");
    fs::remove(file);
    // The retry carries the base of the first delivery, which is stale now.
    const SaveOutcome replay = saved(s.save(request), "the replay");
    require(replay.replayed && replay.updatedAt == first.updatedAt && replay.projectId == s.project("a"), "the replay answers the first revision");
    require(column(s, "script", id, "updated_at") == first.updatedAt, "the replay writes no revision");
    require(fs::exists(file), "the replay repairs the project file");
    require(replay.events.size() == 1, "the replay sends the change again");
    require(count(s, "SELECT COUNT(*) AS n FROM document_mutations WHERE document_id = ?", {id}) == 1, "one mutation record");
    // A save that a later one has passed is silent.
    const SaveOutcome later = saved(s.save(requestOf("script", id, first.updatedAt, {{"name", "Later"}})), "the later save");
    require(saved(s.save(request), "the old replay").events.empty(), "a passed save sends no event");
    require(later.updatedAt > first.updatedAt, "revisions grow");
    // A mutation id of another shape is refused in phase 1.
    request.mutationId = "nothex";
    const SaveOutcome bad = s.save(request);
    require(bad.error && bad.error->code == wire::ErrorCode::Validation, "a malformed mutation id is refused");
    s.close();
}

Json timelineDocument(const std::string& label) {
    return {{"document", {{"tracks", Json::array()}, {"clips", Json::array()}, {"markers", Json::array({{{"id", "m1"}, {"timeMs", 0}, {"label", label}}})}}}};
}

// D3: a save of another editing instance keeps the stored revision.
void keptRevision() {
    Store s = seed("native-save-kept");
    const std::string id = s.id("timeline-save");
    const auto kept = [&] { return count(s, "SELECT COUNT(*) AS n FROM timeline_sequence_versions WHERE timeline_id = ? AND save_type = 'manual'", {id}); };
    const SaveOutcome a1 = saved(s.save(requestOf("timeline", id, s.updatedAt("timeline-save"), timelineDocument("a1"))), "a1");
    require(kept() == 1, "the first writer keeps the stored revision");
    const SaveOutcome a2 = saved(s.save(requestOf("timeline", id, a1.updatedAt, timelineDocument("a2"))), "a2");
    require(kept() == 1, "the same writer keeps no revision");
    const SaveOutcome named = saved(s.save(requestOf("timeline", id, a2.updatedAt, {{"name", "No content"}}, instanceB())), "fields");
    require(kept() == 1, "a save with no document keeps no revision");
    (void)saved(s.save(requestOf("timeline", id, named.updatedAt, timelineDocument("b1"), instanceB())), "b1");
    require(kept() == 2, "another writer keeps the stored revision");
    const auto versions = rows(s.db.get(), "SELECT name, document FROM timeline_sequence_versions WHERE timeline_id = ? AND save_type = 'manual' ORDER BY version DESC", {id});
    require(server::savesql::textOf(versions.front(), "name") == "Kept before a save from another editor", "the label of the kept revision");
    require(server::savesql::textOf(versions.front(), "document").find("a2") != std::string::npos, "the kept revision holds the work of the first writer");
    require(column(s, "timeline", id, "last_writer_instance") == "1:" + instanceB(), "the row records the writer");
    // A workflow keeps a checkpoint.
    const std::string workflow = s.id("workflow-save");
    const Json body = {{"name", "W"}, {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}};
    const SaveOutcome w1 = saved(s.save(requestOf("workflow", workflow, s.updatedAt("workflow-save"), body)), "w1");
    (void)saved(s.save(requestOf("workflow", workflow, w1.updatedAt, body)), "w2");
    require(versionsOf(s, "workflow", workflow).size() == 1 && versionsOf(s, "workflow", workflow).front().at("save_type") == "checkpoint", "one workflow checkpoint");
    s.close();
}

// Phase 2 step 8: the snapshot when it is due, and a failure that rolls back only the savepoint.
void snapshots() {
    Store s = seed("native-save-snapshot");
    const std::string id = s.id("timeline-save");
    const auto autosaves = [&] { return count(s, "SELECT COUNT(*) AS n FROM timeline_sequence_versions WHERE timeline_id = ? AND save_type = 'autosave'", {id}); };
    SaveOutcome last = saved(s.save(requestOf("timeline", id, s.updatedAt("timeline-save"), timelineDocument("one"))), "one");
    require(autosaves() == 1, "the first document save makes a snapshot");
    last = saved(s.save(requestOf("timeline", id, last.updatedAt, timelineDocument("two"))), "two");
    require(autosaves() == 1, "a snapshot is not due inside the interval");
    require(server::savesql::exec(s.db.get(), "UPDATE timeline_sequence_versions SET created_at = '2020-01-01T00:00:00.000Z' WHERE save_type = 'autosave'"), "age the snapshot");
    last = saved(s.save(requestOf("timeline", id, last.updatedAt, timelineDocument("three"))), "three");
    require(autosaves() == 2, "a snapshot is due after the interval");
    const auto newest = rows(s.db.get(), "SELECT document FROM timeline_sequence_versions WHERE timeline_id = ? AND save_type = 'autosave' ORDER BY version DESC", {id});
    require(server::savesql::textOf(newest.front(), "document").find("three") != std::string::npos, "the snapshot holds the written document");
    // The snapshot fails: the save stays, with the kept revision of the same transaction.
    require(server::savesql::exec(s.db.get(), "UPDATE timeline_sequence_versions SET created_at = '2020-01-01T00:00:00.000Z' WHERE save_type = 'autosave';"
                                              "CREATE TRIGGER refuse_autosave BEFORE INSERT ON timeline_sequence_versions WHEN NEW.save_type = 'autosave' "
                                              "BEGIN SELECT RAISE(ABORT, 'no snapshot'); END"), "trigger");
    const auto manual = [&] { return count(s, "SELECT COUNT(*) AS n FROM timeline_sequence_versions WHERE timeline_id = ? AND save_type = 'manual'", {id}); };
    const std::int64_t before = manual();
    const SaveOutcome failed = saved(s.save(requestOf("timeline", id, last.updatedAt, timelineDocument("four"), instanceB())), "four");
    require(failed.afterCommit.size() == 1 && failed.afterCommit.front().step == "snapshot", "the snapshot failure is reported");
    require(autosaves() == 2 && manual() == before + 1, "only the savepoint rolled back");
    require(column(s, "timeline", id, "document").find("four") != std::string::npos && column(s, "timeline", id, "updated_at") == failed.updatedAt, "the save is stored");
    require(count(s, "SELECT COUNT(*) AS n FROM document_mutations WHERE document_id = ?", {id}) == 4, "the mutation is recorded");
    // Old autosaves are pruned after the commit.
    require(server::savesql::exec(s.db.get(), "DROP TRIGGER refuse_autosave"), "drop");
    for (int i = 0; i < 25; ++i) {
        server::savesql::Statement insert(s.db.get(), "INSERT INTO timeline_sequence_versions (id, timeline_id, user_id, version, save_type, document, created_at) "
                                                      "VALUES (?, ?, '1', ?, 'autosave', '{}', '2020-01-01T00:00:00.000Z')");
        require(insert.text(hex32()).text(id).integer(100 + i).done(), "insert an old autosave");
    }
    (void)saved(s.save(requestOf("timeline", id, failed.updatedAt, timelineDocument("five"), instanceB())), "five");
    require(autosaves() == 20, "the autosaves beyond 20 are pruned: " + std::to_string(autosaves()));
    s.close();
}

// D1 and the mutation records.
void refSetsAndMutations() {
    Store s = seed("native-save-refs");
    const std::string id = s.id("script-save");
    for (const char* version : {"", "v1"}) {
        server::savesql::Statement set(s.db.get(), "INSERT INTO nodetool_document_ref_sets (id, document_type, document_id, version_id, content_hash, written_at) VALUES (?, 'script', ?, ?, 'h', 'now')");
        require(set.text(hex32()).text(id).text(version).done(), "a reference set");
        server::savesql::Statement ref(s.db.get(), "INSERT INTO nodetool_document_refs (id, document_type, document_id, scope, version_id, file) VALUES (?, 'script', ?, 'current', ?, 'f')");
        require(ref.text(hex32()).text(id).text(version).done(), "a reference");
    }
    std::string base = s.updatedAt("script-save");
    base = saved(s.save(requestOf("script", id, base, scriptBody())), "the save").updatedAt;
    require(count(s, "SELECT COUNT(*) AS n FROM nodetool_document_ref_sets WHERE document_id = ?", {id}) == 1, "the set of the document is deleted, a version's set stays");
    require(count(s, "SELECT COUNT(*) AS n FROM nodetool_document_refs WHERE document_id = ? AND version_id = ''", {id}) == 0, "the references of the document are deleted");
    require(server::savesql::exec(s.db.get(), "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, created_at) "
                                              "VALUES ('old', 'timeline', 'x', 'm', 't', 1, '[]', '2020-01-01T00:00:00.000Z')"), "an old mutation");
    for (int i = 0; i < 34; ++i) base = saved(s.save(requestOf("script", id, base, {{"name", "N" + std::to_string(i)}})), "a save").updatedAt;
    require(count(s, "SELECT COUNT(*) AS n FROM document_mutations WHERE document_id = ?", {id}) == 32, "32 mutations stay for a document");
    require(count(s, "SELECT COUNT(*) AS n FROM document_mutations WHERE id = 'old'") == 0, "a mutation older than a day is pruned");
    require(column(s, "script", id, "revision").empty() && column(s, "storyboard", s.id("storyboard-save"), "revision") == "1", "revision columns");
    s.close();
}

// Phase 2 step 7 and the recipe guard of an application.
void guards() {
    Store s = seed("native-save-guards");
    // The update changes no row: another writer passed the save after the compare of step 4.
    const std::string script = s.id("script-save");
    require(server::savesql::exec(s.db.get(), "CREATE TRIGGER skip_update BEFORE UPDATE ON scripts BEGIN SELECT RAISE(IGNORE); END"), "trigger");
    const SaveOutcome passed = s.save(requestOf("script", script, s.updatedAt("script-save"), scriptBody()));
    require(passed.error.has_value() && passed.error->code == wire::ErrorCode::Conflict, "an update of no row is a conflict");
    const wire::WireError conflict = passed.error.value_or(wire::WireError{});
    require(conflict.data == Json({{"currentUpdatedAt", s.updatedAt("script-save")}}), "the conflict names the stored revision: " + conflict.data.dump());
    require(count(s, "SELECT COUNT(*) AS n FROM document_mutations WHERE document_id = ?", {script}) == 0 && column(s, "script", script, "name") != "Replayed",
            "the refused save wrote nothing");
    require(server::savesql::exec(s.db.get(), "DROP TRIGGER skip_update"), "drop");

    // The guard reads the stored row, so no schema refinement can hold it (D4): the daemon keeps it.
    const std::string app = s.id("application-save");
    const Json document = Json::parse(column(s, "application", app, "document"));
    require(server::savesql::exec(s.db.get(), ("UPDATE applications SET document = json_set(document, '$.recipe', json('{\"id\":\"r\"}')) WHERE id = '" + app + "'").c_str()), "a stored recipe");
    const std::string base = s.updatedAt("application-save");
    const SaveOutcome dropped = s.save(requestOf("application", app, base, {{"document", document}}));
    require(dropped.error && dropped.error->code == wire::ErrorCode::Validation && dropped.error->message.find("Recipe metadata cannot be removed") != std::string::npos,
            "a save that drops the stored recipe is refused: " + (dropped.error ? dropped.error->message : std::string("saved")));
    require(column(s, "application", app, "document").find("recipe") != std::string::npos, "the stored recipe stays");
    (void)saved(s.save(requestOf("application", app, base, {{"name", "No document"}})), "a save with no document");
    require(column(s, "application", app, "document").find("recipe") != std::string::npos, "a save of the name keeps the recipe");
    // A save with no graph keeps the stored graph of a workflow, as a rename does.
    const std::string workflow = s.id("workflow-save");
    (void)saved(s.save(requestOf("workflow", workflow, s.updatedAt("workflow-save"), {{"name", "Only a name"}})), "a workflow save with no graph");
    require(column(s, "workflow", workflow, "name") == "Only a name" && column(s, "workflow", workflow, "graph").find("nodes") != std::string::npos, "the graph stays");
    s.close();
}

// The findings of the review of the save path.
void hardening() {
    Store s = seed("native-save-hardening");
    const Json emptyGraph = {{"nodes", Json::array()}, {"edges", Json::array()}};
    // A value of the wrong type in `version` is a refusal, never an exception.
    const std::string flow = s.id("workflow-save");
    for (const Json& version : {Json{{"saveType", 5}, {"maxAutosaves", 3}}, Json{{"saveType", "autosave"}, {"maxAutosaves", "3"}}, Json{{"saveType", nullptr}}}) {
        const SaveOutcome wrong = s.save(requestOf("workflow", flow, s.updatedAt("workflow-save"), {{"name", "x"}, {"graph", emptyGraph}, {"version", version}}));
        require(wrong.error.has_value() && wrong.error->code == wire::ErrorCode::Validation, "a wrong type in version is a validation refusal: " + version.dump());
    }
    // A job that throws does not end the worker: the next job runs.
    {
        std::string error;
        auto worker = std::make_unique<server::store::Worker>(server::store::openDb(s.f.database, false, &error));
        std::promise<bool> ran;
        worker->post([](sqlite3*) { throw std::runtime_error("a job that throws"); });
        worker->post([&ran](sqlite3* db) { ran.set_value(db != nullptr); });
        auto next = ran.get_future();
        require(next.wait_for(std::chrono::seconds(10)) == std::future_status::ready && next.get(), "the worker runs the job after one that throws");
        require(worker->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(10)) == ShutdownStatus::Complete, "the worker ends");
    }

    // The replay of a workflow save prunes the autosaves the first run did not reach.
    const auto autosaves = [&] { return count(s, "SELECT COUNT(*) AS n FROM nodetool_workflow_versions WHERE workflow_id = ? AND save_type = 'autosave'", {flow}); };
    const SaveRequest versioned = requestOf("workflow", flow, s.updatedAt("workflow-save"),
                                            {{"name", "Contract"}, {"graph", emptyGraph}, {"version", {{"saveType", "autosave"}, {"maxAutosaves", 1}}}});
    const SaveOutcome first = saved(s.save(versioned), "a versioned workflow save");
    require(autosaves() == 1, "the save keeps one autosave");
    for (int i = 0; i < 3; ++i) {
        server::savesql::Statement insert(s.db.get(), "INSERT INTO nodetool_workflow_versions (id, workflow_id, user_id, version, created_at, name, description, "
                                                      "graph, save_type) VALUES (?, ?, '1', ?, '2020-01-01T00:00:00.000Z', 'old', '', '{}', 'autosave')");
        require(insert.text(hex32()).text(flow).integer(-10 + i).done(), "insert an old autosave");
    }
    const SaveOutcome again = saved(s.save(versioned), "the replay");
    require(again.replayed && again.updatedAt == first.updatedAt && autosaves() == 1, "the replay prunes with maxAutosaves of the request");

    // The snapshot cadence reads the autosave with the highest number, not the latest time.
    const std::string timeline = s.id("timeline-save");
    const auto snapshots = [&] { return count(s, "SELECT COUNT(*) AS n FROM timeline_sequence_versions WHERE timeline_id = ? AND save_type = 'autosave'", {timeline}); };
    SaveOutcome last = saved(s.save(requestOf("timeline", timeline, s.updatedAt("timeline-save"), timelineDocument("one"))), "one");
    require(snapshots() == 1, "the first snapshot");
    require(server::savesql::exec(s.db.get(), "UPDATE timeline_sequence_versions SET created_at = '2020-01-01T00:00:00.000Z' WHERE save_type = 'autosave'"), "age");
    {
        server::savesql::Statement insert(s.db.get(), "INSERT INTO timeline_sequence_versions (id, timeline_id, user_id, version, save_type, document, created_at) "
                                                      "VALUES (?, ?, '1', 0, 'autosave', '{}', '2999-01-01T00:00:00.000Z')");
        require(insert.text(hex32()).text(timeline).done(), "an older autosave with a later time");
    }
    last = saved(s.save(requestOf("timeline", timeline, last.updatedAt, timelineDocument("two"))), "two");
    require(snapshots() == 3, "a snapshot is due when the newest numbered autosave is old");

    // A link at the old temporary name of a project file is never followed.
    const fs::path outside = s.f.dir / "outside.txt";
    std::ofstream(outside) << "outside";
    const fs::path target = s.folder("a") / "Timelines" / "Linked.timeline.json";
    fs::create_directories(target.parent_path());
    fs::create_symlink(outside, fs::path(target.string() + ".tmp"));
    last = saved(s.save(requestOf("timeline", timeline, last.updatedAt, {{"name", "Linked"}})), "a save beside a link");
    require(last.afterCommit.empty() && column(s, "timeline", timeline, "file_path") == "Timelines/Linked.timeline.json" && fs::is_regular_file(fs::symlink_status(target)) &&
            readFile(outside) == "outside", "the file is written and the target of the link is untouched");

    // A save stops after it published a renamed file and before the row recorded it. The replay takes the file back.
    const fs::path linked = target;
    const std::string linkedText = readFile(linked);
    const std::string linkedHash = column(s, "timeline", timeline, "file_hash");
    const SaveRequest rename = requestOf("timeline", timeline, last.updatedAt, {{"name", "Published"}});
    last = saved(s.save(rename), "the rename");
    const fs::path published = s.folder("a") / "Timelines" / "Published.timeline.json";
    require(fs::exists(published) && !fs::exists(linked), "the rename moved the file");
    std::ofstream(linked) << linkedText;
    {
        server::savesql::Statement undo(s.db.get(), "UPDATE timeline_sequences SET file_path = 'Timelines/Linked.timeline.json', file_hash = ? WHERE id = ?");
        require(undo.text(linkedHash).text(timeline).done(), "the file state before the record");
    }
    const SaveOutcome repaired = saved(s.save(rename), "the replay of the rename");
    require(repaired.replayed && repaired.afterCommit.empty() && column(s, "timeline", timeline, "file_path") == "Timelines/Published.timeline.json" &&
            !fs::exists(s.folder("a") / "Timelines" / "Published-2.timeline.json") && !fs::exists(linked) &&
            wire::sha256Hex(readFile(published)) == column(s, "timeline", timeline, "file_hash"), "the replay makes no second copy: " + column(s, "timeline", timeline, "file_path"));

    // A to B, back to A, then the replay of the first move: the file in A is the current file and stays.
    const std::string contract = "Contract.workflow.json";
    const auto moveTo = [&](const std::string& project) {
        return requestOf("workflow", flow, column(s, "workflow", flow, "updated_at"), {{"name", "Contract"}, {"graph", emptyGraph}, {"project_id", project}});
    };
    const SaveRequest toB = moveTo(s.project("b"));
    (void)saved(s.save(toB), "the move to b");
    require(fs::exists(s.folder("b") / "Workflows" / contract) && !fs::exists(s.folder("a") / "Workflows" / contract), "the file is in b");
    (void)saved(s.save(moveTo(s.project("a"))), "the move back to a");
    require(fs::exists(s.folder("a") / "Workflows" / contract) && !fs::exists(s.folder("b") / "Workflows" / contract), "the file is back in a");
    const SaveOutcome replayed = saved(s.save(toB), "the replay of the first move");
    require(replayed.replayed && fs::exists(s.folder("a") / "Workflows" / contract) && column(s, "workflow", flow, "file_path") == "Workflows/" + contract,
            "the replay of a move leaves the current file");
    s.close();
}

// Phase 3 step 1: the project file of each kind, the scope of a move, and the edits a save must keep.
void projectFiles() {
    Store s = seed("native-save-files");
    const Json file = Json::parse(readFile(NODETOOL_NATIVE_STORE_SAVES));
    const std::map<std::string, std::string> expected{
        {"timeline-save", "Timelines/Renamed.timeline.json"}, {"workflow-save", "Workflows/Contract.workflow.json"},
        {"storyboard-save", "Storyboards/Board.storyboard.json"}, {"script-save", "Scripts/A script.script.json"},
        {"jsscript-save", "JsScripts/Code.jsscript.json"}, {"application-save", "Apps/App.app.json"}, {"sketch-save", "Sketches/Sketch.sketch.ora"}};
    for (const Json& item : file.at("saves")) {
        const std::string name = item.at("name").get<std::string>();
        const auto it = expected.find(name);
        if (it == expected.end()) continue;
        const std::string kind = item.at("kind").get<std::string>();
        (void)saved(s.save(requestOf(kind, s.id(name), s.updatedAt(name), item.at("body"))), name);
        const auto row = rowOf(s, kind, s.id(name));
        require(server::savesql::textOf(row, "file_path") == it->second, name + " has the file " + server::savesql::textOf(row, "file_path"));
        if (it->second.empty()) continue;
        const std::string bytes = readFile(s.folder("a") / it->second);
        // A sketch file is a zip: its document text is what the other kinds hold as the file.
        const std::string text = server::savefiles::documentText(*server::savekinds::findKind(kind), bytes);
        const Json parsed = Json::parse(text);
        require(parsed.at("id") == s.id(name) && parsed.at("version") == 1 && text.back() == '\n', name + ": the file names the document");
        require(wire::sha256Hex(bytes) == server::savesql::textOf(row, "file_hash"), name + ": the row records the hash of the file");
    }
    require(readFile(s.folder("a") / "Scripts/A script.script.json").starts_with("{\n  \"format\": \"nodetool.script\",\n  \"version\": 1,\n  \"id\": \""), "the layout of a file");

    // A second document of the same name gets the next free name, and a rename moves the file.
    const std::string loose = s.id("timeline-fields-only");
    SaveOutcome last = saved(s.save(requestOf("timeline", loose, s.updatedAt("timeline-fields-only"), {{"name", "Renamed"}})), "same name");
    require(column(s, "timeline", loose, "file_path") == "Timelines/Renamed-2.timeline.json", "the next free name: " + column(s, "timeline", loose, "file_path"));
    last = saved(s.save(requestOf("timeline", loose, last.updatedAt, {{"name", "a/b: c?"}})), "rename");
    require(column(s, "timeline", loose, "file_path") == "Timelines/a b c.timeline.json" && !fs::exists(s.folder("a") / "Timelines/Renamed-2.timeline.json"), "a rename moves the file");

    // The same content in another layout is no edit: the save replaces the file and keeps no version.
    const fs::path edited = s.folder("a") / "Timelines/a b c.timeline.json";
    const auto replacedVersions = [&](const std::string& table, const std::string& column, const std::string& id) {
        return count(s, "SELECT COUNT(*) AS n FROM " + table + " WHERE " + column + " = ? AND name = 'File edit replaced by a save'", {id});
    };
    std::ofstream(edited, std::ios::app) << " ";
    last = saved(s.save(requestOf("timeline", loose, last.updatedAt, {{"name", "a b c"}})), "over a layout edit");
    require(wire::sha256Hex(readFile(edited)) == column(s, "timeline", loose, "file_hash") && column(s, "timeline", loose, "file_error").empty() &&
            replacedVersions("timeline_sequence_versions", "timeline_id", loose) == 0, "a layout edit of a timeline file is replaced with no version: " + column(s, "timeline", loose, "file_error"));
    // A valid edit of the content is kept as a version, and the file is then replaced.
    Json changed = Json::parse(readFile(edited));
    const Json storedFps = changed.at("fps");
    changed["fps"] = 12;
    std::ofstream(edited, std::ios::trunc) << changed.dump(2);
    last = saved(s.save(requestOf("timeline", loose, last.updatedAt, {{"name", "a b c"}})), "over a valid edit");
    const auto keptEdit = rows(s.db.get(), "SELECT fps, save_type FROM timeline_sequence_versions WHERE timeline_id = ? AND name = 'File edit replaced by a save'", {loose});
    require(keptEdit.size() == 1 && server::savesql::integerOf(keptEdit.front(), "fps") == 12 && server::savesql::textOf(keptEdit.front(), "save_type") == "manual",
            "the valid edit of a timeline file is a version");
    require(Json::parse(readFile(edited)).at("fps") == storedFps && wire::sha256Hex(readFile(edited)) == column(s, "timeline", loose, "file_hash") &&
            column(s, "timeline", loose, "file_error").empty() && last.afterCommit.empty(), "the file is replaced after the edit is kept");
    // Content that does not parse stays, and the row names the reason.
    std::ofstream(edited, std::ios::trunc) << "{ not json";
    last = saved(s.save(requestOf("timeline", loose, last.updatedAt, {{"name", "a b c"}, {"fps", 30}})), "over a broken file");
    require(readFile(edited) == "{ not json" && !column(s, "timeline", loose, "file_error").empty(), "a file that does not parse stays");
    // The same for a JS script and a workflow, which keep versions too.
    const std::string code = s.id("jsscript-save");
    const fs::path codeFile = s.folder("a") / "JsScripts/Code.jsscript.json";
    Json codeEdit = Json::parse(readFile(codeFile));
    codeEdit["document"]["description"] = "edited in the file";
    std::ofstream(codeFile, std::ios::trunc) << codeEdit.dump(2);
    (void)saved(s.save(requestOf("jsscript", code, column(s, "jsscript", code, "updated_at"), {{"name", "Code"}})), "jsscript over a valid edit");
    const auto keptCode = rows(s.db.get(), "SELECT document FROM js_script_versions WHERE js_script_id = ? AND name = 'File edit replaced by a save'", {code});
    require(keptCode.size() == 1 && server::savesql::textOf(keptCode.front(), "document").find("edited in the file") != std::string::npos &&
            readFile(codeFile).find("edited in the file") == std::string::npos && column(s, "jsscript", code, "file_error").empty(),
            "the valid edit of a JS script file is a version");
    const std::string flow = s.id("workflow-save");
    const fs::path flowFile = s.folder("a") / "Workflows/Contract.workflow.json";
    Json flowEdit = Json::parse(readFile(flowFile));
    flowEdit["graph"]["nodes"] = Json::array();
    std::ofstream(flowFile, std::ios::trunc) << flowEdit.dump(2);
    (void)saved(s.save(requestOf("workflow", flow, column(s, "workflow", flow, "updated_at"), {{"name", "Contract"}})), "workflow over a valid edit");
    const auto keptFlow = rows(s.db.get(), "SELECT graph, save_type, description FROM nodetool_workflow_versions WHERE workflow_id = ? AND name = 'File edit replaced by a save'", {flow});
    require(keptFlow.size() == 1 && server::savesql::textOf(keptFlow.front(), "save_type") == "checkpoint" &&
            Json::parse(server::savesql::textOf(keptFlow.front(), "graph")).at("nodes").empty() && Json::parse(readFile(flowFile)).at("graph").at("nodes").size() == 1,
            "the valid edit of a workflow file is a version: " + column(s, "workflow", flow, "file_error") + " " + std::to_string(keptFlow.size()));
    // A valid edit of a script file is replaced, as the server replaces it.
    const std::string script = s.id("script-save");
    const fs::path scriptFile = s.folder("a") / "Scripts/A script.script.json";
    std::ofstream(scriptFile, std::ios::app) << "\n";
    (void)saved(s.save(requestOf("script", script, column(s, "script", script, "updated_at"), {{"name", "A script"}, {"timelineId", loose}})), "script over an edit");
    require(wire::sha256Hex(readFile(scriptFile)) == column(s, "script", script, "file_hash") && column(s, "script", script, "file_error").empty(), "the script file is replaced");

    // A workflow move inside the scope: the file leaves the old folder.
    const std::string workflow = s.id("workflow-save");
    SaveRequest move = requestOf("workflow", workflow, column(s, "workflow", workflow, "updated_at"),
                                 {{"name", "Contract"}, {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}, {"project_id", s.project("b")}});
    move.scopeAll = false;
    move.scopeProjects = {s.project("a")};
    const SaveOutcome denied = s.save(move);
    require(denied.error && denied.error->code == wire::ErrorCode::GrantDenied && fs::exists(s.folder("a") / "Workflows/Contract.workflow.json"), "a move to a project outside the scope is refused");
    move.scopeProjects = {s.project("a"), s.project("b")};
    const SaveOutcome moved = saved(s.save(move), "the move");
    require(moved.projectId == s.project("b") && moved.afterCommit.empty(), "the move answers the target project");
    require(!fs::exists(s.folder("a") / "Workflows/Contract.workflow.json") && fs::exists(s.folder("b") / "Workflows/Contract.workflow.json"), "the file moved with the workflow");
    require(moved.events.size() == 1 && moved.events.front().projectId == s.project("b"), "the event names the target project");
    move.mutationId = hex32();
    move.baseUpdatedAt = moved.updatedAt;
    move.payload = Json{{"name", "Contract"}, {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}, {"project_id", std::string(32, '9')}}.dump();
    move.scopeAll = true;
    const SaveOutcome nowhere = s.save(move);
    require(nowhere.error && nowhere.error->code == wire::ErrorCode::NotFound, "a move to no project is refused");

    // A project folder outside the authorized folders gets no file, and the save stays.
    server::saves::Context outside = s.context();
    outside.roots = {s.f.dir};
    const std::string board = s.id("storyboard-save");
    const SaveOutcome reported = saved(server::saves::run(s.db.get(), outside, requestOf("storyboard", board, column(s, "storyboard", board, "updated_at"), {{"name", "Outside"}})), "outside");
    require(reported.afterCommit.size() == 1 && reported.afterCommit.front().step == "file" && !fs::exists(s.folder("a") / "Storyboards/Outside.storyboard.json"), "no file outside the authorized folders");
    require(column(s, "storyboard", board, "name") == "Outside", "the save is stored");
    s.close();
}

// The rules of a file name (documentFileStem) and of JSON text as JavaScript writes it.
void namesAndText() {
    using server::savefiles::fileStem;
    require(fileStem("Fox in snow", "U") == "Fox in snow" && fileStem("  a\t\n b  ", "U") == "a b" && fileStem("...hidden", "U") == "hidden", "stems");
    require(fileStem("a/b\\c:d*e?", "U") == "a b c d e" && fileStem("trail. . ", "U") == "trail" && fileStem("", "U") == "U" && fileStem(" . ", "U") == "U", "refused characters");
    require(fileStem("CON", "U") == "CON-file" && fileStem("lpt1", "U") == "lpt1-file" && fileStem("console", "U") == "console", "device names");
    std::string longName;
    for (int i = 0; i < 120; ++i) longName += "\xC3\xA9";
    require(fileStem(longName, "U").size() == 200, "100 code points");
    using server::savejson::jsNumber;
    require(jsNumber(1) == "1" && jsNumber(0.1) == "0.1" && jsNumber(-2.5) == "-2.5" && jsNumber(1e21) == "1e+21" && jsNumber(1e-7) == "1e-7", "numbers");
    require(jsNumber(123456789012345680000.0) == "123456789012345680000" && jsNumber(0.000001) == "0.000001" && jsNumber(33.333333333333336) == "33.333333333333336", "numbers");
    const auto value = server::savejson::Ordered::parse(R"({"b":1,"10":2,"2":3,"a":[],"o":{},"s":"q\"\u0001é","f":1.5,"n":null})");
    require(server::savejson::stringify(value) == "{\"2\":3,\"10\":2,\"b\":1,\"a\":[],\"o\":{},\"s\":\"q\\\"\\u0001é\",\"f\":1.5,\"n\":null}", "the compact text");
    require(server::savejson::stringify(server::savejson::Ordered::parse(R"({"a":[1,{"b":2}]})"), 2) == "{\n  \"a\": [\n    1,\n    {\n      \"b\": 2\n    }\n  ]\n}", "the indented text");
}

Json kindSaveParams(const std::string& kind, const std::string& id, const std::string& base, const std::string& mutation) {
    return {{"kind", kind == "sketch" ? "image_document" : kind}, {"id", id}, {"mutationId", mutation}, {"base", {{"updatedAt", base}}}};
}

// The interop check: the daemon saves each kind, then document-services loads and saves each document.
void interop() {
    Store s = seed("native-save-interop", false);
    const Json file = Json::parse(readFile(NODETOOL_NATIVE_STORE_SAVES));
    Json documents = Json::array();
    {
        auto client = connect(s.f.database);
        for (const Json& masked : file.at("saves")) {
            const std::string name = masked.at("name").get<std::string>();
            if (!name.ends_with("-save") || name.starts_with("loose")) continue;
            const std::string kind = masked.at("kind").get<std::string>();
            const Reply reply = okValue(client->call("documents.save", kindSaveParams(kind, s.id(name), s.updatedAt(name), hex32()), bytes(masked.at("body").dump())).wait(),
                                        "the daemon saves a " + kind);
            require(reply.result.at("replayed") == false && reply.result.at("afterCommit").empty() && reply.result.at("projectId") == s.project("a"),
                    kind + ": the answer of the save: " + reply.result.dump());
            require(reply.result.at("revision").at("updatedAt").is_string(), kind + ": the revision");
            documents.push_back({{"kind", kind}, {"id", s.id(name)}});
        }
        require(documents.size() == 7, "every kind is saved");
        // documents.rename is a save of the name in the same store.
        for (const char* kind : {"jsscript", "application", "timeline"}) {
            const std::string id = s.id(std::string(kind) + "-save");
            const Reply renamed = okValue(client->call("documents.rename", {{"kind", kind}, {"id", id}, {"name", std::string("Renamed ") + kind}}).wait(), "documents.rename");
            require(sqlText(s.f.database, "SELECT name FROM " + tableOf(kind) + " WHERE id = '" + id + "'") == std::string("Renamed ") + kind &&
                    renamed.result.at("revision").at("updatedAt") == Json(sqlText(s.f.database, "SELECT updated_at FROM " + tableOf(kind) + " WHERE id = '" + id + "'")),
                    std::string(kind) + ": the rename is stored");
        }
        // The wire answer: 0 for a kind with no schema version, and no exception from a hostile input.
        const auto status = [&] { return client->call("daemon.status", Json::object()).wait(); };
        const Reply renamedScript = okValue(client->call("documents.rename", {{"kind", "script"}, {"id", s.id("script-save")}, {"name", "Wire"}}).wait(), "rename a script");
        require(renamedScript.result.at("revision").at("schemaVersion") == 0, "a kind with no schema version answers 0: " + renamedScript.result.dump());
        const Reply wireScript = okValue(client->call("documents.save", kindSaveParams("script", s.id("script-save"),
                                                      renamedScript.result.at("revision").at("updatedAt").get<std::string>(), hex32()), bytes(scriptBody().dump())).wait(), "save a script");
        require(wireScript.result.at("revision").at("schemaVersion") == 0, "documents.save answers 0 too: " + wireScript.result.dump());
        const Reply wireTimeline = okValue(client->call("documents.rename", {{"kind", "timeline"}, {"id", s.id("timeline-fields-only")}, {"name", "Wire"}}).wait(), "rename a timeline");
        require(wireTimeline.result.at("revision").at("schemaVersion").is_number_integer() && wireTimeline.result.at("revision").at("schemaVersion") != 0,
                "a timeline answers its schema version");
        for (const Json& scope : {Json(5), Json("all"), Json::array({1}), Json{{"projects", 7}}}) {
            Json body = scriptBody();
            body["scope"] = scope;
            const auto hostile = client->call("documents.save", kindSaveParams("script", s.id("script-conflict"), s.updatedAt("script-conflict"), hex32()), bytes(body.dump())).wait();
            require((hostile || hostile.error().code == Errc::Invalid) && status().has_value() && client->stats().connects == 1,
                    "a scope of the wrong type in the body does not stop the daemon: " + scope.dump());
            if (hostile) break;
        }
        const auto wrongVersion = client->call("documents.save", kindSaveParams("workflow", s.id("workflow-conflict"), s.updatedAt("workflow-conflict"), hex32()),
                                               bytes(Json{{"name", "x"}, {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}, {"version", {{"saveType", 5}}}}.dump())).wait();
        require(!wrongVersion && wrongVersion.error().code == Errc::Invalid && status().has_value() && client->stats().connects == 1,
                "a wrong type in version is a validation answer on the wire");
        // The work after the commit is lost with the process, and the retry repairs it.
        const std::string mutation = hex32();
        const std::string script = s.id("loose-script-save");
        (void)okValue(client->call("test.crashAfterCommit", {{"mutationId", mutation}}).wait(), "hook");
        const Reply replay = okValue(client->call("documents.save", kindSaveParams("script", script, s.updatedAt("loose-script-save"), mutation), bytes(scriptBody().dump())).wait(),
                                     "the save across the crash");
        require(replay.result.at("replayed") == true && client->stats().connects == 2, "the retry of a committed save is a replay on a new daemon");
        close(client);
    }
    stopDaemon(s.f.database);
    const fs::path out = s.f.dir / "interop.json";
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_NATIVE_STORE_INTEROP_SCRIPT, s.f.database.string(), documents.dump()}, out);
    require(rc == 0, "the interop script failed with " + std::to_string(rc));
    const Json result = Json::parse(readFile(out));
    for (const auto& document : documents) {
        const std::string kind = document.at("kind").get<std::string>();
        require(result.at(kind).at("ok") == true, "document-services saves over the " + kind + " of the daemon: " + result.at(kind).dump());
        require(sqlText(s.f.database, "SELECT name FROM " + tableOf(kind) + " WHERE id = '" + document.at("id").get<std::string>() + "'") == "Node " + kind,
                kind + ": the save of document-services is stored");
    }
    s.close();
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"golden", golden}, {"replay-and-repair", replayAndRepair}, {"kept-revision", keptRevision},
                                 {"snapshots", snapshots}, {"ref-sets-and-mutations", refSetsAndMutations}, {"project-files", projectFiles}, {"guards", guards}, {"hardening", hardening},
                                 {"names-and-text", namesAndText}, {"interop", interop}});
} catch (...) {
    return EXIT_FAILURE;
}
