#include "lifecycle_store.h"

#include "gap_files.h"
#include "read_store.h"
#include "save_files.h"
#include "save_json.h"
#include "save_kinds.h"
#include "trigger_store.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <nodetool/protocol/generated/application_validators.h>
#include <nodetool/protocol/generated/jsscript_validators.h>

#include <algorithm>
#include <cmath>
#include <fstream>
#include <sstream>
#include <utility>

namespace nodetool::daemon::server {
namespace {

namespace fs = std::filesystem;
using savejson::Ordered;
using savekinds::Kind;
using savekinds::KindInfo;
using savesql::Cell;
using store::Json;
using store::Refusal;
using store::Row;
using store::Scope;
using store::Statement;
using wire::ErrorCode;

using Columns = std::vector<std::pair<std::string, Cell>>;

std::string text(const Row& row, std::string_view column) { return savesql::textOf(row, column); }

// A string member of the body, or nullopt when it is absent, null or not a string.
std::optional<std::string> member(const Ordered& body, const char* key) {
    const auto it = body.find(key);
    if (it == body.end() || !it->is_string()) return std::nullopt;
    return it->get<std::string>();
}
Cell textOrNull(const Ordered& body, const char* key) {
    auto value = member(body, key);
    return value ? Cell(std::move(*value)) : Cell(nullptr);
}
// JSON.stringify of a member, or NULL when it is absent or null.
Cell jsonOrNull(const Ordered& body, const char* key) {
    const auto it = body.find(key);
    return it == body.end() || it->is_null() ? Cell(nullptr) : Cell(savejson::stringify(*it));
}
Cell numberOr(const Ordered& body, const char* key, std::int64_t fallback) {
    const auto it = body.find(key);
    if (it == body.end() || !it->is_number()) return fallback;
    const double value = it->get<double>();
    return std::floor(value) == value ? Cell(static_cast<std::int64_t>(value)) : Cell(value);
}

// INSERT ... ON CONFLICT DO NOTHING. True: the row was inserted.
bool insert(sqlite3* db, std::string_view table, const Columns& columns) {
    std::string names;
    std::string marks;
    for (const auto& [name, value] : columns) {
        names += (names.empty() ? "" : ", ") + name;
        marks += marks.empty() ? "?" : ", ?";
    }
    Statement statement(db, "INSERT INTO " + std::string(table) + " (" + names + ") VALUES (" + marks + ") ON CONFLICT DO NOTHING");
    for (const auto& [name, value] : columns) statement.cell(value);
    return statement.done() && sqlite3_changes(db) > 0;
}

// The project a row is inserted in belongs to the owner and is not deleted (insertNew of the models).
// The lane answers a script with NotFound and every other kind with Internal, and so does this.
void requireProject(sqlite3* db, const std::string& userId, const std::string& projectId, Kind kind) {
    // An application names its project with no check, as the model inserts it.
    if (kind == Kind::Application) return;
    const ErrorCode code = kind == Kind::Script ? ErrorCode::NotFound : ErrorCode::Internal;
    if (projectId == "default") {
        // A timeline and a sketch are never loose.
        if (kind == Kind::Timeline || kind == Kind::Sketch) throw store::refuse(code, "Project not found");
        return;
    }
    Statement query(db, "SELECT deleted_at FROM projects WHERE id = ? AND user_id = ?");
    if (!query.text(projectId).text(userId).row()) throw store::refuse(code, "Project not found");
    if (savesql::optionalText(query.all(), "deleted_at")) throw store::refuse(code, "Project has been deleted");
}

// The id of the owner's Personal project. The row is made when it is missing (Project.ensurePersonal).
std::string ensurePersonal(sqlite3* db, const std::string& userId) {
    {
        Statement query(db, "SELECT id FROM projects WHERE user_id = ? AND kind = 'personal' ORDER BY created_at LIMIT 1");
        if (query.text(userId).row()) return text(query.all(), "id");
    }
    const std::string now = store::nowIso();
    const std::string id = "personal:" + userId;
    (void)insert(db, "projects", {{"id", id}, {"user_id", userId}, {"name", std::string("Personal")}, {"kind", std::string("personal")},
                                  {"created_at", now}, {"updated_at", now}});
    return id;
}

// One statement of a write, with its values. An SQL error refuses the write, and the open transaction rolls back.
void execute(sqlite3* db, const std::string& sql, std::initializer_list<std::string> values = {}) {
    Statement statement(db, sql);
    for (const auto& value : values) statement.text(value);
    if (!statement.done()) throw store::refuse(ErrorCode::Internal, std::string("a statement of the write failed: ") + sqlite3_errmsg(db));
}

// Project.migrateToPersonal of the models: the owner's loose rows go to the Personal project. Answers its id.
std::string migrateToPersonal(sqlite3* db, const std::string& userId) {
    const std::string personal = ensurePersonal(db, userId);
    const std::string loose = "(project_id IS NULL OR project_id = '' OR project_id = 'default')";
    // A thread that a project names as its own goes to that project, the oldest first.
    execute(db, "UPDATE nodetool_threads SET project_id = (SELECT p.id FROM projects p WHERE p.thread_id = nodetool_threads.id "
            "AND p.user_id = nodetool_threads.user_id ORDER BY p.created_at, p.id LIMIT 1) WHERE user_id = ? AND " + loose +
            " AND EXISTS (SELECT 1 FROM projects p WHERE p.thread_id = nodetool_threads.id AND p.user_id = nodetool_threads.user_id)", {userId});
    // A run of a workflow in a project goes to that project.
    execute(db, "UPDATE nodetool_jobs SET project_id = (SELECT w.project_id FROM nodetool_workflows w WHERE w.id = nodetool_jobs.workflow_id "
            "AND w.user_id = nodetool_jobs.user_id) WHERE user_id = ? AND " + loose +
            " AND EXISTS (SELECT 1 FROM nodetool_workflows w WHERE w.id = nodetool_jobs.workflow_id AND w.user_id = nodetool_jobs.user_id "
            "AND w.project_id <> 'default')", {userId});
    for (const char* table : {"storyboards", "scripts", "timeline_sequences", "image_documents", "applications", "js_scripts", "nodetool_assets",
                              "nodetool_workflows", "nodetool_threads", "nodetool_jobs", "nodetool_workspaces", "nodetool_predictions"}) {
        // The library index files each item under the project of its row.
        execute(db, std::string("UPDATE nodetool_search_items SET project_id = ?1 WHERE user_id = ?2 AND ") + loose +
                " AND resource_id IN (SELECT id FROM " + table + " WHERE user_id = ?2 AND " + loose + ")", {personal, userId});
        execute(db, std::string("UPDATE ") + table + " SET project_id = ? WHERE user_id = ? AND " + loose, {personal, userId});
    }
    return personal;
}

// The end of the last clip (clipsDurationMs of lifecycle.ts).
Cell clipsDuration(const Ordered& document) {
    double end = 0;
    const auto clips = document.find("clips");
    if (clips != document.end() && clips->is_array()) {
        for (const auto& clip : *clips) {
            const auto number = [&](const char* key) {
                return clip.is_object() && clip.contains(key) && clip[key].is_number() ? clip[key].get<double>() : 0.0;
            };
            end = std::max(end, number("startMs") + number("durationMs"));
        }
    }
    return std::floor(end) == end ? Cell(static_cast<std::int64_t>(end)) : Cell(end);
}

void requireArrays(const Ordered& document, std::initializer_list<const char*> keys, const std::string& message) {
    for (const char* key : keys) {
        // The model throws a plain error here, which the lane answers with Internal. The row is not written.
        if (!document.is_object() || !document.contains(key) || !document[key].is_array()) throw store::refuse(ErrorCode::Internal, message);
    }
}

// The stored document of a create: the body's, or `fallback`.
Ordered documentOf(const Ordered& body, Ordered fallback) {
    const auto it = body.find("document");
    return it == body.end() || it->is_null() ? std::move(fallback) : Ordered(*it);
}

// emptySketch of lifecycle.ts.
// A size or colour the body does not name is absent, as an undefined field of the TypeScript object is.
Ordered emptySketch(const Ordered& body, const std::string& now) {
    const auto sent = [&](const char* key) { return body.contains(key) && !body[key].is_null(); };
    const std::string layer = transport::randomHex32();
    Ordered sketch = Ordered::object();
    sketch["version"] = 3;
    sketch["canvas"] = Ordered::object();
    for (const char* key : {"width", "height", "backgroundColor"}) {
        if (sent(key)) sketch["canvas"][key] = body[key];
    }
    Ordered first = Ordered{{"id", layer}, {"name", "Layer 1"}, {"type", "raster"}, {"visible", true}, {"opacity", 1}, {"locked", false},
                            {"alphaLock", false}, {"blendMode", "normal"}, {"data", nullptr}};
    first["transform"] = Ordered{{"x", 0}, {"y", 0}};
    first["contentBounds"] = Ordered{{"x", 0}, {"y", 0}};
    for (const char* key : {"width", "height"}) {
        if (sent(key)) first["contentBounds"][key] = body[key];
    }
    first["effects"] = Ordered::array();
    sketch["layers"] = Ordered::array({first});
    sketch["activeLayerId"] = layer;
    sketch["maskLayerId"] = nullptr;
    sketch["activeTool"] = "brush";
    sketch["viewport"] = Ordered{{"zoom", 1}, {"pan", Ordered{{"x", 0}, {"y", 0}}}};
    sketch["history"] = Ordered::array();
    sketch["historyIndex"] = -1;
    sketch["metadata"] = Ordered{{"createdAt", now}, {"updatedAt", now}};
    Ordered out = Ordered::object();
    out["sketch"] = std::move(sketch);
    out["layerBindings"] = Ordered::array();
    return out;
}

// emptyStoryboardDocument of the models.
Ordered emptyStoryboard() {
    Ordered out = Ordered::object();
    out["screenplay"] = nullptr;
    out["shots"] = Ordered::array();
    out["brief"] = "";
    out["style"] = "";
    out["entityIds"] = Ordered::array();
    out["aspectRatio"] = "16:9";
    out["setupStage"] = "done";
    out["genre"] = "";
    out["directorModel"] = nullptr;
    out["imageModel"] = nullptr;
    out["videoModel"] = nullptr;
    return out;
}

// The columns of the new row of `kind`. `projectId` is the project field of the body, when it names one.
Columns newRow(sqlite3* db, const KindInfo& kind, const std::string& userId, const std::string& id, const Ordered& body,
               const std::optional<std::string>& projectId) {
    const std::string now = store::nowIso();
    // Every write moves the revision forward, a create included (beforeSave of the models).
    const std::string updatedAt = store::nextIsoAfter(now);
    Columns row{{"id", id}, {"user_id", userId}, {"created_at", now}, {"updated_at", updatedAt}};
    std::string project = projectId.value_or("default");
    const auto name = member(body, "name");
    switch (kind.kind) {
    case Kind::Timeline: {
        if (!name) throw store::refuse(ErrorCode::Validation, "name is required");
        Ordered document = Ordered{{"tracks", Ordered::array()}, {"clips", Ordered::array()}, {"markers", Ordered::array()}};
        const bool sent = body.contains("document") && !body["document"].is_null();
        if (const auto templateId = member(body, "templateId")) {
            // The lineage names a timeline of the owner.
            const auto found = store::findOwned(db, std::string(kind.table), userId, *templateId);
            if (!found.row) throw store::refuse(ErrorCode::NotFound, std::string(kind.notFound));
            const Ordered stored = Ordered::parse(text(*found.row, "document"), nullptr, false);
            const bool versioned = stored.is_object() && stored.contains("workingColorSpaceVersion");
            if (sent) {
                document = body["document"];
            } else if (versioned) {
                document = Ordered::object();
                document["workingColorSpaceVersion"] = stored["workingColorSpaceVersion"];
                document["tracks"] = Ordered::array();
                document["clips"] = Ordered::array();
                document["markers"] = Ordered::array();
            }
            if (document.is_object() && (!document.contains("workingColorSpaceVersion") || document["workingColorSpaceVersion"].is_null())) {
                if (versioned) document["workingColorSpaceVersion"] = stored["workingColorSpaceVersion"];
                else document.erase("workingColorSpaceVersion");
            }
            if (document.is_object()) document["templateId"] = text(*found.row, "id");
        } else if (sent) {
            document = body["document"];
        }
        requireArrays(document, {"tracks", "clips", "markers"}, "document must contain tracks, clips, and markers arrays");
        row.insert(row.end(), {{"name", *name}, {"fps", numberOr(body, "fps", 30)}, {"width", numberOr(body, "width", 1920)},
                               {"height", numberOr(body, "height", 1080)},
                               {"duration_ms", sent ? clipsDuration(document) : Cell(std::int64_t{0})},
                               {"document", savejson::stringify(document)}, {"revision", std::int64_t{1}},
                               {"schema_version", savekinds::kDocumentSchemaVersion}});
        break;
    }
    case Kind::Sketch: {
        if (!name) throw store::refuse(ErrorCode::Validation, "name is required");
        const Cell width = numberOr(body, "width", 1024);
        const Cell height = numberOr(body, "height", 1024);
        const std::string background = member(body, "backgroundColor").value_or("#ffffff");
        const Ordered document = documentOf(body, emptySketch(body, now));
        if (!document.is_object() || !document.contains("sketch") || !document["sketch"].is_object()) {
            throw store::refuse(ErrorCode::Validation, "document must contain sketch and layerBindings");
        }
        requireArrays(document, {"layerBindings"}, "document must contain sketch and layerBindings");
        row.insert(row.end(), {{"name", *name}, {"width", width}, {"height", height}, {"background_color", background},
                               {"document", savejson::stringify(document)}, {"revision", std::int64_t{1}}});
        break;
    }
    case Kind::Storyboard: {
        const Ordered document = documentOf(body, emptyStoryboard());
        requireArrays(document, {"shots"}, "storyboard document must contain a shots array");
        row.insert(row.end(), {{"name", name.value_or("Untitled storyboard")}, {"document", savejson::stringify(document)},
                               {"revision", std::int64_t{1}}});
        break;
    }
    case Kind::Script: {
        // A script is never loose: it goes to the owner's Personal project. The create moved the other loose rows there before.
        const std::string personal = ensurePersonal(db, userId);
        if (store::isLoose(project)) project = personal;
        const Ordered document = documentOf(body, Ordered{{"cast", Ordered::array()}, {"sections", Ordered::array()}});
        requireArrays(document, {"sections", "cast"}, "script document must contain cast and sections arrays");
        row.insert(row.end(), {{"name", name.value_or("Untitled script")}, {"document", savejson::stringify(document)}});
        break;
    }
    case Kind::Workflow: {
        if (project == "personal:" + userId) (void)ensurePersonal(db, userId);
        if (!body.contains("graph") || !body["graph"].is_object()) throw store::refuse(ErrorCode::Validation, "graph is required");
        const auto tags = body.find("tags");
        row.insert(row.end(), {{"name", name.value_or("")}, {"tool_name", textOrNull(body, "tool_name")},
                               {"package_name", textOrNull(body, "package_name")}, {"path", textOrNull(body, "path")},
                               {"tags", tags != body.end() && tags->is_array() ? savejson::stringify(*tags) : std::string("[]")},
                               {"description", member(body, "description").value_or("")},
                               {"thumbnail", textOrNull(body, "thumbnail")}, {"thumbnail_url", textOrNull(body, "thumbnail_url")},
                               {"access", member(body, "access").value_or("private")},
                               {"graph", savejson::stringify(body["graph"])}, {"settings", jsonOrNull(body, "settings")},
                               {"run_mode", member(body, "run_mode").value_or("workflow")},
                               {"workspace_id", textOrNull(body, "workspace_id")}, {"html_app", textOrNull(body, "html_app")},
                               {"app_doc", jsonOrNull(body, "app_doc")}, {"schema_version", savekinds::kDocumentSchemaVersion}});
        break;
    }
    case Kind::JsScript: {
        Ordered document = Ordered{{"schemaVersion", 1}, {"description", ""}, {"code", ""}, {"inputs", Ordered::array()},
                                   {"outputs", Ordered::array()}, {"secrets", Ordered::array()}, {"timeoutSeconds", 30},
                                   {"tests", Ordered::array()}};
        if (body.contains("document") && !body["document"].is_null()) {
            // The structural check of the schema. The daemon runs no semantic check (daemon-native-store.md).
            const auto checked = protocol::jsscript::validate_jsScriptDocument(Json::parse(body["document"].dump()));
            if (!checked.success) throw store::refuse(ErrorCode::Validation, "INVALID_INPUT: the JS script document is not valid", {{"issues", checked.issuesJson()}});
            document = body["document"];
        }
        row.insert(row.end(), {{"name", name.value_or("Untitled script")}, {"document", savejson::stringify(document)}});
        break;
    }
    case Kind::Application: {
        if (!body.contains("document") || !body["document"].is_object()) throw store::refuse(ErrorCode::Validation, "INVALID_INPUT: document is required");
        const auto checked = protocol::application::validate_applicationDocument(Json::parse(body["document"].dump()));
        if (!checked.success) throw store::refuse(ErrorCode::Validation, "INVALID_INPUT: the application document is not valid", {{"issues", checked.issuesJson()}});
        row.insert(row.end(), {{"name", name.value_or("Untitled app")}, {"description", member(body, "description").value_or("")},
                               {"document", savejson::stringify(body["document"])}});
        break;
    }
    default: throw store::refuse(ErrorCode::Unsupported, "the daemon creates no " + std::string(kind.wireName), {{"capability", nullptr}});
    }
    requireProject(db, userId, project, kind.kind);
    row.emplace_back("project_id", project);
    return row;
}

wire::ChangeEvent eventOf(const KindInfo& kind, const std::string& userId, const Row& row, wire::Change change) {
    wire::ChangeEvent event;
    event.kind = std::string(kind.wireName);
    event.id = text(row, "id");
    event.projectId = store::answeredProject(userId, text(row, "project_id"));
    event.change = change;
    if (change != wire::Change::Deleted) {
        event.revision = wire::Revision{text(row, "updated_at"),
                                        kind.versioned ? std::optional<std::int64_t>(savesql::integerOf(row, "schema_version")) : std::nullopt};
    }
    event.ownerId = userId;
    return event;
}

savefiles::FileContext fileContext(sqlite3* db, const fs::path& database, const std::string& userId) {
    savefiles::FileContext context{db, database, userId, {}, {}};
    // The host authorizes the folders of the owner's workspace rows (D13).
    for (const std::string& folder : store::workspaceFolders(db, userId)) context.roots.push_back(wire::pathFromUtf8(folder));
    return context;
}

// The owner of the row with exactly this id, of any user: the id is the key of the table.
std::optional<std::string> ownerOf(sqlite3* db, const KindInfo& kind, const std::string& id) {
    Statement query(db, "SELECT user_id FROM " + std::string(kind.table) + " WHERE id = ?");
    if (!query.text(id).row()) return std::nullopt;
    return text(query.all(), "user_id");
}

std::optional<Row> ownRow(sqlite3* db, const KindInfo& kind, const std::string& userId, const std::string& id) {
    Statement query(db, "SELECT * FROM " + std::string(kind.table) + " WHERE id = ? AND user_id = ?");
    if (!query.text(id).text(userId).row()) return std::nullopt;
    return query.all();
}

LifecycleOutcome create(sqlite3* db, const fs::path& database, const KindInfo& kind, const LifecycleRequest& request, const Ordered& input,
                        const Scope& scope, const lifecycle::BeforeCommit& beforeCommit) {
    const std::string& userId = request.userId;
    Ordered body = input;
    body.erase("scope");
    body.erase("kind");
    body.erase("editingInstance");
    // The scope covers each project the body names, in either spelling (inOneProjectField).
    const auto camel = member(body, "projectId");
    const auto snake = member(body, "project_id");
    const auto outsideScope = [] { return store::refuse(ErrorCode::GrantDenied, "The new document is in a project outside the granted scope"); };
    if (!camel && !snake && !scope.covers(userId, {})) throw outsideScope();
    for (const auto& named : {camel, snake}) if (named && !scope.covers(userId, *named)) throw outsideScope();
    const auto project = kind.kind == Kind::Workflow ? (snake ? snake : camel) : (camel ? camel : snake);
    std::string id = member(body, "id").value_or(transport::randomHex32());
    if (kind.kind == Kind::Application) {
        // normalizeApplicationId of the models: trimmed, printable, path-safe, at most 128 characters.
        const auto first = id.find_first_not_of(" \t\r\n");
        const auto last = id.find_last_not_of(" \t\r\n");
        id = first == std::string::npos ? std::string() : id.substr(first, last - first + 1);
        const auto plain = [](char c) { return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'); };
        const bool valid = !id.empty() && id.size() <= 128 && plain(id.front()) &&
                           std::all_of(id.begin(), id.end(), [&](char c) { return plain(c) || c == '.' || c == '_' || c == '-'; });
        if (!valid) throw store::refuse(ErrorCode::Validation, "Invalid application id");
    }

    if (kind.kind == Kind::Script) {
        // createScript of lifecycle.ts: the owner's loose rows go to the Personal project before the lookup
        // of the id, and they stay there when the create is refused. A stored script outside the scope is refused first.
        const auto stored = ownRow(db, kind, userId, id);
        if (stored && !scope.covers(userId, text(*stored, "project_id"))) {
            throw store::refuse(ErrorCode::GrantDenied, "Document " + id + " is in a project outside the granted scope");
        }
        savesql::Transaction transaction(db);
        if (!transaction.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");
        (void)migrateToPersonal(db, userId);
        if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, "the move to the Personal project did not commit");
    }

    LifecycleOutcome outcome;
    bool inserted = false;
    {
        savesql::Transaction transaction(db);
        if (!transaction.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");
        if (const auto owner = ownerOf(db, kind, id)) {
            // A repeated create answers the stored document. Another user's id is not found.
            if (*owner != userId) throw store::refuse(ErrorCode::NotFound, std::string(kind.notFound));
            const auto stored = ownRow(db, kind, userId, id);
            if (stored && !scope.covers(userId, text(*stored, "project_id"))) {
                throw store::refuse(ErrorCode::GrantDenied, "Document " + id + " is in a project outside the granted scope");
            }
        } else {
            inserted = insert(db, kind.table, newRow(db, kind, userId, id, body, project));
            if (!inserted) throw store::refuse(ErrorCode::Internal, "the " + std::string(kind.wireName) + " row was not inserted");
            // The new row is read as documents.load reads it before the commit, so no create stores a document that no read answers.
            try {
                (void)reads::document(db, userId, kind.wireName, id);
            } catch (Refusal& refusal) {
                // The lane answers a document that the model refuses with Internal, and so does this.
                throw store::refuse(ErrorCode::Internal, refusal.error.message);
            }
            if (kind.kind == Kind::Workflow) {
                if (const auto created = ownRow(db, kind, userId, id)) {
                    if (!triggers::syncWorkflowTriggers(db, userId, id, text(*created, "graph"))) {
                        throw store::refuse(ErrorCode::Internal, std::string("the workflow triggers were not synced: ") + sqlite3_errmsg(db));
                    }
                }
            }
        }
        if (beforeCommit) beforeCommit(db, id);
        if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, "the create did not commit");
    }
    // A project with no folder holds no file: the create passes and records nothing, as `saved` of the
    // server's file sync does. Only a save refuses a missing folder.
    const auto made = ownRow(db, kind, userId, id);
    if (inserted && made && store::folderOf(db, userId, text(*made, "project_id"))) {
        if (auto failure = savefiles::writeProjectFile(fileContext(db, database, userId), kind, id)) outcome.fileFailure = std::move(*failure);
    }
    const auto row = ownRow(db, kind, userId, id);
    if (!row) throw store::refuse(ErrorCode::NotFound, std::string(kind.notFound));
    outcome.payload = reads::document(db, userId, kind.wireName, id).dump();
    if (inserted) outcome.events.push_back(eventOf(kind, userId, *row, wire::Change::Created));
    return outcome;
}

std::optional<std::string> readFile(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    std::ostringstream out;
    out << in.rdbuf();
    return out.str();
}

// Removes the project file of a deleted document, unless the file is not of
// this format or names another document (DocumentFileSync.deleting).
void removeFile(const KindInfo& kind, const fs::path& folder, const std::string& key, const std::string& id) {
    if (key.empty() || key.front() == '/' || key.find('\\') != std::string::npos || key.find("..") != std::string::npos) return;
    const fs::path path = folder / wire::pathFromUtf8(key);
    if (!store::insideFolder(folder, path)) return;
    const auto content = readFile(path);
    if (!content) return;
    // A sketch file is a zip: its document text is what names the format and the id.
    const Ordered parsed = Ordered::parse(savefiles::documentText(kind, *content), nullptr, false);
    if (!parsed.is_object() || !parsed.contains("format") || parsed["format"] != Ordered(kind.format)) return;
    if (parsed.contains("id") && parsed["id"].is_string() && parsed["id"].get<std::string>() != id) return;
    gapfiles::removeFile(path);
}

void erase(sqlite3* db, const std::string& table, const std::string& where, std::initializer_list<std::string> values) {
    execute(db, "DELETE FROM " + table + " WHERE " + where, values);
}

// eraseRunTraceParentForModelDeletion of the models: the content of every trace that names the
// document as a parent expires, so no captured run content outlives the document.
void eraseRunTraces(sqlite3* db, const std::string& parentKind, const std::string& id) {
    std::vector<std::pair<std::string, std::string>> traces;
    {
        Statement query(db, "SELECT DISTINCT trace_id, user_id FROM nodetool_run_traces t WHERE EXISTS (SELECT 1 FROM json_each(t.parents) AS p "
                            "WHERE json_extract(p.value, '$.kind') = ? AND json_extract(p.value, '$.id') = ?)");
        query.text(parentKind).text(id);
        while (query.row()) {
            const Row row = query.all();
            traces.emplace_back(text(row, "trace_id"), text(row, "user_id"));
        }
        store::requireOk(db, query, "the read of the run traces");
    }
    for (const auto& [trace, owner] : traces) {
        std::string root;
        std::int64_t cursor = 0;
        {
            Statement query(db, "SELECT id, next_cursor FROM nodetool_run_traces WHERE trace_id = ? AND user_id = ? AND parent_run_id IS NULL");
            if (!query.text(trace).text(owner).row()) {
                store::requireOk(db, query, "the read of a run trace");
                continue;
            }
            const Row row = query.all();
            root = text(row, "id");
            cursor = savesql::integerOf(row, "next_cursor");
        }
        execute(db, "UPDATE nodetool_run_traces SET content_expired = 1 WHERE trace_id = ? AND user_id = ?", {trace, owner});
        std::vector<std::string> spans;
        {
            Statement query(db, "SELECT id FROM nodetool_run_spans WHERE trace_id = ? AND user_id = ? ORDER BY cursor ASC");
            query.text(trace).text(owner);
            while (query.row()) spans.push_back(text(query.all(), "id"));
            store::requireOk(db, query, "the read of the run spans");
        }
        // Each span gets a new cursor, so a reader that follows the trace sees the expiry.
        for (const auto& span : spans) {
            execute(db, "UPDATE nodetool_run_spans SET content = NULL, content_expired = 1, cursor = CAST(? AS integer) WHERE id = ?",
                {std::to_string(++cursor), span});
        }
        execute(db, "UPDATE nodetool_run_traces SET next_cursor = CAST(? AS integer) WHERE id = ?", {std::to_string(cursor), root});
        execute(db, "UPDATE application_invocations SET snapshot = NULL, inputs = NULL, outputs = NULL, documents = NULL, content_expired = 1 "
                "WHERE user_id = ?2 AND id IN (SELECT source_id FROM nodetool_run_traces WHERE trace_id = ?1 AND kind = 'app' AND user_id = ?2)",
            {trace, owner});
    }
}

LifecycleOutcome remove(sqlite3* db, const fs::path& database, const KindInfo& kind, const LifecycleRequest& request, const Ordered& input,
                        const Scope& scope) {
    const std::string& userId = request.userId;
    const auto asked = member(input, "id");
    if (!asked || asked->empty()) throw store::refuse(ErrorCode::Validation, "id is required");
    auto found = store::findOwned(db, std::string(kind.table), userId, *asked);
    if (found.refusal) throw Refusal(std::move(found.refusal->error));
    if (!found.row) throw store::refuse(ErrorCode::NotFound, std::string(kind.notFound));
    const Row row = std::move(*found.row);
    const std::string id = text(row, "id");
    if (!scope.covers(userId, text(row, "project_id"))) {
        throw store::refuse(ErrorCode::GrantDenied, "Document " + *asked + " is in a project outside the granted scope");
    }
    // The file goes under the same folder lock as the row, so a reconcile
    // cannot find the file without its row and import it again.
    const auto filePath = savesql::optionalText(row, "file_path");
    const auto project = filePath ? store::folderOf(db, userId, text(row, "project_id")) : std::nullopt;
    std::optional<savefiles::FolderLock> lock;
    if (project) {
        lock.emplace(database, userId, project->projectId, std::chrono::steady_clock::now() + std::chrono::seconds(30));
        if (!lock->held()) throw store::refuse(ErrorCode::Busy, "The project folder is busy in another NodeTool process");
    }
    {
        savesql::Transaction transaction(db);
        if (!transaction.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");
        const std::string type(kind.name);
        if (kind.kind == Kind::Workflow) eraseRunTraces(db, "workflow", id);
        if (kind.kind == Kind::Application) {
            eraseRunTraces(db, "app", id);
            for (const char* table : {"app_instances", "application_versions", "application_invocations", "application_budgets", "application_deployments"}) {
                erase(db, table, "application_id = ?", {id});
            }
        }
        if (kind.kind == Kind::JsScript) erase(db, "js_script_versions", "js_script_id = ?", {id});
        if (kind.kind == Kind::Workflow) {
            erase(db, "nodetool_workflow_versions", "workflow_id = ?", {id});
            erase(db, "nodetool_workflow_collaborators", "workflow_id = ?", {id});
            erase(db, "nodetool_workflow_shares", "workflow_id = ?", {id});
            // No foreign key ties a registration to its workflow.
            erase(db, "trigger_registrations", "workflow_id = ?", {id});
        } else {
            if (kind.kind == Kind::Timeline) erase(db, "timeline_sequence_versions", "timeline_id = ?", {id});
            if (kind.kind == Kind::Sketch) erase(db, "image_document_versions", "image_document_id = ?", {id});
            erase(db, "nodetool_document_collaborators", "document_type = ? AND document_id = ?", {type, id});
            erase(db, "nodetool_document_shares", "document_type = ? AND document_id = ?", {type, id});
        }
        erase(db, "nodetool_share_role_limits", "document_type = ? AND document_id = ?", {type, id});
        // D1: no reference set outlives its document.
        erase(db, "nodetool_document_refs", "document_type = ? AND document_id = ?", {type, id});
        erase(db, "nodetool_document_ref_sets", "document_type = ? AND document_id = ?", {type, id});
        erase(db, "nodetool_document_admitted_files", "document_type = ? AND document_id = ?", {type, id});
        // Save results are never kept.
        erase(db, "document_mutations", "kind = ? AND document_id = ?", {type, id});
        erase(db, std::string(kind.table), "id = ? AND user_id = ?", {id, userId});
        if (sqlite3_changes(db) == 0) throw store::refuse(ErrorCode::NotFound, std::string(kind.notFound));
        if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, "the remove did not commit");
    }
    if (project) removeFile(kind, project->folder, *filePath, id);
    LifecycleOutcome outcome;
    outcome.events.push_back(eventOf(kind, userId, row, wire::Change::Deleted));
    return outcome;
}

} // namespace

namespace lifecycle {

std::string ensurePersonal(sqlite3* db, const std::string& userId) { return server::ensurePersonal(db, userId); }
void eraseRunTraces(sqlite3* db, const std::string& parentKind, const std::string& id) { server::eraseRunTraces(db, parentKind, id); }

LifecycleOutcome run(sqlite3* db, const fs::path& database, const LifecycleRequest& request, const BeforeCommit& beforeCommit) {
    try {
        const KindInfo* kind = savekinds::findKind(request.kind);
        if (kind == nullptr || store::documentTable(request.kind).empty()) {
            throw store::refuse(ErrorCode::Validation, "unknown document kind " + request.kind);
        }
        const Ordered input = request.input.empty() ? Ordered::object() : Ordered::parse(request.input, nullptr, false);
        if (!input.is_object()) throw store::refuse(ErrorCode::Validation, "the input is not a JSON object");
        const Scope scope = Scope::of(Json::parse(request.input.empty() ? "{}" : request.input, nullptr, false));
        if (!scope.valid) throw store::invalidScope();
        return request.create ? create(db, database, *kind, request, input, scope, beforeCommit)
                              : remove(db, database, *kind, request, input, scope);
    } catch (Refusal& refusal) {
        LifecycleOutcome outcome;
        outcome.error = std::move(refusal.error);
        return outcome;
    } catch (const nlohmann::json::exception& error) {
        LifecycleOutcome outcome;
        outcome.error = wire::WireError::make(ErrorCode::Internal, std::string("the write failed: ") + error.what());
        return outcome;
    }
}

} // namespace lifecycle

Result<std::unique_ptr<LifecycleStore>> LifecycleStore::open(const fs::path& database) {
    std::string error;
    store::Db db = store::openDb(database, false, &error);
    if (!db) return Error{Errc::Internal, "the lifecycle store cannot open the database: " + error, {}};
    (void)sqlite3_busy_timeout(db.get(), 30000);
    (void)savesql::exec(db.get(), "PRAGMA journal_mode = WAL");
    (void)savesql::exec(db.get(), "PRAGMA synchronous = NORMAL");
    return std::make_unique<LifecycleStore>(database, std::make_unique<store::Worker>(std::move(db)));
}

LifecycleStore::LifecycleStore(fs::path database, std::unique_ptr<store::Worker> worker)
    : m_database(std::move(database)), m_worker(std::move(worker)) {}

void LifecycleStore::submit(LifecycleRequest request, std::function<void(LifecycleOutcome)> done) {
    // The closure holds values only: the worker gives it the write connection.
    m_worker->post([database = m_database, request = std::move(request), done = std::move(done)](sqlite3* db) {
        done(lifecycle::run(db, database, request));
    });
}

ShutdownStatus LifecycleStore::shutdown(std::chrono::steady_clock::time_point deadline) { return m_worker->shutdown(deadline); }

} // namespace nodetool::daemon::server
