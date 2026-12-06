#include "read_store.h"

#include "nodetool/daemon/wire/paths.h"

#include <nodetool/protocol/generated/application_validators.h>
#include <nodetool/protocol/generated/jsscript_validators.h>
#include <nodetool/protocol/generated/scripts_validators.h>
#include <nodetool/protocol/generated/storyboards_validators.h>
#include <nodetool/protocol/generated/workflows_validators.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <set>
#include <utility>

namespace nodetool::daemon::server {
namespace {

using store::Json;
using store::Refusal;
using store::Row;
using store::Scope;
using store::Statement;
using wire::ErrorCode;

// One row kind of the read catalogue. Static data.
struct Kind {
    std::string_view prefix;   // of the procedure names
    std::string_view table;
    std::string_view what;     // in the refusal of a get
    std::string_view many;     // in the refusal of a list
    std::string_view listKey;  // the project field of a list query
};

constexpr std::array<Kind, 10> kKinds{{
    {"assets", "nodetool_assets", "asset", "assets", "project_id"},
    {"workflows", "nodetool_workflows", "workflow", "workflows", "project_id"},
    {"jobs", "nodetool_jobs", "job", "jobs", "project_id"},
    {"threads", "nodetool_threads", "thread", "threads", "project_id"},
    {"messages", "nodetool_messages", "message", "messages", ""},
    {"projects", "projects", "project", "projects", ""},
    {"scripts", "scripts", "script", "scripts", "projectId"},
    {"storyboards", "storyboards", "storyboard", "storyboards", "projectId"},
    {"imageDocuments", "image_documents", "image document", "image documents", "projectId"},
    {"timelines", "timeline_sequences", "timeline", "timelines", "projectId"},
}};

const Kind* kindOf(std::string_view prefix) noexcept {
    for (const Kind& kind : kKinds) if (kind.prefix == prefix) return &kind;
    return nullptr;
}

// The document kinds with no rows.* procedures: documents.load and versions.list read them.
constexpr std::array<Kind, 2> kDocumentKinds{{
    {"jsScripts", "js_scripts", "JS script", "JS scripts", "projectId"},
    {"applications", "applications", "application", "applications", "projectId"},
}};

// The row kind of a document kind of the wire. Null: no such document kind.
const Kind* documentKind(std::string_view kind) noexcept;

// The row kind that holds a document kind of the wire.
std::string_view documentPrefix(std::string_view kind) noexcept {
    static constexpr std::array<std::pair<std::string_view, std::string_view>, 6> kPrefixes{{
        {"workflow", "workflows"}, {"script", "scripts"}, {"storyboard", "storyboards"},
        {"image_document", "imageDocuments"}, {"sketch", "imageDocuments"}, {"timeline", "timelines"}}};
    for (const auto& [name, prefix] : kPrefixes) if (name == kind) return prefix;
    return {};
}

const Kind* documentKind(std::string_view kind) noexcept {
    if (kind == "jsscript") return &kDocumentKinds[0];
    if (kind == "application") return &kDocumentKinds[1];
    return kindOf(documentPrefix(kind));
}

std::string text(const Row& row, std::string_view column) { return savesql::textOf(row, column); }

Json orNull(const Row& row, std::string_view column) { return store::cellJson(savesql::cellOf(row, column)); }

Refusal corrupt(const Kind& kind, const Row& row, const std::string& why) {
    return store::refuse(ErrorCode::Corrupt, std::string(kind.what) + " " + text(row, "id") + " is not readable: " + why);
}

// JSON.parse of a document column. A row whose text does not parse is corrupt.
Json documentOf(const Kind& kind, const Row& row) {
    Json document = Json::parse(text(row, "document"), nullptr, false);
    if (!document.is_object()) throw corrupt(kind, row, "its document is not a JSON object");
    return document;
}

void setIfPresent(Json& out, const char* key, const Row& row, std::string_view column) {
    if (auto value = savesql::optionalText(row, column)) out[key] = std::move(*value);
}

// ---- rows as the reads of document-services answer them ---------------------

Json assetOf(const Row& row) {
    Json out = store::rowJson(row, {"metadata"}, {"favorite"});
    // The model has no `type` field: the column is from an older schema.
    out.erase("type");
    out["project_id"] = store::answeredProject(text(row, "user_id"), text(row, "project_id"));
    if (out["content_type"].is_null()) out["content_type"] = "application/octet-stream";
    if (out["favorite"].is_null()) out["favorite"] = false;
    return out;
}

Json workflowOf(const Row& row) {
    Json out = store::rowJson(row, {"tags", "graph", "settings", "app_doc"}, {"receive_clipboard"});
    out["project_id"] = store::answeredProject(text(row, "user_id"), text(row, "project_id"));
    if (out["description"].is_null()) out["description"] = "";
    if (out["tags"].is_null()) out["tags"] = Json::array();
    if (out["graph"].is_null()) out["graph"] = {{"nodes", Json::array()}, {"edges", Json::array()}};
    if (out["run_mode"].is_null()) out["run_mode"] = "workflow";
    if (out["access"].is_null()) out["access"] = "private";
    return out;
}

Json jobOf(const Row& row, bool withOutputs) {
    Json outputs = nullptr;
    if (withOutputs) {
        const Json metadata = Json::parse(text(row, "metadata_json"), nullptr, false);
        if (metadata.is_object() && metadata.contains("outputs") && metadata["outputs"].is_object()) outputs = metadata["outputs"];
    }
    return {{"id", text(row, "id")},
            {"user_id", text(row, "user_id")},
            {"project_id", store::answeredProject(text(row, "user_id"), text(row, "project_id"))},
            {"job_type", "workflow"},
            {"status", savesql::optionalText(row, "status").value_or("scheduled")},
            {"name", text(row, "name")},
            {"workflow_id", orNull(row, "workflow_id")},
            {"started_at", orNull(row, "started_at")},
            {"finished_at", orNull(row, "finished_at")},
            {"error", orNull(row, "error")},
            {"cost", orNull(row, "cost")},
            {"outputs", std::move(outputs)}};
}

Json threadOf(const Row& row) {
    // The etag is over the columns of the row, with the project a read answers (computeEtag of the models).
    const Json columns = {{"id", text(row, "id")},
                          {"user_id", text(row, "user_id")},
                          {"workflow_id", orNull(row, "workflow_id")},
                          {"project_id", store::answeredProject(text(row, "user_id"), text(row, "project_id"))},
                          {"title", text(row, "title")},
                          {"kind", savesql::optionalText(row, "kind").value_or("chat")},
                          {"created_at", text(row, "created_at")},
                          {"updated_at", text(row, "updated_at")}};
    Json out = columns;
    // nlohmann::json keeps its keys sorted, as the sorted key list of the etag does.
    out["etag"] = wire::sha256Hex(columns.dump()).substr(0, 32);
    return out;
}

Json messageOf(const Row& row) {
    return store::rowJson(row,
                          {"content", "tool_calls", "input_files", "output_files", "graph", "tools", "collections", "media_generation",
                           "provider_session", "turn_context"},
                          {"agent_mode", "help_mode"});
}

Json projectOf(const Row& row) { return store::rowJson(row, {}); }

Json scriptOf(const Kind& kind, const Row& row) {
    Json document = documentOf(kind, row);
    if (!document.contains("cast") || document["cast"].is_null()) document["cast"] = Json::array();
    if (!document.contains("sections") || document["sections"].is_null()) document["sections"] = Json::array();
    Json out = {{"id", text(row, "id")},
                {"projectId", store::answeredProject(text(row, "user_id"), text(row, "project_id"))},
                {"name", text(row, "name")},
                {"document", std::move(document)},
                {"createdAt", text(row, "created_at")},
                {"updatedAt", text(row, "updated_at")}};
    setIfPresent(out, "timelineId", row, "timeline_id");
    setIfPresent(out, "storyboardId", row, "storyboard_id");
    auto checked = protocol::scripts::validate_scriptResponse(out);
    if (!checked.success || !checked.data) throw corrupt(kind, row, checked.issuesJson().dump());
    return std::move(*checked.data);
}

// Storyboard.toDocument of the models.
Json storyboardDocument(const Kind& kind, const Row& row) {
    Json document = documentOf(kind, row);
    const auto absent = [&](const char* key) { return !document.contains(key) || document[key].is_null(); };
    if (absent("entityIds")) document["entityIds"] = Json::array();
    if (absent("look_preset_ids")) document["look_preset_ids"] = Json::array();
    if (absent("setupStage")) document["setupStage"] = "done";
    if (absent("genre")) document["genre"] = "";
    if (document.contains("screenplay") && document["screenplay"].is_object()) {
        if (document.contains("shots")) document["screenplay"]["shots"] = document["shots"];
        else document["screenplay"].erase("shots");
    }
    // The cast holds every entity a shot names (boardEntityIdsWithShots).
    if (document["entityIds"].is_array() && document.contains("shots") && document["shots"].is_array()) {
        std::set<std::string> seen;
        for (const auto& id : document["entityIds"]) if (id.is_string()) seen.insert(id.get<std::string>());
        for (const auto& shot : document["shots"]) {
            if (!shot.is_object() || !shot.contains("entity_ids") || !shot["entity_ids"].is_array()) continue;
            for (const auto& id : shot["entity_ids"]) {
                if (id.is_string() && seen.insert(id.get<std::string>()).second) document["entityIds"].push_back(id);
            }
        }
    }
    return document;
}

Json storyboardOf(const Kind& kind, const Row& row) {
    Json out = {{"id", text(row, "id")},
                {"projectId", store::answeredProject(text(row, "user_id"), text(row, "project_id"))},
                {"name", text(row, "name")},
                {"document", storyboardDocument(kind, row)},
                {"createdAt", text(row, "created_at")},
                {"updatedAt", text(row, "updated_at")}};
    setIfPresent(out, "timelineId", row, "timeline_id");
    auto checked = protocol::storyboards::validate_storyboardResponse(out);
    if (!checked.success || !checked.data) throw corrupt(kind, row, checked.issuesJson().dump());
    return std::move(*checked.data);
}

Json sketchOf(const Kind& kind, const Row& row) {
    Json out = {{"id", text(row, "id")},
                {"projectId", store::answeredProject(text(row, "user_id"), text(row, "project_id"))},
                {"name", text(row, "name")},
                {"width", orNull(row, "width")},
                {"height", orNull(row, "height")},
                {"backgroundColor", orNull(row, "background_color")},
                {"document", documentOf(kind, row)},
                {"createdAt", text(row, "created_at")},
                {"updatedAt", text(row, "updated_at")}};
    setIfPresent(out, "workflowId", row, "workflow_id");
    setIfPresent(out, "thumbnailAssetId", row, "thumbnail_asset_id");
    return out;
}

// TimelineSequence.toTimelineSequence of the models.
Json timelineOf(const Kind& kind, const Row& row) {
    const Json document = documentOf(kind, row);
    if (document.contains("workingColorSpaceVersion")) {
        const Json& version = document["workingColorSpaceVersion"];
        const bool whole = version.is_number_integer() || (version.is_number_float() && std::floor(version.get<double>()) == version.get<double>());
        if (!whole || version.get<double>() <= 0) throw corrupt(kind, row, "workingColorSpaceVersion must be a positive integer");
    }
    for (const char* key : {"tracks", "clips", "markers"}) {
        if (!document.contains(key) || !document[key].is_array()) throw corrupt(kind, row, "document must contain tracks, clips, and markers arrays");
    }
    Json out = {{"id", text(row, "id")},
                {"projectId", store::answeredProject(text(row, "user_id"), text(row, "project_id"))},
                {"name", text(row, "name")},
                {"fps", orNull(row, "fps")},
                {"width", orNull(row, "width")},
                {"height", orNull(row, "height")},
                {"durationMs", orNull(row, "duration_ms")},
                {"createdAt", text(row, "created_at")},
                {"updatedAt", text(row, "updated_at")},
                {"schemaVersion", orNull(row, "schema_version")}};
    setIfPresent(out, "workflowId", row, "workflow_id");
    for (const char* key : {"dropFrame", "tracks", "trackFolders", "clips", "markers", "storyboardMaterializations", "transcript",
                            "scriptEnabled", "tempo", "master", "music", "camera2d", "setup", "templateId", "source", "mediaTracks",
                            "workingColorSpaceVersion"}) {
        if (document.contains(key)) out[key] = document[key];
    }
    if (!out.contains("transcript") || out["transcript"].is_null()) out["transcript"] = Json::array();
    return out;
}

// JsScript.toResponse of the models, checked as jsScriptResponse. The project is the stored one, as the model answers it.
Json jsScriptOf(const Kind& kind, const Row& row) {
    Json out = {{"id", text(row, "id")},
                {"projectId", text(row, "project_id")},
                {"name", text(row, "name")},
                {"document", documentOf(kind, row)},
                {"createdAt", text(row, "created_at")},
                {"updatedAt", text(row, "updated_at")}};
    auto checked = protocol::jsscript::validate_jsScriptResponse(out);
    if (!checked.success || !checked.data) throw corrupt(kind, row, checked.issuesJson().dump());
    return std::move(*checked.data);
}

// Application.toResponse of the models, checked as applicationResponse.
Json applicationOf(const Kind& kind, const Row& row) {
    Json out = {{"id", text(row, "id")},
                {"projectId", text(row, "project_id")},
                {"name", text(row, "name")},
                {"description", text(row, "description")},
                {"document", documentOf(kind, row)},
                {"createdAt", text(row, "created_at")},
                {"updatedAt", text(row, "updated_at")}};
    auto checked = protocol::application::validate_applicationResponse(out);
    if (!checked.success || !checked.data) throw corrupt(kind, row, checked.issuesJson().dump());
    return std::move(*checked.data);
}

// The row as `get` of its kind answers it.
Json answerOf(const Kind& kind, const Row& row) {
    if (kind.prefix == "jsScripts") return jsScriptOf(kind, row);
    if (kind.prefix == "applications") return applicationOf(kind, row);
    if (kind.prefix == "assets") return assetOf(row);
    if (kind.prefix == "workflows") return workflowOf(row);
    if (kind.prefix == "jobs") return jobOf(row, true);
    if (kind.prefix == "threads") return threadOf(row);
    if (kind.prefix == "messages") return messageOf(row);
    if (kind.prefix == "projects") return projectOf(row);
    if (kind.prefix == "scripts") return scriptOf(kind, row);
    if (kind.prefix == "storyboards") return storyboardOf(kind, row);
    if (kind.prefix == "imageDocuments") return sketchOf(kind, row);
    return timelineOf(kind, row);
}

// ---- scope (packages/document-services/src/reads/scoped.ts) -----------------

// The project of the thread a message is in, when the owner has that thread.
std::optional<std::string> threadProject(sqlite3* db, const std::string& userId, const std::string& threadId) {
    Statement query(db, "SELECT project_id FROM nodetool_threads WHERE id = ? AND user_id = ?");
    if (!query.text(threadId).text(userId).row()) return std::nullopt;
    return text(query.all(), "project_id");
}

bool inScope(sqlite3* db, const Kind& kind, const Scope& scope, const std::string& userId, const Row& row) {
    if (scope.all) return true;
    if (kind.prefix == "projects") return scope.names(text(row, "id"));
    if (kind.prefix == "messages") {
        const auto project = threadProject(db, userId, text(row, "thread_id"));
        return project && scope.covers(userId, *project);
    }
    return scope.covers(userId, text(row, "project_id"));
}

Refusal outside(const Kind& kind) {
    if (kind.prefix == "projects") return store::refuse(ErrorCode::GrantDenied, "project is outside the granted scope");
    if (kind.prefix == "messages") return store::refuse(ErrorCode::GrantDenied, "the message's thread is in a project outside the granted scope");
    return store::refuse(ErrorCode::GrantDenied, std::string(kind.what) + " is in a project outside the granted scope");
}

// The project a list of a limited scope reads: the named one, or the only one of the scope (listProject).
std::optional<std::string> listProject(const Kind& kind, const Scope& scope, const Json& query) {
    const std::string key(kind.listKey);
    std::optional<std::string> requested;
    if (query.contains(key) && query[key].is_string()) requested = query[key].get<std::string>();
    if (scope.all) return requested;
    if (requested) {
        if (!scope.names(*requested)) {
            throw store::refuse(ErrorCode::GrantDenied, std::string(kind.many) + " of project " + *requested + " is outside the granted scope");
        }
        return requested;
    }
    if (scope.projects.size() != 1) {
        throw store::refuse(ErrorCode::GrantDenied, std::string(kind.many) + " under a scope of " + std::to_string(scope.projects.size()) +
                                                        " projects must name one project");
    }
    return scope.projects.front();
}

// ---- queries ----------------------------------------------------------------

// A WHERE clause under construction. A value.
struct Where {
    std::string sql;
    std::vector<savesql::Cell> values;

    void add(const std::string& condition) { sql += (sql.empty() ? "" : " AND ") + condition; }
    void equals(const std::string& column, std::string value) {
        add(column + " = ?");
        values.emplace_back(std::move(value));
    }
    void project(const std::string& column, const std::string& userId, const std::string& projectId) {
        std::vector<std::string> bound;
        add(store::projectCondition(column, userId, projectId, bound));
        for (auto& value : bound) values.emplace_back(std::move(value));
    }
};

std::vector<Row> select(sqlite3* db, const std::string& columns, std::string_view table, const Where& where, const std::string& tail) {
    Statement query(db, "SELECT " + columns + " FROM " + std::string(table) + " WHERE " + where.sql + " " + tail);
    for (const auto& value : where.values) query.cell(value);
    std::vector<Row> rows;
    while (query.row()) rows.push_back(query.all());
    // An SQL error is a failed read, never a short page.
    store::requireOk(db, query, "the read of " + std::string(table));
    return rows;
}

std::optional<std::string> stringField(const Json& query, const char* key) {
    if (!query.contains(key) || !query[key].is_string()) return std::nullopt;
    return query[key].get<std::string>();
}
// A field that is set and not empty, as a JavaScript truth test of a string reads it.
std::optional<std::string> truthy(const Json& query, const char* key) {
    auto value = stringField(query, key);
    return value && !value->empty() ? value : std::nullopt;
}
// The page size of a list. A size below 1 is 0, which is the empty page that TypeScript answers. A
// negative LIMIT is no limit in SQLite, so no negative size reaches a query.
std::int64_t limitOf(const Json& query, const char* key, std::int64_t fallback) {
    if (!query.contains(key) || !query[key].is_number()) return fallback;
    const double asked = query[key].get<double>();
    if (!(asked >= 1)) return 0;
    return asked > 100000 ? 100000 : static_cast<std::int64_t>(asked);
}
bool flag(const Json& query, const char* key) { return query.contains(key) && query[key].is_boolean() && query[key].get<bool>(); }

// The row a cursor names, when the owner has it.
std::optional<Row> cursorRow(sqlite3* db, const Kind& kind, const std::string& userId, const std::string& id) {
    return store::findOwned(db, std::string(kind.table), userId, id).row;
}

// The first `limit` rows and the id of the last one when more rows follow.
std::string cut(std::vector<Row>& rows, std::int64_t limit) {
    if (rows.empty() || limit < 0 || static_cast<std::int64_t>(rows.size()) <= limit) return {};
    rows.pop_back();
    return rows.empty() ? std::string() : text(rows.back(), "id");
}

Json nextOf(const std::string& cursor) { return cursor.empty() ? Json(nullptr) : Json(cursor); }

constexpr std::string_view kBase64Url = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

std::string base64Url(const std::string& bytes) {
    std::string out;
    std::uint32_t buffer = 0;
    int bits = 0;
    for (const char c : bytes) {
        buffer = (buffer << 8U) | static_cast<unsigned char>(c);
        bits += 8;
        while (bits >= 6) {
            bits -= 6;
            out.push_back(kBase64Url.at((buffer >> static_cast<unsigned>(bits)) & 0x3FU));
        }
    }
    if (bits > 0) out.push_back(kBase64Url.at((buffer << static_cast<unsigned>(6 - bits)) & 0x3FU));
    return out;
}

std::optional<std::string> fromBase64Url(const std::string& encoded) {
    std::string out;
    std::uint32_t buffer = 0;
    int bits = 0;
    for (const char c : encoded) {
        const auto index = kBase64Url.find(c);
        if (index == std::string_view::npos) return std::nullopt;
        buffer = (buffer << 6U) | static_cast<std::uint32_t>(index);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push_back(static_cast<char>((buffer >> static_cast<unsigned>(bits)) & 0xFFU));
        }
    }
    return out;
}

// ---- lists ------------------------------------------------------------------

Json listAssets(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const std::optional<std::string>& project) {
    Where where;
    where.equals("user_id", userId);
    const bool home = !query.contains("parent_id") && !truthy(query, "content_type") && !truthy(query, "workflow_id") &&
                      !truthy(query, "node_id") && !truthy(query, "job_id") && !truthy(query, "timeline_id") && !flag(query, "favorite") &&
                      !project;
    if (home || query.contains("parent_id")) {
        const Json parent = home ? Json(userId) : query["parent_id"];
        if (parent.is_null()) {
            where.add("parent_id IS NULL");
        } else if (parent.is_string() && parent.get<std::string>() == userId) {
            // Home also holds the rows with no parent and the rows filed in a directory of a project folder.
            where.add("(parent_id = ? OR parent_id IS NULL OR substr(parent_id, 1, 4) = 'dir:')");
            where.values.emplace_back(userId);
        } else if (parent.is_string()) {
            where.equals("parent_id", parent.get<std::string>());
        }
    }
    if (const auto type = truthy(query, "content_type")) {
        std::string pattern;
        for (const char c : *type) {
            if (c == '%' || c == '_' || c == '\\') pattern.push_back('\\');
            pattern.push_back(c);
        }
        where.add("content_type LIKE ?");
        where.values.emplace_back(pattern + "%");
    }
    if (const auto id = truthy(query, "workflow_id")) where.equals("workflow_id", *id);
    if (const auto id = truthy(query, "node_id")) where.equals("node_id", *id);
    if (const auto id = truthy(query, "job_id")) where.equals("job_id", *id);
    if (project && !project->empty()) where.project("project_id", userId, *project);
    if (flag(query, "favorite")) where.add("favorite = 1");
    if (const auto cursor = truthy(query, "cursor")) {
        if (const auto row = cursorRow(db, kind, userId, *cursor)) {
            where.add("(created_at < ? OR (created_at = ? AND id < ?))");
            where.values.emplace_back(text(*row, "created_at"));
            where.values.emplace_back(text(*row, "created_at"));
            where.values.emplace_back(text(*row, "id"));
        }
    }
    if (const auto id = truthy(query, "timeline_id")) where.equals("timeline_id", *id);
    const std::int64_t limit = limitOf(query, "page_size", 50);
    auto rows = select(db, "*", kind.table, where, "ORDER BY created_at DESC, id DESC LIMIT " + std::to_string(limit + 1));
    const std::string next = cut(rows, limit);
    Json assets = Json::array();
    for (const Row& row : rows) assets.push_back(assetOf(row));
    return {{"assets", std::move(assets)}, {"next", nextOf(next)}};
}

// Whether the graph has an image, video or audio output node that feeds no other node (terminalMediaOutputNodes).
bool hasMediaOutput(const Json& workflow) {
    if (!workflow.contains("graph") || workflow["graph"].is_null()) return false;
    const auto parsed = protocol::workflows::validate_graph(workflow["graph"]);
    if (!parsed.success || !parsed.data || !parsed.data->is_object()) return false;
    const Json& graph = *parsed.data;
    std::set<std::string> terminal;
    for (const auto& node : graph.value("nodes", Json::array())) {
        const std::string type = store::stringOf(node, "type");
        if (type == "nodetool.output.ImageOutput" || type == "nodetool.output.VideoOutput" || type == "nodetool.output.AudioOutput") {
            terminal.insert(store::stringOf(node, "id"));
        }
    }
    for (const auto& edge : graph.value("edges", Json::array())) {
        if (const std::string source = store::stringOf(edge, "source"); !source.empty()) terminal.erase(source);
    }
    return !terminal.empty();
}

Json listWorkflows(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const std::optional<std::string>& project) {
    Where where;
    where.equals("user_id", userId);
    if (project) where.project("project_id", userId, *project);
    if (const auto mode = truthy(query, "run_mode")) where.equals("run_mode", *mode);
    else where.add("(run_mode = 'workflow' OR run_mode = 'layer' OR run_mode = 'clip' OR run_mode = 'comfy' OR run_mode IS NULL)");
    if (const auto cursor = truthy(query, "cursor")) {
        if (const auto row = cursorRow(db, kind, userId, *cursor)) {
            where.add("updated_at < ?");
            where.values.emplace_back(text(*row, "updated_at"));
        }
    }
    const std::int64_t limit = limitOf(query, "limit", 50);
    const auto tag = truthy(query, "tag");
    auto rows = select(db, "*", kind.table, where, "ORDER BY updated_at DESC LIMIT " + std::to_string(tag ? 10000 : limit + 1));
    std::vector<Json> items;
    for (const Row& row : rows) {
        Json item = workflowOf(row);
        if (tag) {
            const Json& tags = item["tags"];
            if (!tags.is_array() || std::find(tags.begin(), tags.end(), Json(*tag)) == tags.end()) continue;
            if (static_cast<std::int64_t>(items.size()) > limit) break;
        }
        items.push_back(std::move(item));
    }
    std::string next;
    if (!items.empty() && static_cast<std::int64_t>(items.size()) > limit) {
        items.pop_back();
        if (!items.empty()) next = store::stringOf(items.back(), "id");
    }
    const bool media = flag(query, "mediaOutput");
    Json workflows = Json::array();
    for (auto& item : items) {
        if (!media || hasMediaOutput(item)) workflows.push_back(std::move(item));
    }
    return {{"workflows", std::move(workflows)}, {"next", media ? Json(nullptr) : nextOf(next)}};
}

Json listJobs(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const std::optional<std::string>& project) {
    Where where;
    where.equals("user_id", userId);
    if (const auto id = truthy(query, "workflow_id")) where.equals("workflow_id", *id);
    if (project) where.project("project_id", userId, *project);
    if (const auto key = truthy(query, "start_key")) {
        std::string updatedAt;
        std::string id;
        if (const auto row = cursorRow(db, kind, userId, *key)) {
            updatedAt = text(*row, "updated_at");
            id = text(*row, "id");
        } else {
            const auto decoded = key->size() <= 1024 ? fromBase64Url(*key) : std::nullopt;
            const Json cursor = decoded ? Json::parse(*decoded, nullptr, false) : Json();
            if (!cursor.is_object() || cursor.size() != 2 || !cursor.contains("updated_at") || !cursor["updated_at"].is_string() ||
                !cursor.contains("id") || !cursor["id"].is_string()) {
                throw store::refuse(ErrorCode::Validation, "Invalid job cursor");
            }
            updatedAt = cursor["updated_at"].get<std::string>();
            id = cursor["id"].get<std::string>();
        }
        where.add("(updated_at < ? OR (updated_at = ? AND id < ?))");
        where.values.emplace_back(updatedAt);
        where.values.emplace_back(updatedAt);
        where.values.emplace_back(id);
    }
    const std::int64_t limit = limitOf(query, "limit", 50);
    auto rows = select(db, "*", kind.table, where, "ORDER BY updated_at DESC, id DESC LIMIT " + std::to_string(limit + 1));
    Json next = nullptr;
    if (!cut(rows, limit).empty()) {
        // JSON.stringify({updated_at, id}), in that key order.
        next = base64Url("{\"updated_at\":" + Json(text(rows.back(), "updated_at")).dump() + ",\"id\":" + Json(text(rows.back(), "id")).dump() + "}");
    }
    Json jobs = Json::array();
    for (const Row& row : rows) jobs.push_back(jobOf(row, flag(query, "include_outputs")));
    return {{"jobs", std::move(jobs)}, {"next_start_key", std::move(next)}};
}

Json listThreads(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const std::optional<std::string>& project) {
    const bool reverse = !query.contains("reverse") || !query["reverse"].is_boolean() || query["reverse"].get<bool>();
    Where where;
    where.equals("user_id", userId);
    if (const auto id = stringField(query, "workflow_id")) where.equals("workflow_id", *id);
    if (project) where.project("project_id", userId, *project);
    if (const auto cursor = truthy(query, "cursor")) {
        if (const auto row = cursorRow(db, kind, userId, *cursor)) {
            where.add(reverse ? "updated_at < ?" : "updated_at > ?");
            where.values.emplace_back(text(*row, "updated_at"));
        }
    }
    const std::int64_t limit = limitOf(query, "limit", 50);
    auto rows = select(db, "*", kind.table, where, std::string("ORDER BY updated_at ") + (reverse ? "DESC" : "ASC") + " LIMIT " + std::to_string(limit + 1));
    const std::string next = cut(rows, limit);
    Json threads = Json::array();
    for (const Row& row : rows) threads.push_back(threadOf(row));
    return {{"threads", std::move(threads)}, {"next", nextOf(next)}};
}

Json listMessages(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const Scope& scope) {
    const auto threadId = stringField(query, "thread_id");
    if (!threadId) {
        // No thread has no messages, and no project to check under a limited scope.
        if (!scope.all) throw store::refuse(ErrorCode::GrantDenied, "the message's thread is outside the granted scope");
        return {{"messages", Json::array()}, {"next", nullptr}};
    }
    if (!scope.all) {
        const auto project = threadProject(db, userId, *threadId);
        if (!project) throw store::refuse(ErrorCode::GrantDenied, "the message's thread is outside the granted scope");
        if (!scope.covers(userId, *project)) throw outside(kind);
    }
    {
        // A thread of another user has no page.
        Statement owner(db, "SELECT user_id FROM nodetool_threads WHERE id = ?");
        if (owner.text(*threadId).row() && text(owner.all(), "user_id") != userId) return nullptr;
    }
    const bool reverse = flag(query, "reverse");
    Where where;
    where.equals("thread_id", *threadId);
    where.add("branch_id IS NULL");
    if (const auto cursor = truthy(query, "cursor")) {
        const auto row = cursorRow(db, kind, userId, *cursor);
        if (row && text(*row, "thread_id") == *threadId) {
            const std::string op = reverse ? "<" : ">";
            where.add("(created_at " + op + " ? OR (created_at = ? AND id " + op + " ?))");
            where.values.emplace_back(text(*row, "created_at"));
            where.values.emplace_back(text(*row, "created_at"));
            where.values.emplace_back(text(*row, "id"));
        }
    }
    const std::int64_t limit = limitOf(query, "limit", 50);
    const std::string order = reverse ? "DESC" : "ASC";
    auto rows = select(db, "*", kind.table, where, "ORDER BY created_at " + order + ", id " + order + " LIMIT " + std::to_string(limit + 1));
    const std::string next = cut(rows, limit);
    Json messages = Json::array();
    for (const Row& row : rows) {
        if (text(row, "user_id") != userId) return nullptr;
        messages.push_back(messageOf(row));
    }
    return {{"messages", std::move(messages)}, {"next", nextOf(next)}};
}

Json getMany(sqlite3* db, const Kind& kind, const std::string& userId, const std::vector<std::string>& ids, const Scope& scope);

Json listProjects(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const Scope& scope) {
    const bool archived = flag(query, "archived");
    Json out = Json::array();
    if (!scope.all) {
        for (auto& project : getMany(db, kind, userId, scope.projects, Scope{})) {
            if (!project["archived_at"].is_null() == archived) out.push_back(std::move(project));
        }
        return out;
    }
    Where where;
    where.equals("user_id", userId);
    where.add("deleted_at IS NULL");
    where.add(archived ? "archived_at IS NOT NULL" : "archived_at IS NULL");
    for (const Row& row : select(db, "*", kind.table, where, "ORDER BY updated_at DESC LIMIT 100")) out.push_back(projectOf(row));
    return out;
}

// The lists of the four document kinds that answer an array of items.
Json listDocuments(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const std::optional<std::string>& project) {
    Where where;
    where.equals("user_id", userId);
    if (project && !project->empty()) where.project("project_id", userId, *project);
    Json out = Json::array();
    if (kind.prefix == "storyboards") {
        if (query.contains("recastOf") && query["recastOf"].is_object()) {
            where.equals("json_extract(document, '$.templateId')", store::stringOf(query["recastOf"], "templateId"));
            where.equals("json_extract(document, '$.recastKey')", store::stringOf(query["recastOf"], "recastKey"));
            for (const Row& row : select(db, "*", kind.table, where, "ORDER BY updated_at DESC LIMIT 1")) {
                const Json document = storyboardDocument(kind, row);
                out.push_back({{"id", text(row, "id")},
                               {"projectId", store::answeredProject(userId, text(row, "project_id"))},
                               {"name", text(row, "name")},
                               {"shotCount", document.contains("shots") && document["shots"].is_array() ? document["shots"].size() : 0},
                               {"updatedAt", text(row, "updated_at")}});
            }
            return out;
        }
        const std::string columns = "id, project_id, name, COALESCE(json_array_length(document, '$.shots'), 0) AS shot_count, updated_at";
        for (const Row& row : select(db, columns, kind.table, where, "ORDER BY updated_at DESC LIMIT 50")) {
            out.push_back({{"id", text(row, "id")},
                           {"projectId", store::answeredProject(userId, text(row, "project_id"))},
                           {"name", text(row, "name")},
                           {"shotCount", savesql::integerOf(row, "shot_count")},
                           {"updatedAt", text(row, "updated_at")}});
        }
        return out;
    }
    const auto timeline = stringField(query, "timelineId");
    for (const Row& row : select(db, "*", kind.table, where, "ORDER BY updated_at DESC LIMIT 50")) {
        Json item = {{"id", text(row, "id")},
                     {"projectId", store::answeredProject(userId, text(row, "project_id"))},
                     {"name", text(row, "name")},
                     {"updatedAt", text(row, "updated_at")}};
        if (kind.prefix == "scripts") {
            if (timeline && text(row, "timeline_id") != *timeline) continue;
            std::size_t lines = 0;
            const Json document = documentOf(kind, row);
            if (document.contains("sections") && document["sections"].is_array()) {
                for (const auto& section : document["sections"]) {
                    if (section.is_object() && section.contains("lines") && section["lines"].is_array()) lines += section["lines"].size();
                }
            }
            item["lineCount"] = lines;
        }
        out.push_back(std::move(item));
    }
    return out;
}

Json list(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const Scope& scope) {
    if (kind.prefix == "messages") return listMessages(db, kind, userId, query, scope);
    if (kind.prefix == "projects") return listProjects(db, kind, userId, query, scope);
    const auto project = listProject(kind, scope, query);
    if (kind.prefix == "assets") return listAssets(db, kind, userId, query, project);
    if (kind.prefix == "workflows") return listWorkflows(db, kind, userId, query, project);
    if (kind.prefix == "jobs") return listJobs(db, kind, userId, query, project);
    if (kind.prefix == "threads") return listThreads(db, kind, userId, query, project);
    return listDocuments(db, kind, userId, query, project);
}

// ---- get and getMany --------------------------------------------------------

// The row of a get, or nullopt. A project that was deleted is no row.
std::optional<Row> rowOf(sqlite3* db, const Kind& kind, const std::string& userId, const std::string& id) {
    auto found = store::findOwned(db, std::string(kind.table), userId, id);
    if (found.refusal) throw store::Refusal(std::move(found.refusal->error));
    if (found.row && kind.prefix == "projects" && savesql::optionalText(*found.row, "deleted_at")) return std::nullopt;
    return std::move(found.row);
}

Json get(sqlite3* db, const Kind& kind, const std::string& userId, const std::string& id, const Scope& scope) {
    const auto row = rowOf(db, kind, userId, id);
    if (!row) return nullptr;
    if (!scope.all && !inScope(db, kind, scope, userId, *row)) {
        if (kind.prefix == "messages" && !threadProject(db, userId, text(*row, "thread_id"))) {
            throw store::refuse(ErrorCode::GrantDenied, "the message's thread is outside the granted scope");
        }
        throw outside(kind);
    }
    Json answer = answerOf(kind, *row);
    if (kind.prefix == "workflows") return {{"workflow", std::move(answer)}, {"role", "owner"}};
    return answer;
}

Json getMany(sqlite3* db, const Kind& kind, const std::string& userId, const std::vector<std::string>& ids, const Scope& scope) {
    std::vector<std::string> unique;
    for (const auto& id : ids) if (std::find(unique.begin(), unique.end(), id) == unique.end()) unique.push_back(id);
    std::map<std::string, Row> byId;
    constexpr std::size_t kChunk = 900;
    for (std::size_t start = 0; start < unique.size(); start += kChunk) {
        const std::size_t count = std::min(kChunk, unique.size() - start);
        std::string marks;
        for (std::size_t i = 0; i < count; ++i) marks += i == 0 ? "?" : ", ?";
        Statement query(db, "SELECT * FROM " + std::string(kind.table) + " WHERE user_id = ? AND id IN (" + marks + ")");
        query.text(userId);
        for (std::size_t i = 0; i < count; ++i) query.text(unique[start + i]);
        while (query.row()) {
            Row row = query.all();
            std::string id = text(row, "id");
            byId.emplace(std::move(id), std::move(row));
        }
        store::requireOk(db, query, "the read of " + std::string(kind.table));
    }
    Json out = Json::array();
    for (const auto& id : unique) {
        const auto it = byId.find(id);
        if (it == byId.end()) continue;
        if (kind.prefix == "projects" && savesql::optionalText(it->second, "deleted_at")) continue;
        if (!inScope(db, kind, scope, userId, it->second)) continue;
        out.push_back(answerOf(kind, it->second));
    }
    return out;
}

// ---- versions.list ----------------------------------------------------------

Json versions(sqlite3* db, const std::string& userId, const Json& input, const Scope& scope) {
    const std::string type = input.contains("documentType") && input["documentType"].is_string() ? input["documentType"].get<std::string>()
                                                                                                   : store::stringOf(input, "kind");
    const Kind* kind = documentKind(type);
    if (kind == nullptr) throw store::refuse(ErrorCode::Validation, "unknown document kind " + type);
    const std::string id = input.contains("documentId") && input["documentId"].is_string() ? input["documentId"].get<std::string>()
                                                                                             : store::stringOf(input, "id");
    if (id.empty()) throw store::refuse(ErrorCode::Validation, "id is required");
    // The caller reads versions only of a document it can read.
    if (get(db, *kind, userId, id, scope).is_null()) throw store::refuse(ErrorCode::NotFound, type + " " + id + " not found");
    Json items = Json::array();
    std::string table;
    std::string column;
    if (kind->prefix == "workflows") table = "nodetool_workflow_versions", column = "workflow_id";
    else if (kind->prefix == "timelines") table = "timeline_sequence_versions", column = "timeline_id";
    else if (kind->prefix == "imageDocuments") table = "image_document_versions", column = "image_document_id";
    else if (kind->prefix == "jsScripts") table = "js_script_versions", column = "js_script_id";
    else if (kind->prefix == "applications") table = "application_versions", column = "application_id";
    if (table.empty()) return {{"versions", std::move(items)}};
    // The owner's row decides the full id when the caller sent a short one.
    const auto owned = rowOf(db, *kind, userId, id);
    const std::string fullId = owned ? text(*owned, "id") : id;
    Where where;
    where.equals(column, fullId);
    // A release of an application may hold no user: the owner of the document was checked above.
    if (kind->prefix == "applications") where.add("(user_id = ? OR user_id IS NULL)"), where.values.emplace_back(userId);
    else where.equals("user_id", userId);
    for (const Row& row : select(db, "*", table, where, "ORDER BY version DESC LIMIT " + std::to_string(limitOf(input, "limit", 100)))) {
        Json item = store::rowJson(row, {"autosave_metadata", "capabilities"}, kind->prefix == "applications" ? std::initializer_list<std::string_view>{"released"} : std::initializer_list<std::string_view>{});
        item.erase("document");
        item.erase("graph");
        item.erase("workflow_graphs");
        items.push_back(std::move(item));
    }
    return {{"versions", std::move(items)}};
}

Json dispatch(sqlite3* db, const ReadRequest& request) {
    Json input = request.input.empty() ? Json::object() : Json::parse(request.input, nullptr, false);
    if (!input.is_object()) throw store::refuse(ErrorCode::Validation, "the input is not a JSON object");
    const Scope scope = Scope::of(input);
    if (!scope.valid) throw store::invalidScope();
    const std::string& procedure = request.procedure;
    if (procedure == "workspaces.folders") return {{"folders", store::workspaceFolders(db, request.userId)}};
    if (procedure == "versions.list") return versions(db, request.userId, input, scope);
    if (procedure == "documents.load") {
        const std::string type = store::stringOf(input, "kind");
        const Kind* kind = documentKind(type);
        if (kind == nullptr) throw store::refuse(ErrorCode::Validation, "unknown document kind " + type);
        const std::string id = store::stringOf(input, "id");
        if (id.empty()) throw store::refuse(ErrorCode::Validation, "id is required");
        Json row = get(db, *kind, request.userId, id, scope);
        if (row.is_null()) throw store::refuse(ErrorCode::NotFound, type + " " + id + " not found");
        return row;
    }
    const std::size_t dot = procedure.find('.');
    const Kind* kind = dot == std::string::npos ? nullptr : kindOf(std::string_view(procedure).substr(0, dot));
    const std::string_view verb = dot == std::string::npos ? std::string_view() : std::string_view(procedure).substr(dot + 1);
    if (kind != nullptr && verb == "get") {
        const std::string id = store::stringOf(input, "id");
        if (id.empty()) throw store::refuse(ErrorCode::Validation, "id is required");
        return get(db, *kind, request.userId, id, scope);
    }
    if (kind != nullptr && verb == "getMany") {
        std::vector<std::string> ids;
        const bool listed = input.contains("ids") && input["ids"].is_array();
        if (listed) {
            for (const auto& id : input["ids"]) {
                if (!id.is_string()) throw store::refuse(ErrorCode::Validation, "ids must be an array of strings");
                ids.push_back(id.get<std::string>());
            }
        }
        if (!listed) throw store::refuse(ErrorCode::Validation, "ids must be an array of strings");
        return getMany(db, *kind, request.userId, ids, scope);
    }
    if (kind != nullptr && verb == "list") {
        return list(db, *kind, request.userId, input.contains("query") && input["query"].is_object() ? input["query"] : Json::object(), scope);
    }
    throw store::refuse(ErrorCode::Unsupported, "no read named " + procedure, {{"capability", nullptr}});
}

} // namespace

namespace reads {

ReadOutcome run(sqlite3* db, const ReadRequest& request) {
    // One read transaction: every query of the read, the scope check included, sees one snapshot.
    struct Snapshot {
        explicit Snapshot(sqlite3* handle) : db(handle), open(savesql::exec(handle, "BEGIN")) {}
        Snapshot(const Snapshot&) = delete;
        Snapshot& operator=(const Snapshot&) = delete;
        ~Snapshot() {
            if (open) (void)savesql::exec(db, "COMMIT");
        }
        sqlite3* db;
        bool open;
    };
    try {
        const Snapshot snapshot(db);
        if (!snapshot.open) return {wire::WireError::make(ErrorCode::Busy, "the read did not start"), {}};
        return {std::nullopt, dispatch(db, request).dump()};
    } catch (Refusal& refusal) {
        return {std::move(refusal.error), {}};
    } catch (const Json::exception& error) {
        return {wire::WireError::make(ErrorCode::Internal, std::string("the read failed: ") + error.what()), {}};
    }
}

store::Json document(sqlite3* db, const std::string& userId, std::string_view kind, const std::string& id) {
    const Kind* rows = documentKind(kind);
    if (rows == nullptr) return nullptr;
    Json row = get(db, *rows, userId, id, Scope{});
    return rows->prefix == "workflows" && row.is_object() ? row["workflow"] : row;
}

} // namespace reads

Result<std::unique_ptr<ReadStore>> ReadStore::open(const std::filesystem::path& database, std::size_t threads) {
    std::vector<std::unique_ptr<store::Worker>> workers;
    for (std::size_t i = 0; i < std::max<std::size_t>(threads, 1); ++i) {
        std::string error;
        store::Db db = store::openDb(database, true, &error);
        if (!db) return Error{Errc::Internal, "the read store cannot open the database: " + error, {}};
        workers.push_back(std::make_unique<store::Worker>(std::move(db)));
    }
    return std::make_unique<ReadStore>(std::move(workers));
}

ReadStore::ReadStore(std::vector<std::unique_ptr<store::Worker>> workers) : m_workers(std::move(workers)) {}

bool ReadStore::serves(std::string_view procedure) {
    if (procedure == "documents.load" || procedure == "versions.list" || procedure == "workspaces.folders") return true;
    const std::size_t dot = procedure.find('.');
    if (dot == std::string_view::npos || kindOf(procedure.substr(0, dot)) == nullptr) return false;
    const std::string_view verb = procedure.substr(dot + 1);
    return verb == "get" || verb == "getMany" || verb == "list";
}

void ReadStore::submit(ReadRequest request, std::function<void(ReadOutcome)> done) {
    store::Worker& worker = *m_workers[m_next.fetch_add(1, std::memory_order_relaxed) % m_workers.size()];
    // The closure holds values only: the worker gives it its own connection.
    worker.post([request = std::move(request), done = std::move(done)](sqlite3* db) { done(reads::run(db, request)); });
}

ShutdownStatus ReadStore::shutdown(std::chrono::steady_clock::time_point deadline) {
    ShutdownStatus status = ShutdownStatus::Complete;
    for (auto& worker : m_workers) {
        if (worker->shutdown(deadline) != ShutdownStatus::Complete) status = ShutdownStatus::TimedOut;
    }
    return status;
}

} // namespace nodetool::daemon::server
