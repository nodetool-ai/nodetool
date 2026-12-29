#include "read_store.h"

#include "asset_directories.h"
#include "document_live_store.h"
#include "row_generic.h"
#include "sql_store.h"

#include "nodetool/daemon/wire/paths.h"

#include <nodetool/protocol/generated/application_validators.h>
#include <nodetool/protocol/generated/jsscript_validators.h>
#include <nodetool/protocol/generated/scripts_validators.h>
#include <nodetool/protocol/generated/storyboards_validators.h>
#include <nodetool/protocol/generated/workflows_validators.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <condition_variable>
#include <cstddef>
#include <deque>
#include <limits>
#include <map>
#include <mutex>
#include <optional>
#include <set>
#include <thread>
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

constexpr std::array<Kind, 14> kKinds{{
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
    {"jsScripts", "js_scripts", "JS script", "JS scripts", "projectId"},
    {"applications", "applications", "application", "applications", "projectId"},
    // An entity is an asset row with the entity marker in its metadata.
    {"entities", "nodetool_assets", "entity", "entities", "projectId"},
    // The folder of a project: the row its workspace_id names. Only a trusted
    // host reads it, as no manifest can name the kind (grants.cpp kRowKinds).
    {"workspaces", "nodetool_workspaces", "workspace", "workspaces", ""},
}};

const Kind* kindOf(std::string_view prefix) noexcept {
    for (const Kind& kind : kKinds) if (kind.prefix == prefix) return &kind;
    return nullptr;
}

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
    if (kind == "jsscript") return kindOf("jsScripts");
    if (kind == "application") return kindOf("applications");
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
    const std::string userId = text(row, "user_id");
    const std::string projectId = store::answeredProject(userId, text(row, "project_id"));
    out["project_id"] = projectId;
    if (out["content_type"].is_null()) out["content_type"] = "application/octet-stream";
    if (out["favorite"].is_null()) out["favorite"] = false;
    if (const auto parent = assetdirs::responseParentId(userId, projectId, savesql::optionalText(row, "workspace_path"),
                                                        savesql::optionalText(row, "parent_id"))) {
        out["parent_id"] = *parent;
    }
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

Json projectOf(sqlite3* db, const Row& row) {
    Json out = store::rowJson(row, {});
    const std::string workspaceId = text(row, "workspace_id");
    if (!workspaceId.empty()) {
        Statement ws(db, "SELECT path, origin FROM nodetool_workspaces WHERE id = ? AND user_id = ? LIMIT 1");
        ws.text(workspaceId);
        ws.text(text(row, "user_id"));
        if (ws.row()) {
            const Row found = ws.all();
            const std::string path = text(found, "path");
            const std::string rawOrigin = text(found, "origin");
            const std::string origin = rawOrigin == "adopted" ? "adopted" : "created";
            std::error_code ec;
            const bool accessible = !path.empty() && std::filesystem::is_directory(wire::pathFromUtf8(path), ec);
            out["folder"] = Json{{"workspace_id", workspaceId},
                                 {"path", path},
                                 {"origin", origin},
                                 {"is_accessible", accessible},
                                 {"on_delete", origin == "adopted" ? "keep" : "trash"}};
        }
    }
    return out;
}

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

// ---- entities (readEntityMarker of the protocol, entityFromAsset of the models) ----

constexpr std::array<std::string_view, 4> kEntityKinds{"character", "location", "style", "prop"};

// String.prototype.trim: the white space and line terminators of ECMAScript, as UTF-8.
std::string jsTrim(std::string_view text) {
    static constexpr std::array<std::string_view, 25> kSpaces{
        " ", "\t", "\n", "\v", "\f", "\r", "\xC2\xA0", "\xE1\x9A\x80", "\xE2\x80\x80", "\xE2\x80\x81", "\xE2\x80\x82",
        "\xE2\x80\x83", "\xE2\x80\x84", "\xE2\x80\x85", "\xE2\x80\x86", "\xE2\x80\x87", "\xE2\x80\x88", "\xE2\x80\x89",
        "\xE2\x80\x8A", "\xE2\x80\xA8", "\xE2\x80\xA9", "\xE2\x80\xAF", "\xE2\x81\x9F", "\xE3\x80\x80", "\xEF\xBB\xBF"};
    const auto edge = [](std::string_view rest, bool front) -> std::size_t {
        for (const std::string_view space : kSpaces) {
            if (front ? rest.starts_with(space) : rest.ends_with(space)) return space.size();
        }
        return 0;
    };
    while (const std::size_t n = edge(text, true)) text.remove_prefix(n);
    while (const std::size_t n = edge(text, false)) text.remove_suffix(n);
    return std::string(text);
}

// parsePackageAssetUri of the protocol: `package://<package>/<path>` with both parts.
bool isPackageAssetUri(std::string_view uri) {
    constexpr std::string_view kScheme = "package://";
    if (!uri.starts_with(kScheme)) return false;
    const std::string_view rest = uri.substr(kScheme.size());
    const std::size_t slash = rest.find('/');
    if (slash == std::string_view::npos || slash == 0) return false;
    std::string_view path = rest.substr(slash + 1);
    while (path.starts_with('/')) path.remove_prefix(1);
    return !path.empty();
}

// A field of a JSON object, or null when it is absent.
const Json* fieldOf(const Json& object, const char* key) {
    const auto it = object.find(key);
    return it == object.end() ? nullptr : &*it;
}

// The marker's `lora`: an object of an optional string `url`, string-or-null `asset_id` and number
// `scale`, with its other keys dropped. Anything else is null, as the schema's catch gives.
Json loraOf(const Json* value) {
    if (value == nullptr || !value->is_object()) return nullptr;
    Json out = Json::object();
    if (const Json* url = fieldOf(*value, "url")) {
        if (!url->is_string()) return nullptr;
        out["url"] = *url;
    }
    if (const Json* asset = fieldOf(*value, "asset_id")) {
        if (!asset->is_string() && !asset->is_null()) return nullptr;
        out["asset_id"] = *asset;
    }
    if (const Json* scale = fieldOf(*value, "scale")) {
        if (!scale->is_number()) return nullptr;
        out["scale"] = *scale;
    }
    return out;
}

// The marker's `palette`: an array of {name?, hex} swatches with their other keys dropped. One bad swatch makes it null.
Json paletteOf(const Json* value) {
    if (value == nullptr || !value->is_array()) return nullptr;
    Json out = Json::array();
    for (const auto& swatch : *value) {
        if (!swatch.is_object()) return nullptr;
        const Json* hex = fieldOf(swatch, "hex");
        if (hex == nullptr || !hex->is_string()) return nullptr;
        Json kept = Json::object();
        if (const Json* name = fieldOf(swatch, "name")) {
            if (!name->is_string()) return nullptr;
            kept["name"] = *name;
        }
        kept["hex"] = *hex;
        out.push_back(std::move(kept));
    }
    return out;
}

// readEntityMarker: the marker under metadata.nodetool_entity, each field falling back as its schema
// catches. Nullopt when the metadata holds none or names no known kind: then the asset is no entity.
std::optional<Json> entityMarker(const Json& metadata) {
    if (!metadata.is_object()) return std::nullopt;
    const Json* raw = fieldOf(metadata, "nodetool_entity");
    if (raw == nullptr || !raw->is_object()) return std::nullopt;
    const Json* kind = fieldOf(*raw, "kind");
    if (kind == nullptr || !kind->is_string() || std::find(kEntityKinds.begin(), kEntityKinds.end(), kind->get_ref<const std::string&>()) == kEntityKinds.end()) {
        return std::nullopt;
    }
    const auto textOr = [raw](const char* key, Json fallback) {
        const Json* value = fieldOf(*raw, key);
        return value != nullptr && value->is_string() ? *value : std::move(fallback);
    };
    Json marker = {{"kind", *kind},
                   {"name", textOr("name", "")},
                   {"descriptor", textOr("descriptor", "")},
                   {"voice_id", textOr("voice_id", nullptr)},
                   {"lora", loraOf(fieldOf(*raw, "lora"))},
                   {"palette", paletteOf(fieldOf(*raw, "palette"))}};
    if (const Json* description = fieldOf(*raw, "description"); description != nullptr && description->is_string()) {
        marker["description"] = *description;
    }
    if (const Json* tags = fieldOf(*raw, "tags"); tags != nullptr && tags->is_array()) {
        // A tag that is no string drops itself, not the list.
        Json kept = Json::array();
        for (const auto& tag : *tags) if (tag.is_string()) kept.push_back(tag);
        marker["tags"] = std::move(kept);
    }
    if (const Json* swapped = fieldOf(*raw, "reference_asset_id"); swapped != nullptr && swapped->is_string()) {
        if (std::string id = jsTrim(swapped->get_ref<const std::string&>()); !id.empty()) marker["reference_asset_id"] = std::move(id);
    }
    // A shipped preset's thumbnail: read only off a `system` marker, and only a package URI.
    const Json* system = fieldOf(*raw, "system");
    if (const Json* thumbnail = fieldOf(*raw, "thumbnail");
        thumbnail != nullptr && thumbnail->is_string() && system != nullptr && system->is_boolean() && system->get<bool>()) {
        if (std::string uri = jsTrim(thumbnail->get_ref<const std::string&>()); isPackageAssetUri(uri)) marker["thumbnail"] = std::move(uri);
    }
    if (const Json* source = fieldOf(*raw, "source"); source != nullptr && source->is_object()) {
        Json kept = Json::object();
        bool valid = true;
        for (const char* key : {"workflow_id", "key"}) {
            const Json* value = fieldOf(*source, key);
            if (value == nullptr) continue;
            valid = valid && value->is_string();
            if (valid) kept[key] = *value;
        }
        if (valid) marker["source"] = std::move(kept);
    }
    return marker;
}

// The file extension of the reference image URI of an asset's own bytes (MIME_TO_EXT of the models).
std::string_view extensionOf(std::string_view contentType) noexcept {
    static constexpr std::array<std::pair<std::string_view, std::string_view>, 15> kExtensions{{
        {"image/png", "png"}, {"image/jpeg", "jpg"}, {"image/jpg", "jpg"}, {"image/webp", "webp"}, {"image/gif", "gif"},
        {"image/bmp", "bmp"}, {"video/mp4", "mp4"}, {"video/webm", "webm"}, {"audio/mpeg", "mp3"}, {"audio/mp3", "mp3"},
        {"audio/wav", "wav"}, {"audio/x-wav", "wav"}, {"audio/flac", "flac"}, {"audio/ogg", "ogg"}, {"application/octet-stream", "bin"}}};
    for (const auto& [type, extension] : kExtensions) if (type == contentType) return extension;
    return "png";
}

// entityFromAsset of the models: the entity an asset row carries, or nullopt when it carries none.
std::optional<Json> entityOf(const Row& row) {
    auto entity = entityMarker(Json::parse(text(row, "metadata"), nullptr, false));
    if (!entity) return std::nullopt;
    const std::string id = text(row, "id");
    const std::string swapped = entity->value("reference_asset_id", "");
    const std::string thumbnail = entity->value("thumbnail", "");
    Json reference = {{"type", "image"}};
    if (!swapped.empty() && swapped != id) {
        reference["asset_id"] = swapped;
        reference["uri"] = "asset://" + swapped;
    } else if (!thumbnail.empty()) {
        reference["uri"] = thumbnail;
    } else {
        reference["asset_id"] = id;
        reference["uri"] = "asset://" + id + "." + std::string(extensionOf(text(row, "content_type")));
    }
    entity->erase("reference_asset_id");
    entity->erase("thumbnail");
    (*entity)["type"] = "entity";
    (*entity)["id"] = id;
    const std::string project = text(row, "project_id");
    (*entity)["project_id"] = project.empty() ? "default" : project;
    (*entity)["reference_images"] = Json::array();
    (*entity)["reference_images"].push_back(std::move(reference));
    if (std::string created = text(row, "created_at"); !created.empty()) (*entity)["created_at"] = std::move(created);
    return entity;
}

// The row as `get` of its kind answers it. An entity is read with entityOf.
Json answerOf(sqlite3* db, const Kind& kind, const Row& row) {
    if (kind.prefix == "jsScripts") return jsScriptOf(kind, row);
    if (kind.prefix == "applications") return applicationOf(kind, row);
    if (kind.prefix == "assets") return assetOf(row);
    if (kind.prefix == "workflows") return workflowOf(row);
    if (kind.prefix == "jobs") return jobOf(row, true);
    if (kind.prefix == "threads") return threadOf(row);
    if (kind.prefix == "messages") return messageOf(row);
    if (kind.prefix == "projects") return projectOf(db, row);
    if (kind.prefix == "workspaces") return store::rowJson(row, {}, {"is_default"});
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

// Whether a project of the scope has the workspace row `id` as its folder.
bool folderOfScope(sqlite3* db, const Scope& scope, const std::string& userId, const std::string& id) {
    Statement query(db, "SELECT id FROM projects WHERE user_id = ? AND workspace_id = ? AND deleted_at IS NULL");
    query.text(userId).text(id);
    bool covered = false;
    while (!covered && query.row()) covered = scope.names(text(query.all(), "id"));
    store::requireOk(db, query, "the read of the projects of a folder");
    return covered;
}

bool inScope(sqlite3* db, const Kind& kind, const Scope& scope, const std::string& userId, const Row& row) {
    if (scope.all) return true;
    if (kind.prefix == "projects") return scope.names(text(row, "id"));
    // A folder is in the scope of the project that names it, or of the project it records.
    if (kind.prefix == "workspaces") return folderOfScope(db, scope, userId, text(row, "id")) || scope.covers(userId, text(row, "project_id"));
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

Json listAssets(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const std::optional<std::string>& project,
                const Scope& scope) {
    std::optional<std::string> effectiveProject = project;
    bool hasDirParent = false;
    if (const auto parent = truthy(query, "parent_id")) {
        if (const auto dir = assetdirs::parseDirectoryId(*parent)) {
            hasDirParent = true;
            if (!effectiveProject) {
                if (!scope.all && !scope.covers(userId, dir->projectId)) throw outside(kind);
                effectiveProject = dir->projectId;
            }
        }
    }
    const bool recursive = flag(query, "recursive");
    const auto contentType = truthy(query, "content_type");
    const auto search = truthy(query, "search");
    const bool crossFolder = search.has_value() || truthy(query, "workflow_id").has_value() || truthy(query, "node_id").has_value() ||
                             truthy(query, "job_id").has_value() || truthy(query, "timeline_id").has_value() ||
                             flag(query, "favorite") || (contentType && *contentType != "folder");
    // CPP-27: preserve directory-tree routing whenever recursive or a synthetic dir: parent is requested,
    // applying filters inside listProjectDirectoryAssets before TreeCursor pagination.
    if (effectiveProject && assetdirs::listsByDirectory(*effectiveProject) && (!crossFolder || recursive || hasDirParent)) {
        return assetdirs::listProjectDirectoryAssets(db, userId, *effectiveProject, query, limitOf(query, "page_size", 10000), assetOf);
    }
    Where where;
    where.equals("user_id", userId);
    if (search) {
        where.add("instr(lower(name), lower(?)) > 0");
        where.values.emplace_back(*search);
    }
    const bool home = !search && !query.contains("parent_id") && !truthy(query, "content_type") && !truthy(query, "workflow_id") &&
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
        where.add("content_type LIKE ? ESCAPE '\\'");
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
            where.add("(updated_at < ? OR (updated_at = ? AND id < ?))");
            where.values.emplace_back(text(*row, "updated_at"));
            where.values.emplace_back(text(*row, "updated_at"));
            where.values.emplace_back(text(*row, "id"));
        }
    }
    const std::int64_t limit = limitOf(query, "limit", 50);
    const auto tag = truthy(query, "tag");
    auto rows = select(db, "*", kind.table, where, "ORDER BY updated_at DESC, id DESC LIMIT " + std::to_string(tag ? 10000 : limit + 1));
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
            where.add(reverse ? "(updated_at < ? OR (updated_at = ? AND id < ?))" : "(updated_at > ? OR (updated_at = ? AND id > ?))");
            where.values.emplace_back(text(*row, "updated_at"));
            where.values.emplace_back(text(*row, "updated_at"));
            where.values.emplace_back(text(*row, "id"));
        }
    }
    const std::int64_t limit = limitOf(query, "limit", 50);
    auto rows = select(db, "*", kind.table, where,
                       std::string("ORDER BY updated_at ") + (reverse ? "DESC, id DESC" : "ASC, id ASC") + " LIMIT " + std::to_string(limit + 1));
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

Json listProjects(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const Scope& scope,
                  std::string* outNextCursor) {
    const bool archived = flag(query, "archived");
    const std::int64_t limit = limitOf(query, "limit", 100);
    Json out = Json::array();
    if (!scope.all) {
        if (scope.projects.empty() || limit == 0) return out;
        std::vector<std::string> unique;
        unique.reserve(scope.projects.size());
        for (const auto& id : scope.projects) {
            if (std::find(unique.begin(), unique.end(), id) == unique.end()) unique.push_back(id);
        }
        std::optional<std::pair<std::string, std::string>> cursorKey;
        if (const auto cursor = truthy(query, "cursor")) {
            if (const auto row = cursorRow(db, kind, userId, *cursor)) {
                if (!savesql::optionalText(*row, "deleted_at") && inScope(db, kind, scope, userId, *row)) {
                    cursorKey.emplace(text(*row, "updated_at"), text(*row, "id"));
                }
            }
        }
        std::vector<Row> rows;
        constexpr std::size_t kChunk = 900;
        for (std::size_t start = 0; start < unique.size(); start += kChunk) {
            const std::size_t count = std::min(kChunk, unique.size() - start);
            std::string marks;
            for (std::size_t i = 0; i < count; ++i) marks += i == 0 ? "?" : ", ?";
            Where where;
            where.equals("user_id", userId);
            where.add("deleted_at IS NULL");
            where.add(archived ? "archived_at IS NOT NULL" : "archived_at IS NULL");
            where.add("id IN (" + marks + ")");
            for (std::size_t i = 0; i < count; ++i) where.values.emplace_back(unique[start + i]);
            if (cursorKey) {
                where.add("(updated_at < ? OR (updated_at = ? AND id < ?))");
                where.values.emplace_back(cursorKey->first);
                where.values.emplace_back(cursorKey->first);
                where.values.emplace_back(cursorKey->second);
            }
            auto chunkRows = select(db, "*", kind.table, where, "");
            rows.insert(rows.end(), std::make_move_iterator(chunkRows.begin()),
                        std::make_move_iterator(chunkRows.end()));
        }
        std::sort(rows.begin(), rows.end(), [](const Row& a, const Row& b) {
            const std::string ua = text(a, "updated_at");
            const std::string ub = text(b, "updated_at");
            if (ua != ub) return ua > ub;
            return text(a, "id") > text(b, "id");
        });
        const bool hasMore = static_cast<std::int64_t>(rows.size()) > limit;
        if (hasMore) rows.resize(static_cast<std::size_t>(limit));
        if (hasMore && !rows.empty() && outNextCursor != nullptr) *outNextCursor = text(rows.back(), "id");
        for (const Row& row : rows) out.push_back(projectOf(db, row));
        return out;
    }
    Where where;
    where.equals("user_id", userId);
    where.add("deleted_at IS NULL");
    where.add(archived ? "archived_at IS NOT NULL" : "archived_at IS NULL");
    if (const auto cursor = truthy(query, "cursor")) {
        if (const auto row = cursorRow(db, kind, userId, *cursor)) {
            if (!savesql::optionalText(*row, "deleted_at")) {
                where.add("(updated_at < ? OR (updated_at = ? AND id < ?))");
                where.values.emplace_back(text(*row, "updated_at"));
                where.values.emplace_back(text(*row, "updated_at"));
                where.values.emplace_back(text(*row, "id"));
            }
        }
    }
    auto rows = select(db, "*", kind.table, where,
                       "ORDER BY updated_at DESC, id DESC LIMIT " + std::to_string(limit + 1));
    const std::string next = cut(rows, limit);
    if (outNextCursor != nullptr && !next.empty()) *outNextCursor = next;
    for (const Row& row : rows) out.push_back(projectOf(db, row));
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
    if (kind.prefix == "scripts" && timeline) {
        where.equals("timeline_id", *timeline);
    }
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

// The lists of JS scripts and applications (listJsScripts, listApplications): newest first, of one stored
// project or all. listByProject matches the stored project exactly, so a Personal project lists no loose row.
Json listScriptsAndApps(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const std::optional<std::string>& project) {
    Where where;
    where.equals("user_id", userId);
    if (project && !project->empty()) where.equals("project_id", *project);
    const bool apps = kind.prefix == "applications";
    // The list of one workflow reads every app (ALL_APPS_LIMIT) and keeps those with an operation that runs it.
    const auto workflow = apps ? truthy(query, "workflowId") : std::nullopt;
    const std::string limit = workflow ? "10000" : "50";
    Json out = Json::array();
    for (const Row& row : select(db, "*", kind.table, where, "ORDER BY updated_at DESC LIMIT " + limit)) {
        Json item = {{"id", text(row, "id")}, {"projectId", text(row, "project_id")}, {"name", text(row, "name")}};
        if (apps) {
            const Json app = applicationOf(kind, row);
            const Json& document = app["document"];
            const Json operations = document.value("operations", Json::array());
            const auto runs = [&workflow](const Json& operation) { return operation.is_object() && operation.value("workflowId", Json()) == *workflow; };
            if (workflow && std::none_of(operations.begin(), operations.end(), runs)) continue;
            const Json* recipe = fieldOf(document, "recipe");
            const auto recipeField = [recipe](const char* key) {
                const Json* value = recipe != nullptr && recipe->is_object() ? fieldOf(*recipe, key) : nullptr;
                return value != nullptr ? *value : Json(nullptr);
            };
            item["description"] = text(row, "description");
            item["operationCount"] = operations.size();
            item["isRecipe"] = recipe != nullptr;
            item["recipeSlug"] = recipeField("slug");
            item["recipeCategory"] = recipeField("category");
        } else {
            // The stored document, parsed as toDocument does: a field it lacks is absent from the item.
            const Json document = documentOf(kind, row);
            for (const char* key : {"description", "inputs", "outputs"}) {
                if (const Json* value = fieldOf(document, key)) item[key] = *value;
            }
        }
        item["updatedAt"] = text(row, "updated_at");
        out.push_back(std::move(item));
    }
    return out;
}

// A JSON value as a JavaScript truth test reads it.
bool jsTruthy(const Json& value) {
    if (value.is_null()) return false;
    if (value.is_boolean()) return value.get<bool>();
    if (value.is_number()) return value.get<double>() != 0;
    if (value.is_string()) return !value.get_ref<const std::string&>().empty();
    return true;
}

// listEntities: the entities of the owner's image assets, filtered by marker, kind and tags before
// applying `limit` (as Array.prototype.slice(0, Math.max(limit, 0)) cuts).
Json listEntities(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const std::optional<std::string>& project) {
    std::optional<std::size_t> maxCount;
    if (const Json* limit = fieldOf(query, "limit")) {
        // Math.max(null, 0) is 0. A limit that is no number or boolean is read as 0 too.
        const double end = limit->is_number() || limit->is_boolean()
                               ? std::max(limit->is_boolean() ? double(limit->get<bool>()) : limit->get<double>(), 0.0)
                               : 0.0;
        if (!(end > 0.0)) return Json::array();
        if (std::isfinite(end)) {
            constexpr double kMaxSize = static_cast<double>(std::numeric_limits<std::size_t>::max());
            maxCount = end >= kMaxSize ? std::numeric_limits<std::size_t>::max() : static_cast<std::size_t>(end);
        }
    }
    Where where;
    where.equals("user_id", userId);
    where.add("content_type LIKE 'image%'");
    where.add("metadata IS NOT NULL AND metadata != ''");
    if (project && !project->empty()) where.project("project_id", userId, *project);
    const Json* wanted = fieldOf(query, "kind");
    const Json* tags = fieldOf(query, "tags");
    Statement stmt(db, "SELECT * FROM " + std::string(kind.table) + " WHERE " + where.sql + " ORDER BY created_at DESC, id DESC");
    for (const auto& value : where.values) stmt.cell(value);
    Json out = Json::array();
    while (stmt.row()) {
        auto entity = entityOf(stmt.all());
        if (!entity) continue;
        if (wanted != nullptr && jsTruthy(*wanted) && (*entity)["kind"] != *wanted) continue;
        if (tags != nullptr && tags->is_array() && !tags->empty()) {
            const Json own = entity->value("tags", Json::array());
            const auto carries = [&own](const Json& tag) { return std::find(own.begin(), own.end(), tag) != own.end(); };
            if (!std::all_of(tags->begin(), tags->end(), carries)) continue;
        }
        out.push_back(std::move(*entity));
        if (maxCount && out.size() >= *maxCount) break;
    }
    store::requireOk(db, stmt, "the read of " + std::string(kind.table));
    return out;
}

// Every workspace row of the owner, oldest first, inside the scope.
Json listWorkspaces(sqlite3* db, const Kind& kind, const std::string& userId, const Scope& scope) {
    Where where;
    where.equals("user_id", userId);
    Json out = Json::array();
    for (const Row& row : select(db, "*", kind.table, where, "ORDER BY created_at ASC, id ASC LIMIT 1000")) {
        if (inScope(db, kind, scope, userId, row)) out.push_back(answerOf(db, kind, row));
    }
    return out;
}

Json list(sqlite3* db, const Kind& kind, const std::string& userId, const Json& query, const Scope& scope,
          std::string* outNextCursor) {
    if (kind.prefix == "messages") return listMessages(db, kind, userId, query, scope);
    if (kind.prefix == "projects") return listProjects(db, kind, userId, query, scope, outNextCursor);
    if (kind.prefix == "workspaces") return listWorkspaces(db, kind, userId, scope);
    const auto project = listProject(kind, scope, query);
    if (kind.prefix == "assets") return listAssets(db, kind, userId, query, project, scope);
    if (kind.prefix == "workflows") return listWorkflows(db, kind, userId, query, project);
    if (kind.prefix == "jobs") return listJobs(db, kind, userId, query, project);
    if (kind.prefix == "threads") return listThreads(db, kind, userId, query, project);
    if (kind.prefix == "jsScripts" || kind.prefix == "applications") return listScriptsAndApps(db, kind, userId, query, project);
    if (kind.prefix == "entities") return listEntities(db, kind, userId, query, project);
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
    if (kind.prefix == "assets") {
        if (auto dir = assetdirs::getDirectoryAsset(db, userId, id, scope)) return std::move(*dir);
    }
    const auto row = rowOf(db, kind, userId, id);
    if (!row) return nullptr;
    // An asset with no entity marker is no entity: getEntity answers null before the scope check.
    std::optional<Json> entity;
    if (kind.prefix == "entities") {
        entity = entityOf(*row);
        if (!entity) return nullptr;
    }
    if (!scope.all && !inScope(db, kind, scope, userId, *row)) {
        if (kind.prefix == "messages" && !threadProject(db, userId, text(*row, "thread_id"))) {
            throw store::refuse(ErrorCode::GrantDenied, "the message's thread is outside the granted scope");
        }
        throw outside(kind);
    }
    if (entity) return std::move(*entity);
    Json answer = answerOf(db, kind, *row);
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
        if (kind.prefix == "entities") {
            if (auto entity = entityOf(it->second)) out.push_back(std::move(*entity));
            continue;
        }
        out.push_back(answerOf(db, kind, it->second));
    }
    return out;
}

// ---- projects.documentByFile ------------------------------------------------

// Matches packages/models/src/document-file-state.ts: findDocumentByFile.
Json documentByFile(sqlite3* db, const std::string& userId, const Json& input, const Scope& scope) {
    const std::string requestedProjectId = store::stringOf(input, "id");
    std::string path = store::stringOf(input, "path");
    if (requestedProjectId.empty()) throw store::refuse(ErrorCode::Validation, "id is required");
    if (path.empty()) throw store::refuse(ErrorCode::Validation, "path is required");
    std::replace(path.begin(), path.end(), '\\', '/');

    const Kind* projects = kindOf("projects");
    const auto projectRow = rowOf(db, *projects, userId, requestedProjectId);
    if (!projectRow) throw store::refuse(ErrorCode::NotFound, "project " + requestedProjectId + " not found");
    if (!scope.all && !inScope(db, *projects, scope, userId, *projectRow)) throw outside(*projects);

    const std::string projectId = text(*projectRow, "id");
    std::vector<std::string> projectValues;
    const std::string projectFilter = store::projectCondition("project_id", userId, projectId, projectValues);

    static constexpr std::array<std::pair<std::string_view, std::string_view>, 7> kTables{{
        {"workflow", "nodetool_workflows"},
        {"timeline", "timeline_sequences"},
        {"storyboard", "storyboards"},
        {"script", "scripts"},
        {"application", "applications"},
        {"jsscript", "js_scripts"},
        {"sketch", "image_documents"},
    }};
    for (const auto& [type, table] : kTables) {
        Statement query(db, "SELECT id, name, updated_at, file_path, file_error FROM " + std::string(table) +
                                " WHERE user_id = ? AND file_path = ? AND " + projectFilter + " LIMIT 1");
        query.text(userId).text(path);
        for (const auto& value : projectValues) query.text(value);
        if (query.row()) {
            const Row row = query.all();
            const std::string filePath = text(row, "file_path");
            if (filePath.empty()) continue;
            const auto fileError = savesql::optionalText(row, "file_error");
            const std::string state = !fileError ? std::string("ok")
                                                 : (*fileError == "File missing" ? std::string("missing") : std::string("invalid"));
            return {
                {"type", std::string(type)},
                {"ref", text(row, "id")},
                {"name", text(row, "name")},
                {"updatedAt", text(row, "updated_at")},
                {"file", {{"path", filePath}, {"state", state}, {"error", fileError ? Json(*fileError) : Json(nullptr)}}},
            };
        }
        store::requireOk(db, query, "the read of " + std::string(table));
    }
    return nullptr;
}

Json dispatch(sqlite3* db, const ReadRequest& request, const DescriptorRegistry* registry, std::string* outNextCursor) {
    Json input = request.input.empty() ? Json::object() : Json::parse(request.input, nullptr, false);
    if (!input.is_object()) throw store::refuse(ErrorCode::Validation, "the input is not a JSON object");
    const Scope scope = Scope::of(input);
    if (!scope.valid) throw store::invalidScope();
    const std::string& procedure = request.procedure;
    if (procedure == "workspaces.folders") {
        Json allRegistered = Json::array();
        Statement q(db, "SELECT id, path FROM nodetool_workspaces WHERE path IS NOT NULL AND path != ''");
        while (q.row()) {
            const auto row = q.all();
            const std::string id = savesql::textOf(row, "id");
            const std::string p = savesql::textOf(row, "path");
            if (!id.empty() && !p.empty()) {
                allRegistered.push_back({{"id", id}, {"path", p}});
            }
        }
        store::requireOk(db, q, "the read of all registered workspace folders");
        return {{"folders", store::workspaceFolders(db, request.userId)},
                {"allRegistered", std::move(allRegistered)}};
    }
    if (procedure == "projects.documentByFile") return documentByFile(db, request.userId, input, scope);
    if (procedure == rowgeneric::kListProcedure) return rowgeneric::list(db, request.userId, input, scope, registry);
    if (procedure == rowgeneric::kGetProcedure) return rowgeneric::get(db, request.userId, input, scope, registry);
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
        return list(db, *kind, request.userId, input.contains("query") && input["query"].is_object() ? input["query"] : Json::object(), scope,
                    outNextCursor);
    }
    throw store::refuse(ErrorCode::Unsupported, "no read named " + procedure, {{"capability", nullptr}});
}

} // namespace

namespace reads {

ReadOutcome run(sqlite3* db, const ReadRequest& request, const DescriptorRegistry* registry) {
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
    if (documentlive::servesRead(request.procedure)) {
        const Snapshot snapshot(db);
        if (!snapshot.open) return {wire::WireError::make(ErrorCode::Busy, "the read did not start"), {}, {}, {}};
        return documentlive::runRead(db, request, registry);
    }
    if (request.procedure == sqlstore::kReadQueryProcedure) {
        try {
            const Json input = request.input.empty() ? Json::object() : Json::parse(request.input, nullptr, false);
            if (!input.is_object()) return {wire::WireError::make(ErrorCode::Validation, "the input is not a JSON object"), {}, {}, {}};
            const Snapshot snapshot(db);
            if (!snapshot.open) return {wire::WireError::make(ErrorCode::Busy, "the read did not start"), {}, {}, {}};
            SqlOutcome sql = sqlstore::runReadQuery(db, input, request.maxReplyBytes);
            if (sql.error) return {std::move(sql.error), {}, {}, {}};
            return {std::nullopt, std::move(sql.payload), {}, sql.result.dump(-1, ' ', false, Json::error_handler_t::replace)};
        } catch (const std::exception& error) {
            return {wire::WireError::make(ErrorCode::Internal, std::string("the SQL read failed: ") + error.what()), {}, {}, {}};
        } catch (...) {
            return {wire::WireError::make(ErrorCode::Internal, "the SQL read failed with an unknown exception"), {}, {}, {}};
        }
    }
    if (request.procedure == sqlstore::kMutationsFindProcedure) {
        try {
            const Json input = request.input.empty() ? Json::object() : Json::parse(request.input, nullptr, false);
            if (!input.is_object()) return {wire::WireError::make(ErrorCode::Validation, "the input is not a JSON object"), {}, {}, {}};
            const Snapshot snapshot(db);
            if (!snapshot.open) return {wire::WireError::make(ErrorCode::Busy, "the read did not start"), {}, {}, {}};
            SqlOutcome sql = sqlstore::runMutationsFind(db, input);
            if (sql.error) return {std::move(sql.error), {}, {}, {}};
            return {std::nullopt, {}, {}, sql.result.dump(-1, ' ', false, Json::error_handler_t::replace)};
        } catch (const std::exception& error) {
            return {wire::WireError::make(ErrorCode::Internal, std::string("mutations.find failed: ") + error.what()), {}, {}, {}};
        } catch (...) {
            return {wire::WireError::make(ErrorCode::Internal, "mutations.find failed with an unknown exception"), {}, {}, {}};
        }
    }
    try {
        const Snapshot snapshot(db);
        if (!snapshot.open) return {wire::WireError::make(ErrorCode::Busy, "the read did not start"), {}, {}, {}};
        std::string dispatchedNextCursor;
        Json value = dispatch(db, request, registry, &dispatchedNextCursor);
        std::string resultJson;
        if (request.procedure == "documents.load") {
            const Json& target = (value.is_object() && value.contains("workflow") && value["workflow"].is_object())
                                     ? value["workflow"]
                                     : value;
            std::string updatedAt = store::stringOf(target, "updatedAt");
            if (updatedAt.empty()) updatedAt = store::stringOf(target, "updated_at");
            Json version = nullptr;
            if (target.is_object()) {
                const auto it = target.contains("schemaVersion") ? target.find("schemaVersion") : target.find("schema_version");
                if (it != target.end() && it->is_number_integer()) version = *it;
            }
            resultJson = Json{{"revision", {{"updatedAt", std::move(updatedAt)}, {"schemaVersion", std::move(version)}}}}.dump();
        } else if (request.procedure == rowgeneric::kListProcedure || request.procedure.ends_with(".list")) {
            std::string next = std::move(dispatchedNextCursor);
            if (next.empty() && value.is_object()) {
                const char* firstKey = request.kind == "job" ? "next_start_key" : "next";
                for (const char* key : {firstKey, "next_cursor", "nextCursor"}) {
                    if (std::string candidate = store::stringOf(value, key); !candidate.empty()) {
                        next = std::move(candidate);
                        break;
                    }
                }
            }
            resultJson = Json{{"hasMore", !next.empty()}, {"nextCursor", std::move(next)}}.dump();
        }
        return {std::nullopt, value.dump(), {}, std::move(resultJson)};
    } catch (Refusal& refusal) {
        return {std::move(refusal.error), {}, {}, {}};
    } catch (const Json::exception& error) {
        return {wire::WireError::make(ErrorCode::Internal, std::string("the read failed: ") + error.what()), {}, {}, {}};
    } catch (const std::exception& error) {
        return {wire::WireError::make(ErrorCode::Internal, std::string("the read failed: ") + error.what()), {}, {}, {}};
    } catch (...) {
        return {wire::WireError::make(ErrorCode::Internal, "the read failed with an unknown exception"), {}, {}, {}};
    }
}

store::Json document(sqlite3* db, const std::string& userId, std::string_view kind, const std::string& id) {
    const Kind* rows = documentKind(kind);
    if (rows == nullptr) return nullptr;
    Json row = get(db, *rows, userId, id, Scope{});
    return rows->prefix == "workflows" && row.is_object() ? row["workflow"] : row;
}

} // namespace reads

struct ReadStore::State {
    struct Item {
        ReadRequest request;
        std::function<void(ReadOutcome)> done;
    };

    std::shared_ptr<const DescriptorRegistry> registry;  // immutable after open
    std::mutex mutex;
    std::condition_variable wake;
    std::condition_variable exited;
    std::deque<Item> queue;   // guarded by mutex
    bool stopping = false;    // guarded by mutex
    std::size_t running = 0;  // guarded by mutex
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::function<void(const ReadRequest&)> beforeRunHook;  // guarded by mutex
#endif
};

Result<std::unique_ptr<ReadStore>> ReadStore::openImpl(const std::filesystem::path& database, std::size_t threads,
                                                       std::shared_ptr<const DescriptorRegistry> registry,
                                                       bool enableSqliteVec,
                                                       std::optional<std::size_t> failAtWorkerForTest) {
    const std::size_t count = threads == 0 ? ReadStore::defaultConcurrency() : threads;
    std::vector<store::Db> dbs;
    dbs.reserve(count);
    for (std::size_t i = 0; i < count; ++i) {
        std::string error;
        store::Db db = store::openDb(database, true, &error, nullptr, false, enableSqliteVec);
        if (!db) return Error{Errc::Internal, "the read store cannot open the database: " + error, {}};
        dbs.push_back(std::move(db));
    }
    // Warm the WAL -shm index once on the opening thread before launching workers so
    // multiple read workers never race inside SQLite's first-open walIndexRecover.
    if (!dbs.empty()) {
        (void)sqlite3_exec(dbs[0].get(), "SELECT 1 FROM sqlite_master LIMIT 1;", nullptr, nullptr, nullptr);
    }
    // Shared with the read workers, which hold it until they exit.
    auto state = std::make_shared<State>();
    state->registry = std::move(registry);
    std::vector<std::jthread> workers;
    workers.reserve(count);
    // ASTRA-R2-SVC-4: declared AFTER `workers` so on any throw (e.g. thread creation failure
    // or bad_alloc), unwinding sets `stopping` and wakes already-started workers BEFORE
    // `workers` destroys and joins them, preventing a startup hang.
    // Thread affinity: opening thread only; signals worker threads via State::mutex and wake.
    struct StartGuard {
        // Shared with spawned worker threads so unwind can signal stopping before joining them (Rule 1).
        std::shared_ptr<State> st;
        bool armed = true;
        StartGuard(std::shared_ptr<State> s, bool a) : st(std::move(s)), armed(a) {}
        StartGuard(const StartGuard&) = delete;
        StartGuard& operator=(const StartGuard&) = delete;
        ~StartGuard() {
            if (!armed || !st) return;
            {
                const std::lock_guard lock(st->mutex);
                st->stopping = true;
            }
            st->wake.notify_all();
        }
    } startGuard{state, true};

    for (std::size_t i = 0; i < count; ++i) {
        {
            const std::lock_guard lock(state->mutex);
            ++state->running;
        }
        try {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (failAtWorkerForTest && i == *failAtWorkerForTest) {
                throw std::system_error(std::make_error_code(std::errc::resource_unavailable_try_again),
                                        "injected read worker startup failure");
            }
#else
            (void)failAtWorkerForTest;
#endif
            // Each worker thread owns its read-only SQLite connection and closes it before exiting.
            workers.emplace_back([state, db = std::move(dbs[i])]() mutable {
                while (true) {
                    State::Item item;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                    std::function<void(const ReadRequest&)> hook;
#endif
                    {
                        std::unique_lock lock(state->mutex);
                        state->wake.wait(lock, [&] { return state->stopping || !state->queue.empty(); });
                        if (state->queue.empty()) break;
                        item = std::move(state->queue.front());
                        state->queue.pop_front();
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                        hook = state->beforeRunHook;
#endif
                    }
                    try {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                        if (hook) hook(item.request);
#endif
                        item.done(reads::run(db.get(), item.request, state->registry.get()));
                    } catch (...) {  // NOLINT(bugprone-empty-catch): worker must continue serving remaining jobs
                    }
                }
                db.reset();
                {
                    std::lock_guard lock(state->mutex);
                    --state->running;
                }
                state->exited.notify_all();
            });
        } catch (...) {
            const std::lock_guard lock(state->mutex);
            --state->running;
            throw;
        }
    }
    auto store = std::make_unique<ReadStore>(std::move(state), std::move(workers), count);
    startGuard.armed = false;
    return store;
}

std::size_t ReadStore::defaultConcurrency() noexcept {
    const unsigned hw = std::thread::hardware_concurrency();
    return static_cast<std::size_t>(std::clamp(hw / 2U, 4U, 8U));
}

Result<std::unique_ptr<ReadStore>> ReadStore::open(const std::filesystem::path& database, std::size_t threads,
                                                   std::shared_ptr<const DescriptorRegistry> registry,
                                                   bool enableSqliteVec) {
    return openImpl(database, threads, std::move(registry), enableSqliteVec, std::nullopt);
}

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
void ReadStore::setBeforeRunHookForTest(std::function<void(const ReadRequest&)> hook) {
    const std::lock_guard lock(m_state->mutex);
    m_state->beforeRunHook = std::move(hook);
}

Result<std::unique_ptr<ReadStore>> ReadStore::openWithInjectedWorkerFailureForTest(
    const std::filesystem::path& database, std::size_t threads, std::size_t failAtWorker,
    std::shared_ptr<const DescriptorRegistry> registry, bool enableSqliteVec) {
    return openImpl(database, threads, std::move(registry), enableSqliteVec, failAtWorker);
}
#endif

ReadStore::ReadStore(std::shared_ptr<State> state, std::vector<std::jthread> threads, std::size_t concurrency)
    : m_state(std::move(state)), m_threads(std::move(threads)), m_concurrency(concurrency) {}

ReadStore::~ReadStore() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(10)); }

bool ReadStore::serves(std::string_view procedure) {
    if (documentlive::servesRead(procedure) || procedure == "documents.load" || procedure == "workspaces.folders" ||
        procedure == "projects.documentByFile" || procedure == rowgeneric::kListProcedure || procedure == rowgeneric::kGetProcedure ||
        procedure == sqlstore::kReadQueryProcedure) {
        return true;
    }
    const std::size_t dot = procedure.find('.');
    if (dot == std::string_view::npos || kindOf(procedure.substr(0, dot)) == nullptr) return false;
    const std::string_view verb = procedure.substr(dot + 1);
    return verb == "get" || verb == "getMany" || verb == "list";
}

void ReadStore::submit(ReadRequest request, std::function<void(ReadOutcome)> done) {
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping) return;
        m_state->queue.push_back({std::move(request), std::move(done)});
    }
    m_state->wake.notify_one();
}

ShutdownStatus ReadStore::shutdown(std::chrono::steady_clock::time_point deadline) {
    std::unique_lock lock(m_state->mutex);
    m_state->stopping = true;
    m_state->wake.notify_all();
    if (!m_state->exited.wait_until(lock, deadline, [&] { return m_state->running == 0; })) {
        return ShutdownStatus::TimedOut;
    }
    lock.unlock();
    for (auto& thread : m_threads) {
        if (thread.joinable()) thread.join();
    }
    m_threads.clear();
    return ShutdownStatus::Complete;
}

} // namespace nodetool::daemon::server
