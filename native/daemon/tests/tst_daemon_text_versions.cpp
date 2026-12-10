// The versions of Markdown documents in the daemon (document editor PRD R11,
// daemon.md 7.8): the golden scenarios that asset-services answers, the rules
// the daemon adds (scope, authorized folders, one transaction), the methods on
// the wire, and the interop check with asset-services on a folder the daemon wrote.
#include "daemon_test.h"

#include "store_common.h"
#include "text_versions.h"

#include <fstream>
#include <map>
#include <memory>
#include <stdexcept>

namespace {

using namespace dt;
namespace server = nodetool::daemon::server;
using server::TextVersionOutcome;
using server::TextVersionRequest;
using wire::ErrorCode;

constexpr const char* kWrite = "assets.writeText";
constexpr const char* kVersions = "assets.textVersions";
constexpr const char* kVersion = "assets.textVersion";
constexpr const char* kCreate = "assets.createTextVersion";
constexpr const char* kRename = "assets.renameTextVersion";
constexpr const char* kDelete = "assets.deleteTextVersion";
constexpr const char* kRestore = "assets.restoreTextVersion";

// One seeded database with a Markdown document for each scenario. Test thread only.
struct Store {
    Fixture f;
    Json seeded;
    server::store::Db db;

    std::string id(const std::string& name) const { return seeded.at("docs").at(name).at("id").get<std::string>(); }
    std::string project(const std::string& key) const { return seeded.at("projects").at(key).at("id").get<std::string>(); }
    fs::path folder(const std::string& key) const { return seeded.at("projects").at(key).at("folder").get<std::string>(); }
    fs::path file(const std::string& name, const std::string& key = "a") const {
        return folder(key) / seeded.at("docs").at(name).at("path").get<std::string>();
    }
    server::textversions::Context context() const {
        server::textversions::Context context;
        context.database = f.database;
        context.roots = {f.work};
        return context;
    }
    TextVersionOutcome run(const std::string& method, Json params, const std::string& payload = {}) const {
        return server::textversions::run(db.get(), context(), TextVersionRequest{method, "1", std::move(params), payload});
    }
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
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_TEXT_VERSIONS_SCRIPT, "--seed", s.f.database.string(), s.f.work.string()}, out);
    require(rc == 0, "the seed script failed with " + std::to_string(rc));
    s.seeded = Json::parse(readFile(out));
    if (open) {
        std::string error;
        s.db = server::store::openDb(s.f.database, false, &error);
        require(s.db != nullptr, "open: " + error);
    }
    return s;
}

std::vector<server::savesql::Row> rows(sqlite3* db, const std::string& sql, const std::vector<std::string>& values = {}) {
    server::savesql::Statement query(db, sql);
    for (const auto& value : values) query.text(value);
    std::vector<server::savesql::Row> out;
    while (query.row()) out.push_back(query.all());
    require(!query.failed(), "the query failed: " + sql);
    return out;
}

// The versions of a document, newest first, as the golden file shows them.
Json versionsOf(const Store& s, const std::string& id) {
    Json out = Json::array();
    for (const auto& row : rows(s.db.get(), "SELECT * FROM text_document_versions WHERE asset_id = ? ORDER BY version DESC", {id})) {
        const auto optional = [&](const char* column) {
            const auto value = server::savesql::optionalText(row, column);
            return value ? Json(*value) : Json(nullptr);
        };
        out.push_back({{"version", server::savesql::integerOf(row, "version")}, {"name", optional("name")},
                       {"save_type", server::savesql::textOf(row, "save_type")}, {"cause_id", optional("cause_id")},
                       {"content_hash", server::savesql::textOf(row, "content_hash")}, {"content", server::savesql::textOf(row, "content")}});
    }
    return out;
}

std::string assetColumn(const Store& s, const std::string& id, const std::string& column) {
    const auto found = rows(s.db.get(), "SELECT * FROM nodetool_assets WHERE id = ?", {id});
    require(found.size() == 1, "the asset row " + id);
    return server::savesql::textOf(found.front(), column);
}

// A version of the wire without the time it was taken, as the golden file shows it.
Json withoutTime(Json version) {
    if (version.is_object()) version.erase("created_at");
    return version;
}

TextVersionOutcome ok(TextVersionOutcome outcome, const std::string& what) {
    require(!outcome.error, what + " was refused: " + (outcome.error ? outcome.error->message : ""));
    return outcome;
}

bool refusedWith(const TextVersionOutcome& outcome, ErrorCode code) { return outcome.error && outcome.error->code == code; }

// The error of a refused outcome. An outcome with no error has an empty one.
wire::WireError errorOf(const TextVersionOutcome& outcome) {
    return outcome.error.has_value() ? outcome.error.value() : wire::WireError::make(ErrorCode::Internal, "");
}

std::string why(const TextVersionOutcome& outcome) {
    return outcome.error ? std::string(wire::toString(outcome.error->code)) + ": " + outcome.error->message : "ok " + outcome.result.dump();
}

// The request of one step of the golden file.
TextVersionOutcome runStep(const Store& s, const std::string& id, const Json& step) {
    const std::string op = step.at("op").get<std::string>();
    Json params = {{"id", id}};
    if (op == "write") {
        if (step.contains("cause")) params["cause"] = step.at("cause");
        if (step.value("expected", std::string()) == "stale") params["expectedUpdatedAt"] = "2020-01-01T00:00:00.000Z";
        return s.run(kWrite, std::move(params), step.at("text").get<std::string>());
    }
    if (op == "createVersion") {
        params["saveType"] = step.at("saveType");
        if (step.contains("name")) params["name"] = step.at("name");
        return s.run(kCreate, std::move(params));
    }
    params["version"] = step.at("version");
    if (op == "rename") {
        params["name"] = step.at("name");
        return s.run(kRename, std::move(params));
    }
    if (op == "delete") return s.run(kDelete, std::move(params));
    if (op == "restore") return s.run(kRestore, std::move(params));
    return s.run(kVersion, std::move(params));
}

// The answer of a step in the shape of the golden file.
Json replyOf(const std::string& op, const TextVersionOutcome& outcome, bool advanced) {
    const Json& result = outcome.result;
    if (op == "write") return {{"advanced", advanced}};
    if (op == "createVersion" || op == "rename") return {{"version", withoutTime(result.at("version"))}};
    if (op == "delete") return {{"deleted_version", result.at("deletedVersion")}};
    if (op == "restore") {
        return {{"restored_version", result.at("restoredVersion")}, {"latest_version", result.at("latestVersion")}, {"changed", result.at("changed")}};
    }
    return withoutTime(Json::parse(outcome.payload));
}

// Every scenario of fixtures/native-store/text-versions.json, which asset-services answers.
void golden() {
    Store s = seed("text-versions-golden");
    const Json file = Json::parse(readFile(NODETOOL_TEXT_VERSIONS_FILE));
    require(file.at("keptAutosaves") == Json(server::textversions::kKeptAutosaves), "the number of kept autosave versions");
    std::size_t steps = 0;
    std::vector<std::string> failures;
    for (const Json& scenario : file.at("scenarios")) {
        const std::string name = scenario.at("name").get<std::string>();
        const std::string document = scenario.value("document", std::string());
        const std::string id = document == "image" ? s.seeded.at("image").get<std::string>() : document == "missing" ? std::string(32, '0') : s.id(name);
        std::size_t index = 0;
        for (const Json& step : scenario.at("steps")) {
            const std::string op = step.at("op").get<std::string>();
            const std::string label = name + " step " + std::to_string(++index) + " (" + op + ")";
            const auto fail = [&](const std::string& what) { failures.push_back(label + ": " + what); };
            const std::string before = document.empty() ? assetColumn(s, id, "updated_at") : std::string();
            const TextVersionOutcome outcome = runStep(s, id, step);
            const Json& expect = step.at("expect");
            ++steps;
            if (expect.contains("error")) {
                std::string message = expect.at("error").get<std::string>();
                if (const auto at = message.find("@id"); at != std::string::npos) message.replace(at, 3, id);
                // The server answers a stale revision with the error of a missing document. The daemon answers `conflict`.
                const ErrorCode code = step.value("expected", std::string()) == "stale" ? ErrorCode::Conflict : ErrorCode::NotFound;
                if (!refusedWith(outcome, code) || outcome.error->message != message) fail("expected the refusal \"" + message + "\", got " + why(outcome));
            } else if (outcome.error) {
                // The model answers null for a version that does not exist. The daemon answers `not_found`.
                if (!(expect.at("reply").is_null() && refusedWith(outcome, ErrorCode::NotFound))) fail("refused: " + why(outcome));
            } else {
                const Json reply = replyOf(op, outcome, document.empty() && assetColumn(s, id, "updated_at") > before);
                if (reply != expect.at("reply")) fail("answered " + reply.dump() + ", expected " + expect.at("reply").dump());
            }
            const std::size_t count = versionsOf(s, id).size();
            if (Json(count) != expect.at("versions")) fail(std::to_string(count) + " versions, expected " + expect.at("versions").dump());
        }
        const Json& end = scenario.at("end");
        if (versionsOf(s, id) != end.at("versions")) failures.push_back(name + ": the versions at the end are " + versionsOf(s, id).dump());
        if (document.empty() && Json(readFile(s.file(name))) != end.at("content")) failures.push_back(name + ": the file at the end is " + readFile(s.file(name)));
    }
    require(steps > 60, "the golden file has scenarios, ran " + std::to_string(steps) + " steps");
    std::string all;
    for (const auto& failure : failures) all += "\n  " + failure;
    require(failures.empty(), std::to_string(failures.size()) + " golden steps differ:" + all);
    s.close();
}

// One version for each cause id, and the cadence of the automatic writes.
void causesAndCadence() {
    Store s = seed("text-versions-causes");
    const std::string id = s.id("cause-dedupe");
    // Three writes of one agent turn keep the content before the first.
    for (const char* text : {"a\n", "b\n", "c\n"}) {
        const auto wrote = ok(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "agent_turn"}, {"causeId", "turn-1"}}}}, text), "a write of the turn");
        require(wrote.result.at("revision").at("updatedAt") == Json(assetColumn(s, id, "updated_at")), "the answer has the revision of the row");
    }
    Json versions = versionsOf(s, id);
    require(versions.size() == 1 && versions[0].at("content") == "start\n" && versions[0].at("cause_id") == "turn-1", "one version for the turn: " + versions.dump());
    // A workflow run with the same id text is the same cause, whatever its type.
    (void)ok(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "workflow_run"}, {"causeId", "turn-1"}}}}, "d\n"), "the write of a run");
    require(versionsOf(s, id).size() == 1, "a cause id takes one version of a document");
    // The same cause id takes its own version of another document.
    (void)ok(s.run(kWrite, {{"id", s.id("restore")}, {"cause", {{"saveType", "agent_turn"}, {"causeId", "turn-1"}}}}, "x\n"), "the turn writes a second document");
    require(versionsOf(s, s.id("restore")).size() == 1, "the cause id is per document");

    // The newest 20 autosave versions stay. Versions of any other cause stay.
    const std::string pruned = s.id("autosave-prune");
    (void)ok(s.run(kWrite, {{"id", pruned}, {"cause", {{"saveType", "manual"}}}}, "m\n"), "a manual write");
    for (int i = 0; i < 30; ++i) {
        (void)ok(s.run(kWrite, {{"id", pruned}, {"cause", {{"saveType", "autosave"}}}}, "autosave " + std::to_string(i) + "\n"), "an autosave write");
    }
    versions = versionsOf(s, pruned);
    std::size_t autosaves = 0;
    for (const Json& version : versions) autosaves += version.at("save_type") == "autosave" ? 1U : 0U;
    require(autosaves == 20 && versions.size() == 21 && versions.back().at("save_type") == "manual" && versions.back().at("version") == 1,
            "20 autosave versions and the manual one stay: " + std::to_string(versions.size()));
    require(versions.front().at("version") == 31 && versions.front().at("content") == "autosave 28\n", "the version numbers never go back: " + versions.front().dump());
    // An autosave of content the newest version holds keeps no copy, and still writes the bytes.
    (void)ok(s.run(kRestore, {{"id", pruned}, {"version", 31}}), "a restore");
    const std::size_t before = versionsOf(s, pruned).size();
    const auto skipped = ok(s.run(kWrite, {{"id", pruned}, {"cause", {{"saveType", "autosave"}}}}, "after\n"), "an autosave after a restore");
    require(skipped.result.at("version").is_null() && versionsOf(s, pruned).size() == before && readFile(s.file("autosave-prune")) == "after\n",
            "the newest version already holds the replaced content");
    // createVersion with a cause id answers the version of the cause.
    const auto first = ok(s.run(kCreate, {{"id", id}, {"saveType", "manual"}, {"causeId", "job-9"}, {"name", "Kept"}}), "a version with a cause");
    const auto again = ok(s.run(kCreate, {{"id", id}, {"saveType", "manual"}, {"causeId", "job-9"}}), "the same cause again");
    require(first.result.at("version").at("version") == again.result.at("version").at("version") && again.result.at("version").at("name") == "Kept",
            "one version for one cause: " + again.result.dump());
    s.close();
}

// A restore keeps a copy of a draft no version holds, writes the file and records the restored state as the newest version.
void restoreKeepsACopy() {
    Store s = seed("text-versions-restore");
    const std::string id = s.id("restore");
    (void)ok(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, "one\n"), "a write");
    (void)ok(s.run(kWrite, {{"id", id}}, "draft nobody saved\n"), "a write with no cause");
    const std::string before = assetColumn(s, id, "updated_at");
    const auto restored = ok(s.run(kRestore, {{"id", id}, {"version", 1}}), "the restore");
    const Json versions = versionsOf(s, id);
    require(versions.size() == 3 && versions[1].at("content") == "draft nobody saved\n" && versions[1].at("save_type") == "restore" && versions[1].at("name").is_null(),
            "the draft is version 2: " + versions.dump());
    require(versions[0].at("content") == "start\n" && versions[0].at("name") == "Restored from Version 1" && versions[0].at("save_type") == "restore",
            "the restored state is the newest version: " + versions[0].dump());
    require(restored.result.at("changed") == true && restored.result.at("restoredVersion") == 1 && restored.result.at("latestVersion") == 3 &&
            restored.result.at("revision").at("updatedAt") == Json(assetColumn(s, id, "updated_at")) && assetColumn(s, id, "updated_at") > before,
            "the answer of the restore: " + restored.result.dump());
    require(readFile(s.file("restore")) == "start\n", "the file holds the restored content");
    require(restored.events.size() == 1 && restored.events[0].kind == "asset" && restored.events[0].id == id && restored.events[0].change == wire::Change::Updated &&
            restored.events[0].projectId == std::optional<std::string>(s.project("a")) && dt::revisionOf(restored.events[0]) == assetColumn(s, id, "updated_at"),
            "the restore publishes one asset event");
    // The file already holds the version: nothing is written and nothing is published.
    const auto same = ok(s.run(kRestore, {{"id", id}, {"version", 3}}), "a restore of the content of the file");
    require(same.result.at("changed") == false && same.events.empty() && versionsOf(s, id).size() == 3 &&
            same.result.at("revision").at("updatedAt") == restored.result.at("revision").at("updatedAt"), "an unchanged restore: " + same.result.dump());
    // The file is gone: there is no draft to keep, and the restore writes it again.
    fs::remove(s.file("restore"));
    const auto rewritten = ok(s.run(kRestore, {{"id", id}, {"version", 2}}), "a restore with no file");
    require(readFile(s.file("restore")) == "draft nobody saved\n" && versionsOf(s, id).size() == 4 && rewritten.result.at("latestVersion") == 4, "the file is back");
    s.close();
}

void renameAndDelete() {
    Store s = seed("text-versions-rename");
    const std::string id = s.id("rename-delete");
    (void)ok(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, "one\n"), "a write");
    (void)ok(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, "two\n"), "a write");
    const auto named = ok(s.run(kRename, {{"id", id}, {"version", 2}, {"name", "\t Final \xC2\xA0"}}), "a rename");
    require(named.result.at("version").at("name") == "Final" && named.events.empty() && versionsOf(s, id)[0].at("name") == "Final", "the name is trimmed: " + named.result.dump());
    require(ok(s.run(kRename, {{"id", id}, {"version", 2}, {"name", nullptr}}), "a rename to no name").result.at("version").at("name").is_null(), "null clears the name");
    require(refusedWith(s.run(kRename, {{"id", id}, {"version", 2}, {"name", std::string(201, 'x')}}), ErrorCode::Validation), "a name of 201 characters is refused");
    require(refusedWith(s.run(kRename, {{"id", id}, {"version", 2}, {"name", 5}}), ErrorCode::Validation), "a name that is no string is refused");
    for (const Json& version : {Json(0), Json(1.5), Json("1"), Json(nullptr)}) {
        require(refusedWith(s.run(kDelete, {{"id", id}, {"version", version}}), ErrorCode::Validation), "the version " + version.dump() + " is refused");
    }
    // The list and one version, as the routes of the server answer them.
    const auto list = ok(s.run(kVersions, {{"id", id}}), "the list");
    const Json listed = Json::parse(list.payload).at("versions");
    require(listed.size() == 2 && listed[0].at("version") == 2 && listed[1].at("version") == 1 && !listed[0].contains("content") && listed[0].at("created_at").is_string() &&
            listed[0].at("content_hash") == versionsOf(s, id)[0].at("content_hash"), "the list is newest first with no content: " + listed.dump());
    const Json one = Json::parse(ok(s.run(kVersion, {{"id", id}, {"version", 1}}), "one version").payload);
    require(one.at("content") == "start\n" && one.at("save_type") == "manual" && one.at("cause_id").is_null(), "one version has its content: " + one.dump());
    // A 12-character prefix names the document, as on every agent-facing boundary.
    require(Json::parse(ok(s.run(kVersions, {{"id", id.substr(0, 12)}}), "the list by a short id").payload).at("versions").size() == 2, "a short id resolves");
    const auto removed = ok(s.run(kDelete, {{"id", id}, {"version", 1}}), "a delete");
    require(removed.result == Json({{"deletedVersion", 1}}) && versionsOf(s, id).size() == 1, "the version is gone");
    // A number is never used twice: the next version follows the newest.
    (void)ok(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, "three\n"), "a write after the delete");
    require(versionsOf(s, id)[0].at("version") == 3, "the next version number");
    s.close();
}

// The versions of an asset go with its row: by the declared cascade on a
// connection with foreign keys on, and by removeForAsset on one without.
void cascade() {
    Store s = seed("text-versions-cascade");
    const std::string first = s.id("cause-dedupe");
    const std::string second = s.id("restore");
    for (const std::string& id : {first, second}) {
        (void)ok(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, "one\n"), "a write");
        (void)ok(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, "two\n"), "a write");
    }
    require(versionsOf(s, first).size() == 2 && versionsOf(s, second).size() == 2, "both documents have versions");
    require(server::savesql::exec(s.db.get(), "PRAGMA foreign_keys = ON"), "foreign keys on");
    require(server::savesql::exec(s.db.get(), ("DELETE FROM nodetool_assets WHERE id = '" + first + "'").c_str()), "the asset row is removed");
    require(versionsOf(s, first).empty() && versionsOf(s, second).size() == 2, "the cascade removes the versions of the removed asset only");
    require(server::savesql::exec(s.db.get(), "PRAGMA foreign_keys = OFF"), "foreign keys off");
    server::textversions::removeForAsset(s.db.get(), second);
    require(versionsOf(s, second).empty(), "removeForAsset removes every version");
    // A document that is gone has no versions to list.
    require(refusedWith(s.run(kVersions, {{"id", first}}), ErrorCode::NotFound), "the removed document is not found");
    s.close();
}

// The scope of the session (5.4), the owner filter (D2) and the authorized folders (D13).
void scopeAndFolders() {
    Store s = seed("text-versions-scope");
    const std::string inA = s.id("restore");
    const std::string inB = s.id("in-b");
    (void)ok(s.run(kWrite, {{"id", inB}, {"cause", {{"saveType", "manual"}}}}, "one\n"), "a write with every project in scope");
    const Json onlyA = {{"projects", {s.project("a")}}};
    const std::vector<std::pair<const char*, Json>> requests{
        {kWrite, {{"cause", {{"saveType", "manual"}}}}}, {kVersions, Json::object()}, {kVersion, {{"version", 1}}}, {kCreate, Json::object()},
        {kRename, {{"version", 1}, {"name", "x"}}}, {kDelete, {{"version", 1}}}, {kRestore, {{"version", 1}}}};
    for (const auto& [method, extra] : requests) {
        Json params = extra;
        params["id"] = inB;
        params["scope"] = onlyA;
        const auto outside = s.run(method, params, "outside\n");
        require(refusedWith(outside, ErrorCode::GrantDenied) && outside.events.empty(), std::string(method) + " outside the scope is denied: " + why(outside));
        params["scope"] = {{"projects", 5}};
        require(refusedWith(s.run(method, params, "x\n"), ErrorCode::Validation), std::string(method) + " refuses a malformed scope");
        // A document of another owner does not exist for this user.
        params["scope"] = {{"projects", "*"}};
        params["id"] = s.seeded.at("other");
        require(refusedWith(s.run(method, params, "x\n"), ErrorCode::NotFound), std::string(method) + " does not find the row of another owner");
        params.erase("id");
        require(refusedWith(s.run(method, params, "x\n"), ErrorCode::Validation), std::string(method) + " needs an id");
    }
    require(readFile(s.file("in-b", "b")) == "one\n" && versionsOf(s, inB).size() == 1, "a denied request changes nothing");
    (void)ok(s.run(kWrite, {{"id", inA}, {"scope", onlyA}, {"cause", {{"saveType", "manual"}}}}, "inside\n"), "a write inside the scope");
    require(Json::parse(ok(s.run(kVersions, {{"id", inA}, {"scope", onlyA}}), "the list inside the scope").payload).at("versions").size() == 1, "the list inside the scope");

    // A project folder outside the folders the host authorized gets no write and gives no bytes.
    server::textversions::Context narrow = s.context();
    narrow.roots = {s.folder("b")};
    const auto run = [&](const server::textversions::Context& context, const char* method, Json params, const std::string& payload = {}) {
        return server::textversions::run(s.db.get(), context, TextVersionRequest{method, "1", std::move(params), payload});
    };
    require(refusedWith(run(narrow, kWrite, {{"id", inA}}, "x\n"), ErrorCode::GrantDenied) && refusedWith(run(narrow, kCreate, {{"id", inA}}), ErrorCode::GrantDenied) &&
            refusedWith(run(narrow, kRestore, {{"id", inA}, {"version", 1}}), ErrorCode::GrantDenied) && readFile(s.file("restore")) == "inside\n",
            "a folder outside the authorized folders is refused");
    require(!run(narrow, kWrite, {{"id", inB}}, "two\n").error, "the authorized folder takes the write");

    // A stored path that leaves the folder, and a link in place of the file, are not the document's file.
    const fs::path outside = s.f.work / "outside.md";
    std::ofstream(outside, std::ios::binary) << "secret\n";
    const std::string escaped = s.id("stale-write");
    require(server::savesql::exec(s.db.get(), ("UPDATE nodetool_assets SET workspace_path = '../outside.md' WHERE id = '" + escaped + "'").c_str()), "a path with ..");
    const auto left = s.run(kWrite, {{"id", escaped}, {"cause", {{"saveType", "manual"}}}}, "x\n");
    require(refusedWith(left, ErrorCode::NotFound) && readFile(outside) == "secret\n" && versionsOf(s, escaped).empty(), "a path that leaves the folder: " + why(left));
#if !defined(_WIN32)
    const std::string linked = s.id("unchanged-write");
    fs::remove(s.file("unchanged-write"));
    fs::create_symlink(outside, s.file("unchanged-write"));
    const auto link = s.run(kWrite, {{"id", linked}, {"cause", {{"saveType", "manual"}}}}, "x\n");
    require(refusedWith(link, ErrorCode::NotFound) && refusedWith(s.run(kCreate, {{"id", linked}}), ErrorCode::NotFound) && readFile(outside) == "secret\n" &&
            versionsOf(s, linked).empty(), "a link is not the file of the document: " + why(link));
#endif
    // An asset from before project folders has its bytes in the storage of the server.
    const std::string legacy = s.id("write-without-cause");
    require(server::savesql::exec(s.db.get(), ("UPDATE nodetool_assets SET workspace_path = NULL WHERE id = '" + legacy + "'").c_str()), "a legacy asset");
    require(refusedWith(s.run(kWrite, {{"id", legacy}}, "x\n"), ErrorCode::Unsupported), "a legacy asset is unsupported");
    require(!s.run(kVersions, {{"id", legacy}}).error, "its versions are still listed");
    // The reconciler marked the file as gone: no reader gets its bytes.
    const std::string offline = s.id("create-version");
    require(server::savesql::exec(s.db.get(), ("UPDATE nodetool_assets SET metadata = '{\"workspace_offline\":true,\"kept\":1}' WHERE id = '" + offline + "'").c_str()), "offline");
    require(refusedWith(s.run(kCreate, {{"id", offline}}), ErrorCode::NotFound), "an offline file gives no version");
    (void)ok(s.run(kWrite, {{"id", offline}}, "back\n"), "a write with no cause puts the file back");
    const Json metadata = Json::parse(assetColumn(s, offline, "metadata"));
    require(!metadata.contains("workspace_offline") && metadata.at("kept") == 1, "the write clears the offline mark: " + metadata.dump());
    s.close();
}

// The row and the file a write leaves, and the revision compare.
void rowAndFile() {
    Store s = seed("text-versions-row");
    const std::string id = s.id("stale-write");
    const std::string base = assetColumn(s, id, "updated_at");
    const std::string markdown = "# Title\n\nGr\xC3\xBC\xC3\x9F" "e \xF0\x9F\x8C\x8D\n";
    const auto wrote = ok(s.run(kWrite, {{"id", id}, {"expectedUpdatedAt", base}, {"cause", {{"saveType", "manual"}}}}, markdown), "a write on the read revision");
    require(readFile(s.file("stale-write")) == markdown, "the file has the bytes");
    const Json metadata = Json::parse(assetColumn(s, id, "metadata"));
    const auto stored = rows(s.db.get(), "SELECT size FROM nodetool_assets WHERE id = ?", {id});
    require(server::savesql::integerOf(stored.front(), "size") == static_cast<std::int64_t>(markdown.size()) && metadata.at("workspace_size") == Json(markdown.size()) &&
            metadata.at("workspace_hash") == Json(wire::sha256Hex(markdown + ":" + std::to_string(markdown.size()))) && metadata.at("workspace_mtime").is_number() &&
            assetColumn(s, id, "content_hash").empty(), "the row has the fingerprint of the file: " + metadata.dump());
    require(wrote.events.size() == 1 && wrote.events[0].kind == "asset" && dt::revisionOf(wrote.events[0]) == assetColumn(s, id, "updated_at") &&
            wrote.result.at("version").at("version") == 1 && wrote.result.at("version").at("content_hash") == Json(wire::sha256Hex("start\n")),
            "the write answers the version it took: " + wrote.result.dump());
    // A stale revision is a conflict with the current one, and nothing changes.
    const auto stale = s.run(kWrite, {{"id", id}, {"expectedUpdatedAt", base}, {"cause", {{"saveType", "manual"}}}}, "late\n");
    require(refusedWith(stale, ErrorCode::Conflict) && errorOf(stale).data.value("currentUpdatedAt", Json()) == Json(assetColumn(s, id, "updated_at")) &&
            readFile(s.file("stale-write")) == markdown && versionsOf(s, id).size() == 1 && stale.events.empty(), "a stale revision: " + why(stale));
    // Markdown that is not UTF-8 is refused before anything is read.
    require(refusedWith(s.run(kWrite, {{"id", id}}, "bad \xFF\n"), ErrorCode::Validation) && refusedWith(s.run(kWrite, {{"id", id}}, "cut \xE2\x82"), ErrorCode::Validation),
            "bytes that are not UTF-8 are refused");
    require(refusedWith(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "checkpoint"}}}}, "x\n"), ErrorCode::Validation) &&
            refusedWith(s.run(kCreate, {{"id", id}, {"saveType", "workflow_run"}}), ErrorCode::Validation), "an unknown save type is refused");
    // A file edited outside NodeTool is read as the server's decoder reads it.
    std::ofstream(s.file("stale-write"), std::ios::binary | std::ios::trunc) << "\xEF\xBB\xBF" "edit \xC3\x28 \xE2\x82 end\n";
    const auto kept = ok(s.run(kCreate, {{"id", id}, {"saveType", "manual"}}), "a version of a file with bytes that are not UTF-8");
    require(versionsOf(s, id)[0].at("content") == "edit \xEF\xBF\xBD( \xEF\xBF\xBD end\n" && kept.result.at("version").at("version") == 2, "the decoded content: " + versionsOf(s, id)[0].dump());
    require(server::textversions::decodeUtf8("\xF0\x9F\x8C") == "\xEF\xBF\xBD" && server::textversions::decodeUtf8("\xED\xA0\x80") == "\xEF\xBF\xBD\xEF\xBF\xBD\xEF\xBF\xBD" &&
            server::textversions::decodeUtf8("a\xC0\xAF" "b") == "a\xEF\xBF\xBD\xEF\xBF\xBD" "b", "the decoder of the Encoding Standard");
    // A missing file: a write has nothing to keep and creates the file, and a version needs the file.
    fs::remove(s.file("stale-write"));
    require(refusedWith(s.run(kCreate, {{"id", id}}), ErrorCode::NotFound), "no file, no version");
    const auto created = ok(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, "again\n"), "a write with no file");
    require(created.result.at("version").is_null() && readFile(s.file("stale-write")) == "again\n", "the write creates the file");
    s.close();
}

// An SQL error is an answer, never a short list, and it leaves the file and the row as they were.
void sqlErrors() {
    Store s = seed("text-versions-sql");
    const std::string id = s.id("restore");
    (void)ok(s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, "one\n"), "a write");
    const std::string before = assetColumn(s, id, "updated_at");
    require(server::savesql::exec(s.db.get(), "CREATE TRIGGER refuse_versions BEFORE INSERT ON text_document_versions BEGIN SELECT RAISE(ABORT, 'no room'); END"), "the trigger");
    const auto refused = s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, "two\n");
    require(refusedWith(refused, ErrorCode::Internal) && errorOf(refused).message.find("no room") != std::string::npos && refused.events.empty(), "the insert error: " + why(refused));
    require(readFile(s.file("restore")) == "one\n" && assetColumn(s, id, "updated_at") == before && versionsOf(s, id).size() == 1, "the refused write changed nothing");
    // The restore fails at its last step, after the file was written: the file goes back.
    require(server::savesql::exec(s.db.get(), "DROP TRIGGER refuse_versions; CREATE TRIGGER refuse_label BEFORE INSERT ON text_document_versions "
                                              "WHEN NEW.name IS NOT NULL BEGIN SELECT RAISE(ABORT, 'no label'); END"), "the second trigger");
    const auto restore = s.run(kRestore, {{"id", id}, {"version", 1}});
    require(refusedWith(restore, ErrorCode::Internal) && readFile(s.file("restore")) == "one\n" && assetColumn(s, id, "updated_at") == before && versionsOf(s, id).size() == 1,
            "a restore that fails late puts the file back: " + why(restore));
    require(refusedWith(s.run(kCreate, {{"id", id}, {"name", "x"}}), ErrorCode::Internal), "createVersion answers the SQL error");
    // The asset row cannot be written.
    require(server::savesql::exec(s.db.get(), "DROP TRIGGER refuse_label; CREATE TRIGGER refuse_asset BEFORE UPDATE ON nodetool_assets BEGIN SELECT RAISE(ABORT, 'no row'); END"), "the third trigger");
    const auto row = s.run(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, "three\n");
    require(refusedWith(row, ErrorCode::Internal) && errorOf(row).message.find("no row") != std::string::npos && readFile(s.file("restore")) == "one\n" &&
            versionsOf(s, id).size() == 1, "a row that is not written takes the version and the bytes back: " + why(row));
    require(server::savesql::exec(s.db.get(), "DROP TRIGGER refuse_asset"), "the trigger is gone");
    // A table that cannot be read is an error on every method.
    require(server::savesql::exec(s.db.get(), "ALTER TABLE text_document_versions RENAME TO text_document_versions_gone"), "the table is gone");
    for (const auto& [method, params] : std::vector<std::pair<const char*, Json>>{
             {kVersions, {{"id", id}}}, {kVersion, {{"id", id}, {"version", 1}}}, {kRename, {{"id", id}, {"version", 1}, {"name", "x"}}},
             {kDelete, {{"id", id}, {"version", 1}}}, {kRestore, {{"id", id}, {"version", 1}}}, {kCreate, {{"id", id}}},
             {kWrite, {{"id", id}, {"cause", {{"saveType", "autosave"}}}}}}) {
        const auto outcome = s.run(method, params, "four\n");
        require(refusedWith(outcome, ErrorCode::Internal), std::string(method) + " answers the SQL error: " + why(outcome));
    }
    require(readFile(s.file("restore")) == "one\n", "no failed method wrote the file");
    s.close();
}

// The methods on the wire, through the daemon: the answers, the payloads and the event.
void onTheWire() {
    Store s = seed("text-versions-wire", false);
    const std::string id = s.id("restore");
    {
        auto client = connect(s.f.database);
        Watch watch;
        watch.attach(*client, "asset", id);
        const Reply wrote = okValue(client->call(kWrite, {{"id", id}, {"cause", {{"saveType", "agent_turn"}, {"causeId", "turn-1"}}}}, bytes("one\n")).wait(), "writeText");
        require(wrote.result.at("version").at("version") == 1 && wrote.result.at("revision").at("updatedAt").is_string(), "the answer of the write: " + wrote.result.dump());
        // The feed can open with a resync, so the cases count the `updated` events.
        const auto updated = [&](std::size_t count) {
            return waitFor([&] { watch.receiver->drain(); return watch.count(wire::Change::Updated) >= count; }, milliseconds(15000));
        };
        const auto lastUpdated = [&] {
            for (auto it = watch.events->rbegin(); it != watch.events->rend(); ++it) if (it->change == wire::Change::Updated) return *it;
            return wire::ChangeEvent{};
        };
        require(updated(1) && dt::revisionOf(lastUpdated()) == wrote.result.at("revision").at("updatedAt").get<std::string>(),
                "the write publishes the asset: " + watch.dump());
        require(readFile(s.file("restore")) == "one\n", "the daemon wrote the file inside the folders it authorized");
        const Reply created = okValue(client->call(kCreate, {{"id", id}, {"name", "Mine"}}).wait(), "createTextVersion");
        require(created.result.at("version").at("save_type") == "manual" && created.result.at("version").at("name") == "Mine", "the default save type is manual");
        const Reply renamed = okValue(client->call(kRename, {{"id", id}, {"version", 2}, {"name", "Theirs"}}).wait(), "renameTextVersion");
        require(renamed.result.at("version").at("name") == "Theirs", "the rename answers the version");
        const Reply list = okValue(client->call(kVersions, {{"id", id}}).wait(), "textVersions");
        require(Json::parse(text(list.payload)).at("versions").size() == 2, "the list is the payload: " + text(list.payload));
        const Reply one = okValue(client->call(kVersion, {{"id", id}, {"version", 1}}).wait(), "textVersion");
        require(Json::parse(text(one.payload)).at("content") == "start\n", "one version is the payload");
        const Reply restored = okValue(client->call(kRestore, {{"id", id}, {"version", 1}}).wait(), "restoreTextVersion");
        require(restored.result.at("changed") == true && readFile(s.file("restore")) == "start\n" && updated(2), "the restore writes and publishes");
        const Reply removed = okValue(client->call(kDelete, {{"id", id}, {"version", 2}}).wait(), "deleteTextVersion");
        require(removed.result.at("deletedVersion") == 2, "the delete answers the number");
        // Refusals keep their code on the wire, and a payload on a method that takes none is refused.
        const auto missing = client->call(kRestore, {{"id", id}, {"version", 99}}).wait();
        require(!missing && missing.error().code == Errc::NotFound, "a version that does not exist");
        const auto stale = client->call(kWrite, {{"id", id}, {"expectedUpdatedAt", "2020-01-01T00:00:00.000Z"}}, bytes("x\n")).wait();
        require(!stale && stale.error().code == Errc::Conflict && !stale.error().subject.empty(), "a stale revision carries the current one");
        const auto extra = client->call(kVersions, {{"id", id}}, bytes("x")).wait();
        require(!extra && extra.error().code == Errc::Invalid, "a list takes no payload");
        (void)watch.settle();
        require(watch.count(wire::Change::Updated) == 2, "version edits publish no asset event: " + watch.dump());
        close(client);
    }
    stopDaemon(s.f.database);
    s.close();
}

// A session with an app manifest: the grant of each method, and the project of the session.
void grantsOnTheWire() {
    Store s = seed("text-versions-grants", false);
    const std::string inA = s.id("restore");
    const std::string inB = s.id("in-b");
    const auto mini = [&](const std::string& name, const Json& data, const std::string& project) {
        const fs::path manifest = s.f.work / (name + ".manifest.json");
        std::ofstream(manifest, std::ios::binary) << Json{{"id", name}, {"capabilities", {{"data", data}}}}.dump(2);
        wire::Hello hello;
        hello.client = {"tst-mini", "0", static_cast<std::int64_t>(transport::selfPid()), ""};
        hello.database = s.f.database.string();
        hello.instance = hex32();
        hello.userId = "1";
        hello.app.kind = wire::AppIdentity::Kind::Mini;
        hello.app.id = "tst-app";
        hello.app.manifestPath = manifest.string();
        hello.app.manifestHash = wire::sha256Hex(readFile(manifest));
        hello.projectId = project;
        auto [raw, first] = Raw::openWith(s.f.database, hello);
        require(first.type == wire::FrameType::Welcome, "a mini session is welcomed: " + first.header.dump());
        return std::move(raw);
    };
    const auto ask = [](Raw& raw, const char* method, Json params, std::string_view payload = {}) {
        return raw.response(raw.request(method, std::move(params), payload));
    };
    {
        // The daemon starts with the first trusted session.
        auto trusted = connect(s.f.database);
        Raw writer = mini("writer", {{"projects", "session"}, {"rows", {{"read", {"asset"}}}}, {"assets", {{"write", {"bytes"}}}}}, s.project("a"));
        require(ask(writer, kWrite, {{"id", inA}, {"cause", {{"saveType", "manual"}}}}, "one\n").ok() && ask(writer, kVersions, {{"id", inA}}).ok() &&
                ask(writer, kRestore, {{"id", inA}, {"version", 1}}).ok(), "the granted session writes, lists and restores in its project");
        for (const auto& [method, extra] : std::vector<std::pair<const char*, Json>>{
                 {kWrite, Json::object()}, {kVersions, Json::object()}, {kVersion, {{"version", 1}}}, {kCreate, Json::object()},
                 {kRename, {{"version", 1}, {"name", "x"}}}, {kDelete, {{"version", 1}}}, {kRestore, {{"version", 1}}}}) {
            Json params = extra;
            params["id"] = inB;
            // A scope the client sends is replaced by the scope of the session.
            params["scope"] = {{"projects", "*"}};
            const auto outside = ask(writer, method, params, server::textversions::takesPayload(method) ? "x\n" : "");
            require(dt::refusedWith(outside, ErrorCode::GrantDenied), std::string(method) + " outside the project of the session is denied");
        }
        Raw reader = mini("reader", {{"projects", "session"}, {"rows", {{"read", {"asset"}}}}}, s.project("a"));
        require(ask(reader, kVersions, {{"id", inA}}).ok() && ask(reader, kVersion, {{"id", inA}, {"version", 1}}).ok(), "rows.read on asset reads the versions");
        for (const auto& [method, extra] : std::vector<std::pair<const char*, Json>>{
                 {kWrite, Json::object()}, {kCreate, Json::object()}, {kRename, {{"version", 1}, {"name", "x"}}}, {kDelete, {{"version", 1}}}, {kRestore, {{"version", 1}}}}) {
            Json params = extra;
            params["id"] = inA;
            require(dt::refusedWith(ask(reader, method, params, server::textversions::takesPayload(method) ? "x\n" : ""), ErrorCode::GrantDenied),
                    std::string(method) + " needs assets.write on bytes");
        }
        Raw nothing = mini("nothing", {{"projects", "session"}, {"assets", {{"write", {"metadata"}}}}}, s.project("a"));
        require(dt::refusedWith(ask(nothing, kVersions, {{"id", inA}}), ErrorCode::GrantDenied) && dt::refusedWith(ask(nothing, kWrite, {{"id", inA}}, "x\n"), ErrorCode::GrantDenied),
                "a session with neither grant reads and writes no document");
        close(trusted);
    }
    require(readFile(s.file("in-b", "b")) == "start\n", "no denied request wrote a file");
    stopDaemon(s.f.database);
    s.close();
}

// The daemon writes versions. asset-services lists them, restores one, and the daemon reads what it left.
void interop() {
    Store s = seed("text-versions-interop", false);
    const std::string id = s.id("restore");
    Json daemonVersions;
    {
        auto client = connect(s.f.database);
        (void)okValue(client->call(kWrite, {{"id", id}, {"cause", {{"saveType", "agent_turn"}, {"causeId", "turn-1"}}}}, bytes("# One\n")).wait(), "write 1");
        (void)okValue(client->call(kWrite, {{"id", id}, {"cause", {{"saveType", "workflow_run"}, {"causeId", "job-1"}}}}, bytes("# Two\n")).wait(), "write 2");
        (void)okValue(client->call(kWrite, {{"id", id}, {"cause", {{"saveType", "autosave"}}}}, bytes("# Three \xC3\xA9\n")).wait(), "write 3");
        (void)okValue(client->call(kCreate, {{"id", id}, {"name", "Named"}}).wait(), "a named version");
        (void)okValue(client->call(kWrite, {{"id", id}}, bytes("# Draft\n")).wait(), "a write with no cause");
        daemonVersions = Json::parse(text(okValue(client->call(kVersions, {{"id", id}}).wait(), "the list").payload)).at("versions");
        close(client);
    }
    stopDaemon(s.f.database);
    require(daemonVersions.size() == 4, "the daemon took four versions: " + daemonVersions.dump());

    const fs::path out = s.f.dir / "interop.json";
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_TEXT_VERSIONS_SCRIPT, "--interop", s.f.database.string(), Json{{"id", id}, {"restore", 2}}.dump()}, out);
    require(rc == 0, "the interop script failed with " + std::to_string(rc));
    const Json node = Json::parse(readFile(out));
    require(node.at("ok") == true, "asset-services works on the folder of the daemon: " + node.dump());
    // asset-services reads the file and the versions the daemon wrote.
    const Json& before = node.at("before");
    require(before.at("content") == "# Draft\n" && before.at("versions").size() == 4, "asset-services reads the daemon's file and versions: " + before.dump());
    for (std::size_t i = 0; i < daemonVersions.size(); ++i) {
        Json listed = daemonVersions[i];
        listed.erase("created_at");
        Json seen = before.at("versions")[i];
        seen.erase("content");
        require(listed == seen, "version " + std::to_string(i) + ": the daemon lists " + listed.dump() + ", asset-services " + seen.dump());
    }
    require(before.at("versions")[3].at("content") == "start\n" && before.at("versions")[2].at("content") == "# One\n" &&
            before.at("versions")[1].at("content") == "# Two\n" && before.at("versions")[0].at("content") == "# Three \xC3\xA9\n" &&
            before.at("versions")[0].at("name") == "Named", "the content of each version");
    // The restore of asset-services on the daemon's rows: the draft is kept, version 2 is the file, and a new version records it.
    require(node.at("restore") == Json({{"restored_version", 2}, {"latest_version", 6}, {"changed", true}}), "the restore of asset-services: " + node.at("restore").dump());
    require(node.at("after").at("content") == "# One\n" && readFile(s.file("restore")) == "# One\n", "the restored file");

    // The daemon reads what asset-services left, and continues the history.
    {
        auto client = connect(s.f.database);
        const Json after = Json::parse(text(okValue(client->call(kVersions, {{"id", id}}).wait(), "the list after the server").payload)).at("versions");
        require(after.size() == 6 && after[0].at("name") == "Restored from Version 2" && after[0].at("save_type") == "restore" && after[1].at("save_type") == "restore",
                "the daemon lists the versions of asset-services: " + after.dump());
        const Reply draft = okValue(client->call(kVersion, {{"id", id}, {"version", 5}}).wait(), "the draft version");
        require(Json::parse(text(draft.payload)).at("content") == "# Draft\n", "the draft that asset-services kept");
        const Reply next = okValue(client->call(kWrite, {{"id", id}, {"cause", {{"saveType", "manual"}}}}, bytes("# Four\n")).wait(), "a write after the server");
        require(next.result.at("version").at("version") == 7, "the next version follows the server's: " + next.result.dump());
        close(client);
    }
    stopDaemon(s.f.database);
    s.close();
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"golden", golden}, {"causes-and-cadence", causesAndCadence}, {"restore-keeps-a-copy", restoreKeepsACopy},
                                 {"rename-and-delete", renameAndDelete}, {"cascade", cascade}, {"scope-and-folders", scopeAndFolders},
                                 {"row-and-file", rowAndFile}, {"sql-errors", sqlErrors}, {"wire", onTheWire}, {"grants-on-the-wire", grantsOnTheWire},
                                 {"interop", interop}});
} catch (...) {
    return EXIT_FAILURE;
}
