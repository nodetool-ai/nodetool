// One version of a document in the daemon (daemon-native-store.md, gap C4;
// daemon.md 7.1): the golden scenarios that the routers of the server answer,
// the rules the daemon adds (rename, scope, the owner, the save flow of a
// restore), and the methods on the wire.
#include "daemon_test.h"

#include "nodetool/daemon/document_versions.h"
#include "save_store.h"
#include "store_common.h"
#include "version_store.h"

#include <fstream>
#include <map>
#include <memory>
#include <regex>
#include <stdexcept>

namespace {

using namespace dt;
namespace server = nodetool::daemon::server;
using server::VersionOutcome;
using server::VersionRequest;
using wire::ErrorCode;

constexpr const char* kGet = "documents.version";
constexpr const char* kCreate = "documents.createVersion";
constexpr const char* kRename = "documents.renameVersion";
constexpr const char* kDelete = "documents.deleteVersion";
constexpr const char* kRestore = "documents.restoreVersion";

// The tables of one kind, as the generator of the golden file names them.
struct Tables {
    const char* table;
    const char* versions;
    const char* column;
    const char* content;
    std::vector<const char*> columns;
};

const Tables& tablesOf(const std::string& kind) {
    static const std::map<std::string, Tables> all{
        {"workflow", {"nodetool_workflows", "nodetool_workflow_versions", "workflow_id", "graph", {}}},
        {"timeline", {"timeline_sequences", "timeline_sequence_versions", "timeline_id", "document", {"fps", "width", "height", "duration_ms"}}},
        {"image_document", {"image_documents", "image_document_versions", "image_document_id", "document", {"width", "height", "background_color"}}},
        {"jsscript", {"js_scripts", "js_script_versions", "js_script_id", "document", {}}},
        {"application", {"applications", "application_versions", "application_id", "document", {}}}};
    return all.at(kind);
}

// One seeded database with a document for each scenario. Test thread only.
struct Store {
    Fixture f;
    Json seeded;
    server::store::Db db;

    std::string id(const std::string& name) const { return seeded.at("docs").at(name).at("id").get<std::string>(); }
    std::string project(const std::string& key) const { return seeded.at("projects").at(key).at("id").get<std::string>(); }
    fs::path folder(const std::string& key) const { return seeded.at("projects").at(key).at("folder").get<std::string>(); }
    std::string instance() const { return seeded.at("instance").get<std::string>(); }
    server::versions::Context context() const {
        server::versions::Context context;
        context.database = f.database;
        context.roots = {f.work};
        return context;
    }
    VersionOutcome run(const std::string& method, Json params) const {
        return server::versions::run(db.get(), context(), VersionRequest{method, "1", instance(), std::move(params)});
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
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_DOCUMENT_VERSIONS_SCRIPT, "--seed", s.f.database.string(), s.f.work.string()}, out);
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

// A value without what differs from run to run: generated ids and times. The same rule as the generator.
Json masked(const Json& value) {
    static const std::regex id("^[0-9a-f]{32}$");
    static const std::regex time(R"(^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$)");
    if (value.is_string()) {
        const auto& text = value.get_ref<const std::string&>();
        if (std::regex_match(text, id)) return "@id";
        return std::regex_match(text, time) && text != "2026-01-01T00:00:00.000Z" ? Json("@time") : value;
    }
    if (value.is_array() || value.is_object()) {
        Json out = value;
        for (auto& item : out) item = masked(item);
        return out;
    }
    return value;
}

Json cellJson(const server::savesql::Row& row, const char* column) {
    const server::savesql::Cell cell = server::savesql::cellOf(row, column);
    if (const auto* integer = std::get_if<std::int64_t>(&cell)) return *integer;
    if (const auto* real = std::get_if<double>(&cell)) return *real;
    if (const auto* text = std::get_if<std::string>(&cell)) return *text;
    return nullptr;
}

// A version row in the shape of the golden file.
Json shownVersion(const std::string& kind, const server::savesql::Row& row) {
    const Tables& info = tablesOf(kind);
    Json out = {{"version", server::savesql::integerOf(row, "version")}};
    if (kind == "application") {
        out["released"] = server::savesql::integerOf(row, "released") == 1;
        out["capabilities"] = Json::parse(server::savesql::textOf(row, "capabilities"));
        const auto graphs = server::savesql::optionalText(row, "workflow_graphs");
        out["workflow_graphs"] = Json::parse(graphs ? *graphs : "{}");
    } else {
        out["name"] = cellJson(row, "name");
        out["save_type"] = server::savesql::textOf(row, "save_type");
        if (kind == "workflow") out["description"] = cellJson(row, "description");
    }
    for (const char* column : info.columns) out[column] = cellJson(row, column);
    out["content"] = masked(Json::parse(server::savesql::textOf(row, info.content)));
    return out;
}

// The versions of a document, newest first, as the golden file shows them. Of any owner.
Json versionsOf(const Store& s, const std::string& kind, const std::string& id) {
    const Tables& info = tablesOf(kind);
    Json out = Json::array();
    for (const auto& row : rows(s.db.get(), std::string("SELECT * FROM ") + info.versions + " WHERE " + info.column + " = ? ORDER BY version DESC", {id})) {
        out.push_back(shownVersion(kind, row));
    }
    return out;
}

std::optional<server::savesql::Row> documentOf(const Store& s, const std::string& kind, const std::string& id) {
    auto found = rows(s.db.get(), std::string("SELECT * FROM ") + tablesOf(kind).table + " WHERE id = ?", {id});
    if (found.empty()) return std::nullopt;
    return std::move(found.front());
}

// The content columns of the stored document, as the golden file shows them. Null: no row.
Json documentRow(const Store& s, const std::string& kind, const std::string& id) {
    const auto row = documentOf(s, kind, id);
    if (!row) return nullptr;
    const Tables& info = tablesOf(kind);
    Json out = {{"content", masked(Json::parse(server::savesql::textOf(*row, info.content)))}};
    for (const char* column : info.columns) out[column] = cellJson(*row, column);
    return out;
}

std::string column(const Store& s, const std::string& kind, const std::string& id, const char* name) {
    const auto row = documentOf(s, kind, id);
    if (!row) throw std::runtime_error("no " + kind + " row " + id);
    return server::savesql::textOf(*row, name);
}

VersionOutcome ok(VersionOutcome outcome, const std::string& what) {
    require(!outcome.error, what + " was refused: " + (outcome.error ? outcome.error->message : ""));
    return outcome;
}

bool refusedWith(const VersionOutcome& outcome, ErrorCode code) { return outcome.error && outcome.error->code == code; }

std::string why(const VersionOutcome& outcome) {
    return outcome.error ? std::string(wire::toString(outcome.error->code)) + ": " + outcome.error->message : "ok " + outcome.result.dump() + outcome.payload;
}

// A save of the daemon on the stored revision, by the editing instance of the golden file.
server::SaveOutcome save(const Store& s, const std::string& kind, const std::string& id, const Json& body) {
    server::SaveRequest request;
    request.userId = "1";
    request.kind = kind;
    request.id = id;
    request.baseUpdatedAt = column(s, kind, id, "updated_at");
    request.mutationId = hex32();
    request.editingInstance = s.instance();
    request.payload = body.dump();
    server::saves::Context context;
    context.database = s.f.database;
    context.roots = {s.f.work};
    return server::saves::run(s.db.get(), context, request);
}

// A version of the wire in the shape of the golden file: the row without its ids, its owner and its time.
Json listedOf(const std::string& kind, const Json& version, bool content) {
    const Tables& info = tablesOf(kind);
    Json out = {{"version", version.at("version")}};
    if (kind == "application") {
        out["released"] = version.at("released");
        out["capabilities"] = version.at("capabilities");
        out["workflow_graphs"] = version.at("workflow_graphs");
    } else {
        out["name"] = version.at("name");
        out["save_type"] = version.at("save_type");
        if (kind == "workflow") out["description"] = version.at("description");
    }
    for (const char* column : info.columns) out[column] = version.at(column);
    if (content) out["content"] = masked(version.at(info.content));
    return out;
}

// Every scenario of fixtures/native-store/document-versions.json, which the routers of the server answer.
void golden() {
    Store s = seed("document-versions-golden");
    const Json file = Json::parse(readFile(NODETOOL_DOCUMENT_VERSIONS_FILE));
    require(file.at("instance") == Json(s.instance()), "the editing instance of the golden file");
    std::size_t steps = 0;
    std::size_t differing = 0;
    std::vector<std::string> failures;
    for (const Json& scenario : file.at("scenarios")) {
        const std::string name = scenario.at("name").get<std::string>();
        const std::string kind = scenario.at("kind").get<std::string>();
        const std::string document = scenario.value("document", std::string());
        const std::string id = document == "missing" ? std::string(32, '0') : s.id(name);
        std::size_t index = 0;
        for (const Json& step : scenario.at("steps")) {
            const std::string op = step.at("op").get<std::string>();
            const std::string label = name + " step " + std::to_string(++index) + " (" + op + ")";
            const auto fail = [&](const std::string& what) { failures.push_back(label + ": " + what); };
            ++steps;
            // A step that the design lets differ names its amendment, which the file explains.
            const bool differs = step.contains("nativeDiffers");
            if (differs) {
                ++differing;
                if (!file.at("nativeDiffers").contains(step.at("nativeDiffers").get<std::string>())) fail("the amendment is not in the file");
            }
            const Json& expect = differs ? step.at("native") : step.at("expect");
            if (op == "edit") {
                const auto saved = save(s, kind, id, step.at("save"));
                if (saved.error) fail("the save was refused: " + saved.error->message);
            } else {
                Json params = {{"kind", kind}, {"id", id}};
                for (const char* key : {"name", "description", "version"}) if (step.contains(key)) params[key] = step.at(key);
                const VersionOutcome outcome =
                    s.run(op == "create" ? kCreate : op == "get" ? kGet : op == "delete" ? kDelete : kRestore, std::move(params));
                if (expect.contains("error")) {
                    const Json& error = expect.at("error");
                    if (!outcome.error || std::string(wire::toString(outcome.error->code)) != error.at("code").get<std::string>()) {
                        fail("expected the refusal " + error.dump() + ", got " + why(outcome));
                    } else if (document.empty() && error.contains("message") && outcome.error->message != error.at("message").get<std::string>()) {
                        // The message of the server for a version that does not exist.
                        fail("expected the message " + error.at("message").dump() + ", got " + outcome.error->message);
                    }
                } else if (outcome.error) {
                    fail("refused: " + why(outcome));
                } else {
                    Json reply;
                    if (op == "create") reply = {{"version", listedOf(kind, outcome.result.at("version"), false)}};
                    else if (op == "get") reply = listedOf(kind, Json::parse(outcome.payload), true);
                    else if (op == "delete") reply = {{"deleted_version", outcome.result.at("deletedVersion")}};
                    else reply = {{"restored_version", outcome.result.at("restoredVersion")}};
                    if (reply != expect.at("reply")) fail("answered " + reply.dump() + ", expected " + expect.at("reply").dump());
                    if (op == "restore") {
                        if (documentRow(s, kind, id) != expect.at("document")) fail("the document after the restore is " + documentRow(s, kind, id).dump());
                        if (outcome.result.at("revision").at("updatedAt") != Json(column(s, kind, id, "updated_at"))) fail("the answer has another revision than the row");
                        if (!outcome.result.at("afterCommit").empty()) fail("the steps after the commit report " + outcome.result.at("afterCommit").dump());
                    }
                }
            }
            const std::size_t count = versionsOf(s, kind, id).size();
            if (Json(count) != step.at("expect").at("versions")) fail(std::to_string(count) + " versions, expected " + step.at("expect").at("versions").dump());
        }
        const Json& end = scenario.at("end");
        if (versionsOf(s, kind, id) != end.at("versions")) failures.push_back(name + ": the versions at the end are " + versionsOf(s, kind, id).dump());
        if (documentRow(s, kind, id) != end.at("document")) failures.push_back(name + ": the document at the end is " + documentRow(s, kind, id).dump());
    }
    require(steps > 100 && differing > 0, "the golden file has scenarios, ran " + std::to_string(steps) + " steps");
    std::string all;
    for (const auto& failure : failures) all += "\n  " + failure;
    require(failures.empty(), std::to_string(failures.size()) + " golden steps differ:" + all);
    s.close();
}

// No procedure of the server renames a version of these kinds: the rule of assets.renameTextVersion.
void renameVersions() {
    Store s = seed("document-versions-rename");
    for (const char* kind : {"workflow", "timeline", "image_document", "jsscript"}) {
        const std::string id = s.id(std::string(kind) + "-in-b");
        const Json base = {{"kind", kind}, {"id", id}, {"version", 1}};
        const auto with = [&](Json name) {
            Json params = base;
            params["name"] = std::move(name);
            return params;
        };
        const std::string before = column(s, kind, id, "updated_at");
        const auto named = ok(s.run(kRename, with("\t Final \xC2\xA0")), "a rename");
        require(named.result.at("version").at("name") == "Final" && named.result.at("version").at("version") == 1 && named.events.empty() &&
                !named.result.at("version").contains(tablesOf(kind).content) && versionsOf(s, kind, id)[0].at("name") == "Final",
                std::string(kind) + ": the name is trimmed: " + named.result.dump());
        require(ok(s.run(kRename, with(nullptr)), "a rename to no name").result.at("version").at("name").is_null(), "null clears the name");
        (void)ok(s.run(kRename, with("Again")), "a second rename");
        require(ok(s.run(kRename, with(" \n ")), "a blank name").result.at("version").at("name").is_null() && versionsOf(s, kind, id)[0].at("name").is_null(),
                "a blank name clears the name");
        require(ok(s.run(kRename, base), "a rename with no name").result.at("version").at("name").is_null(), "an absent name clears the name");
        require(!s.run(kRename, with(std::string(200, 'x'))).error && refusedWith(s.run(kRename, with(std::string(201, 'x'))), ErrorCode::Validation),
                "a name of 201 characters is refused");
        // The limit counts UTF-16 units, as the schema of the protocol does.
        std::string pairs;
        for (int i = 0; i < 101; ++i) pairs += "\xF0\x9F\x8C\x8D";
        require(refusedWith(s.run(kRename, with(pairs)), ErrorCode::Validation), "101 characters outside the BMP are 202 units");
        require(refusedWith(s.run(kRename, with(5)), ErrorCode::Validation), "a name that is no string is refused");
        Json missing = with("x");
        missing["version"] = 99;
        const auto none = s.run(kRename, missing);
        require(refusedWith(none, ErrorCode::NotFound), "a version that does not exist: " + why(none));
        require(column(s, kind, id, "updated_at") == before, "a rename does not write the document");
    }
    s.close();
}

// The params, the scope of the session (5.4), the owner (D2) and a short id.
void paramsScopeAndOwner() {
    Store s = seed("document-versions-scope");
    const Json onlyA = {{"projects", {s.project("a")}}};
    const std::vector<std::pair<const char*, Json>> requests{
        {kGet, {{"version", 1}}}, {kCreate, Json::object()}, {kRename, {{"version", 1}, {"name", "x"}}}, {kDelete, {{"version", 1}}}, {kRestore, {{"version", 1}}}};
    for (const char* kind : {"workflow", "timeline", "image_document", "jsscript"}) {
        const std::string inB = s.id(std::string(kind) + "-in-b");
        const std::string before = column(s, kind, inB, "updated_at");
        for (const auto& [method, extra] : requests) {
            const std::string what = std::string(kind) + " " + method;
            Json params = extra;
            params["kind"] = kind;
            params["id"] = inB;
            params["scope"] = onlyA;
            const auto outside = s.run(method, params);
            require(refusedWith(outside, ErrorCode::GrantDenied) && outside.events.empty(), what + " outside the scope is denied: " + why(outside));
            params["scope"] = {{"projects", 5}};
            require(refusedWith(s.run(method, params), ErrorCode::Validation), what + " refuses a malformed scope");
            params["scope"] = {{"projects", "*"}};
            // A document of another owner does not exist for this user (D2).
            params["id"] = s.id(std::string(kind) + "-other-owner");
            require(refusedWith(s.run(method, params), ErrorCode::NotFound), what + " does not find the row of another owner");
            params.erase("id");
            require(refusedWith(s.run(method, params), ErrorCode::Validation), what + " needs an id");
            params["id"] = inB;
            if (std::string(method) != kCreate) {
                for (const Json& version : {Json(0), Json(1.5), Json("1"), Json(nullptr)}) {
                    params["version"] = version;
                    require(refusedWith(s.run(method, params), ErrorCode::Validation), what + " refuses the version " + version.dump());
                }
            }
            params["version"] = 1;
            params["kind"] = "everything";
            require(refusedWith(s.run(method, params), ErrorCode::Validation), what + " refuses an unknown kind");
            // A kind with no version table.
            params["kind"] = "script";
            require(refusedWith(s.run(method, params), ErrorCode::Unsupported), what + " serves no kind without versions");
        }
        require(versionsOf(s, kind, inB).size() == 1 && column(s, kind, inB, "updated_at") == before, std::string(kind) + ": a refused request changes nothing");
        // A version of another owner in the document of this one is no version of this user.
        const std::string versions = tablesOf(kind).versions;
        require(server::savesql::exec(s.db.get(), ("UPDATE " + versions + " SET user_id = '2' WHERE " + tablesOf(kind).column + " = '" + inB + "'").c_str()), "the owner of the version");
        for (const auto& [method, extra] : requests) {
            if (std::string(method) == kCreate) continue;
            Json params = extra;
            params["kind"] = kind;
            params["id"] = inB;
            require(refusedWith(s.run(method, params), ErrorCode::NotFound), std::string(kind) + " " + method + " reads the versions of its owner only");
        }
        require(server::savesql::exec(s.db.get(), ("UPDATE " + versions + " SET user_id = '1' WHERE " + tablesOf(kind).column + " = '" + inB + "'").c_str()), "the owner is back");
        // Inside the scope, and by the 12-character prefix every agent-facing boundary takes.
        const auto got = ok(s.run(kGet, {{"kind", kind}, {"id", inB.substr(0, 12)}, {"version", 1}, {"scope", {{"projects", {s.project("b")}}}}}), "a get by a short id");
        const Json version = Json::parse(got.payload);
        require(version.at("name") == "In b" && version.at(tablesOf(kind).column) == Json(inB) && version.at(tablesOf(kind).content).is_object() &&
                version.at("created_at").is_string() && version.at("id").is_string(), std::string(kind) + ": one version has its row and its content: " + got.payload);
        require(refusedWith(s.run(kGet, {{"kind", kind}, {"id", inB.substr(0, 11)}, {"version", 1}}), ErrorCode::NotFound), "a shorter prefix names no document");
        // The route of a workflow names the row of a delete by its id.
        const auto removed = ok(s.run(kDelete, {{"kind", kind}, {"id", inB}, {"versionId", version.at("id")}}), "a delete by the id of the row");
        require(removed.result == Json({{"deletedVersion", 1}}) && versionsOf(s, kind, inB).empty(), "the version is gone");
        require(refusedWith(s.run(kDelete, {{"kind", kind}, {"id", inB}, {"versionId", version.at("id")}}), ErrorCode::NotFound), "a row id with no version");
        // A number is never used twice while a newer version exists, and the first follows an empty history.
        require(ok(s.run(kCreate, {{"kind", kind}, {"id", inB}}), "a version after the delete").result.at("version").at("version") == 1, "the first version number");
    }
    for (const auto& [method, extra] : requests) {
        require(refusedWith(s.run(method, Json::array()), ErrorCode::Validation), std::string(method) + " needs an object of params");
    }
    s.close();
}

// An application version is a release: the daemon reads it and writes none.
void applicationReleases() {
    Store s = seed("document-versions-application");
    const std::string id = s.id("application-releases");
    const Json release = Json::parse(ok(s.run(kGet, {{"kind", "application"}, {"id", id}, {"version", 2}}), "a release").payload);
    require(release.at("released") == true && release.at("document").is_object() && release.at("workflow_graphs").is_object() && release.at("capabilities").is_object(),
            "a release has its document, its graphs and its capabilities: " + release.dump());
    // A release with no user is a release of the owner's application, as documents.versions lists it.
    const std::string legacy = s.id("application-no-user");
    require(Json::parse(ok(s.run(kGet, {{"kind", "application"}, {"id", legacy}, {"version", 1}}), "a release with no user").payload).at("user_id").is_null(),
            "a release with no user is read");
    require(refusedWith(s.run(kGet, {{"kind", "application"}, {"id", s.id("application-other-owner")}, {"version", 1}}), ErrorCode::NotFound),
            "the release of another owner's application");
    const Json before = versionsOf(s, "application", id);
    for (const auto& [method, extra] : std::vector<std::pair<const char*, Json>>{
             {kCreate, Json::object()}, {kRename, {{"version", 1}, {"name", "x"}}}, {kDelete, {{"version", 1}}}, {kRestore, {{"version", 1}}}}) {
        Json params = extra;
        params["kind"] = "application";
        params["id"] = id;
        const auto outcome = s.run(method, params);
        require(refusedWith(outcome, ErrorCode::Unsupported) && outcome.events.empty(), std::string(method) + " writes no release: " + why(outcome));
    }
    require(versionsOf(s, "application", id) == before, "no release changed");
    s.close();
}

// A restore is a save: the kept revision, the writer, the event, the project file and the rules of the save.
void restoreIsASave() {
    Store s = seed("document-versions-restore");
    const std::string id = s.id("timeline-life");
    (void)ok(s.run(kCreate, {{"kind", "timeline"}, {"id", id}, {"name", "Empty"}}), "the first version");
    const Json edited = {{"document", {{"tracks", Json::array()}, {"clips", Json::array()}, {"markers", {{{"id", "m1"}, {"timeMs", 500}, {"label", "kept"}}}}}}, {"fps", 25}};
    const auto first = save(s, "timeline", id, edited);
    require(!first.error, "the save: " + (first.error ? first.error->message : ""));
    const std::size_t before = versionsOf(s, "timeline", id).size();
    const std::string base = column(s, "timeline", id, "updated_at");

    VersionRequest request{kRestore, "1", "ab" + std::string(30, '0'), {{"kind", "timeline"}, {"id", id}, {"version", 1}}};
    const auto restored = ok(server::versions::run(s.db.get(), s.context(), request), "the restore");
    const Json versions = versionsOf(s, "timeline", id);
    require(versions.size() == before + 1 && versions[0].at("name") == "Before restore to v1" && versions[0].at("save_type") == "restore" &&
            versions[0].at("fps") == 25 && versions[0].at("content").at("markers").size() == 1, "the replaced revision is the newest version: " + versions[0].dump());
    require(documentRow(s, "timeline", id).at("content").at("markers").empty() && documentRow(s, "timeline", id).at("fps") == 30, "the document holds the version");
    const std::string now = column(s, "timeline", id, "updated_at");
    require(now > base && restored.result.at("restoredVersion") == 1 && restored.result.at("revision").at("updatedAt") == Json(now) &&
            restored.result.at("projectId") == Json(s.project("a")) && restored.result.at("afterCommit").empty(), "the answer of the restore: " + restored.result.dump());
    require(column(s, "timeline", id, "last_writer_instance") == "1:" + request.editingInstance, "the restore records its writer, bound to the user");
    require(restored.events.size() == 1 && restored.events[0].kind == "timeline" && restored.events[0].id == id && restored.events[0].change == wire::Change::Updated &&
            restored.events[0].projectId == std::optional<std::string>(s.project("a")) && dt::revisionOf(restored.events[0]) == now, "the restore publishes the save's one event");
    // Phase 3 of the save: the project file holds the restored document.
    const fs::path file = s.folder("a") / column(s, "timeline", id, "file_path");
    require(fs::is_regular_file(file) && Json::parse(readFile(file)).at("document").at("markers").empty() &&
            wire::sha256Hex(readFile(file)) == column(s, "timeline", id, "file_hash"), "the project file is the restored document: " + file.string());

    // A version whose content fails the structure check of the save is refused, and nothing is kept.
    require(server::savesql::exec(s.db.get(), ("UPDATE timeline_sequence_versions SET document = '{\"tracks\":5}' WHERE timeline_id = '" + id + "' AND version = 1").c_str()),
            "a version with a bad document");
    const std::size_t count = versionsOf(s, "timeline", id).size();
    const auto invalid = s.run(kRestore, {{"kind", "timeline"}, {"id", id}, {"version", 1}});
    require(refusedWith(invalid, ErrorCode::Validation) && invalid.events.empty() && versionsOf(s, "timeline", id).size() == count &&
            column(s, "timeline", id, "updated_at") == now, "the structure check of the save applies: " + why(invalid));
    require(server::savesql::exec(s.db.get(), ("UPDATE timeline_sequence_versions SET document = 'not json' WHERE timeline_id = '" + id + "' AND version = 1").c_str()),
            "a version that is no JSON");
    require(refusedWith(s.run(kRestore, {{"kind", "timeline"}, {"id", id}, {"version", 1}}), ErrorCode::Corrupt) &&
            refusedWith(s.run(kGet, {{"kind", "timeline"}, {"id", id}, {"version", 1}}), ErrorCode::Corrupt), "a version that does not parse is corrupt");

    // The kept revision and the write are one transaction: an SQL error leaves both undone.
    const std::string flow = s.id("workflow-life");
    (void)ok(s.run(kCreate, {{"kind", "workflow"}, {"id", flow}}), "a workflow version");
    const std::string flowBase = column(s, "workflow", flow, "updated_at");
    require(server::savesql::exec(s.db.get(), "CREATE TRIGGER refuse_flow BEFORE UPDATE ON nodetool_workflows BEGIN SELECT RAISE(ABORT, 'no row'); END"), "the trigger");
    const auto failed = s.run(kRestore, {{"kind", "workflow"}, {"id", flow}, {"version", 1}});
    require(failed.error.has_value() && failed.events.empty() && versionsOf(s, "workflow", flow).size() == 1 && column(s, "workflow", flow, "updated_at") == flowBase,
            "a restore that is not written keeps no version: " + why(failed));
    require(server::savesql::exec(s.db.get(), "DROP TRIGGER refuse_flow; CREATE TRIGGER refuse_kept BEFORE INSERT ON nodetool_workflow_versions "
                                              "BEGIN SELECT RAISE(ABORT, 'no room'); END"), "the second trigger");
    const auto unkept = s.run(kRestore, {{"kind", "workflow"}, {"id", flow}, {"version", 1}});
    require(refusedWith(unkept, ErrorCode::Internal) && column(s, "workflow", flow, "updated_at") == flowBase, "a revision that is not kept is not replaced: " + why(unkept));
    require(refusedWith(s.run(kCreate, {{"kind", "workflow"}, {"id", flow}}), ErrorCode::Internal), "createVersion answers the SQL error");
    require(server::savesql::exec(s.db.get(), "DROP TRIGGER refuse_kept"), "the trigger is gone");
    // The kept revision of a workflow is a checkpoint with the label as its description.
    (void)ok(s.run(kRestore, {{"kind", "workflow"}, {"id", flow}, {"version", 1}}), "the restore of a workflow");
    const Json kept = versionsOf(s, "workflow", flow)[0];
    require(kept.at("save_type") == "checkpoint" && kept.at("description") == "Before restore to v1", "the kept revision of a workflow: " + kept.dump());
    s.close();
}

// The methods on the wire, through the daemon and the client functions.
void onTheWire() {
    Store s = seed("document-versions-wire", false);
    const std::string id = s.id("timeline-life");
    const auto kind = documents::DocumentKind::Timeline;
    {
        auto client = connect(s.f.database);
        require(client->supports(kDocumentVersionsCapability) && client->supports(wire::capability::kDocumentsVersions), "the daemon lists documents.versions.v2");
        Watch watch;
        watch.attach(*client, "timeline", id);
        const Reply created = okValue(createDocumentVersion(*client, kind, id, "Mine").wait(), "createVersion");
        require(created.result.at("version").at("version") == 1 && created.result.at("version").at("name") == "Mine" &&
                created.result.at("version").at("save_type") == "manual", "the answer of the create: " + created.result.dump());
        const Reply renamed = okValue(renameDocumentVersion(*client, kind, id, 1, "Theirs").wait(), "renameVersion");
        require(renamed.result.at("version").at("name") == "Theirs", "the rename answers the version");
        const Json one = Json::parse(text(okValue(documentVersion(*client, kind, id.substr(0, 12), 1).wait(), "version")));
        require(one.at("name") == "Theirs" && one.at("document").at("tracks").is_array(), "one version is the payload: " + one.dump());
        const Json list = Json::parse(text(okValue(client->call("documents.versions", {{"kind", "timeline"}, {"id", id}}).wait(), "versions").payload));
        require(list.at("versions").size() == 1 && list.at("versions")[0].at("name") == "Theirs", "documents.versions lists what the methods wrote: " + list.dump());
        const Reply loaded = load(*client, id);
        const Reply restored = okValue(restoreDocumentVersion(*client, kind, id, 1).wait(), "restoreVersion");
        const std::string revision = restored.result.at("revision").at("updatedAt").get<std::string>();
        require(restored.result.at("restoredVersion") == 1 && revision > updatedAtOf(loaded), "the restore answers a new revision: " + restored.result.dump());
        const auto updated = [&](std::size_t count) {
            return waitFor([&] { watch.receiver->drain(); return watch.count(wire::Change::Updated) >= count; }, milliseconds(15000));
        };
        require(updated(1), "the restore publishes the document: " + watch.dump());
        wire::ChangeEvent last;
        for (const auto& event : *watch.events) if (event.change == wire::Change::Updated) last = event;
        require(dt::revisionOf(last) == revision && last.writerInstance == client->instanceId(),
                "the event has the revision and the writer of the restore: " + watch.dump());
        // A restore names its editing instance, as a save does.
        const std::string editor = hex32();
        const Reply again = okValue(restoreDocumentVersion(*client, kind, id, 1, editor).wait(), "a restore of an editing instance");
        require(updated(2), "the second restore publishes the document: " + watch.dump());
        for (const auto& event : *watch.events) if (event.change == wire::Change::Updated) last = event;
        require(last.writerInstance == editor, "the event names the editing instance: " + watch.dump());
        const auto badInstance = restoreDocumentVersion(*client, kind, id, 1, "editor").wait();
        require(!badInstance && badInstance.error().code == Errc::Invalid, "an editing instance that is no id is refused");
        require(updatedAtOf(load(*client, id)) == updatedAtOf(again), "a load answers the restored revision");
        const Reply removed = okValue(deleteDocumentVersion(*client, kind, id, 3).wait(), "deleteVersion");
        require(removed.result.at("deletedVersion") == 3, "the delete answers the number");
        // Refusals keep their code on the wire, and no method takes a payload.
        const auto missing = restoreDocumentVersion(*client, kind, id, 99).wait();
        require(!missing && missing.error().code == Errc::NotFound, "a version that does not exist");
        const auto release = client->call(kCreate, {{"kind", "application"}, {"id", s.id("application-releases")}}).wait();
        require(!release && release.error().code == Errc::Unsupported, "a release is not written");
        const auto extra = client->call(kCreate, {{"kind", "timeline"}, {"id", id}}, bytes("x")).wait();
        require(!extra && extra.error().code == Errc::Invalid, "a version method takes no payload");
        (void)watch.settle();
        require(watch.count(wire::Change::Updated) == 2, "version edits publish no document event: " + watch.dump());
        close(client);
    }
    stopDaemon(s.f.database);
    s.close();
}

// A session with an app manifest: the grant of each method, and the project of the session.
void grantsOnTheWire() {
    Store s = seed("document-versions-grants", false);
    const std::string inA = s.id("timeline-life");
    const std::string inB = s.id("timeline-in-b");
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
    const auto ask = [](Raw& raw, const char* method, Json params) { return raw.response(raw.request(method, std::move(params), "")); };
    const std::vector<std::pair<const char*, Json>> writes{
        {kCreate, Json::object()}, {kRename, {{"version", 1}, {"name", "x"}}}, {kRestore, {{"version", 1}}}, {kDelete, {{"version", 1}}}};
    {
        // The daemon starts with the first trusted session.
        auto trusted = connect(s.f.database);
        Raw writer = mini("writer", {{"projects", "session"}, {"documents", {{"read", {"timeline"}}, {"write", {"timeline"}}}}}, s.project("a"));
        require(ask(writer, kCreate, {{"kind", "timeline"}, {"id", inA}}).ok() && ask(writer, kGet, {{"kind", "timeline"}, {"id", inA}, {"version", 1}}).ok() &&
                ask(writer, kRestore, {{"kind", "timeline"}, {"id", inA}, {"version", 1}}).ok(), "the granted session creates, reads and restores in its project");
        std::vector<std::pair<const char*, Json>> all = writes;
        all.emplace_back(kGet, Json{{"version", 1}});
        for (const auto& [method, extra] : all) {
            Json params = extra;
            params["kind"] = "timeline";
            params["id"] = inB;
            // A scope the client sends is replaced by the scope of the session.
            params["scope"] = {{"projects", "*"}};
            require(dt::refusedWith(ask(writer, method, params), ErrorCode::GrantDenied), std::string(method) + " outside the project of the session is denied");
            // The grant names the kind.
            params["kind"] = "workflow";
            params["id"] = s.id("workflow-life");
            require(dt::refusedWith(ask(writer, method, params), ErrorCode::GrantDenied), std::string(method) + " needs the grant of the kind");
        }
        Raw reader = mini("reader", {{"projects", "session"}, {"documents", {{"read", {"timeline"}}}}}, s.project("a"));
        require(ask(reader, kGet, {{"kind", "timeline"}, {"id", inA}, {"version", 1}}).ok(), "documents.read reads one version");
        for (const auto& [method, extra] : writes) {
            Json params = extra;
            params["kind"] = "timeline";
            params["id"] = inA;
            require(dt::refusedWith(ask(reader, method, params), ErrorCode::GrantDenied), std::string(method) + " needs documents.write");
        }
        close(trusted);
    }
    stopDaemon(s.f.database);
    s.close();
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"golden", golden}, {"rename", renameVersions}, {"params-scope-and-owner", paramsScopeAndOwner},
                                 {"application-releases", applicationReleases}, {"restore-is-a-save", restoreIsASave}, {"wire", onTheWire},
                                 {"grants-on-the-wire", grantsOnTheWire}});
} catch (...) {
    return EXIT_FAILURE;
}
